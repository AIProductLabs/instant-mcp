# Implementation Plan: `invalidate` is told which credential was refused

**Spec**: [spec.md](spec.md)

## What changes

| Place | Change |
| --- | --- |
| `src/executor/types.ts` | `RefusedCredentialRequest`: a `CredentialRequest` with an optional `refused: AppliedCredential`. `invalidate` takes it. The comment on `resolve` says that an expiring credential is replaced there. |
| `src/executor/executor.ts` | An exchange keeps the credential it was sent with; a `401` passes it to `invalidate`. |
| `src/mcp-upstream/post.ts` | The same, through the request's context (`PostContext.applied`). |
| `src/executor/credential.ts` | New. `sameCredential` (header names without regard to case, values exactly), `tokenTimes` (when a token is replaced and when it is no longer sent), `statedLifetimeMs` (`expires_in`, or undefined). |
| `src/executor/client-credentials.ts` | `invalidate` compares the refused token with the one held. The timing and the `expires_in` parsing move to `credential.ts`, unchanged. |
| `src/executor/defaults.ts` | The keychain provider answers true, with no read, when the value it holds is not the refused one. |
| `docs/` | `architecture.md`, `how-to/use-oauth-client-credentials.md`, `configuration.md` (keychain). |

## Decisions

- **The refused credential is the object `resolve` returned**, not a token or a header value. A
  provider compares what it gave with what it holds, and the executor does not need to know which
  header is the credential.
- **One optional field, not a second method.** A provider that does not read it is unchanged,
  which is the case for every test double written before this change.
- **Both callers pass it.** The MCP upstream client is the second place a `401` reaches a
  provider. Leaving it out would give a provider two contracts.
- **The clock stays, for one purpose.** With the refused token known, the five seconds no longer
  decide whether a token is "the new one". They still limit how often an API that refuses every
  token can cause a token request. A token that is refused within five seconds of being obtained
  now answers false and not true: the repeat it used to cause carried the same token and could
  only be refused again. Without `refused`, the old answer is kept.
- **The keychain provider keeps its rule too.** When the value held is the refused one, it reads
  again at most every five seconds and says true only for a new value, as before.
- **`statedLifetimeMs` returns undefined, and the default is the provider's.** Client credentials
  use a token for a minute when no life is stated. A person's upstream token with no stated life
  (GitHub without expiring tokens) is used until a `401`. One parser, two meanings of "absent".
- **Not exported from the library.** `CredentialProvider` is an internal interface (constitution,
  principle IV); the library's entry point does not name it.

## Constitution Check

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | Unchanged. |
| II. Fixed, validated upstream destinations | Unchanged. No new request is made. |
| III. Secrets out of config, logs, output | Holds. The refused credential goes back to the provider that gave it and nowhere else; it was already in the redaction list of its request. |
| IV. Small internal interfaces | Holds. One optional field on an existing interface; no new interface. |
| V. Portable core | Unchanged. |
| VI. Safety boundaries are tested | "A write is never sent twice" is asserted again with the new argument; the repeat after a `401` is tested for the executor and the MCP upstream client. The new tests fail when the executor stops passing the credential. |

## Checks

- `npm run lint`, `npm run typecheck`, `npm test`.
