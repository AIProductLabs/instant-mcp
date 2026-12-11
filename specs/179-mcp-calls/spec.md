# Feature Specification: Calls to an MCP upstream

**Feature Branch**: `fv/179-work` (issue AIProductLabs/instant-mcp#179)

**Created**: 2026-12-11

**Status**: Implemented.

**Input**: "Part of the build of #137 (MCP server as the upstream). Step 4 of 5. The executor, the
fingerprint check and `definition-changed`, the error table, results as text, response shaping,
the log line and `stats`, search mode."

Builds on [137-mcp-upstream](../137-mcp-upstream/spec.md) ("The check against the live
upstream", "What is proxied", "Existing features", "Errors"), on
[176-operation-kind](../176-operation-kind/spec.md), on
[177-mcp-upstream-client](../177-mcp-upstream-client/spec.md) and on
[178-mcp-snapshot-config](../178-mcp-snapshot-config/spec.md).

## What this is

`serve` now starts for a configuration with `api.mcp`, and an agent can call the tools the
operator listed. A call checks the arguments against the pinned schema, makes sure the MCP server
still defines the tool as it was pinned, sends one `tools/call`, and gives the agent the result as
text.

A listed tool whose definition changed after it was approved is refused with
`definition-changed`, and nothing is sent for it, until the operator pins the new definition and
restarts. This is the defense the pin exists for: a description that is rewritten, after approval,
to instruct the agent.

A configuration with `api.openapi` behaves as before and loads none of this code.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - An agent calls three tools of a forty-tool server (Priority: P1)

**Independent Test**: `npx vitest run test/mcp-serve.test.ts test/mcp-upstream/executor.test.ts`.

**Acceptance Scenarios**:

1. **Given** a configuration that lists three tools, **When** a client asks `serve` for the tool
   list, **Then** it gets those three, with the pinned text, and nothing was asked of the
   upstream for it.
2. **Given** a listed tool, **When** it is called with valid arguments, **Then** the upstream
   receives one `tools/call` with those arguments, by `POST` to `api.mcp.url`, and the client
   gets the result's text.
3. **Given** a tool the upstream has and the configuration does not list, or a write without
   `allowWrite`, **Then** a call is answered like a call to a tool that does not exist, and
   nothing is sent.
4. **Given** arguments that do not match the pinned schema, **Then** the call is
   `invalid-arguments` and nothing is sent, not even the handshake.
5. **Given** any arguments (a URL, a host, header names), **Then** every request goes to the
   configured address.
6. **Given** a client that presented a token to `serve`, **Then** no request to the upstream has
   that token; each has the configured credential.
7. **Given** `serve` stops, or a runtime of the library is closed, **Then** the session the
   upstream assigned is ended.

### User Story 2 - A definition that changed after approval is not called (Priority: P1)

**Independent Test**: `npx vitest run test/mcp-upstream/verify.test.ts
test/mcp-upstream/executor.test.ts test/mcp-serve.test.ts`.

**Acceptance Scenarios**:

1. **Given** a running server, **When** the upstream changes the description of a listed tool,
   **Then** the client's tool list still shows the pinned text, a call to that tool is refused
   with `definition-changed`, no `tools/call` is sent for it, and the other listed tools work.
2. **Given** the same for its input schema, its annotations, or its removal, **Then** the same.
3. **Given** a change to a tool that is not listed, **Then** nothing is refused.
4. **Given** a tool that was refused, **When** the upstream puts the old definition back,
   **Then** it stays refused: only a new pin and a restart serve it.
5. **Given** the refusal, **Then** stderr says once which tool changed and which fields, and the
   refusal and that line hold no text of the upstream.
6. **Given** `refresh --write` and a restart, **Then** the tool is served with the new definition.
7. **Given** `verifySeconds: 300`, **Then** three calls cost one `tools/list`. **Given** 0,
   **Then** each call is preceded by one. **Given** calls that arrive together, **Then** one
   `tools/list` serves them all.
8. **Given** a tool list that cannot be fetched, **Then** the call fails with the error of that
   fetch, nothing is called, and the next call tries again.
9. **Given** `serve` starts, **Then** it compares once without waiting. With the upstream down it
   says so on stderr and serves; a call then fails with the error of the upstream.

### User Story 3 - A failure is reported with its code (Priority: P1)

**Independent Test**: `npx vitest run test/mcp-upstream/executor.test.ts`, "the error table".

**Acceptance Scenarios**: one for each row of 137, "Errors", that a call can meet.

1. `credential-unavailable`, with no request; `upstream-refused` for a 401, with the fixed text
   when the upstream asks each person to sign in; `upstream-http`; neither shows a body.
2. `upstream-error`, with the code and the message as one cleaned line.
3. A result with `isError`: its text, `isError`, and no code.
4. `invalid-response`; `response-too-large`; `timeout`, which for a write says the tool may have
   run, and does not say so when the call was never sent.
5. `upstream-session-ended` for a write, which is not sent twice; the next call finds the new
   session. A write is not sent twice after a 401 either.
6. `upstream-unsupported` for a result that is a task or asks for input.
7. `cancelled` when the caller gave up.

### User Story 4 - The other features work on proxied tools (Priority: P2)

**Independent Test**: `npx vitest run test/mcp-upstream/result.test.ts
test/mcp-upstream/executor.test.ts test/mcp-serve.test.ts test/stats.test.ts`.

**Acceptance Scenarios**:

1. **Given** a result with text, an image and a resource link, **Then** the client gets the text
   and one line for each of the others, with no address of the upstream's choosing.
2. **Given** `response.select` on a tool that returns structured content, or one text that is
   JSON, **Then** the result is cut down as an API response is, with the same note. A result that
   is an error, or is not JSON, is left as it is.
3. **Given** `tools.mode: search`, **Then** reads are found, described and called through the
   three search tools, a result has `id` and `summary` and no `method` or `path`, and a write is
   a tool of its own.
4. **Given** `serve --log-file` and `stats`, **Then** each call has one line without `method`,
   `path` and `status`; a result with `isError` has the outcome `tool-error`; `stats` counts it in
   a column of its own and names the tools that were not called.
5. **Given** `validate` and a `response` path on a tool whose pinned definition has an output
   schema, **Then** a path the schema does not have is a warning, and no request is made.
6. **Given** an upstream that says the credential or the session id back, **Then** neither is in
   a result, also a shaped one, nor in a log line.

### User Story 5 - Nothing changes for existing configurations (Priority: P1)

**Acceptance Scenarios**:

1. **Given** any configuration with `api.openapi`, **Then** every existing test passes. The
   usage report's `--json` gains `errors.toolError`, which is 0, and its table is unchanged.
2. **Given** such a configuration, **Then** the executor, the comparison and the client are not
   loaded: they are imported where `api.mcp` is found.

## Requirements *(mandatory)*

- **FR-001**: `serve` MUST start for an `api.mcp` configuration, and `validate` MUST no longer
  warn that it is not served.
- **FR-002**: A call MUST be checked against the pinned input schema before anything is sent.
- **FR-003**: A `tools/call` MUST be sent only for a tool whose live fingerprint was compared with
  the pinned one, and was equal, no longer than `api.mcp.verifySeconds` ago. The age MUST be
  counted from before the list was asked for, and MUST be looked at when the wait for a list
  ends: a call MUST NOT be let through on a list that is already too old when it arrives. It MUST
  be looked at once more where the request is handed to the HTTP client, after the handshake and
  the credential: a request MUST NOT leave on a comparison that became too old in that wait.
- **FR-004**: A listed tool that changed or is gone MUST be refused with `definition-changed`
  until the process ends, whatever the upstream lists later, and MUST cost no request once it is
  refused. The other tools MUST be served.
- **FR-005**: One `tools/list` MUST serve all the calls that wait for a comparison. A list that
  cannot be fetched MUST fail those calls with its error and MUST NOT be remembered.
- **FR-006**: `serve` MUST start one comparison when it starts, MUST NOT wait for it, and MUST
  start when it fails.
- **FR-007**: A refusal, and the line that reports a changed tool, MUST hold the tool's name and
  the names of the changed fields, and no text of the upstream. The line MUST be written once for
  each tool.
- **FR-008**: An operation that carries no pin MUST NOT be called.
- **FR-009**: Failures MUST be reported with the codes of 137, "Errors". A write MUST NOT be sent
  twice.
- **FR-010**: `http.timeoutMs` MUST cover a call from start to end: the comparison, the
  credential, the handshake, the request and the answer.
- **FR-011**: A client MUST be given text, as 137, "Results", says, cut at
  `http.maxResponseBytes`. `structuredContent`, an output schema, an image, audio, a link and an
  embedded resource MUST NOT be passed on.
- **FR-012**: Response shaping MUST apply to a result that is not an error and is JSON, and to no
  other.
- **FR-013**: Each call MUST give one log line, with `operationId`, `outcome`, `errorCode`, the
  duration and the sizes, and without arguments, results, the credential or the session id. A
  result with `isError` MUST have the outcome `tool-error`.
- **FR-014**: The session MUST be ended when `serve` stops, and when a runtime is closed.
- **FR-015**: Each safety boundary of User Stories 1 and 2 MUST have a test of the allowed and of
  the refused case, and the new code MUST be under the coverage floors of `src/mcp-upstream`.

## Decisions

1. **The pin travels with the operation.** An `mcp` operation gains `pinned`: the fingerprint of
   the definition it was made from, and the hash of each of its seven fields. The executor then
   needs the catalog and not the snapshot file, a runtime given a description
   (`createRuntime(config, { description })`) compares as one that read the file does, and "which
   fields changed" is told without keeping a definition's text in memory. An operation without
   `pinned` is refused: nothing says what was approved.
2. **A refused tool stays refused for the life of the process.** 137 says "until the process is
   restarted with a new pin". An upstream that changes a description and changes it back has still
   shown an agent, through some other client, text nobody approved; the operator is told once and
   decides.
3. **The age of a comparison is counted from before the list was asked for, and looked at again
   when the list arrives.** What a list says may be as old as the request for it. A list that
   took longer than `verifySeconds`, or that a call joined long after it was asked for, lets no
   call through: the call asks once more, and if that list is too old as well it fails with
   `timeout` and nothing is sent. A tool the old list shows as changed is refused all the same.
   The same holds for what a call waits for after the comparison, the handshake and the
   credential: the client asks the executor before each request leaves
   (`UpstreamRequestOptions.beforeDispatch`), and when the comparison is too old by then, or
   the tool was refused meanwhile, nothing is sent. The call is compared and tried once more,
   and then fails with `timeout`. A request that left is never sent again for this reason.
   With `verifySeconds: 0` there is no age to be within, and a call that arrives while a list is
   being fetched uses that list: 137 says "one fetch serves all calls that are waiting".
4. **The comparison is not cancelled by one caller.** It has the limits of a request of its own.
   A caller that gives up, or runs out of time, stops waiting; the others get the result.
5. **The time limit of a call is the executor's.** The client gives each request it makes a limit
   of its own, so a comparison and a call could together last twice `http.timeoutMs`. The executor
   starts one clock and stops the client with it. For a write it says "the tool may have run" only
   when the `tools/call` was handed to the HTTP client. The client says when that is
   (`UpstreamRequestOptions.onDispatch`): after the comparison a call may still wait for the
   handshake and for the credential, and a write that ran out of time there did not run. The
   client's own timeout message follows the same rule.
6. **Text blocks are joined with a line feed**, and a block that is not text is one line in its
   place: `(image of 3 bytes omitted, image/png)`, `(resource link omitted)`,
   `(embedded resource of 6 bytes omitted)`. A media type is the upstream's text and is cleaned.
   A link's address and name are not shown: the address is for a client to open, and resources
   are not proxied. A result with nothing in it is `(empty result)`.
7. **Shaping structured content replaces the text.** 137: shaping applies to "`structuredContent`
   when there is one, otherwise a single text block that parses as JSON", and "the shaped JSON is
   returned as one text block". So with a `response` section and structured content, the text
   blocks of the result are not returned; lines for blocks that are not text still are. "A single
   text block" means the result has exactly one block. `maxBytes` alone also applies only to a
   result that is JSON.
8. **A long result is cut after it is shaped.** The client refuses an answer longer than
   `http.maxResponseBytes` plus 64 KiB (`response-too-large`). What arrives is whole, so it is
   shaped whole, and then cut at `http.maxResponseBytes` with the note of an API response.
9. **The client hands over a function that redacts.** The client redacts the credential and the
   session id from a result. JSON that is written back can spell a secret in a way it was not
   spelled before (`token` becomes `token`), so the text made from a result is redacted
   again. `UpstreamToolResult` gains `redact`, so that the secrets themselves stay in the client.
10. **A task and a request for input are `upstream-unsupported`, found in the client.** A result
    with `task`, or with a `resultType` other than `complete`, has no content to give.
11. **`definition-changed` is reported once for each tool on stderr, as a warning line, and for
    each call in the log.** The log line of a call has `errorCode: "definition-changed"`. Which
    fields changed is in the warning: `instant-mcp serve: warning: the tool "x" changed at the
    MCP server since it was pinned (description)`. The library gives the same line to
    `CreateRuntimeOptions.notify`.
12. **The usage report has the column `Tool error` only when a log has one.** A report on an API
    is then unchanged. `--json` always has `errors.toolError`.
13. **The client is made in `src/lib`, not in `src/runtime`.** The core imports no agent protocol
    (`test/runtime-neutral.test.ts`). `RuntimeOptions` takes an `UpstreamClient`; the library
    entry, which already imports `src/transport`, makes the SDK's. A runtime wired without one
    refuses a tool of an MCP server with `request-rejected`, as before.
14. **A runtime has `close()`.** It ends the upstream session. Nothing else is held; for an API
    it does nothing.
15. **`validate` reads the output schema** of a pinned definition to check `response` paths, as it
    reads the documented response of an API operation. The output schema is never given to a
    client.
16. **`serve --manage` refuses `api.mcp`** (`mcp-upstream-not-managed`). 178 decided that the
    manager is for an API; until now the stop in `serve` enforced it.
17. **The caller's subject is not passed on** (177, decision 5): one credential and one session
    for the deployment.

## Published types that change

For the release notes. All in the library entry (`docs/library.md`):

- `McpOperation` gains `pinned` (`PinnedDefinition`, new), and now has `outputSchema` when the
  definition has one.
- `OperationResult.errorCode` gains `definition-changed`, `upstream-refused`, `upstream-http`,
  `upstream-error`, `response-too-large`, `upstream-session-ended`, `upstream-protocol` and
  `upstream-unsupported`. A result of a tool of an MCP server has neither `status` nor
  `errorCode`, and `ok: false` when the tool marked it as an error.
- `ToolCallLogEntry.outcome` gains `tool-error`.
- `CreateRuntimeOptions` gains `notify`; a runtime gains `close()`.
- A runtime for `api.mcp` now calls: before, every call answered `request-rejected`.
- `validate --json` no longer has the warning `mcp-upstream-not-served`; `stats --json` has
  `errors.toolError`.

## Not done

- The how-to guide, `SECURITY.md`, the README's status table, the roadmap, and one real server
  run by hand (#180). `docs/configuration.md`, `docs/library.md`, `docs/json-output.md`,
  `docs/architecture.md`, `docs/how-to/read-the-logs.md` and `docs/how-to/fix-common-errors.md`
  say what this step changes.
- `structuredContent` with an output schema, images and audio (137, "What waits").
- A session for each person, and `credentials.type: person` with `api.mcp`.
- The Lambda adapter does not end the upstream session when an instance is frozen: the upstream
  forgets it in its own time, and the next call starts another.
- An input schema with a property named `__proto__`: the validator does not see that property, so
  a value for it is checked as any property the schema does not name.
