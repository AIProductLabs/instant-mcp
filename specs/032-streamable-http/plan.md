# Implementation Plan: Streamable HTTP transport and health endpoint

**Branch**: `fv/32-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

Add `HttpTransportAdapter` in `src/transport` next to `StdioTransportAdapter`, a `server` section
in the configuration, and `--transport`, `--host`, and `--port` on `serve`. The adapter owns a
`node:http` server, applies the loopback rule, the header checks, and the limits itself, and hands
`POST /mcp` to the SDK's `StreamableHTTPServerTransport` in stateless JSON mode. The runtime and
`createMcpServer` are unchanged.

## Technical Context

**Language/Version**: TypeScript 5.9, Node.js ≥ 22.12 (ESM)
**Primary Dependencies**: `@modelcontextprotocol/sdk` (already a dependency):
`StreamableHTTPServerTransport`; `StreamableHTTPClientTransport` in tests. `node:http`,
`node:async_hooks`. No new dependencies.
**Testing**: Vitest. The adapter is tested in process against a runtime with a stub executor. The
CLI is tested in process on port 0. The end-to-end test spawns the built CLI over both transports.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. Both transports serve the same catalog and call `Runtime.callTool`, which re-checks policy. |
| II. Fixed, validated upstream destinations | Compliant. Unchanged executor. The end-to-end assertions on origin pinning run over both transports. |
| III. Secrets out of config, logs, output | Compliant. Request headers and bodies are never logged; errors from request handling carry fixed messages. The server binds only to loopback while it has no inbound authentication, so the upstream credential is not usable from a network. Inbound and upstream authentication stay separate: no inbound header is forwarded. |
| IV. Small internal interfaces | Compliant. The adapter takes a `createServer` function and the values `/healthz` reports. |
| V. Portable core on the official SDK | Compliant. Streamable HTTP through the official SDK, stateless, one configuration schema. |
| VI. Safety boundaries are tested | Compliant. The loopback rule, `Host` and `Origin` checks, body cap, and timeout each have tests for the allowed and the refused path. |

No deviations.

## Design decisions

- **A server per request.** In stateless mode the SDK transport handles one request, and an SDK
  `Server` connects to one transport. The adapter therefore takes `createServer` rather than a
  `Server`, and does not implement `TransportAdapter` (`serve(server)`), which stays as it is for
  stdio. The tool list is still built once, in the runtime.
- **JSON responses, no streams.** `enableJsonResponse` answers each POST with one JSON body. The
  current tools send no progress or other server-initiated messages, so `GET /mcp` (which would
  open a stream) and `DELETE /mcp` (which would end a session) are 405.
- **The adapter enforces the loopback rule,** not the CLI, so nothing that constructs it can skip
  the rule. A host name is resolved first and must resolve to loopback addresses only; the server
  then binds the resolved address, so the check and the bind cannot disagree. The option that
  relaxes the rule arrives with inbound authentication (#33, #34), not before.
- **`Host` and `Origin` are checked by the adapter** before any routing, `/healthz` included. The
  SDK's own option matches `Host` exactly, port included, which breaks port forwarding; the
  adapter compares host names and accepts any port. A missing `Origin` is allowed (non-browser
  clients do not send one); a present one must name a loopback host.
- **Limits.** Request body: 4 MiB, checked against `Content-Length` and again while reading.
  Request time: `http.timeoutMs` plus 5 seconds, so the upstream timeout fires first and the agent
  gets a tool error rather than a 504. Receiving a request: 30 seconds (15 for the headers). These
  are constants; they become settings if someone needs them.
- **Cancellation.** A request that is over (answered 504, client gone, or cut off at shutdown)
  closes its MCP server, and the SDK then aborts the `signal` it gave the `tools/call` handler.
  The handler passes that signal to `Runtime.callTool`, the executor, and `HttpClient.send`, which
  drops the upstream request and reports `cancelled`. Without this an upstream request outlives
  the shutdown grace period and keeps the process alive until its own timeout. The same path
  serves a `notifications/cancelled` from a stdio client.
- **The deadline starts before the body is read,** so a slow upload counts against it, and no
  MCP server is created for a request that is already over.
- **Allowed hosts are stored as `URL` writes them,** because that is how the `Host` and `Origin`
  headers are parsed: `[::ffff:127.0.0.1]` is `[::ffff:7f00:1]` there.
- **Request id.** A UUID per HTTP request, returned as `X-Request-Id` and kept in an
  `AsyncLocalStorage` for the duration of the request. The CLI's stderr logger adds it to the
  record. The runtime, executor, and `ExecutionLogEntry` are unchanged, and stdio records have no
  `requestId`. An id sent by the client is not used: it would be untrusted text in the log.
- **`PORT`.** Read only when the transport is HTTP, so a stray `PORT` cannot break stdio. It wins
  over `server.port` because hosts assign the port; `--port` wins over both.
- **`--host` and `--port` with stdio are usage errors** rather than ignored.
- **Port 0 is allowed** and picks a free port; the start line prints the real URL. Tests use it.
- **Shutdown.** SIGTERM and SIGINT close the listener and idle connections; requests in flight get
  10 seconds (most hosts send SIGKILL after 10 to 30), then their connections are closed. Exit code
  0 in both cases, with a stderr line when requests were cut off. Signal handlers are installed
  only for the HTTP transport.
- **The end-to-end test was renamed** from `test/e2e/stdio.test.ts` to `test/e2e/serve.test.ts`
  and parametrized over the transport. The stdio assertions are the same; only the expected start
  line now names the transport. One file keeps a single build of `dist/`.

## Project Structure

```text
src/transport/
├── http.ts              # HttpTransportAdapter, BindRefusedError, isLoopbackAddress
├── request-context.ts   # withRequestId, currentRequestId
└── index.ts
src/config/schema.ts     # server section, ServerSettings
src/cli/run.ts           # --transport, --host, --port, PORT, signals, requestId in logs
test/transport/http.test.ts
test/cli-http.test.ts
test/config-server.test.ts
test/e2e/serve.test.ts
```
