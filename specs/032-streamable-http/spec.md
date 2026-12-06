# Feature Specification: Streamable HTTP transport and health endpoint

**Feature Branch**: `fv/32-work` (issue AIProductLabs/instant-mcp#32)

**Created**: 2026-12-06

**Status**: Implemented

**Input**: "Instant MCP only speaks MCP over stdio, so it can only be used by a client that starts
it as a local process. Add `serve --transport http` with the MCP SDK's Streamable HTTP server
transport, stateless, with `POST /mcp` and `GET /healthz`, bound to loopback only until inbound
authentication exists."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Reach the same tools by URL (Priority: P1)

An operator runs `instant-mcp serve --config <path> --transport http` and gives an MCP client the
URL `http://127.0.0.1:<port>/mcp`. The client lists and calls the same tools, with the same
results, as over stdio.

**Independent Test**: `test/e2e/serve.test.ts` runs the same assertions against the built CLI over
stdio and over Streamable HTTP with the SDK clients, and compares what the two returned.

**Acceptance Scenarios**:

1. **Given** the pet store configuration, **When** a client connects over Streamable HTTP,
   **Then** `tools/list` and `tools/call` return what they return over stdio.
2. **Given** no transport option and no `server` section, **When** `serve` runs, **Then** it uses
   stdio exactly as before.
3. **Given** `--port`, `PORT`, and `server.port`, **When** `serve` runs over HTTP, **Then** the
   command line wins over the environment, which wins over the file; the default is 3000.
4. **Given** a tool call over HTTP, **When** it is logged, **Then** stderr carries the same JSON
   line as over stdio plus `requestId`, and never a request header or body.

### User Story 2 - An unauthenticated server is never exposed (Priority: P1)

**Independent Test**: `test/transport/http.test.ts`, `test/cli-http.test.ts`, and
`test/e2e/serve.test.ts`.

**Acceptance Scenarios**:

1. **Given** `--host 0.0.0.0` (or any address that is not loopback, on the command line or in
   `server.host`), **When** `serve` runs over HTTP, **Then** it exits 1 without listening and the
   message names the rule.
2. **Given** a request whose `Origin` header names another site, **When** it arrives, **Then** it
   is answered 403 and no tool runs.
3. **Given** a request whose `Host` header names another host, **When** it arrives, **Then** it is
   answered 403 and no tool runs.
4. **Given** a request body over the size cap, **When** it arrives, **Then** it is answered 413.
5. **Given** a request that outlasts the request timeout, **When** the timeout passes, **Then** it
   is answered 504.

### User Story 3 - Operate the server (Priority: P2)

**Independent Test**: `test/e2e/serve.test.ts` and `test/transport/http.test.ts`.

**Acceptance Scenarios**:

1. **Given** the upstream API is unreachable, **When** `GET /healthz` is requested, **Then** it
   answers 200 with the version and tool count.
2. **Given** a slow tool call in flight, **When** the process receives SIGTERM, **Then** the call
   finishes, new connections are refused, and the process exits 0.
3. **Given** a call that is still running after the shutdown grace period, **When** the period
   ends, **Then** its connection is closed and the process still exits 0.
4. **Given** any path other than `/mcp` and `/healthz`, **When** it is requested, **Then** the
   answer is 404.

## Requirements *(mandatory)*

- **FR-001**: `serve` MUST accept `--transport stdio|http` (default `stdio`), `--host` (default
  `127.0.0.1`), and `--port` (default 3000, also read from `PORT`). The configuration file MUST
  accept the same settings under `server`.
- **FR-002**: The HTTP transport MUST use the MCP SDK's Streamable HTTP server transport and serve
  the same runtime (catalog, policy, executor) as stdio.
- **FR-003**: The HTTP transport MUST be stateless: no session id, no state kept between requests,
  no server-initiated stream.
- **FR-004**: `POST /mcp` MUST serve MCP. `GET /healthz` MUST answer 200 with the version and tool
  count without contacting the upstream API. Every other path MUST be 404.
- **FR-005**: Without inbound authentication the server MUST refuse to bind to an address that is
  not loopback, exit 1, and name the rule. There MUST NOT be an option that turns this off.
- **FR-006**: Every request MUST have its `Host` header, and its `Origin` header when present,
  checked against the loopback names and the bound address; other values MUST be answered 403.
- **FR-007**: The request body size and the time to answer a request MUST be bounded.
- **FR-008**: Each tool call MUST produce the same one-line JSON record on stderr as over stdio,
  plus the request id. Request headers and bodies MUST NOT be logged.
- **FR-009**: On SIGTERM the server MUST stop accepting connections, let requests in flight finish
  within a bounded time, and exit 0.
- **FR-010**: stdio behavior MUST NOT change.

## Out of scope

Inbound authentication (#33, #34), TLS termination, the legacy HTTP+SSE transport, CORS headers
for browser-based clients, and the container image (#36).
