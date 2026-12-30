# Implementation Plan: Sign in with a signed token

**Branch**: `fv/314-work` | **Date**: 2026-12-29 | **Spec**: [spec.md](spec.md)

## Summary

One signer, made from `jwt`, used in three places. The token request of #41 gets a second and a third body; its cache,
limits and renewal stay. `jose`, which signs, is a dependency already. No new one is needed.

## What was tried

A throwaway prototype, run on 2026-12-29 on Linux with Node.js 22.23. This pull request's first commit adds it under
`specs/314-signed-tokens/prototype/` and the next removes it. It signs with `jose` and `node:crypto`; it does not use
the executor.

| # | Question | What happened |
| --- | --- | --- |
| P1 | Which forms does Node.js read? | PKCS#8, PKCS#1, SEC1, and JWKs of RSA, P-256 and Ed25519. A public key, an `oct` JWK, a shared secret and a key with a passphrase are refused. **A PEM with `\n` as two characters is refused too**, so it has to be turned back first. |
| P2 | What does `jose` refuse to sign? | RSA of 1024 bits, secp256k1, a P-384 key as `ES256`, an RSA key as `HS256`, and `none`. |
| P3 | Does a key fit in a keychain entry? | No PEM does: it has line breaks. As one line: RSA 2048 has 1,624 characters and fits; RSA 3072 has 2,392 and does not; P-256 has 184. |
| P4 | Do errors quote the key? | **Yes.** `JSON.parse` quotes up to ten characters on each side of the fault, and `createPrivateKey` a JWK's `kty`. A broken PEM is not quoted. |
| P5 | How long does signing take? | 0.2 ms with RSA 2048, 1.3 ms with RSA 4096, 0.05 ms with P-256. |
| P6 | Is the signature right? | `openssl dgst -verify` accepts it. |
| P7 | Does an independent server accept `private_key_jwt`? | **Yes**, `oidc-provider`: with either audience, with either `typ`, and with and without `client_id` and `kid`. Refused with `401 invalid_client`: a wrong key, a wrong audience, an expired assertion, **the same assertion twice**, and one whose `iat` and `nbf` are 20 seconds ahead. Set 30 seconds back, that one is accepted. |
| P8 | The grant, at a local endpoint | Accepted; a wrong key, a wrong audience and an expired assertion are `400 invalid_grant`. |
| P9 | Do real endpoints read the request? | As far as goes without an account, with a new key and an account that does not exist. **Google**: `invalid_grant`, "account not found". **GitHub**: `404`, "Integration not found"; an `exp` nearly an hour ahead is refused as too far ahead; a text that is no JWT is `401`. |

P9 shows that both read the token. **It does not show that a signature is accepted.** Google gave the same answer for a
token that lives two hours, so nothing about its lifetime limit was tried.

### Read, not run

On 2026-12-29. The providers' own documentation, unless it says otherwise.

| Provider | Way | `iss`, `sub` | `aud` | Longest life | Algorithm | Other |
| --- | --- | --- | --- | --- | --- | --- |
| Google | Grant | The service account; `sub` only to act as a person | The token endpoint | 1 hour | `RS256` | `scope` is a claim; `kid` optional |
| Google, some APIs | Direct | Both the service account | `https://SERVICE.googleapis.com/` | 1 hour in the example | `RS256` | `kid` |
| Okta | `private_key_jwt` | Both the client id | "The full URL of the resource" | 1 hour | `RS`, `ES` | A `jti` is accepted once |
| Microsoft Entra | `private_key_jwt` | Both the client id | The token endpoint | 5 to 10 minutes advised | `PS256` | `x5t#S256`, `jti`, `nbf` |
| GitHub App | Direct | App or client id; no `sub` | Not listed | 10 minutes | `RS256` | Advises `iat` 60 seconds back |
| App Store Connect | Direct | Issuer id; individual keys have `sub: user` and no `iss` | `appstoreconnect-v1` | 20 minutes for most calls | `ES256` | `kid`, `typ: JWT`; `scope` is a list |
| Snowflake | Direct | Account, user and the key's fingerprint | Not listed for key pairs | 1 hour | `RS256` in the example | Optional header, which `api.headers` can send |
| Salesforce | Grant | The consumer key; `sub` a pre-authorized user | Its login address, in an example | **Not read** | **Not read** | |

RFC 10070 was read at the RFC Editor. It updates RFC 7521, 7522, 7523 and 9126.

### Not verified

- **No real provider accepted a token.** Step 4 does that with one, or says why not.
- **Salesforce's page on this flow could not be read.** The row above is from its Tableau Next guide. The limit on `exp`,
  the algorithm, and whether the answer has `expires_in` are open. If it has none, a token is asked for each minute of use.
- Whether Okta accepts the issuer as the audience, and whether Entra accepts it or refuses `client-authentication+jwt`.
- Permission bits of mounted secrets on Docker and Kubernetes, and Windows. The statement in the specification is
  from their known defaults, not from a run.

## What changes in the code

| Part | Change |
| --- | --- |
| `src/config/schema.ts`, `loader.ts` | `jwt` and `jwt.key`, two types, `jwt` or `clientSecretEnv`; `file` resolved against the configuration file; the variables listed |
| `src/executor/private-key.ts`, new | Reads a key from its text: the forms, the refusals, the algorithm. Fixed messages. No I/O. |
| `src/executor/signed-token.ts`, new | Reads the key from its place, makes the claims, signs. And the provider for `signed-jwt`. |
| `src/executor/client-credentials.ts` | How the client says who it is, and the grant, become one part that is given to it: Basic, `client_assertion`, or `assertion`. The rest stays. |
| `src/executor/types.ts`, `exchange.ts` | A reason for a key that cannot be used; the code of a token endpoint's error |
| `src/cli` | `validate`'s line about the key, `key-file-exposed`, `secret set --key` |

**A trap in the cache of #41**: it compares the client's secret on every call, to notice a changed variable. A key
file is not read on every call, so there the comparison is made when a token is asked for.

**Pull request #354** (WS-Security) changes the same places in `schema.ts`, `loader.ts`, `defaults.ts`, `exchange.ts` and
`types.ts`. Step 2 starts from `main` after it is merged, or merges it in.

## Steps

One pull request each, in this order, all for #314:

| # | What | Where |
| --- | --- | --- |
| 1 | This specification | `specs/`, `docs/roadmap.md` |
| 2 | The key, the signer, and `signed-jwt`: `serve`, `validate`, the warning, `docs/configuration.md` | `src/config`, `src/executor`, `src/cli`, `schema/` |
| 3 | `private_key_jwt` and `oauth2-jwt-bearer`, and the error code | The same |
| 4 | `secret set --key`, the guide with Google, Okta and App Store Connect, and a run against a real provider | `docs/how-to`, `src/cli` |

Step 2 is useful alone. In step 3 the four cases of the acceptance (accepted, wrong key, wrong audience, expired) are
tested for both ways, through `serve`.

**Every rule about safety gets a test that fails without it**: the fixed messages, the list of algorithms, the unused
`token_uri`, the new `jti`, and the refusal of a redirect.

## Constitution Check

Checked against version 1.1.0.

| Principle | |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** The allowlist and the write rule do not change. |
| II. Fixed, validated upstream destinations | **Holds.** `tokenUrl` follows the rules of #41. No address is read from a key file. |
| III. Secrets | **Holds.** The configuration names a place. The key is read when a token is signed, and nothing is stored. |
| IV. Small internal interfaces | **Holds.** One more `CredentialProvider`, and one part inside an existing one. |
| V. Portable core | **Holds.** Signing works without the network, a store or a platform's own code. |
| VI. Safety boundaries are tested | **Planned**, as above. |

"Resolved through a credential provider (environment or operator-managed secret by default)" covers a mounted
file. No amendment is needed.

## Risks

- **A key lives longer than a secret and is worth more.** A Google service account's key signs for every scope the
  account has. The guide says to give the account only what the listed operations need.
- **A wrong clock** gives an error that says nothing of clocks. The message names it.
- **Providers follow RFC 10070 at different times.** A configuration that works today may need another `audience`
  later. The message for `invalid_client` names the audience first.
