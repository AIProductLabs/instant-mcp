# Implementation Plan: Operations that finish later

**Branch**: `fv/313-work` | **Date**: 2026-12-30 | **Spec**: [spec.md](spec.md)

## Summary

A loop around the status operation, inside one tool call, and a note after the start's answer. No new dependency, no
store, and no new address: every check is an ordinary call of a listed read.

## What was tried

Run on 2026-12-30 on Linux with Node.js 22.23. The prototype is in commit eac2d88 and removed in the next. It is a loop in
front of the unchanged runtime, with short times: a client limit of 0.5 to 1 second in place of 60.

| # | Question | What happened |
| --- | --- | --- |
| P1 | The start waits, and the client gives up first | "Request timed out", without the id. The agent's second try **started a second job**. |
| P2 | The start answers at once, the status call waits | One start. Work of 2.5 seconds took four status calls of at most 1 second each. |
| P3 | The client gives up during the status wait | No further check was sent, and the next call got the result. One start. |
| P4 | `Retry-After: 2`, with a check each 0.2 seconds | With 5 seconds to wait: two checks, the second after 2.0 seconds. With 1 second: the call returned at once. |
| P5 | A wait longer than the HTTP transport's request limit | **`504`, and the answer was lost.** The limit is `http.timeoutMs` plus 5 seconds today. |
| P6 | Progress notifications, with a client that extends its limit for them | With plain JSON answers, as this server gives: none arrived and the client gave up. With a stream: all five, and the answer. |
| P7 | An id of 12345678901234567890 | Read as JSON it became 12345678901234567000. `Number.isSafeInteger` finds it. |
| P8 | Arguments out of 12 addresses | Read from the three that fit. None from another origin, another scheme, user info before another host, `..`, `%2e%2e` or another path. `a%2Fb` gave `a/b`, which is encoded again when it is sent. |
| P9 | UniProt's id mapping, a public API | The start answered **`200`**. Five checks found it not finished (`RUNNING`), and the sixth got a `303` to the results, which has no status field, after 8.5 seconds. |

P9 is why a followed redirect is the end, and why the start's status is not asked.

**Found on the way, and not part of this:** UniProt answers `500` to the `Accept` header this server sends,
`application/json, */*;q=0.5`, and `200` to `application/json` or `*/*`. The header cannot be set in the configuration. P9 was
run with `application/json`, and its start was sent without the runtime.

### Read, not run

- **The tasks extension**: [SEP-2663](https://modelcontextprotocol.io/seps/2663-tasks-extension) and the client table, on 2026-12-30.
- **Version 2 of the SDK**: the type declarations of `@modelcontextprotocol/server` 2.6.0. No task was made with it.
- **60 seconds**: the constant in `@modelcontextprotocol/sdk` 1.32.3, and Claude Code's documentation of `MCP_TOOL_TIMEOUT`.
- **Google's `done`**, left out until the end: from memory. To be checked before the guide names it.

### Not verified

- **No chat application was run**, neither its limit nor what its agent does with the note. Other sources give one minute for
  ChatGPT and four for the Claude app; neither was confirmed.
- No API that sends `Retry-After` with a status was run, only the local one. No AWS Lambda function was run.
- The counts in "How often it occurs" are from one description for each provider, the first by name. Some are old, and an API like
  UniProt is not counted.

### Tried in a client, with step 2

Run on 2026-12-30: Claude Code 2.1.358 with Claude Sonnet 5.6, and a local API whose export takes 75 to 80 seconds. The
person asked for the export and its number of rows.

| Transport, `maxSeconds` | What happened |
| --- | --- |
| stdio, 45 | The first status call came back after 44 seconds, "Not finished". The agent called again, and had the result after 32 more. One start. |
| HTTP, 45 | The same. |
| HTTP, 100 | The client gave up after 60.0 seconds, and no further check was sent. The agent said that a timeout is not a failure and called the status again. One start. |

No chat application was run.

### Tried in a client, with step 3

Run on 2026-12-30: Claude Code 2.1.358 with Claude Sonnet 5.6 over stdio, and a local API whose export takes 16 seconds, with
`maxSeconds: 10`. The person asked for the export and its number of rows. Once for each row:

| Tool mode, source | What happened |
| --- | --- |
| direct, `json: id` | The agent called `getExport` with the arguments of the note, and again after "Not finished". One start. |
| search, `address` in `Location` | The same through `call_operation`, without a search or a description first. One start. |

## What changes in the code

| Part | Change |
| --- | --- |
| `src/config/schema.ts`, `loader.ts` | `wait` and `continuesIn`; the rules that need both operations, checked with the catalog |
| `src/executor/wait.ts`, new | The loop: what a state means, the pause, the end. It is given a function that makes one check, and a clock. |
| `src/executor/executor.ts` | One check gives the answer before it is shaped, and whether a redirect was followed. The last one is shaped and returned. |
| `src/executor/next-call.ts`, new | Reads the arguments out of the start's answer, and checks them |
| `src/runtime` | The note, which needs the names of the tools and the mode |
| `src/catalog` | The sentence in the description |
| `src/transport/http.ts`, `src/cli/run.ts`, `src/lib/server.ts`, `src/lambda` | The request limit, and the time a platform leaves, given to the call |
| `deploy/lambda` | `Timeout` is 40 seconds, below the default wait plus its margin |

- **`exchange.ts` does not change.** Each check goes through it, with its own credential, call slot and time limit.
- **One log entry for the tool call**, with `checks`, so that `stats` counts calls of the agent and not of the loop.

## Steps

| # | What | Useful alone |
| --- | --- | --- |
| 1 | This specification | |
| 2 | `wait`, with the time limits and a guide | Yes: the agent finds the id itself, as today |
| 3 | `continuesIn` | With step 2 |

MCP tasks are not a step here. They wait for the move to protocol revision `2026-07-28`.

## Constitution Check

Checked against version 1.1.0.

| Principle | |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** The status operation is listed, and a read. The server calls nothing the agent could not call. |
| II. Fixed, validated upstream destinations | **Holds.** An address in an answer is compared and never requested. |
| III. Secrets | **Holds.** The note is redacted as the answer is. |
| IV. Small internal interfaces | **Holds.** A function and a clock. |
| V. Portable core | **Holds.** Stateless, on every transport. |
| VI. Safety boundaries are tested | **Planned**: each refusal in user stories 2, 3 and 4. |

"Outbound calls MUST use bounded timeouts" holds for each check and for the wait. "Retries MUST NOT silently repeat
non-idempotent writes" holds: only a read is repeated.

## Risks

- **An agent may start again in spite of the note.** The server cannot tell that from a wish for a second export.
- **A status call that counts against the API's own limit** is made more often than an agent would. `everySeconds` and
  `http.maxCallsPerMinute` bound it.
- **Many callers that wait at once** hold a connection each. Nothing limits that today, for any slow call.
