# Implementation Plan: Use one account's OAuth refresh token

**Branch**: `fv/316-s1` | **Date**: 2026-12-29 | **Spec**: [spec.md](spec.md)

## Summary

`oauth2-refresh-token` is the renewal of #184 with one fixed subject and another record in the store. Two gaps in
that renewal have to be closed first: two processes that renew at once, and a write that fails after the provider
replaced the token.

## What was tried

A throwaway prototype, run on 2026-12-29 on Linux, with the unchanged `UpstreamClient`,
`PersonCredentialProvider` and `FileSecretStore`, against the offline provider of #184. This pull request's first
commit adds it under `specs/316-account-refresh-token/prototype/` and the next removes it.

| # | Question | What happened |
| --- | --- | --- |
| P1 | Do the parts of #184 serve one account? | **Yes.** With a fixed subject: sign-in through a real loopback listener, a renewal, a restart that sent no request, and a second renewal with the replaced token. |
| P2 | What if two processes renew at once? | **The sign-in was lost in 10 of 10 rounds**, when the provider's answer took 100 ms to arrive. The second process is refused, deletes the sign-in, and the first then finds nothing to update. With an immediate answer it was lost in none of 10, so a test needs the delay. |
| P3 | Does a lease in the store prevent it? | **Yes.** 10 of 10 rounds, one refresh request in each, and both callers had a working token. |
| P4 | What if the store cannot be written after the provider replaced the token? | **The sign-in was lost.** The new tokens were dropped, the old one was refused at the next try, and the record was deleted. |
| P5 | Can two stdio servers open one store as it is opened today? | No. The second gets `in-use` and does not start. |
| P6 | What does `UpstreamClient` lack? | It refuses a client without a secret, and a configuration with only a token endpoint. |

"Two processes" were two stores, clients and providers in one test process, on one file. The build tests it with
child processes, as `test/store/shared.test.ts` does.

**P4 is a fault in per-person sign-in as well**, which uses the same code. The fix in step 2 covers both. P2 is
excluded there by the rule of one server on a store, and the lease protects a server where that rule is broken.

### Read, not run

From the providers' documentation, on 2026-12-29:

| Provider | Refresh token on renewal | Loopback redirect | The secret |
| --- | --- | --- | --- |
| Google | Not stated on the pages read. Ends after six months unused, or 7 days for an app in testing. | Yes, for desktop apps | In the body, optional |
| GitHub | Replaced; the old one ends | Yes, any port | Required |
| Microsoft Entra | Replaced; the old one is not revoked | `http` with `localhost`, any port. `127.0.0.1` needs a change to the app's manifest. | None for public clients |
| Atlassian | Replaced; the old one is disabled. Ends after 90 days unused. | Not stated | In the body |
| Slack | Replaced; the old one ends after a short time | **No, `https` only** | Required |
| X | Not stated | Not stated | **HTTP Basic**; none for public clients |

This is why `redirectUri`, `clientAuthentication` and an optional secret are in the first version, and why a given
token is needed beside the login command.

### Not verified

- No real provider was used. Step 5 does that with at least one that replaces tokens, and says which.
- Xero's pages could not be read.
- Atlassian documents a JSON body for its token endpoint. Whether it accepts a form, which is what
  `UpstreamClient` sends, is not known.
- Opening a browser was not tried on any system.
- Taking over a lease, writing again every second, the ended marks, and most of the table "What an answer does to the
  store" were added in review and are not in the prototype. P3 used a lease whose holder always finished.

## What is used again

| Part of #184, #183 or #135 | Used for | Change |
| --- | --- | --- |
| `UpstreamClient.begin`, `complete` | `auth login` | `identity` optional. The redirect URI is given, not derived from `publicUrl`. |
| `UpstreamClient.refresh`, `revoke` | Renewal, `auth logout` | The secret optional; `clientAuthentication`; a token endpoint alone is enough for `refresh` |
| `PersonCredentialProvider` | All of the renewal | Takes the lease through its store; keeps tokens that could not be written |
| `grant`, `renewGrant`, `endGrant` | The interface to the store | A second implementation, for the account's record |
| `FileSecretStore`, shared | The sign-in, the lease and the ended marks | A record can be marked as not deleted when unused, for the ended marks. The lease needs nothing new. |
| The provider schema of `server.auth.provider` | `credentials.provider` | One definition with the shared fields |

New code: the account's record, the loopback listener, starting a browser, and three commands.

## Steps

One pull request each, in this order, all for #316:

| # | What | Where |
| --- | --- | --- |
| 1 | This specification | `specs/`, `docs/roadmap.md` |
| 2 | The shared parts: the lease and taking it over, tokens kept and written again when a write fails, a client without a secret, the account's record. Per-person sign-in gains the first two. | `src/auth-server`, `src/store` |
| 3 | The type with a given token: `serve`, `validate`, the warnings, the message for a sign-in that ended, `docs/configuration.md` | `src/config`, `schema/`, `src/cli`, `src/lib`, `src/executor` |
| 4 | `auth login`, `status` and `logout` | `src/cli` |
| 5 | The guide with "When to choose which", `init` (a comment for an `authorizationCode` flow), `install`, and a run against a real provider | `docs/how-to`, `src/init`, `src/cli` |

Step 3 is useful alone: a person who has a refresh token can use it.

**Every new rule gets a test that fails without it**, as in #184: remove the lease, the second read after it, the wait when it is taken over, each row of "What an answer does to the store", the
order of storing and using, the binding to the provider, and the check of `state`, one at a time.

## Constitution Check

Checked against version 1.1.0.

| Principle | |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** The allowlist and the write rule do not change. |
| II. Fixed, validated upstream destinations | **Holds.** Endpoints come from the configuration or its issuer's discovery document, through the tested client. A stored token is bound to its provider. |
| III. Secrets | **Holds.** What is obtained is encrypted with a key that is not in the store. The caller's token is not sent upstream. |
| IV. Small internal interfaces | **Holds.** One more `CredentialProvider`, made from an existing one. |
| V. Portable core, stateless where practical | **Deviates as #136 does**: the store is a local file, so all servers on it run on one machine. Without a store the credential cannot survive a restart. |
| VI. Safety boundaries are tested | **Planned**, as above. |

No amendment and no new dependency are needed.

## Risks

- **A shared personal account.** Everyone who reaches the server gets that person's access. It is warned about
  by `validate`, by `serve` and in the documentation, and not prevented.
- **A lost answer costs a sign-in** at a strict provider. It is rare, and the message says how to repair it.
- **A refresh token pasted into two deployments** ends both at a strict provider. The guide says so first.
- **A network file system** may not honor the store's lock. That is so today; the lease does not change it.
