# Feature Specification: CORS on `/mcp` for MCP clients that run in a browser

**Feature Branch**: `fv/92-work` (issue AIProductLabs/instant-mcp#92)

**Created**: 2026-12-06

**Status**: Implemented. What was not verified is listed under "Not verified" in
[plan.md](plan.md).

**Input**: "A client that runs in a browser page (the MCP Inspector in direct mode, web-based
playgrounds) sends a preflight `OPTIONS /mcp` before the real request. With `server.auth` set, the
preflight is answered `401`, because it carries no `Authorization` header, and no response from
`/mcp` has CORS headers. Such clients cannot connect."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A page on a listed origin connects (Priority: P1)

An operator lists the origin of a web page in `server.cors.allowedOrigins`. A client in that page
completes the preflight, receives the `401` challenge and can read its `WWW-Authenticate` header,
and lists and calls tools once it sends a token.

**Independent Test**: the `curl` commands in `docs/how-to/connect-from-a-browser.md`.

**Acceptance Scenarios**:

1. **Given** a listed origin, **When** it sends `OPTIONS /mcp` without a token, **Then** the answer
   is `204` with the origin in `Access-Control-Allow-Origin`, and the authenticator is not asked.
2. **Given** a listed origin, **When** it posts without a token, **Then** the `401` carries
   `Access-Control-Allow-Origin` and exposes `WWW-Authenticate`.
3. **Given** a listed origin and a token, **When** the SDK client connects under a browser's rules,
   **Then** it lists and calls tools.

### User Story 2 - A page on any other origin is refused (Priority: P1)

A page whose origin is not listed gets no CORS header on any response, so the browser withholds
the response from it.

### User Story 3 - Nothing changes unless it is configured (Priority: P1)

With no origin listed, every response has the headers it had before, and `OPTIONS /mcp` is answered
as before.

### User Story 4 - DNS rebinding stays blocked (Priority: P1)

On a loopback address, a listed origin is accepted by the `Origin` check. The `Host` check is
unchanged, and every other foreign origin is still answered `403`.

## Requirements *(mandatory)*

- **FR-001**: `server.cors.allowedOrigins` MUST be a list of origins, default empty. An entry MUST
  be an http or https origin written as a browser sends it; `*`, `null`, and a `*` anywhere in an
  entry MUST be rejected, with or without `server.auth`.
- **FR-002**: For a listed origin, `OPTIONS /mcp` MUST be answered `204` before authentication with
  `Access-Control-Allow-Origin` (the origin), `Access-Control-Allow-Methods: POST`,
  `Access-Control-Allow-Headers` (the headers the SDK client sends), and `Access-Control-Max-Age`.
- **FR-003**: Every other response from `/mcp` to a listed origin, including `401` and `403` from
  authentication, MUST carry `Access-Control-Allow-Origin`, `Vary: Origin`, and
  `Access-Control-Expose-Headers: WWW-Authenticate, x-request-id`.
- **FR-004**: A request from an origin that is not listed MUST get no `Access-Control-` header.
- **FR-005**: `Access-Control-Allow-Credentials` and `Access-Control-Allow-Origin: *` MUST never be
  sent from `/mcp`.
- **FR-006**: On a loopback address a listed origin MUST be accepted by the `Origin` check, and
  the `Host` check MUST apply as before. A request refused by either check MUST get no
  `Access-Control-` header.
- **FR-007**: With no origin listed, responses MUST be what they were.
- **FR-008**: `server.cors` MUST NOT be settable from the environment or the command line.
- **FR-009**: `serve` MUST print the listed origins at startup, and a line saying that no token is
  required when `server.cors` is set without `server.auth`.

## Out of scope

CORS on `/healthz`; answering a preflight on the protected resource metadata; the
`Access-Control-Allow-Private-Network` header.
