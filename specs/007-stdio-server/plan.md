# Implementation Plan: stdio MCP server and `serve`/`validate` commands

**Branch**: `fv/7-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

Add `src/runtime` (wiring and the invocation path), `src/transport` (an MCP `Server` built from the
runtime plus a stdio `TransportAdapter`), and the `serve` and `validate` CLI commands. An
end-to-end test runs the built CLI over stdio with the SDK client.

## Technical Context

**Language/Version**: TypeScript 5.9, Node.js ≥ 22.12 (ESM)
**Primary Dependencies**: `@modelcontextprotocol/sdk` (already a dependency): low-level `Server`,
`StdioServerTransport`; `Client` and `StdioClientTransport` in tests. No new dependencies.
**Testing**: Vitest. The e2e test compiles `dist/` in `beforeAll` (CI runs `npm test` before
`npm run build`) and uses the executor test helper's HTTP server on 127.0.0.1 with
`allowPrivateNetwork: true`.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. Only catalog tools are listed or callable; policy is re-evaluated on every call; annotations are not consulted. |
| II. Fixed, validated upstream destinations | Compliant. Unchanged executor; unknown arguments (`baseUrl`, `url`, ...) are rejected before it; e2e asserts every request stays on the configured origin. |
| III. Secrets out of config, logs, output | Compliant. Logs are the executor's redacted entries on stderr; startup and error messages carry names and paths only; e2e asserts the token is absent from stderr. |
| IV. Small internal interfaces | Compliant. `OperationExecutor`, `TransportAdapter`; existing `ApiDescriptionSource`, `PolicyProvider`. |
| V. Portable core on the official SDK | Compliant. The runtime has no transport code; the server uses the official SDK. |
| VI. Safety boundaries are tested | Compliant. Allowlist, write opt-in, policy re-check, and origin pinning are tested through the protocol. |

No deviations.

## Design decisions

- **Flat arguments on the wire.** The catalog (#5) advertises one argument per parameter, qualified
  as `<in>.<name>` on a clash, and `docs/configuration.md` documents that. The executor (#6)
  validates a grouped shape. The runtime maps flat to grouped through the catalog's bindings and
  rejects unknown names there, since grouping would otherwise drop them. Value errors from the
  executor name the grouped location (for example `/query/limit`); that wording can be aligned
  later without changing behavior.
- **Unknown tools are a protocol error** (`InvalidParams`), as the SDK's own `McpServer` does.
  The message does not distinguish "not allowlisted" from "write not allowed" from "absent".
- **Policy denial of a listed tool is a tool error** (`request-rejected`), because the tool exists
  but policy now refuses it.
- **Low-level `Server`, not `McpServer`.** Tool schemas are JSON Schema from the catalog, not Zod.
- **stdin end closes the server.** `StdioServerTransport` does not watch for end of input; the
  adapter does, so the process exits when the client goes away.
- **`run` became async** and takes injectable dependencies (`env`, `cwd`, `transport`) for tests.

## Project Structure

```text
src/runtime/
├── index.ts
└── runtime.ts          # createRuntime, Runtime.callTool, groupArguments
src/transport/
├── index.ts
├── server.ts           # createMcpServer, toMcpTool
└── stdio.ts            # TransportAdapter, StdioTransportAdapter
src/cli/
├── main.ts             # async entry point
└── run.ts              # serve and validate commands
test/runtime.test.ts
test/cli.test.ts
test/e2e/stdio.test.ts
```
