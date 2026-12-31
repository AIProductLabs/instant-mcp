# Implementation Plan: Signed requests (AWS Signature Version 4 and HMAC schemes)

**Branch**: `fv/276-work` | **Date**: 2026-12-31 | **Spec**: [spec.md](spec.md)

## Summary

Issue #276 asks for a specification and a decision, and no runtime code. Nothing in `src/` changes with it.

**Recommendation: build `aws-sigv4` alone.** The place where it belongs exists since HTTP Digest: a credential that is given each request
just before it is sent. A general HMAC form is possible for flat schemes and waits for a named API.

## What was tried

Run on 2026-12-31 on Linux with Node.js 22.23, with a build of this branch and no change to `src/`. The prototype is about 40 lines
of `node:crypto` and was not committed. It was passed in as a credential provider that uses `challenge`, the hook of `digest`, so
arguments, encoding, redirects and redaction are the real ones. The emulators ran in containers on loopback.

| # | Question | What happened |
| --- | --- | --- |
| P1 | AWS's test suite, 38 cases, from `awslabs/aws-c-auth` at `24bae87` | **38 of 38 signatures**, with the path as each file has it. With the path as `URL` gives it, 31: the other seven have a space, a letter outside ASCII or a dot segment written out in the path, which `URL` rewrites before anything is sent. |
| P2 | S3 in SeaweedFS 4.59: create a bucket, write, read and list, with the key `a b+c*(1)!'~é&=.json` | All accepted |
| P3 | The same with a wrong secret, and with a query changed after signing | `SignatureDoesNotMatch` both times |
| P4 | SQS in Moto 5.2.7, which checks signatures with botocore 1.44: create, send, receive, delete | All accepted. An action outside the policy and a wrong secret were refused. |
| P5 | IoT Core's `POST /topics/{topic}` in Moto, with the topic `agent a+b*é` | Accepted. With the path encoded once in the signature, or a wrong secret: `SignatureDoesNotMatch`. |
| P6 | A redirect with 307 and with 303, to a path with a query, with a session token | Each request had a valid signature of its own, the second for a `GET` without a body after the 303. Checked by a server that signs what arrives again. |
| P7 | A server that returns the `Authorization` header, the signature alone and the session token | `[REDACTED]`, all three |
| P8 | **Real SQS and STS, with a made-up key** | `InvalidClientTokenId`; SQS by the prototype, STS by curl's own signer. A wrong service name, by curl: `Credential should be scoped to correct service: 'sqs'`. |
| P9 | **Real SQS, with the clock 20 minutes off** | `Signature expired: … is now earlier than … (… - 15 min.)`, and `Signature not yet current` the other way. Both have a `Date` header to compare with. |
| P10 | SQS's JSON protocol as a described call | **Refused by our configuration**: `contentType` must be `application/json` or `+json`. Hence FR-012. |
| P11 | The flat list for Binance's published example | The same signature |
| P12 | The flat list for Kraken's published example | **Not the same.** With the hash inside, which the list cannot say, it is. |
| P13 | RFC 9421, appendix B.2.5 (`hmac-sha256`) | The same signature |

### Read, not run

- The authentication pages of AWS, OKX, Coinbase Exchange, Azure App Configuration, Azure Communication Services, Azure Storage, Binance,
  Duo, Kraken, Akamai and eBay, and RFC 9421, on 2026-12-31.
- For the API keys of Amazon Bedrock and CloudWatch: search results that quote AWS's pages.

### Not verified

- **No request was accepted by AWS itself**, because no account was used. A made-up key is refused before the signature is
  compared, so P8 and P9 show the scope and the clock and not the signature. FR-008 asks for a real run.
- **Temporary keys at a real service.** The token was signed in P6 and in AWS's vectors.
- API Gateway, Lambda function URLs, AppSync and DynamoDB were not called.
- The list form was run for Binance and Kraken only. OKX, Coinbase and the two Azure services were placed in the table by reading.
- Whether other APIs want RFC 9421: two web searches, no survey.

### The survey

One public description for each of 677 providers in the APIs.guru directory, of which 651 could be read, searched by a script that is not
committed for security schemes and parameters that name a signature:

| | |
| --- | --- |
| Declare AWS Signature Version 4 | `amazonaws.com`, with 271 of the 2,529 descriptions in the directory, and one API behind API Gateway |
| Have a parameter for a signature of the request | 2: bunq and Public Transport Victoria |
| Sign fields of the payment, not the request | 1: PAYONE |

It finds only those that say so in the description. None of the exchanges in the comparison is among them.

## If the decision is to build

### First step

| What | Where |
| --- | --- |
| The signer: canonical request and signature, no request | New `src/executor/aws-sigv4.ts`, with AWS's vectors under `test/fixtures/` and their licence (Apache 2.0) |
| The provider | New `src/executor/aws-credentials.ts`, beside `digest-credentials.ts` |
| The hook | `challenge` in `src/executor/types.ts` gets a name that fits both uses. `sendWith` stays as it is: it runs after every other change, and for every redirect. |
| The clock line | `src/executor/exchange.ts` notes the difference; the executors add it to the answer |
| The section and its rules, the names that are refused | `src/config/schema.ts`, `loader.ts`, the JSON Schema |
| The two media types | `src/described/describe.ts` |
| `validate`, `env`, presets, `init`'s note, the refusal with `api.mcp` | As for `digest` |
| Documentation | The reference, a guide with SQS and its IAM policy, the section in "Use a message queue", "Fix common errors" |

No new dependency. AWS's own signer, `@smithy/signature-v4`, was not chosen: the code is short, the vectors are published, and what is signed
must be read from our request anyway.

### Second step

`credentials.file` with the rules of `jwt.key.file`, read for each call, with `Expiration`.

## Constitution Check

Checked against version 1.1.0, for what is recommended.

| Principle | |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** An AWS action is chosen by a fixed value of the operator's. Every `POST` is a write. |
| II. Fixed, validated upstream destinations | **Holds.** No request to a metadata address or to STS. A signature goes only where the request goes. |
| III. Secrets | **Holds.** Sources are named, nothing is stored, and every derived value is redacted. |
| IV. Small internal interfaces | **Holds.** An existing hook. No expression language. |
| V. Portable core | **Holds.** `aws-sigv4` is a credential type and not a cloud adapter: it uses no AWS library, and works from anywhere. |
| VI. Safety boundaries are tested | FR-001 to FR-007 each need a test of the allowed and the refused path. |

## Risks

- **A signature that is nearly right.** Special characters are where signers fail. The vectors have few of them in the form we send, so tests of
  our own need a second implementation to compare with, as in P2, P4 and P5.
- **An input that chooses the action.** The server cannot know that `Action` matters. The guide and the IAM policy are the protection.
- **Temporary keys in variables end after hours**, and the server does not notice before AWS refuses. The guide says so until the second step.
- **ECS and EKS users expect their role to work.** Decision 5 says no for now.
