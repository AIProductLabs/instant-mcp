# Feature Specification: A separate OAuth scope for write operations

**Feature Branch**: `fv/91-work` (issue AIProductLabs/instant-mcp#91)

**Created**: 2026-12-09

**Status**: Implemented. Not tried with a hosted identity provider or with Claude or ChatGPT (see
"Not done").

**Input**: "With inbound OAuth (#86), `requiredScopes` applies to every request. An operation with
`allowWrite: true` can be called by every signed-in person. [...] When set, a token needs these
scopes, in addition to `requiredScopes`, to call a tool whose operation is a write."

Earlier work: [034-inbound-oauth](../034-inbound-oauth/spec.md), which deferred this, and
[133-mcp-authorization-2026-07-28](../133-mcp-authorization-2026-07-28/spec.md).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Everyone reads, some people write (Priority: P1)

An operator exposes read operations and one write to a team. Everyone signs in through the
identity provider. Only the people the provider gives `mcp:write` can call the write tool.

**Independent Test**: `test/cli-oauth-write-scope.test.ts`.

**Acceptance Scenarios**:

1. **Given** `writeScopes: [mcp:write]` and a token without that scope, **When** it calls a read
   tool, **Then** the call runs.
2. **Given** the same token, **When** it calls a tool whose operation is a write, **Then** the
   answer is HTTP 403 with `WWW-Authenticate: Bearer error="insufficient_scope"` and a `scope`
   that names the required scopes and the write scopes, and nothing is sent to the API.
3. **Given** a token that carries the write scopes, directly or through `impliedScopes`, **When**
   it calls the write tool, **Then** the call runs.
4. **Given** no `writeScopes`, **When** any accepted token calls a write tool, **Then** the call
   runs, as before.
5. **Given** a batch with a read call and a write call from a token without the scope, **When**
   it is sent, **Then** the whole request is answered 403 and neither call runs.

### User Story 2 - A client can ask for the missing scope (Priority: P1)

**Independent Test**: `test/cli-oauth-write-scope.test.ts`, `test/transport/oauth.test.ts`.

**Acceptance Scenarios**:

1. **Given** a token without the write scope, **When** it lists the tools, **Then** the list is
   the same as for any caller, write tools included.
2. **Given** `writeScopes`, **When** the protected resource metadata is read, **Then**
   `scopes_supported` lists the required scopes and then the write scopes.
3. **Given** `writeScopes`, **When** a request has no token or lacks a required scope, **Then**
   the challenge names `requiredScopes` only, as before.

### User Story 3 - The operator sees who was refused (Priority: P2)

**Independent Test**: `test/cli-oauth-write-scope.test.ts`.

**Acceptance Scenarios**:

1. **Given** a refused call to a write tool, **When** the log is read, **Then** there is one line
   with the tool, its operation, `outcome: "rejected"`, `errorCode: "insufficient-scope"`, the
   request id and the token's subject, and no part of the token.

### User Story 4 - A configuration that cannot work is refused (Priority: P2)

**Independent Test**: `test/config-server.test.ts`, `test/serve-env.test.ts`.

**Acceptance Scenarios**:

1. **Given** `writeScopes` with `type: bearer`, a scope named twice, `offline_access`, or a scope
   that is also in `requiredScopes`, **When** the configuration is loaded, **Then** it is refused
   with the field and the reason.
2. **Given** a configuration with `writeScopes`, **When** `instant-mcp env` is run, **Then** it is
   refused, because no variable states it.

## Requirements *(mandatory)*

- **FR-001**: `server.auth` with `type: oauth` MUST accept `writeScopes`, a list of scope names.
  The default MUST be none, and behavior without it MUST be unchanged.
- **FR-002**: With `writeScopes`, a `tools/call` that names a tool whose operation is a write MUST
  be refused unless the token carries every scope in `requiredScopes` and in `writeScopes`,
  counting `impliedScopes`.
- **FR-003**: The refusal MUST be HTTP 403 with `WWW-Authenticate: Bearer` carrying
  `error="insufficient_scope"`, `error_description`, `scope` (the required scopes, then the write
  scopes) and `resource_metadata`. No upstream request may be made.
- **FR-004**: A token without the write scopes MUST be able to list the tools and call every tool
  whose operation is a read.
- **FR-005**: `tools/list` MUST be the same for every caller.
- **FR-006**: `scopes_supported` MUST list the write scopes. The challenge of a 401, and of a 403
  for a missing required scope, MUST name `requiredScopes` only.
- **FR-007**: A refused call MUST produce one log entry that names the tool and the subject and
  holds no token.
- **FR-008**: The rule MUST also hold inside the MCP server built for the request: a call to a
  write tool for a caller found to lack the scopes MUST NOT reach the executor.
- **FR-009**: `writeScopes` MUST refuse `offline_access`, a repeated scope, and a scope that is in
  `requiredScopes`. It MUST NOT be accepted with `type: bearer`.
- **FR-010**: `instant-mcp env` MUST refuse a configuration with `writeScopes`.

## Decisions on the issue's open points

- **The name: `writeScopes`,** as the issue proposes. It sits next to `requiredScopes` and reads
  the same way.
- **HTTP 403, not a tool error.** The authorization specification (revision 2026-07-28, "Runtime
  Insufficient Scope Errors") says that for "a request with an access token with insufficient
  scope during runtime operations, the server SHOULD respond with" HTTP 403 and a
  `WWW-Authenticate` header with `error="insufficient_scope"`, `scope` and `resource_metadata`.
  Its step-up flow starts from that header. A tool error would reach the model as text, and no
  client could act on it. The page was read again on 2026-12-09.
- **`tools/list` shows every tool to every caller.** A client can only step up for a tool it can
  see; the list stays one per deployment, so it can be cached and its size is the one `validate`
  reports; and the list is not a secret, since the refusal is at the call. The cost is that a
  person without the scope is offered a tool that will ask them to sign in again or fail.
- **The challenge names the required scopes and the write scopes together.** The specification
  asks for "the scopes needed to satisfy the current operation", and a write needs both. A client
  that asks for exactly what the challenge names, without adding what it already had, then gets a
  token that passes both checks.
- **The 401 does not name the write scopes.** People who never write are not asked for a scope
  they do not need, which is the specification's least-privilege order: the 401 for basic use,
  more through step-up. `scopes_supported` lists them because the issue asks for it and a client
  uses that list only when the 401 names no scope.

## Not done

- **No identity provider and no client was connected.** The tests run against a local
  authorization server. Whether Claude or ChatGPT performs the step-up on a 403 is not known, and
  the guide says so. See #88.
- **No scope per operation.** There are two classes, read and write, as the issue asks.

## Out of scope

A tool list that differs per caller, scopes per operation or per tag, and any effect on
`type: bearer` or stdio.
