# Implementation Plan: Calls to an MCP upstream

**Spec**: [spec.md](spec.md)

## Layout

```text
src/mcp-upstream/      no SDK
  verify.ts            DefinitionCheck: when the list is asked for, what is refused
  result.ts            renderToolResult: a result as text; shaping; the size limit
  executor.ts          McpExecutor: arguments, the comparison, tools/call, the log line
  source.ts            operationOf: `pinned` and `outputSchema` on the operation
  types.ts             `upstream-unsupported`; UpstreamToolResult.redact
src/transport/upstream/client.ts   a task or a request for input; `redact`
src/openapi/types.ts   PinnedDefinition; McpOperation.pinned
src/executor/          the new error codes; the outcome `tool-error`; describeErrors exported
src/runtime/runtime.ts RuntimeOptions.upstreamClient and .notify; the executor of the mcp
                       kind; Runtime.checkUpstream and .close; check/close by kind
src/lib/runtime.ts     makes McpUpstreamClient for api.mcp; CreateRuntimeOptions.notify
src/cli/run.ts         serve starts: one comparison, not waited for; close when it stops;
                       --manage refuses api.mcp; validate no longer warns
src/cli/response-check.ts   paths against the output schema of a pinned definition
src/stats/             the outcome `tool-error`; errors.toolError; the column
test/mcp-upstream/verify.test.ts, result.test.ts, executor.test.ts
test/mcp-serve.test.ts
```

## How it fits

```text
MCP client ─ tools/call ─▶ transport ─▶ Runtime.callTool
                                         ├ policy (unchanged): listed, write allowed
                                         └ executorByKind ─▶ McpExecutor.execute
   1. has a pin?                 no  → request-rejected
   2. arguments match the pinned schema?   no → invalid-arguments        nothing sent
   3. DefinitionCheck.ensure(name)
        refused before?          yes → definition-changed                nothing sent
        compared within verifySeconds?   yes → go on
        else one tools/list for all who wait ─ compare every pinned tool
             changed or gone     → refused for the process; notify once
             cannot be fetched   → the error of the list
   4. UpstreamClient.callTool    one tools/call (a write never twice: #177)
   5. renderToolResult           text; shaped if JSON; cut at the limit; redacted again
   6. one log line               ok | tool-error | failed + errorCode
```

- One `AbortSignal` carries the caller's cancelling and the time limit of the call to the wait
  for a comparison and to the client. A `cancelled` from the client with the caller's signal
  still open is the time limit, and is reported as `timeout`.
- `DefinitionCheck` holds hashes only: the fingerprint and the seven field hashes of each listed
  operation. A changed tool is told by the names of the fields whose hashes differ.
- The comparison shares one promise. Every waiter attaches a handler, so a list that fails after
  its callers left is not an unhandled rejection.
- A validator is made for each input schema, lazily, and kept for the operation. Each has an Ajv
  of its own, so an `$id` in one schema is unknown to another, and none can load a schema.
- `src/mcp-upstream/executor.ts` and `src/transport/upstream` are imported dynamically, where
  `api.mcp` is found. A configuration with `api.openapi` loads neither.

## Constitution Check

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | Holds, tested. Policy is checked by the runtime before the executor, as for an API: an unlisted tool and a write without `allowWrite` are not tools and send nothing. The executor adds a refusal and no permission: a changed tool, and an operation without a pin, are not called. No annotation of the upstream is read. |
| II. Fixed, validated upstream destinations | Holds, tested. Every request is the client's (#177), to `api.mcp.url`; a test sends a URL, a host and header names as arguments and a second server receives nothing. Arguments are validated against the pinned schema first. The live definitions are compared by hash and never shown. |
| III. Secrets stay out of config, logs and output | Holds, tested. The client redacts the credential and the session id; text made from a result afterwards is redacted again. Log lines hold names, codes and sizes. The line about a changed tool holds names of fields. The caller's token is not sent upstream; tested through `serve` with inbound authentication. |
| IV. Small internal interfaces | Holds. `OperationExecutor` gains two optional members (`check`, `close`). No public extension point. |
| V. Portable core on the official SDK | Holds. The core takes an `UpstreamClient`; the SDK stays in `src/transport`. The upstream session is state of the process, as 137 states. |
| VI. Safety boundaries are tested | Holds. Allowed and refused cases for: the allowlist, the write rule, the pin (description, schema, annotations, removal, an unlisted tool, a definition put back), the destination, a write sent once, and redaction. |
| Operational constraints | A call is bounded in time and size. Nothing is cached but the time of the last comparison. A write is never sent twice. |
