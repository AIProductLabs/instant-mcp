# Implementation Plan: The upstream OAuth client and the `person` credential

**Spec**: [spec.md](spec.md)

## Summary

Two modules in `src/auth-server`, both loaded only by what uses the mode, and a test provider.
`upstream.ts` is Instant MCP as an OAuth client of the API's provider, on the existing
`HttpClient` and `jose`, as the plan of #136 decided ("The upstream side is written here").
`credential.ts` is the `CredentialProvider` for `credentials.type: person`, on `PersonStore`. No
dependency is added.

## What changes

| Place | Change |
| --- | --- |
| `src/auth-server/upstream.ts` | New. `UpstreamClient`: `begin`, `complete`, `refresh`, `revoke`, `secrets`; discovery and keys, each cached and asked for again no more often than every 30 seconds; `UpstreamProblem`, a closed set, and `describeUpstreamProblem`. |
| `src/auth-server/credential.ts` | New. `PersonCredentialProvider`: `resolve`, `invalidate`, `secrets`. |
| `src/auth-server/store.ts` | `UpstreamGrant.obtainedAt` (optional). `endGrant(previous)`: deletes a person's tokens and sign-ins if `previous` is still what is kept. |
| `src/executor/credential.ts` | `MAX_RENEW_MARGIN_MS` exported, for a record without `obtainedAt`. |
| `src/executor/defaults.ts` | The comment on the `person` case says where its provider is. No behavior change. |
| `src/cli/auth.ts` | `auth remove` revokes at `provider.revocationEndpoint`. |
| `test/helpers/upstream-provider.ts` | New. The offline test provider of spec 136, "Testing". |
| `test/auth-server/upstream.test.ts`, `credential.test.ts` | New. |
| `test/auth-server/person-store.test.ts`, `test/auth-cli.test.ts` | Cases for `endGrant`, `obtainedAt` and revocation; two changed assertions (the line about revocation). |
| `docs/` | `configuration.md`, `architecture.md`, `how-to/fix-common-errors.md`, `roadmap.md`. |

## Design decisions

- **A sign-in is two calls, and the caller keeps what is between them.** `begin` returns the
  address, the `state`, the PKCE verifier and the nonce; `complete` takes them back with the
  callback's query. D-08 says where the state is stored and when (only after consent, tied to a
  cookie, used once). That is the server's part, and a client that kept it would be a second
  place for it.
- **Problems are a closed set, not messages.** As `CredentialUnavailable` is: a step, a kind, and
  at most a variable's name, a status code or a checked error code. A page or a log line is made
  from it by `describeUpstreamProblem`, so nothing a provider wrote can reach either.
- **The store is read at every `resolve`.** The plan of #183 keeps nothing derived beside the
  store, and a read is one `stat` and a copy in memory. What is in memory here is what a restart
  may lose: the renewal that is running, the last failure (to limit the rate), and the tokens
  last sent (for redaction).
- **`invalidate` compares with the store, not with memory.** The refused credential is compared
  with what the store holds now, so a renewal by another call, and a new sign-in, both count as
  "already replaced".
- **Ending a grant is conditional, as renewing is.** `endGrant(previous)` is `renewGrant`'s
  counterpart: under the lock, only if the kept tokens are the refused ones. `removePerson`
  would delete the tokens of a person who signed in again while the refusal was on its way.
- **Revoke on "removed", never on "superseded".** Spec 136 requires the first. For the second,
  some providers (Google) end the whole grant when one of its tokens is revoked, which would end
  the new sign-in.
- **`auth remove` revokes first, then deletes**, and revokes again if a renewal stored other
  tokens between the two. A command that stopped half way has then revoked without deleting,
  which the next renewal turns into an ended grant; the other order would leave working tokens
  at the provider that nothing here knows any more.
- **The refresh token is what is revoked**, when there is one. RFC 7009 says an authorization
  server should end the access tokens of a revoked refresh token; one request, and a second for
  the access token would be answered with an error by a provider that has already ended it.
- **The test provider signs people in without a page.** That is the condition the
  confused-deputy attack needs (a person already signed in who already consented), so #185's
  tests of D-01 and D-08 can use it as it is.

## Constitution Check

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | Not affected. |
| II. Fixed, validated upstream destinations | Holds, with the new destinations the plan of #136 named: the provider's endpoints, fixed by the configuration or by the configured issuer's discovery document, through the address guard, `https` only unless allowed, no redirect followed. |
| III. Secrets out of config, logs, output | Holds. The client secret is read from the environment and sent to two endpoints. Tokens are kept in the encrypted store only. Problems carry no text of the provider's. A person's token is redacted per call. |
| IV. Small internal interfaces | Holds. No new interface: one more `CredentialProvider`. `PersonStore` gains one method. Nothing is exported from the library. |
| V. Portable core | The deviation stated in the plan of #136 (the mode keeps state). Node.js built-ins and `jose`. |
| VI. Safety boundaries are tested | Each check of a sign-in's answer, one renewal at a time, no renewal of a renewed token, and nothing put back after a removal, each with a test seen to fail without it: [checklist.md](checklist.md). |

## Checks

`npm run lint`, `npm run typecheck`, `npm test`, `npm run test:coverage`.
