# Feature Specification: An existing MCP server as the upstream

**Feature Branch**: `fv/137-work` (issue AIProductLabs/instant-mcp#137)

**Created**: 2026-12-08

**Status**: Proposed. Nothing here is implemented. This document and [plan.md](plan.md) are the
deliverable of #137: a specification and a recommendation, for a decision. No runtime code changes
with them.

**Built since**, in five steps: [176](../176-operation-kind/spec.md),
[177](../177-mcp-upstream-client/spec.md), [178](../178-mcp-snapshot-config/spec.md),
[179](../179-mcp-calls/spec.md) and [180](../180-mcp-upstream-docs/spec.md), which has the guide
and the run against real servers. The text below is the proposal as it was decided on.

**Amended 2026-12-11** (decision 3, with #178): only the operator's `access: read` makes a read.
No annotation of the upstream counts on its own. "Reads and writes", the example, User Story 2,
FR-006 and decision 3 below say so; what they said before is kept in decision 3.

**Input**: "Instant MCP builds its tools from an API description. More and more services now
publish their own MCP server instead of, or as well as, an OpenAPI document. Those servers usually
expose everything: every tool, reads and writes together, with descriptions the operator did not
write and that can change without notice. An operator who wants an agent to use three read-only
tools of a forty-tool server has no simple way to say so."

Earlier work this builds on: [005-tool-catalog](../005-tool-catalog/spec.md),
[006-api-executor](../006-api-executor/spec.md), [022-fetch-and-pin](../022-fetch-and-pin/spec.md),
[051-response-shaping](../051-response-shaping/spec.md), [053-search-mode](../053-search-mode/spec.md),
[054-usage-report](../054-usage-report/spec.md), [134-credential-provider](../134-credential-provider/spec.md).

## Recommendation

**Build it**, as a second source of the catalog beside the API description, for one upstream MCP
server per configuration, over Streamable HTTP, tools only.

| Question the issue asks | Answer |
| --- | --- |
| Build it? | Yes. The allowlist, the write rule, the pin and the network rules all carry over, and each one answers a real weakness of connecting an agent straight to someone else's MCP server. |
| In what order? | Before the build of per-person credentials (#136). It is smaller, keeps no secrets on disk, and adds no inbound surface. It does not wait for the move to protocol revision 2026-07-28 and does not block it. See plan.md, "Order". |
| A local stdio server as the upstream? | Not in the first version. The rules it would need are written down below, so that the decision can be taken later without starting again. |
| Several upstreams in one configuration? | Not in this specification. One configuration keeps one upstream, one origin and one credential. What a later specification has to settle is listed below. |

Where this differs from the issue's sketch, or settles a point the issue left open, it is one of
the eight items in "Decisions for the reviewer".

## Words used here

- **Upstream**: the MCP server Instant MCP calls. Instant MCP is an MCP client of it.
- **Client**: the MCP client (and the agent behind it) that calls Instant MCP.
- **Definition**: what the upstream's `tools/list` says about one tool: name, title, description,
  input schema, output schema, annotations, and `execution`.
- **Snapshot**: a local file with the definitions as they were fetched. It is to an MCP upstream
  what the OpenAPI document is to an API.
- **Pin**: the SHA-256 of the snapshot, written in the configuration.
- **Fingerprint**: the SHA-256 of one definition, used to compare the pinned definition of a tool
  with the one the upstream gives now.

## What it looks like

```yaml
version: 1
api:
  mcp:
    url: https://mcp.example.com/mcp # the only address requests go to
    tools: ./example.tools.json #       the snapshot, written by init and refresh
    sha256: 5f2c… #                     the pin
operations: #                           the allowlist, by upstream tool name
  search_items: { access: read } #      a read: the operator says so
  get_item: {} #                        a write, whatever the upstream says of it: not exposed
  delete_item: { allowWrite: true } #   a write, allowed
  run_report:
    access: read
    description: Run one of the saved reports and return its rows. # replaces the upstream's text
credentials:
  type: bearer
  env: EXAMPLE_TOKEN
```

```text
MCP client ──tools/list──▶ Instant MCP              (answered from the snapshot; nothing is sent upstream)
MCP client ──tools/call──▶ Instant MCP ──tools/call──▶ upstream MCP server
                           allowlist, write rule,      one address, one credential,
                           arguments, pin check        bounded in time and size
```

The agent is given the three or four tools the operator chose, with the text the operator saw.
What the other thirty-six tools are called, and what they say about themselves, never reaches it.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Three tools of a forty-tool server (Priority: P1)

An operator runs `instant-mcp init --mcp <url>`, removes the comment marks from three tools in the
file it wrote, and starts the server. The agent sees those three. Each line `init` wrote for a tool
the upstream marks read-only already says `access: read`, so removing the mark approves it.

**Independent Test**: the local test MCP server (see "Testing") with forty tools.

**Acceptance Scenarios**:

1. **Given** a configuration that lists three of the upstream's tools, **When** a client asks for
   the tool list, **Then** it gets those three and no request has gone to the upstream.
2. **Given** a call to a tool the upstream has and the configuration does not list, **Then** it is
   answered like a call to a tool that does not exist, and nothing is sent upstream.
3. **Given** a listed tool, **When** it is called with valid arguments, **Then** the upstream
   receives one `tools/call` with those arguments, and the client gets the result's text.

### User Story 2 - A write stays off until it is allowed (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a listed tool whose entry does not say `access: read`, and no `allowWrite`, **Then**
   it is not a tool, `validate` reports it as left out with `write-not-allowed`, and a call to it
   sends nothing upstream. This is so whatever its pinned definition says: `readOnlyHint: true`
   alone exposes nothing.
2. **Given** an upstream that marks a deleting tool `readOnlyHint: true`, and an operator who did
   not write `access: read` for it (or wrote `access: write`), **Then** it is a write: off without
   `allowWrite`, and with it a tool of its own in search mode, never sent twice.
3. **Given** a tool with `access: read`, **When** the upstream stops marking it read-only, **Then**
   calls to it are refused (User Story 3), and `refresh` says that the mark changed and that the
   entry still says it is a read. After `refresh --write` it is served as a read again: the
   operator's word decides, and the operator was told to check it.

### User Story 3 - A definition that changes after approval is not served (Priority: P1)

This is the defense against a tool whose description is rewritten, after an operator approved it,
to instruct the agent to do something else.

**Acceptance Scenarios**:

1. **Given** a running server, **When** the upstream changes the description of a listed tool,
   **Then** the client's tool list still shows the pinned text, and a call to that tool is refused
   with `definition-changed` and sends no `tools/call` upstream. Other listed tools still work.
2. **Given** the same for its input schema, its annotations, or its removal, **Then** the same.
3. **Given** a change to a tool that is not listed, **Then** nothing changes for the client.
4. **Given** the refusal, **When** the operator runs `instant-mcp refresh`, **Then** it shows the
   old and the new text of each listed tool that changed, and writes nothing. With `--write` it
   updates the snapshot and the pin. After a restart the tool is served with the new definition.
5. **Given** a snapshot file that was edited by hand, **Then** `serve` and `validate` stop with
   `hash-mismatch`, as they do for an API description today.

### User Story 4 - The connection obeys the network rules (Priority: P1)

**Acceptance Scenarios**:

1. **Given** `api.mcp.url` that resolves to a private, loopback, link-local or metadata address,
   and no `http.allowPrivateNetwork`, **Then** no connection is made, for `init`, `refresh` and
   every call.
2. **Given** any tool arguments, **Then** every request goes to the configured URL.
3. **Given** a redirect to another origin, **Then** it is not followed and the call fails with
   `redirect-refused`.
4. **Given** an answer that is longer than the limit or slower than the time limit, **Then** the
   call ends with an error and the connection is dropped.
5. **Given** any tool result, error, or log line, **Then** it contains neither the upstream
   credential nor the upstream's session id nor the token the client presented to Instant MCP.

### User Story 5 - The other features work on proxied tools (Priority: P2)

**Acceptance Scenarios**:

1. **Given** `tools.mode: search`, **Then** read tools are found, described and called through the
   three search tools, and write tools stay tools of their own.
2. **Given** `response.select` on a tool that returns JSON, **Then** the result is cut down as an
   API response is.
3. **Given** `serve --log-file` and `stats`, **Then** each listed tool has its calls, errors and
   sizes, and unused tools are named.
4. **Given** `validate` and `operations`, **Then** each tool has its approximate cost in tokens.

### User Story 6 - Nothing changes for existing configurations (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a configuration with `api.openapi`, **Then** it starts the same server, makes the
   same requests, and loads none of the new code.

## Catalog source

Today one interface, `ApiDescriptionSource`, gives the runtime its operations, and one
implementation reads an OpenAPI file. The MCP upstream is a second implementation. It reads the
snapshot, from disk, and makes no request: `validate`, and the start of `serve`, stay offline.

One entry of the snapshot becomes one operation:

| Operation field | From the definition |
| --- | --- |
| `operationId` | The tool's `name`, exactly as the upstream writes it. This is the key under `operations`. |
| Tool name given to clients | `toolNameFor(operationId)`, the function used today. A name that is already valid is unchanged. Two listed names that map to one tool name stop startup, as today. |
| Title | `title`, or `annotations.title` when there is none; one line, at most 256 characters. |
| Description | `description`, or the operator's `description` when the entry has one. |
| Input schema | `inputSchema`, after the checks in "Untrusted text and schemas". |
| Read or write | See "Reads and writes". |

An operation from an API has a method and a path. An operation from an MCP upstream has neither,
and the specification does not invent them. The operation type gains a `kind` (`http` or `mcp`),
and the places that print a method and a path (search results, `operations`, the usage report, the
library's `ExposedTool.operation`) leave them out for `mcp`. The policy provider needs only
`operationId` and `isWrite` and does not change.

Only listed operations that policy allows become tools. That code is not touched: it is the same
`buildToolCatalog`, with the same errors for a listed name that is not in the snapshot.

A tool cannot be listed when:

- its name is longer than 128 characters, or contains a control, bidi, zero-width or tag character;
- its `execution.taskSupport` is `required` (tasks are not proxied);
- its input schema fails the checks below.

Listing one is a `CatalogError` that names the tool and the rule. An unlisted tool with one of
these problems is a warning in `init`, `operations` and `refresh` and is otherwise ignored.

## Pinning

### The snapshot

`init` and `refresh --write` write the snapshot. It is JSON, with the definitions as they were
received, sorted by name, keys sorted, so that the same list always gives the same bytes:

```json
{
  "format": "instant-mcp/mcp-tools/1",
  "url": "https://mcp.example.com/mcp",
  "protocolVersion": "2025-11-25",
  "server": { "name": "example", "version": "4.2.0" },
  "tools": [{ "name": "get_item", "description": "…", "inputSchema": { "type": "object" } }]
}
```

It holds, for each tool, `name`, `title`, `description`, `inputSchema`, `outputSchema`,
`annotations` and `execution`, and nothing else. It does not hold `icons` or `_meta`, the
upstream's `instructions`, or anything about the credential. It is untrusted input every time it
is read: it is checked and sanitized on load, as an API description is.

`api.mcp.sha256` is the SHA-256 of the file. It is required. `serve` and `validate` stop with
`hash-mismatch` when the file has another hash. So what the agent is shown is always text the
operator had on disk when the pin was written.

### The check against the live upstream

The snapshot fixes what the agent sees. It does not show whether the upstream still means the same
thing by the name. For that, each definition has a fingerprint: the SHA-256 of the canonical JSON
of its seven fields, as received, before any sanitizing.

- A `tools/call` is sent only when the tool's live fingerprint was compared with the pinned one,
  and was equal, no longer than `api.mcp.verifySeconds` ago (default 300, from 0 to 3600; 0 means
  before every call).
- Otherwise the runtime first fetches `tools/list`, within the time budget of the call, and
  compares every listed tool. One fetch serves all calls that are waiting.
- `serve` starts one such check when it starts and does not wait for it. A failure is logged and
  is not fatal: the upstream may be down, and `/healthz` contacts nothing, as today.
- A listed tool whose fingerprint differs, or that is gone, is refused with `definition-changed`
  until the process is restarted with a new pin. It stays in the tool list, which is fixed at
  startup, with its pinned text. The refusal is logged once per tool, with the tool's name and
  which fields changed, never their text.
- If the list cannot be fetched, the call fails with the error of that fetch.

A definition can change between a check and a call. `verifySeconds` bounds how long that can last,
and the agent has still seen only the pinned text. The window is closed with `verifySeconds: 0`,
at the cost of one more request for each call.

`tools/list` "MAY vary by the authorization presented on the request" (revision 2026-07-28). The
pin is therefore the list as the configured credential sees it.

### `refresh`

`instant-mcp refresh --config <file>` on an `api.mcp` configuration fetches the list and writes
nothing. It prints:

- tools added and removed, by name;
- for each changed tool, which of the seven fields changed;
- for each changed tool that is listed, the old and the new title and description in full, a note
  when the input schema changed, and a line when its read or write class changed;
- listed tools that are now refused or left out, and why.

The exit status is 0 whether or not something changed, as it is for `refresh` today; a script
reads `--json`, which gives the same as one document. `--write` replaces the snapshot and then the
pin, each file atomically, and changes nothing under `operations`.

One difference from an API description: `refresh` and `init` send the credential, because an
upstream that needs one does not answer `tools/list` without it. They send it only to
`api.mcp.url`.

## Reads and writes

The constitution says: "MCP tool annotations and descriptions are hints and MUST NOT be relied on
to enforce permissions." An upstream's `readOnlyHint` is exactly such a hint, and the MCP
specification says the same from the other side: "clients MUST consider tool annotations to be
untrusted unless they come from trusted servers."

The rule (decision 3, as the maintainer settled it on 2026-12-11):

1. A tool is a read only when its entry says `access: read`.
2. Otherwise it is a write: with `access: write`, with no `access`, and whatever the upstream's
   definition says. No annotation of the upstream counts on its own.
3. A write is exposed only with `allowWrite: true`.

So that this stays convenient:

- `init --mcp` writes `access: read` into the generated configuration for each tool whose
  definition says `readOnlyHint: true`. Every tool is written as a comment, so the operator sees
  the words and approves them by removing the mark.
- `operations --mcp` shows the same class beside each tool: what `init` would write.
- `refresh` says when the upstream's mark on a listed tool changed, and names the entry's `access`
  beside it. The annotations are still in the fingerprint, so a tool whose mark changes is refused
  until the new definition is pinned.

`search_items: {}` therefore exposes nothing: it is a write without `allowWrite`.

`validate` warns when `access: read` is written for a tool whose pinned definition says
`destructiveHint: true`.

What being a read changes is what it changes today: the tool is exposed without `allowWrite`; in
search mode it is reached through `call_operation`; and it may be sent a second time after the
credential was renewed or the session was started again. A write is never sent twice.

**Annotations given to clients** are made by Instant MCP from the class, as they are today from
the HTTP method. They are not copied: `readOnlyHint` is true for a read; `destructiveHint` is true
for a write unless the pinned definition says `false`; `idempotentHint` is true for a read, and
for a write only when the pinned definition says `true`; `openWorldHint` is true.

## Untrusted text and schemas

Everything in a definition was written by someone else and is read by a model.

- **Names** are not rewritten beyond `toolNameFor`. A name with a control, bidi, zero-width
  or tag character cannot be listed.
- **Title and description** go through `sanitizeLine` and `sanitizeText`, with today's limits of
  256 and 4096 characters.
- **The operator's `description`** replaces the upstream's description for the client. It has the
  same limit. The upstream's text is still in the snapshot and still in the fingerprint: replacing
  it does not hide a change from `refresh`. The option is accepted for API operations too, since
  the entry type is shared.
- **The input schema** is the pinned schema. It must be an object schema of at most 256 KiB and 64
  levels. Every `title` and `description` inside it is sanitized with the same limits. A `$ref`
  must begin with `#`: nothing is fetched to resolve a schema, by the catalog or by the validator.
  It must compile as JSON Schema 2020-12, with the validator used today.
- **Arguments** are validated against the pinned schema before anything is sent. Invalid arguments
  are `invalid-arguments` and send nothing.
- **Never given to clients**: the upstream's `instructions`, `icons` (a URL a client would fetch),
  `_meta`, the output schema, and the upstream's name and version. The name and version are shown
  to the operator by the commands, as one sanitized line.
- **The list itself** is bounded: at most `api.maxDocumentBytes` in total (default 5 MiB), 5000
  tools and 200 pages. A list over a limit is an error, not a shorter list.

Result text is not sanitized and never was: it is the data the agent asked for, from a source that
may be hostile, exactly as an API response is today. Secrets are redacted from it. This
specification does not change that, and does not claim to solve instructions hidden in results.

## What is proxied

Tools only: `tools/list`, to make and to check the snapshot, and `tools/call`.

| Upstream feature | First version |
| --- | --- |
| Tools: list and call | Yes |
| Resources, resource templates, subscriptions | No. Not requested, not offered. |
| Prompts | No |
| Sampling, elicitation, roots | No. Instant MCP declares no client capabilities, so a conforming upstream does not ask. A request from the upstream is answered with "method not found". |
| Progress and log notifications during a call | Read and dropped |
| `notifications/tools/list_changed` | Not listened for. The check above finds a change. |
| Tasks | No. A tool that requires a task cannot be listed. |
| Completion, ping | No |
| A stream opened with GET | Never opened |
| Results that ask for input (revision 2026-07-28, `input_required`) | No. Returned as a tool error. |

**Results.** A client is given text.

- Text blocks are passed on, in order.
- When there is `structuredContent` and no text block, its JSON is given as one text block.
  `structuredContent` itself and the output schema are not passed on in the first version.
- An image, audio, resource link or embedded resource is replaced by one line that says what was
  left out and how large it was, as a binary API response is today.
- `isError: true` is kept.
- The total is cut at `http.maxResponseBytes`, with the note used today.
- The upstream credential is redacted from every string, as today.

**Protocol.** The upstream client offers revision 2025-11-25 and accepts the earlier revisions the
SDK accepts. An upstream that speaks only 2026-07-28 is refused with an error that says so, until
Instant MCP's SDK speaks that revision (see [133](../133-mcp-authorization-2026-07-28/spec.md),
"Not done"). The older transport with two endpoints (HTTP+SSE, 2024-11-05) is not supported: it
needs a stream that stays open.

### When the upstream requires a session

Revision 2025-11-25 requires a handshake: "The initialization phase MUST be the first interaction
between client and server." A server "MAY assign a session ID at initialization time", and then
the client "MUST include it in the `MCP-Session-Id` header on all of their subsequent HTTP
requests." Servers commonly do: of the example servers in the SDK, eight assign a session id and
one is written to be stateless.

Instant MCP's own transport stays as it is: no session towards clients. Towards the upstream:

- The handshake is done once per process, on the first request that needs the upstream, and its
  result (the revision, and the session id if one was assigned) is kept in memory.
- A session id is sent on every later request. It is treated as a secret: it is in no log line, no
  error and no tool result, and it is redacted like the credential.
- It is one session for the whole deployment. It is never a client's session, and a client's
  session id (Instant MCP issues none) is never sent upstream.
- When the upstream answers 404 for the session, or 400 because it does not know the client, the
  handshake is done again, once. The call that met the refusal is sent again only if it is a read.
  A write returns `upstream-session-ended`; the next call finds the new session.
- At shutdown the session is ended with `DELETE`, bounded by one second. A 405 is accepted.

What this means for an operator, and belongs in the guide: all callers share one upstream session.
A tool whose result depends on an earlier call in the same session (a "current project", a cursor
kept by the server) behaves as if every agent were one client, and breaks across replicas, which
each have a session of their own. Such tools should not be listed.

With per-person credentials (#136) a session belongs to one credential and must never be shared
between two people. That work would keep one handshake per subject. It is out of the first
version.

Revision 2026-07-28 removes both the handshake and sessions, so for upstreams that speak it this
section stops applying.

## Transports

**Streamable HTTP, first.** Each message is one `POST` to `api.mcp.url`, answered with
`application/json` or `text/event-stream`; both are read. No `GET` is sent.

**A local stdio server as the upstream: not in the first version.** It means Instant MCP starts a
program, and three of its promises change:

- The network rules cannot hold. The program connects wherever it likes; origin pinning and the
  private-network refusal are about connections Instant MCP makes.
- The configuration becomes something that runs code. Today a configuration file can be read and
  validated without any effect.
- The container image has no place for it: the image holds Instant MCP and nothing to run.

If it is built later, these are the rules it needs, each with a test:

1. The command is a list of arguments in the configuration file. There is no shell, no string that
   is split, and no part of it comes from a tool argument, an environment variable or the
   upstream.
2. It is accepted only from a configuration file. `serve` started from environment variables
   alone, `serve --api`, and anything a builder workflow proposes cannot start a program.
3. `validate` prints the resolved path of the program and never starts it. `init` and `refresh`
   start it, and say so before they do.
4. The program gets an environment with the variables the configuration names and no others. It
   does not get the inbound token, and gets the upstream credential only if it is named.
5. The pin applies as it does over HTTP: the snapshot, the fingerprints, the refusal.
6. One process per server, started on first use, ended with the server, with its whole process
   group. A program that exits is started again at most a bounded number of times, with a delay.
7. Its standard error is cut by size and by rate, is never given to a client, and has secrets
   redacted before it reaches the log.
8. Messages are bounded in size and calls in time, as over HTTP. A program that does not answer
   in time is ended.
9. The guide says plainly that the program has the rights of the Instant MCP process, and that a
   command such as `npx some-server` runs code that was not pinned.

## Credentials

The credential types that exist (`bearer`, `header`) apply to the upstream MCP connection as they
do to API calls, through `CredentialProvider`, asked once for each upstream request. The header is
set on every `POST`, the handshake and `tools/list` included.

- A 401 from the upstream is handled as today: the provider is told, and a read is sent again once
  if the provider has a new credential.
- A 401 with a challenge that asks for an OAuth sign-in is an error with a fixed text that says the
  upstream needs a sign-in for each person and that this is not supported yet. Instant MCP is not
  an OAuth client of the upstream in the first version.
- The token a client presented to Instant MCP is never sent upstream. This is unchanged and is
  tested for this path.
- OAuth client credentials (#41), when built, are one more provider and need nothing here.
- Per-person upstream credentials (#136) are out of the first version, with the session rule
  above.

## Network rules

The upstream MCP connection is made with the HTTP client that makes API calls, so the rules are
the same code and not a second copy.

| Rule | For the MCP connection |
| --- | --- |
| One destination | Every request goes to `api.mcp.url`. A tool call is a JSON body; no argument becomes part of the URL or of a header. |
| The URL | `https`, a host, an optional port and path. No user info, no query, no fragment. Plain `http` only with `http.allowPrivateNetwork: true`. |
| Private networks | Private, loopback, link-local and metadata addresses are refused unless `http.allowPrivateNetwork: true`. The check is made on the address that is connected to, on every connection. |
| Redirects | A 307 or 308 to the same origin is followed, at most 5 times. Any other redirect is `redirect-refused`. The credential is never sent to another origin. |
| Time | `http.timeoutMs` covers one call from start to end: the credential, a handshake and a check if they are needed, the request, and reading the answer. |
| Size | The body of an answer is read up to `http.maxResponseBytes` plus a fixed allowance for the message around the result. A longer answer is `response-too-large`: unlike an API response, half of a JSON-RPC message cannot be shown. |
| Proxies | Proxy environment variables are ignored, as today. |
| Cancelling | When the client cancels or disconnects, the request is dropped and a cancel notification is sent to the upstream once, without waiting for it. |

Revision 2026-07-28 lets a tool definition copy arguments into HTTP headers (`x-mcp-header`). When
Instant MCP speaks that revision, such a header is a place where an argument reaches the request
outside the body, and the rule "no argument becomes part of a header" has to be decided again
there. It is noted here so that it is not missed.

## Existing features

| Feature | On proxied tools |
| --- | --- |
| Response shaping (`response.select`, `omit`, `maxBytes`) | Applies to a result that is not an error and is JSON: `structuredContent` when there is one, otherwise a single text block that parses as JSON. The shaped JSON is returned as one text block, with the note used today. Other results are returned as they are. `validate` cannot check paths against a schema unless the definition has an output schema; then it does. |
| Search mode | Unchanged rule: reads are searched, writes and `tools.direct` are tools of their own. The index has the name, title and description. A result has `id` and `summary`; `method`, `path` and `tags` are absent. The three reserved names apply. |
| Context cost report | Unchanged: it measures the tool list as it is sent. `operations --mcp <url>` lists every tool of the upstream with its class and its approximate tokens, to choose from. |
| Usage report | One log line for each call, with `operationId`, `outcome`, `errorCode`, the duration and the sizes. There is no method, path or HTTP status. A result with `isError: true` has the new outcome `tool-error`, which `stats` counts as its own kind of error. Arguments, results and the session id are never logged. |
| `init` | `init --mcp <url>` writes the snapshot and a configuration with every tool listed and commented out, the tools the upstream marks read-only first, each with its class: `{ access: read }` for those, `{ allowWrite: true }` for the others. |
| `validate` | Offline. Lists the tools, the left-out entries with the reason, and the token estimate. |
| `--json` | The same fields as today, with `kind: "mcp"` and without `method` and `path`. |
| Inbound authentication, CORS, the HTTP transport | Unchanged. |
| `serve --api`, and `serve` from environment variables alone | Not for an MCP upstream in the first version. Both start without a reviewed pin. |
| Library entry | `loadApiDescription`, `buildCatalog` and `createServer` accept the new configuration. `ExposedTool.operation` gains `kind`, and `method` and `path` become optional: a change to a published type. |

## Several upstreams in one deployment

Not in this specification, and not needed for the first version: two configurations are two
processes, and a client connects to both.

One configuration with several sources is a specification of its own, because it changes the
sentence the safety model rests on: "Requests MUST go only to the upstream origin fixed in
validated configuration." It would have to settle:

- **Names.** Revision 2026-07-28 says proxies that combine servers "SHOULD implement a
  disambiguation strategy such as prefixing tool names with a server identifier", and that the
  server's own name "SHOULD NOT be relied upon for disambiguation." So the prefix is an id the
  operator writes, and the 128-character limit applies to the whole name.
- **Credentials.** One for each source, and a test that none reaches another source's origin.
- **Limits and network rules** for each source, and which one a redirect is checked against.
- **The configuration format.** A list of sources is a new version of the schema, with a migration.
- **Search, the usage report and the allowlist**, which are keyed by a bare operation id today.

Nothing in the first version should make that harder: the operation `kind` and the executor for
each kind are chosen per operation, not per process.

## Errors

A client is told about a failure the way it is today: a tool result with `isError: true` and
`Error (<code>): <message>`. Protocol errors to the client are unchanged: an unknown or unlisted
tool is the JSON-RPC error it is today.

| What happened | The client gets |
| --- | --- |
| Arguments do not match the pinned schema | `invalid-arguments`; nothing sent |
| The tool is not allowed by policy at the time of the call | `request-rejected`; nothing sent |
| The definition changed or the tool is gone | `definition-changed`: the tool's name, and that the operator must run `instant-mcp refresh`. No upstream text. |
| No credential | `credential-unavailable`, as today |
| The upstream answers 401 or 403 | `upstream-refused`, with the status. The body is not shown. |
| The upstream asks for an OAuth sign-in | `upstream-refused`, with the fixed text in "Credentials" |
| Another HTTP status that is not a success | `upstream-http`, with the status. The body is not shown. |
| The upstream answers the call with a JSON-RPC error | `upstream-error`, with the numeric code and the message as one sanitized line of at most 200 characters, redacted |
| The result has `isError: true` | The result's text, with `isError: true`. No code is added: the tool ran and said no. |
| The answer is not valid JSON-RPC, or is for another request | `invalid-response` |
| The answer is too long | `response-too-large` |
| No complete answer in time | `timeout`. For a write the message says the tool may have run. |
| The session ended and the call is a write | `upstream-session-ended` |
| The upstream speaks no revision Instant MCP speaks | `upstream-protocol`, naming the revisions |
| The result asks for input, or needs a task | `upstream-unsupported` |
| Blocked address, redirect, network failure, cancelled | `blocked-destination`, `redirect-refused`, `network`, `cancelled`, as today |

Messages have fixed text and, at most, a tool name, a status or a code. The one place upstream
text appears in an error is `upstream-error`, cut and sanitized.

The prototype showed that the SDK's server reports an unknown tool, invalid arguments and a
handler that threw as results with `isError: true`, not as JSON-RPC errors. So most upstream
failures arrive as the "result's text" row, and that text is whatever the upstream wrote.

## Testing

- **A local test MCP server** in `test/helpers`, built on the SDK, on a loopback port, with
  switches for the ways upstreams differ: with and without a session; answers as JSON or as an
  event stream; a list in several pages; a tool whose definition changes on command (description,
  schema, annotation, removal); notifications and a request sent before the answer; a tool error, a
  JSON-RPC error, an answer that is not JSON-RPC; an answer that is too long or too slow; a
  redirect; a session that is forgotten; a credential that is required; `instructions` and `icons`
  that must not be passed on.
- **The pin, as the issue asks**: a listed tool's description changes on the upstream; the client
  still lists the pinned text; the call is refused and no `tools/call` reaches the upstream; after
  `refresh --write` and a restart it is served. The same for the schema, for an annotation, and
  for a removal. A change to an unlisted tool refuses nothing.
- **The allowlist and the write rule**: an unlisted tool is not listed and not callable; a write
  without `allowWrite` is neither; a tool the upstream marks read-only is a write without
  `access: read`; a write is never sent twice, after a 401 and after a lost session.
- **The network rules**, each with its allowed and its refused case: a private address, a redirect
  to another origin, the time limit, the size limit, and that no argument changes the destination.
- **Secrets**: the upstream credential, the session id and the inbound token are in no result, no
  error and no log line, also when the upstream echoes them.
- **Untrusted text**: hidden characters, an over-long description, a schema with a remote `$ref`,
  a schema that is too deep, a list that is too long.
- **Existing features**: search mode, shaping, the usage report and the token estimate on proxied
  tools.
- **Property tests** for the canonical form and the fingerprint: the same definition with its keys
  in another order has the same fingerprint, and a change to any of the seven fields changes it.
- **One real server**, run by hand and recorded in the guide with the date. Until then the guide
  says that none has been run.
- **Coverage**: the new directories are added to the safety-critical floors in `vitest.config.ts`.

## Requirements *(mandatory)*

- **FR-001**: `api` MUST accept either an API description (`openapi` with `baseUrl`) or an MCP
  upstream (`mcp`), and never both. A configuration without `api.mcp` MUST behave as before.
- **FR-002**: With `api.mcp`, the catalog MUST be built from the snapshot through
  `ApiDescriptionSource`, and only operations that are listed and allowed by policy MAY become
  tools or be called.
- **FR-003**: `api.mcp.sha256` MUST be required, and `serve` and `validate` MUST stop when the
  snapshot has another hash.
- **FR-004**: A `tools/call` MUST NOT be sent for a tool whose live definition was not found equal
  to the pinned one within `verifySeconds`. A listed tool that changed or is gone MUST be refused
  until the process starts with a new pin.
- **FR-005**: The text and schema given to a client MUST come from the snapshot and the
  configuration, never from the live upstream.
- **FR-006**: A tool MUST be a write unless its entry says `access: read`. No annotation of the
  upstream MAY make a read. A write MUST need `allowWrite: true` and MUST NOT be sent twice.
  `init --mcp` MUST write `access: read` for each tool whose definition says `readOnlyHint: true`.
- **FR-007**: Names, titles, descriptions and schemas from the upstream MUST pass the checks in
  "Untrusted text and schemas" before they are in a catalog. `instructions`, `icons`, `_meta` and
  the output schema MUST NOT be given to a client.
- **FR-008**: Only `tools/list` and `tools/call` MUST be sent, with the handshake a revision
  requires. No client capability MUST be declared, and no `GET` stream opened.
- **FR-009**: Every request MUST go to `api.mcp.url` through the HTTP client used for API calls,
  under the rules in "Network rules".
- **FR-010**: The credential MUST come from `CredentialProvider`. The inbound token MUST NOT be
  sent upstream. The credential, the session id and the inbound token MUST NOT appear in a result,
  an error or a log line.
- **FR-011**: An upstream session MUST be kept and re-established as in "When the upstream
  requires a session", and MUST NOT become a session towards clients.
- **FR-012**: Failures MUST be reported with the codes in "Errors".
- **FR-013**: Response shaping, search mode, the token estimate and the usage report MUST apply as
  in "Existing features".
- **FR-014**: `init --mcp`, `operations --mcp` and `refresh` MUST work as described, with `--json`.
  `validate` MUST make no request.
- **FR-015**: Each rule in "Testing" that is a safety boundary MUST have a test of the allowed and
  of the refused case.
- **FR-016**: A how-to guide MUST ship with the feature, and MUST say what is not proxied, what a
  shared session means, and that results are untrusted text.

## Decisions for the reviewer

1. **Build it, and before the #136 build.** See plan.md, "Order".
2. **The allowlist stays under `operations`.** The issue's sketch writes it under `tools`. That
   key exists and means something else (`tools.mode`, `tools.direct`). Keeping `operations` also
   keeps one policy provider, one search mode and one usage report. The cost is the word: an
   "operation" is then one thing the upstream can do, whether an API operation or an MCP tool.
3. **Only the operator's `access: read` makes a read.** Settled by the maintainer on 2026-12-11,
   in #178: no upstream annotation counts on its own, and `init --mcp` writes `access: read` for
   the tools whose definition says `readOnlyHint: true`, so that the operator sees and approves
   it. What was proposed here before, and not taken: a pinned `readOnlyHint: true` makes a read
   and `access` overrides it. That read constitution principle I ("annotations ... MUST NOT be
   relied on to enforce permissions") as allowing a pinned annotation; the decision is that it
   does not.
4. **`api.mcp` is a mapping (`url`, `tools`, `sha256`, `verifySeconds`), not a URL.** The sketch has
   a bare URL. The pin needs a file and a hash, as `api.openapi` and `api.source` are today.
5. **A session is kept, one for each process.** The choices not taken: refuse an upstream that
   assigns one (it would refuse most servers built on the SDK's examples), or a handshake and a
   session for each call (three more requests for each call; the prototype counted them).
6. **Text results only in the first version.** No `structuredContent`, no output schema, no images.
7. **`refresh` and `init` send the credential.** They do not for an API description.
8. **No stdio upstream, no several upstreams, no `serve --mcp` without a file**, each for the
   reason given above.

## Smallest first version

One upstream, over Streamable HTTP, revision 2025-11-25 and earlier. Tools only, text results.
`api.mcp` with a snapshot and a required pin. The allowlist under `operations`, with `allowWrite`,
`access` and `description`. The fingerprint check before calls, and `definition-changed`.
`bearer` and `header` credentials. The network rules through the existing HTTP client. One upstream
session for each process. Search mode, shaping, the token estimate and the usage report.
`init --mcp`, `operations --mcp`, `refresh`. The test server, and the guide.

## What waits

- A local stdio server as the upstream.
- Several sources in one configuration.
- Resources, prompts, sampling, elicitation, tasks, progress, and results that ask for input.
- `structuredContent` with an output schema; images and audio.
- Upstreams that need an OAuth sign-in for each person (after #136), and a session for each person.
- Upstreams that speak only revision 2026-07-28, and `x-mcp-header`, until the SDK moves.
- The 2024-11-05 HTTP+SSE transport.
- `serve --mcp <url>` and a configuration from environment variables alone.
- A query in `api.mcp.url`.
- A registry or catalog of MCP servers, and choosing tools with a language model: out of scope in
  the issue, and they stay out.
