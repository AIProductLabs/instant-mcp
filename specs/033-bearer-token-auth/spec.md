# Feature Specification: Inbound authentication for the HTTP transport (static bearer token)

**Feature Branch**: `fv/33-work` (issue AIProductLabs/instant-mcp#33)

**Created**: 2026-12-06

**Status**: Implemented

**Input**: "A hosted Instant MCP server holds a credential for the upstream API. Anyone who can
reach its URL can use that credential through the tools, so the HTTP transport refuses to listen
beyond loopback until callers are authenticated. Add the simplest form: one shared secret that the
client sends as a bearer token."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Only callers with the token reach the tools (Priority: P1)

An operator sets `server.auth` and a token in the environment. A client that sends
`Authorization: Bearer <token>` lists and calls tools as before. Every other request to `/mcp` is
answered 401 and reaches neither a tool nor the upstream API.

**Independent Test**: `test/transport/http.test.ts` ("bearer token"), `test/cli-http.test.ts`
("bearer token"), `test/e2e/serve.test.ts`.

**Acceptance Scenarios**:

1. **Given** `server.auth`, **When** a request to `/mcp` has no `Authorization` header, a wrong
   token, another scheme, or the token in the query string, **Then** the answer is 401 with a
   `WWW-Authenticate: Bearer` header and no upstream request is made.
2. **Given** `server.auth`, **When** a request carries the token, **Then** it is served.
3. **Given** two configured variables, **When** a request carries the value of either, **Then** it
   is served.
4. **Given** `server.auth`, **When** `GET /healthz` is requested without a token, **Then** it
   answers 200 with the version and tool count and nothing else.

### User Story 2 - Listen beyond loopback (Priority: P1)

**Independent Test**: `test/transport/http.test.ts`, `test/cli-http.test.ts`,
`test/e2e/serve.test.ts`.

**Acceptance Scenarios**:

1. **Given** `server.auth` and a valid token, **When** `serve --transport http --host 0.0.0.0`
   runs, **Then** it listens.
2. **Given** no `server.auth`, **When** the host is not loopback, **Then** `serve` exits 1 as
   before, and the message names `server.auth`.

### User Story 3 - A weak or missing token stops startup (Priority: P1)

**Independent Test**: `test/transport/auth.test.ts`, `test/cli-http.test.ts`.

**Acceptance Scenarios**:

1. **Given** a token under 32 characters, **When** `serve` starts the HTTP transport, **Then** it
   exits 1 with a message that names the variable and does not print the value.
2. **Given** no listed variable is set, **When** `serve` starts the HTTP transport, **Then** it
   exits 1 and names the variables.
3. **Given** `instant-mcp token`, **When** it runs, **Then** it prints a new random token that
   `serve` accepts.

### User Story 4 - The token never appears in output (Priority: P2)

**Independent Test**: `test/cli-http.test.ts`, `test/transport/http.test.ts` ("redacts").

**Acceptance Scenarios**:

1. **Given** any of the requests above, **When** stderr and the responses are inspected, **Then**
   none contains the token.
2. **Given** a caller that passes the token as a tool argument, **When** the call is logged and
   answered, **Then** the log line and the tool result show `[REDACTED]`.
3. **Given** an authenticated call, **When** the upstream request is inspected, **Then** it
   carries the upstream credential and not the inbound token.

## Requirements *(mandatory)*

- **FR-001**: The configuration MUST accept `server.auth` with `type: bearer` and `env`, the name
  of an environment variable or a list of names. It MUST NOT accept the secret itself.
- **FR-002**: With `server.auth`, every request to `/mcp` MUST carry `Authorization: Bearer
  <token>` matching one of the configured tokens. The comparison MUST be constant-time. Other
  requests MUST be answered 401 with `WWW-Authenticate: Bearer` before the body is read.
- **FR-003**: A token in the query string or in any other header MUST NOT authenticate a request.
- **FR-004**: `/healthz` MUST stay open and MUST reveal only the version and tool count.
- **FR-005**: `serve` over HTTP MUST refuse to start when a token is shorter than 32 characters or
  when no listed variable is set. The message MUST NOT contain a token.
- **FR-006**: `instant-mcp token` MUST print a new random token of at least 32 characters.
- **FR-007**: The host MAY be a non-loopback address only when `server.auth` is configured.
- **FR-008**: The token MUST NOT appear in logs, error messages, or tool results, and MUST NOT be
  sent upstream.
- **FR-009**: Without `server.auth`, and over stdio, behavior MUST NOT change.
- **FR-010**: The documentation MUST show how to pass the header from Claude Code and other
  clients, and MUST state that a shared token identifies the deployment, not a person.

## Out of scope

OAuth (#34), per-user identity and permissions, rate limiting, TLS termination, and logging of
refused requests.
