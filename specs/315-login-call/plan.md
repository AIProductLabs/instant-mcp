# Implementation Plan: Sign in through an API's own login call

**Branch**: `fv/315-work` | **Date**: 2026-12-30 | **Spec**: [spec.md](spec.md)

## Summary

One more `CredentialProvider`, which makes a login where #41 asks a token endpoint. The part of #41 that holds a token,
renews it and lets calls share one request is taken out and used by both. No new dependency.

## What was tried

Run on 2026-12-30 on Linux with Node.js 22.23, against three servers in containers on loopback, with new
accounts. The prototype is in commit 0369a74 and removed in the next. It is a small provider in front of the unchanged
`ApiExecutor` and `NodeHttpClient`. Metabase, and the rows marked "curl", were tried with `curl` only.

| # | Question | What happened |
| --- | --- | --- |
| P1 | What does `NodeHttpClient` make of two `Set-Cookie` headers? | **One text, joined with ", "**, and `Expires` has a comma of its own. Cookies have to be read before that. |
| P2 | Pi-hole 6.9: ten calls at once | One login and ten answers; the same after the session was ended. A write after its end was sent once and got the `401`, and the next read had the new token. |
| P3 | qBittorrent 5.3: ten calls at once | One login, answered `204` with no body. **After the session ended the call stayed at `403`**, since the executor asks for a new credential after a `401` only. With `403` read as `401`, one login and the answer. |
| P4 | A wrong password with the five-second pause of #41 | **qBittorrent banned the address after 25 seconds**, and then answered `403` to the right password too. A session from before the ban still worked (curl). |
| P5 | Sessions at Pi-hole (curl) | **A login too many is a `429`**, "API seats exceeded": after 16 sessions. A logout frees one. |
| P6 | Two values at Pi-hole (curl) | The session as a cookie alone is a `401`. In a header it is enough. |
| P7 | Wrong passwords (curl) | Pi-hole: `401`, then `429` when they come fast. Metabase 0.66: `401`, and from the eleventh **also `401`** for "Too many attempts", with a wait that grows, for the right password too. |
| P8 | Stated lifetimes (curl) | Pi-hole: `validity` in JSON and `Max-Age`, 1800 both. qBittorrent: `Expires` in an hour. Metabase: `Max-Age` on another cookie than the session's, so only a cookie in `tokens` is asked. |

### The run of phase 3

On 2026-12-30, the built `validate` and `serve` commands over stdio with the client of the MCP SDK, through a proxy on
loopback that counted requests. Pi-hole FTL 6.9.1, qBittorrent 5.3.2, Metabase 0.66.4.1, and `vcsim`, which is VMware's
simulator and not vCenter. The same at all four:

| What was done | What happened |
| --- | --- |
| `validate --check-credentials` | One login, one logout with a `2xx` |
| Ten calls at once, then the client closed | One login, ten answers, one logout. The token was good before it and refused after it. |
| `SIGTERM` alone | One logout |
| The session ended from outside, then a read | A refusal (`403` at qBittorrent, else `401`), one login, and the answer. The logout for the old token came after `http.timeoutMs`. |
| A wrong password, 20 calls | One login, and no call |

qBittorrent answered `401` to the right password when its port was mapped to another one: it compares the port in `Host`
with its own.

### Read, not run

Through a web search on 2026-12-30, which gave extracts and not the whole pages. **To be read in full, or tried, before
the guide names them.**

| API | Login | Token | Life |
| --- | --- | --- | --- |
| Proxmox VE | `POST /access/ticket` | Cookie `PVEAuthCookie`; writes also need the header `CSRFPreventionToken` | 2 hours |
| vCenter | `POST /api/session`, HTTP Basic | A JSON text, sent in `vmware-api-session-id` | Idle: 30 or 120 minutes, the sources differ |
| Splunk | `/services/auth/login` | `Authorization: Splunk <key>` | An hour, set by the server |
| Synology DSM | `SYNO.API.Auth` | A session id | An error is `{"error":{"code":119},"success":false}`; its HTTP status was not in the extract, and `200` is from memory |

### Not verified

- Proxmox, vCenter itself, Splunk and Synology were not run. The example for Proxmox in the specification is from the table above.
- A lifetime counted from the last use was not measured at any server.
- No JSON login was run that answers a wrong password with `200`, and no PHP or Java application that sets a cookie on a
  failed login. Both are known habits, and the tests make a server that has them.

## What changes in the code

| Part | Change |
| --- | --- |
| `src/config/schema.ts`, `loader.ts` | The type, its rules, the variables and entries it names, the operation with the login's address |
| `src/executor/held-token.ts`, new | Out of `client-credentials.ts`: one request at a time, renewal, what is redacted. The pause after a failure is given to it, so #41 keeps its five seconds. |
| `src/executor/login.ts`, new | Writes the login, reads the tokens, says what a failure means, sends the logout |
| `src/executor/types.ts` | `HttpResponse.setCookies`; on a provider, all optional: the statuses that are a refusal, `accepted`, `close`; the reasons for the new messages |
| `src/executor/node-http-client.ts` | Keeps each `Set-Cookie` header apart |
| `src/executor/exchange.ts` | Asks the provider which statuses are a refusal, and tells it of an accepted token. Without an answer: `401`, as today. |
| `src/runtime`, `src/cli` | `close` of the provider when the server stops; `validate`, the refusals in "The commands" |

- **The body of the login is written by the code that writes a described call's body**, so there is one encoder for fields.
- **`accepted`** is called for every answer that is not a refusal, a `404` or a `500` too: only a refusal speaks against a token.
- **#356 and #357 change the same files**, and both are open. Step 2 starts from `main` after they are merged, or
  merges it in.

## Steps

One pull request each, in this order, all for #315:

| # | What | Where |
| --- | --- | --- |
| 1 | This specification | `specs/`, `docs/roadmap.md` |
| 2 | The login, tokens, renewal and refusals, in `serve` and `validate`; `docs/configuration.md` | `src/config`, `src/executor`, `src/cli`, `schema/` |
| 3 | Logout, the guide, and a run against real servers | `src/executor`, `src/runtime`, `docs/how-to` |

Step 2 is useful alone, and has the tests of the acceptance: a token and a cookie, each with a first login, an expiry, a
refused login and parallel calls, through `serve`. **Every rule about safety gets a test that fails without it.**

## Constitution Check

Checked against version 1.1.0.

| Principle | |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** The operator writes the login and logout, and neither is a tool. They may be a `POST` without `allowWrite`, which is about tools; so is the token request of #41. |
| II. Fixed, validated upstream destinations | **Holds.** Both addresses are in the configuration, and no redirect is followed. |
| III. Secrets | **Holds.** The configuration names places. Tokens are in memory only. |
| IV. Small internal interfaces | **Holds.** Three optional members on an existing interface, with today's behavior where they are absent. |
| V. Portable core | **Holds.** Nothing is specific to a platform. |
| VI. Safety boundaries are tested | **Planned**, as above. |

"Retries MUST NOT silently repeat non-idempotent writes" holds: a write is never sent twice.

## Risks

- **An account may still be locked by several processes.** Each replica, and each start of a desktop client, may make one
  refused login. The guide says to correct the password before starting the server again.
- **A person's own account is often what is at hand.** The guide says to make one for this use, with the least rights.
- **Taking code out of #41 can change it.** Its tests stay as they are and must pass.
