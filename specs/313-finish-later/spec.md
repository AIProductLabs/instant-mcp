# Feature Specification: Operations that finish later

**Feature Branch**: `fv/313-work` (issue AIProductLabs/instant-mcp#313)

**Created**: 2026-12-30

**Status**: Accepted, with the recommendations in "Decisions for the reviewer". `wait` (#366) and
`continuesIn` (#367) are built.

**Input**: "Many APIs answer `202 Accepted` and finish the work later: exports, reports, video, provisioning. The agent
must find the status operation, call it again and guess how long to wait."

Earlier work this builds on: [306-response-headers](../306-response-headers/spec.md) (`Location`, `Retry-After`),
[051-response-shaping](../051-response-shaping/spec.md) (the path syntax) and
[219-call-limit](../219-call-limit/spec.md).

## Words used here

- **The start**: the call that begins the work, such as `POST /exports`.
- **The status operation**: the call that says how the work stands, such as `GET /exports/{id}`.
- **A check**: one request of the status operation.

## Recommendation

**Build it, small: the start answers at once and names the next call, and the wait is in the status operation.** Nothing is
kept between calls. MCP's own tasks come later, from the same configuration, when this server speaks the protocol
revision they need.

```yaml
operations:
  createExport:
    allowWrite: true
    continuesIn:
      operation: getExport
      arguments:
        exportId: { json: id }
  getExport:
    wait:
      state: status
      finished: [succeeded]
      failed: [failed, cancelled]
```

What the agent sees:

```text
createExport  ->  HTTP 202 Accepted
                  {"id":"42","status":"queued"}
                  [The work may go on after this answer. Do not call createExport again for it.
                   Call getExport with {"exportId":"42"}: it waits up to 45 seconds for the end.]

getExport     ->  HTTP 200 OK
                  {"id":"42","status":"running"}
                  [Not finished after 45 seconds and 9 checks: status is "running".
                   Call getExport again with the same arguments.]

getExport     ->  HTTP 200 OK
                  {"id":"42","status":"succeeded","url":"..."}
```

### Why the start does not wait

**A start that waits can lose the id, and then the work is started twice.** In the prototype the client gave up after its
time limit, as clients do. The agent got "Request timed out" and no id, called again, and the API had two jobs. A client
that gives up on the status operation loses nothing: that is a read, and the agent still has the id.

The price is one more turn of the agent for work that is done in seconds.

### What works today, without this

The agent can be given both operations, and `response.headers: [Location, Retry-After]`. It then has everything but the
wait. Many hosts give an agent no way to wait, so it checks again and again, a turn each, or stops and says "still
running". The wait is the part worth building. `continuesIn` is the smaller part: it saves a guess, and a second start.

## How often it occurs

One public description for each of 677 providers in the APIs.guru directory, read on 2026-12-30:

| | Providers |
| --- | --- |
| Describe a `202` for at least one operation | 67 (630 operations) |
| Of these, name `Retry-After` in a `202` | 4 |
| Of these, name an address header in a `202` (`Location` or similar) | 6 |
| Of these, have a field at the top of the `202`'s JSON whose name ends in `id` | 25 |
| Of these, describe a `202` for a `GET` | 13 |

- **A description almost never says which operation tells the state, or which values are final.** So the operator writes
  it, and nothing is guessed.
- **The status `202` is not a sign to rely on.** UniProt starts a job with a `200`. Nothing here depends on the start's
  status, beyond its being a `2xx`.

## What the operator states

### `continuesIn`, on the start

| Field | What it is |
| --- | --- |
| `operation` | The status operation, by its id in `operations` |
| `arguments` | For each argument of that tool, where its value is |
| `address` | In place of `arguments`, or beside it: where an address of the status operation is |

A value of `arguments` is one of:

| | |
| --- | --- |
| `json: <path>` | A field of the start's JSON answer. The path syntax of `response.select`, without `[]`. |
| `header: <name>` | A header of the start's answer |
| `argument: <name>` | The value the agent gave the start under this name, such as a project |

`address` is `json: <path>` or `header: <name>`, for an API that gives a link in place of an id.

**An address is never requested.** It is compared with the origin, the base path and the path template of the status
operation, and the arguments are read out of it: `/v1/exports/42` and `/exports/{exportId}` give `exportId: 42`. Query
parameters the operation has are read too, and others are ignored. An address of another origin, or that does not fit the
template, gives no arguments. The next call is then an ordinary one: the agent makes it, and the policy, the argument
check and the origin rule apply to it.

### `wait`, on the status operation

| Field | What it is |
| --- | --- |
| `state` | The path of the field that says how the work stands |
| `finished` | 1 to 20 values that mean finished: texts, numbers, `true` or `false` |
| `failed` | Up to 20 values that mean failed. Default: none. |
| `whenMissing` | `finished` (default) or `running`: what an answer without the field means |
| `runningStatus` | In place of the four above: the `2xx` statuses that mean "not yet", such as `[202]` |
| `everySeconds` | The time between checks, 1 to 60. Default 5. |
| `maxSeconds` | The longest wait of one call, 1 to 240. Default 45. |

- **`wait` is useful alone**, without `continuesIn`: for a status operation the agent finds by its description, and for
  an API that computes an answer on demand and says `202` to the same `GET` until it is there.
- **Values are compared exactly**, upper and lower case too.
- **A value in neither list means "not finished".** The agent is told the value, so that one the operator forgot, such as
  `expired`, is seen and not waited for without a word.
- **`whenMissing: running`** is for an API that leaves the field out until the end, as Google's `done` is.

Refused when the configuration is loaded, with the reason:

- an `operation` that is not in `operations`, or that is a write. **The status operation is one the operator listed.**
- an argument the status tool does not have, or a required one with no source
- the same value in `finished` and `failed`
- `wait` on a write, or together with `response.stream`
- `continuesIn` together with `wait` or `response.stream`, or one that names its own operation
- an `address` when a segment of the status operation's path has two variables, which cannot be told apart
- either section with `api.mcp`, `api.graphql` or `api.soap`

`validate` warns when a description has a schema for the answer and `state`, or a `json` path, is not in it.

## The start's answer

- **It is returned as today**, with one note after it. `select` and `omit` apply to the answer; the values are read before.
- **The start is sent once.** It is a write, and the rule that a write is never repeated is unchanged.
- **The note is added to a `2xx` in which every argument was found.** If one was not, the note says which, names the status
  tool, and says not to start again to find out. An optional argument taken from one the agent did not give is left out.
- **When no answer came in time**, the error adds that the work may have started.
- **An id is untrusted text.** It is put in the note only if it is a text or a number of at most 200 characters on one line,
  without hidden characters, and valid for the argument's schema. It is written as JSON, and redacted as the answer is.
- **A number above 2^53 is not put in the note**, because reading it as JSON changes it: 12345678901234567890 became
  12345678901234567000. The note then says to take it from the answer.
- **With `tools.mode: search`** the note names `call_operation` when the status operation is reached through it.

## The wait

1. The first check is made at once.
2. The call ends when the state is final, or when an answer was reached through a redirect.
3. Otherwise it pauses, and checks again.
4. If the next check would not begin within `maxSeconds`, the last answer is returned at once, with the note.

- **A redirect that was followed is the end.** UniProt answers a finished job with a `303` to its results, on the same
  origin. The rule for redirects off the origin is unchanged.
- **A failed state is an error result** (`isError`), though the HTTP status is `200`. The whole answer is in it.
- **An error ends the wait** and is returned as today, except a `429` or a `503` with `Retry-After` that fits in the time.
- **The state is read from the answer before `select` and `omit`**, and after `xmlToJson`.
- **When the client cancels, no further check is made.**
- **The tool's description gets a sentence**: "Waits up to 45 seconds for the work to finish."

### The time between checks

- **`everySeconds`, or `Retry-After` if that is longer.** Both forms of the header are read, seconds and a date. A shorter
  one does not make it faster.
- **A `Retry-After` beyond the end of the wait ends it at once.** The note says how many seconds the API asked for.
- **Between two calls nothing is waited for**, since nothing is kept: a new call checks at once.
- **Each check counts in `http.maxCallsPerMinute`.** If there is no room, the wait ends with the last answer.

### The time in total

| Limit | What it bounds |
| --- | --- |
| `http.timeoutMs` | One check, as for any request |
| `maxSeconds` | One call. A check still on its way at that time is dropped, and the answer before it is returned. The first check has the whole `http.timeoutMs`. |
| None in the server | All calls together |

- **45 seconds, because clients give up at 60.** That is the default of the official TypeScript SDK's client, and of Claude
  Code for a request over HTTP. An operator whose client waits longer can raise it.
- **Progress messages would not help over HTTP.** The server answers with plain JSON and opens no stream, so none can be
  sent. Over stdio some clients extend their limit for them, but not all.
- **The total is the agent's**, and the person's. To limit it the server would have to remember when the work began. The
  note gives the state each time, so an agent can see that nothing moves.
- **Over HTTP the limit of a request grows with it.** It is `http.timeoutMs` plus 5 seconds today, and a longer wait was
  answered with `504` in the prototype. It becomes the longer of `http.timeoutMs` and the longest `maxSeconds`, plus 5.
- **Where a platform gives a request less time**, as AWS Lambda does, the wait ends 2 seconds before that.

## Nothing is kept

**The id is in the answer, the agent carries it, and each call stands alone.** Any replica can answer the next one, and a
restart loses nothing but the call that was waiting. With per-person sign-in each check uses the caller's own credential,
as every call does.

A call that waits holds the client's connection, and none to the API between checks.

## MCP's own support for long work

| | What it is | Here |
| --- | --- | --- |
| Tasks in `2025-11-25` | Experimental, asked for by the client for each call | No. Removed from the protocol by the next revision. |
| [Tasks extension](https://modelcontextprotocol.io/seps/2663-tasks-extension) (`io.modelcontextprotocol/tasks`) | Final. The server may answer `tools/call` with a task, and the client asks `tasks/get` until it is done. | **Later.** See below. |
| Progress notifications | Sent on the stream of a call | Not possible with plain JSON answers |

The extension fits this work well: the client waits, and no turn of the agent is spent. Three things stand against it now:

- **It needs protocol revision `2026-07-28`**, and this server speaks up to `2025-11-25`, the newest that version 1 of the
  official SDK knows. Moving is work of its own ([133](../133-mcp-authorization-2026-07-28/spec.md), "Not done"). The
  tasks support in version 2 of the SDK is marked experimental.
- **Few clients have it.** Claude Code documents it, for some kinds of session. The protocol's own
  [table](https://modelcontextprotocol.io/extensions/client-matrix) lists it for one framework, and for no chat application.
- **It does not replace this.** A task must not be given to a client that did not say it supports them, so every other
  client needs the answer above anyway.

**What is specified here is what a task needs too**: the status operation, its arguments and the final values. A task can
stay stateless, with the status operation and its arguments sealed into the task's id, so that `tasks/get` is one check.
That needs a key shared by the replicas, and the id bound to the caller. It is not specified further.

## User Scenarios & Testing *(mandatory)*

All of it runs offline, against a local API with jobs that counts what it receives.

### User Story 1 - The agent gets the result of work that takes a while (Priority: P1)

1. **Given** work that ends within `maxSeconds`, **When** the status tool is called, **Then** one call returns the final answer.
2. **Given** work that takes longer, **Then** the call returns before `maxSeconds` with the last answer, the state and the
   note, and a later call returns the final one.
3. **Given** a state in `failed`, **Then** the result is an error with the whole answer. **Given** a state in neither list,
   **Then** the note has its value.
4. **Given** `Retry-After: 2` and `everySeconds: 1`, **Then** no check comes sooner than 2 seconds after the last. **Given**
   `Retry-After: 600`, **Then** the call returns at once and says so.
5. **Given** `runningStatus: [202]` and a `GET` that answers `202` twice and then `200`, **Then** one call returns the `200`.
6. **Given** a finished job that redirects to its results on the same origin, **Then** the results are returned without a note.

### User Story 2 - The agent knows the next call (Priority: P1)

1. **Given** an id in a JSON field, in a header, or in an address, **When** the start is called, **Then** the note has the
   status tool and its arguments, and a call with exactly those works.
2. **Given** an address of another origin, with user info, with `..`, or of another path, **Then** nothing is requested, and
   the note says that the argument was not found.
3. **Given** an id that is a paragraph of text, has a line break, or breaks the schema, **Then** it is not in the note.
4. **Given** an id of 12345678901234567890, **Then** the note does not have a changed number.

### User Story 3 - Nothing is started twice (Priority: P1)

1. **Given** a start and any number of status calls, **Then** the API received one start.
2. **Given** a client that gives up while the status tool waits, **Then** no further check is sent, and the next call works.
3. **Given** a start that gets no answer in time, **Then** it was sent once, and the error says the work may have started.

### User Story 4 - The limits hold (Priority: P1)

1. **Given** a status operation that is not listed, or is a write, **Then** the configuration does not load.
2. **Given** `maxSeconds: 60` over HTTP, **Then** the call is not answered with `504`.
3. **Given** `http.maxCallsPerMinute: 3`, **Then** a wait sends three checks at most, and returns the last answer.
4. **Given** two servers behind one address, **When** the start goes to one and the status call to the other, **Then** it works.
5. **Given** a configuration without `continuesIn` and `wait`, **Then** nothing changes.

## Requirements *(mandatory)*

- **FR-001**: The start MUST be sent once for each call of its tool, and MUST NOT wait for the work.
- **FR-002**: The status operation MUST be a listed read. Any other MUST be refused when the configuration is loaded.
- **FR-003**: An address in an answer MUST NOT be requested. Only arguments MUST be read from it, and only when its origin,
  base path and path are those of the status operation.
- **FR-004**: A call that waits MUST return within `maxSeconds`, or `http.timeoutMs` if that is longer.
- **FR-005**: Within one call, a check after the first MUST NOT begin before `everySeconds` have passed, nor before the time `Retry-After` names.
- **FR-006**: At the end of the time the last answer MUST be returned, with a note that has the state.
- **FR-007**: After a cancellation no further check MUST be sent.
- **FR-008**: Every check MUST pass the policy, the call limit, the address rules and the redaction of an ordinary call.
- **FR-009**: Nothing about the work MUST be kept between calls.
- **FR-010**: A value from an answer MUST appear in a note only as this document allows, and redacted.
- **FR-011**: Existing configurations MUST NOT change in meaning.

## Decisions for the reviewer

Each has a recommendation, which the text above follows.

1. **Build it**, in the two steps of [plan.md](plan.md). The other choice is a guide for what works today. It costs nothing, and
   leaves the agent without a wait.
2. **The wait is in the status operation, not in the start.** The other choice saves a turn and can start work twice.
3. **MCP tasks later**, as a second form of the same configuration.
4. **45 seconds by default.** More saves turns, and fails in clients that stop at 60.
5. **No limit on the total time.** The other choice needs a store, or a start time that the agent carries and can change.
6. **A failed job is an error result**, though its HTTP status is `200`.
7. **An address gives arguments and is never followed**, not even on the API's own origin. The other choice is less to write for the
   operator, and calls an operation that nobody listed.

## Out of scope

- **Fetching a result from another host**, such as a signed link to a storage service. The link is in the answer.
- **Cancelling the work.** If the API has an operation for it, the operator can list it.
- **Webhooks and callbacks** (#321).
- **Several jobs in one wait**, percentages and estimates of the time left.
- **Guessing** the status operation or the final values from a description. `init` could propose them later.
- GraphQL, SOAP and MCP servers as the upstream.
