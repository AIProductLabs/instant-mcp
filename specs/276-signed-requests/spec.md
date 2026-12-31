# Feature Specification: Signed requests (AWS Signature Version 4 and HMAC schemes)

**Feature Branch**: `fv/276-work` (issue AIProductLabs/instant-mcp#276)

**Created**: 2026-12-31

**Status**: Decision 1 accepted: `aws-sigv4` is built as designed. The first step is AIProductLabs/instant-mcp#380
(FR-001 to FR-008 and FR-012); the second step (FR-009) is not built. The general `hmac` type and RFC 9421 are not
built and wait for a named API. This document and [plan.md](plan.md) were the deliverable of #276, without runtime code.

**Input**: "Some APIs want each request signed with a secret that is never sent. AWS uses Signature Version 4; others
have their own HMAC scheme. No credential type can do this today."

The named need is in [321-event-apis](../321-event-apis/spec.md), decision 7: Amazon SQS and AWS IoT Core have an HTTP
interface and cannot be called without this. Earlier work this builds on: [317-http-digest](../317-http-digest/spec.md)
(a credential that depends on the request) and [314-signed-tokens](../314-signed-tokens/spec.md) (keys and clocks).

## Recommendation

**Build AWS Signature Version 4 as a type of its own, first and alone. A general form for other HMAC schemes is possible
without running code, and is designed below, but waits for a named API that fits it.**

| | Recommendation | Why |
| --- | --- | --- |
| **`aws-sigv4`**, with keys from variables or the keychain | **Build first** | One scheme opens SQS, IoT Core, S3, and private APIs behind API Gateway or a Lambda function URL. Test vectors are published. |
| **Temporary keys that something else renews in a file** | **Build second** | A server that runs for days on temporary keys needs it. Lambda does not. |
| **A declarative `hmac` type** | **Designed, not built** | It covers about half of the schemes compared. Nobody has named one yet. |
| **HTTP Message Signatures** (RFC 9421) | **Not now; a type of its own if it comes** | One API was found that wants it, for some sellers only, and with a key pair |
| **A scheme by name** (Kraken, Akamai, Azure Storage) | **Only when someone names the API** | Each is a small module with its own vectors. The general form must not grow to include them. |
| **Code or an expression in the configuration** | **Never** | [Principle IV](../../.specify/memory/constitution.md) |

**Before signing, look for a key.** Amazon Bedrock and the CloudWatch endpoints for telemetry also accept an API key as a
bearer token, which `bearer` sends today.

## AWS Signature Version 4

```yaml
api:
  baseUrl: https://sqs.eu-west-1.amazonaws.com

credentials:
  type: aws-sigv4
  region: eu-west-1
  service: sqs
  accessKeyIdEnv: AWS_ACCESS_KEY_ID
  env: AWS_SECRET_ACCESS_KEY
  sessionTokenEnv: AWS_SESSION_TOKEN # only for temporary keys

operations:
  sendOrder:
    description: Sends one order to the queue.
    allowWrite: true
    request:
      method: POST
      path: /123456789012/orders # the queue
      body:
        form:
          Action: SendMessage
          Version: "2012-11-05"
          MessageBody: "{text}"
      inputs:
        text: { type: string, maxLength: 2000 }
```

| Field | | |
| --- | --- | --- |
| `region` | Required | Written, never read from the address: an API with a domain of its own does not show it |
| `service` | Required | The name used for signing, not the product's: `sqs`, `s3`, `execute-api` (API Gateway), `lambda` (function URLs). SQS refuses a wrong one and names the right one. |
| `accessKeyId` or `accessKeyIdEnv` | One of them | It is an identifier and not a secret, as `username` is for `basic` |
| `env` or `keychain` | One of them | The secret access key |
| `sessionTokenEnv` | Optional | When it is named, it must have a value |

**Everything but `credentials` loads today**, and real SQS answered this call when the prototype signed it. Two rules of
[calls described by hand](../269-describe-by-hand/spec.md) matter for AWS:

- **AWS's JSON protocol cannot be described yet.** Its bodies are `application/x-amz-json-1.0` or `-1.1`, and `contentType` with `json`
  takes only `application/json` and `+json` types. SQS also takes a form, as above, but DynamoDB does not. The first step
  allows these two names.
- **Every `POST` is a write**, so reading with one needs `allowWrite: true`. That is right for taking a message from SQS, and stricter than
  needed for a DynamoDB `GetItem`. This specification does not change it.

### Where keys come from

| Source | | |
| --- | --- | --- |
| Variables, read for every call | First step | Also the role of a Lambda function: Lambda puts its keys and session token in these three variables |
| Keychain, for the secret | First step | As for `basic` |
| **A file**, read for every call | Second step | The JSON that `aws configure export-credentials --format process` prints. A process of the operator's renews it. After its `Expiration` nothing is sent, and the error says so. |
| The credentials endpoint of ECS and EKS | **No, for now** | `169.254.170.2` and `169.254.170.23` are link-local, which [principle II](../../.specify/memory/constitution.md) refuses unless the operator allows it. It needs its own decision. |
| The instance's role (`169.254.169.254`) | **No** | The address the private network rule is there to protect |
| `AssumeRole` | **No, for now** | A second destination and a renewal. The same signer could do it if someone needs it. |
| `~/.aws`, profiles, SSO, `credential_process` | **No** | The first three would use whatever account the person is signed in with. The last runs a program. |

- **Nothing is found by itself.** No default chain: the operator names each source, as for every credential.
- **An access key id that begins with `ASIA` is a temporary one.** Without a session token startup stops and says that it
  is missing.
- **The account is the limit that counts.** One endpoint takes every action of a service, so the guide has an IAM policy with
  only the actions and the one queue that the tools need.

### What is signed

- **The request as it leaves**: after encoding, after fixed headers and with the body's final bytes. The signer reads the address
  that is sent and builds nothing from the arguments.
- **These headers**: `host`, `content-type` when there is one, and every `x-amz-*`. Not `user-agent` or `accept`, which a proxy
  may change.
- **Path**: encoded once more than it is sent, as AWS wants for all services but S3. For `s3`, `s3express`, `s3-outposts` and
  `s3-object-lambda`, encoded once.
- **Query**: each name and value decoded, encoded again by AWS's rule and sorted, for signing only. The query that is sent stays as
  it was. The rule differs from ours: `!`, `(`, `)` and `*` are encoded.
- **Body**: its SHA-256, which is also sent to every service, as `x-amz-content-sha256`. S3 and OpenSearch Serverless require it,
  and AWS's SDK for JavaScript sends it to all. The signer owns the header, so a list of the services that require it would shut out
  each one it had missed. One exception: VPC Lattice (`vpc-lattice-svcs`) requires `UNSIGNED-PAYLOAD` there.
- **In the `Authorization` header only.** A signature in the query ends up in logs.
- **Names that the signer owns are refused** in `api.headers`, in a described call, and left out of a tool's inputs when a description has
  them: `Authorization`, `X-Amz-Date`, `X-Amz-Security-Token`, `X-Amz-Content-Sha256`, and the `X-Amz-*` query parameters of a
  presigned address.
- **What chooses the action must be fixed.** `X-Amz-Target`, `Action` and `QueueUrl` decide what happens and to which queue. An input
  there gives the agent the whole service, limited only by IAM. The guide says so.

## Every signed scheme

### Signed again for each request

- **A followed redirect is a new request and is signed anew**, for its own path, query, method and body. The rules for which
  redirects are followed do not change, so nothing signed goes to another origin.
- **So is a check of `wait`**, and the one repeat of a read.
- **A write is sent once**, as today.
- **A repeat only when the keys changed.** AWS mostly refuses with `403`, which also means "not allowed". After a `401` or `403` the source
  is read again; a read is repeated only when it gave something new.

### Clocks

- **The machine's own clock is used and never corrected.** AWS's documentation says that a request must arrive within five minutes in most
  cases. SQS allowed 15, in both directions. OKX and Coinbase allow 30 seconds.
- **An error that says so.** When a signed request is refused with `400`, `401` or `403` and the answer's `Date` is more than 30 seconds from
  this machine's clock, a line is added: `this machine's clock is 20 minutes behind the API's, and a signature is only valid for
  a short time`. It needs no reading of the API's own error, which is different for each. The API's answer is still shown.
- **Not a retry with the API's time**, which AWS's own libraries do. A clock that is wrong also breaks tokens and TLS, and the
  operator should hear of it.

### What is never shown

- **The secret, the session token, the `Authorization` header and the signature alone** are redacted from results, errors and the log, on every
  request of the call.
- **The key derived for a day** is a secret too. It is made for each request and not kept.
- **What was signed is not shown.** AWS's error for a wrong signature can quote the text it expected, with the headers in it. The
  session token in that text is redacted like any other value.

### Where it works

- With an OpenAPI description, a described call, `api.graphql` (AWS AppSync) and `api.soap`: they share one place that sends.
- **Not with `api.mcp`** at first, as for `digest`: that client sends in another way. `validate` says so.
- **Used alone**, not in a list. An API Gateway that also wants an API key is the likely reason to change this.
- `env` refuses it, `serve --api` has no option for it, and `init` names it when a description declares it
  (`x-amazon-apigateway-authtype: awsSigv4`).

## Other HMAC schemes: is a general form possible?

**Yes, for schemes that sign a flat list of parts of the request.** Eleven were compared, from their documentation:

| Scheme | What is signed | Flat list? |
| --- | --- | --- |
| OKX | time + method + path with query + body | **Yes** |
| Coinbase Exchange | The same; the secret is base64 | **Yes** |
| Azure App Configuration | method, path with query, then `date;host;body hash` | **Yes** |
| Azure Communication Services | The same | **Yes** |
| Binance | query + body; the signature goes in the query, with the time | **Yes**, if the signature can go there |
| Duo Admin API v5 | Seven lines, with a hash of the body and one of its own headers | Almost: the signature is the password of HTTP Basic |
| Kraken | path + a hash of (nonce + body); the nonce is also in the body | **No**: a hash inside, and the body changes |
| Akamai EdgeGrid | A list with tabs, but the key is made from the time | **No** |
| Azure Storage | Sorted headers and a rewritten resource | **No** |
| AWS Signature Version 4 | Sorted headers, a rewritten query, a derived key | **No** |
| HTTP Message Signatures | A list that the message itself describes | **No**: a format of its own |

The form, if it is built:

```yaml
# OKX. The key and the passphrase are two more entries of type `header`.
credentials:
  - type: hmac
    env: OKX_SECRET
    secretEncoding: text # or base64, hex
    hash: sha256 # or sha512
    timestamp: iso-milliseconds # or iso-seconds, unix-seconds, unix-milliseconds, http-date
    sign: [timestamp, method, pathAndQuery, body]
    join: ""
    encoding: base64 # or hex
    headers:
      OK-ACCESS-SIGN: "{signature}"
      OK-ACCESS-TIMESTAMP: "{timestamp}"
```

- **`sign` is a list from a closed set**: `timestamp`, `nonce`, `method`, `host`, `path`, `query`, `pathAndQuery`, `body`, `bodyHash`, a
  header by its name, and a fixed text. There are no conditions, no functions and nothing inside another.
- **It is data and cannot do harm.** Each part is read from the request that is about to be sent. The result goes in a header or a query
  parameter of the same request. No address, path or body can be changed by it.
- **A scheme that needs more gets a module by name**, or stays out. Each addition to the list (a nested hash, a derived key) would serve one
  API and move the list towards a language.
- **A mistake cannot be found at startup.** The API only says "wrong signature". So a preset or a guide for each API is worth
  more than the reference, and it needs that API's published example as a test.
- **SHA-1 and MD5 are left out** until an API that needs one is named, and then need a field that allows it, as `allowMd5` does.

### HTTP Message Signatures (RFC 9421)

It is the one standard here, and it was looked at as the general form. **It cannot be one**: it says how to write down what was signed, in
two headers of its own, and an API with another scheme does not read them.

- **eBay wants it**, for some calls about sellers in the EU and the UK, with a key pair and a fourth header of its own. No other API was found, in
  a short search.
- **The parts to sign, the label and the parameters are each API's choice**, so it would have a list like `sign` and the keys of #314.
- **`hmac-sha256` is one of its algorithms.** The example in its appendix B.2.5 was reproduced.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Send a message to Amazon SQS (Priority: P1)

1. **Given** the configuration above and a key that may send, **When** the tool is called, **Then** the message is in the queue.
2. **Given** a wrong secret, **Then** AWS's refusal is returned, the write was sent once, and no secret is in the answer or the log.
3. **Given** temporary keys, **Then** the session token is sent and signed.
4. **Given** an id that begins with `ASIA` and no session token, **Then** startup stops and names the missing field.

### User Story 2 - Call a private API behind API Gateway (Priority: P1)

1. **Given** `service: execute-api` and arguments with spaces, `+`, `*` and letters outside ASCII, **Then** the call is accepted.
2. **Given** a redirect that is followed, **Then** the second request has a signature of its own, for its own address.
3. **Given** a redirect to another origin, **Then** nothing is sent there.
4. **Given** a clock 20 minutes behind, **Then** the error says so.

### User Story 3 - Read an object from S3 (Priority: P2)

1. **Given** `service: s3` and a key with special characters, **Then** the object is returned.

### User Story 4 - Keys that change while the server runs (Priority: P2, second step)

1. **Given** a file that was replaced, **When** a tool is called, **Then** the new keys are used, without a restart.
2. **Given** a file whose `Expiration` is past, **Then** nothing is sent, and the error says that the keys have expired.

## Requirements *(mandatory)*

First step:

- **FR-001**: Every case of AWS's published test suite for Signature Version 4 MUST be a test, with the canonical request and the signature.
  A case that no request of ours can produce is tested on the signer alone.
- **FR-002**: The signature MUST be made from the request that is given to the HTTP client, after everything else has changed it, and
  MUST be made again for each redirect and repeat.
- **FR-003**: The secret, the session token, the `Authorization` header and the signature MUST be redacted from results, errors and logs.
- **FR-004**: No argument and no fixed header may set a name that the signer owns.
- **FR-005**: Keys MUST come only from the sources that the configuration names. No request may be made to find any.
- **FR-006**: A refused signed request MUST say when the clocks differ, by the rule above.
- **FR-007**: A write MUST be sent once.
- **FR-012**: A described call MUST accept `application/x-amz-json-1.0` and `application/x-amz-json-1.1` as the type of a `json` body.
- **FR-008**: The first release MUST say which AWS services it was run against with a real account, and which not.

Second step:

- **FR-009**: The file MUST be read for every call. The rules of `jwt.key.file` for size, links and a file that others can read apply.

If the general form is built:

- **FR-010**: `sign` MUST be a closed list, without conditions or nesting.
- **FR-011**: Each API named in the documentation MUST have its own published example as a test.

## Decisions for the reviewer

1. **Build `aws-sigv4`** as designed, in two steps. The first alone is useful.
2. **The general form is possible, limited to a flat list of parts, and waits** for a named API that fits it.
3. **What does not fit the list is added by name or not at all.** The list does not grow for it.
4. **RFC 9421 is not the general form**, and waits for a named API.
5. **No default chain of key sources, and no request to a metadata address.** ECS and EKS users need the file, or keys in variables, until
   someone asks for the endpoint. This is the choice that costs users most.
6. **The clock is reported and not corrected.**

## Out of scope

- **Signature Version 4A** (requests for several regions). It signs with another algorithm and has its own vectors.
- **Presigned addresses.** A tool that returns one gives away access without a limit of ours.
- **AWS IoT Core over MQTT**, and event streams with signed chunks.
- **Checking the signature of incoming requests**, such as webhooks: see [321-event-apis](../321-event-apis/spec.md).
- **Mutual TLS**, which IoT Core also accepts.
- **AWS's descriptions as a source.** Most of its APIs have one address for all actions, and a call described by hand is shorter.
