# Feature Specification: Inbound OAuth checked against MCP authorization 2026-07-28

**Feature Branch**: `fv/133-work` (issue AIProductLabs/instant-mcp#133)

**Created**: 2026-12-08

**Status**: Implemented, except the move to an SDK that speaks protocol revision 2026-07-28 (see
"Not done").

**Input**: "Inbound OAuth (`server.auth.type: oauth`) was checked against the MCP authorization
specification `2025-11-25`. The current revision is `2026-07-28`. Its changes are mostly on the
client and authorization-server side, but the resource server's behavior and the guide need a
pass."

Earlier work: [034-inbound-oauth](../034-inbound-oauth/spec.md).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A maintainer can see what the specification asks and whether it is met (Priority: P1)

**Independent Test**: review of [checklists/resource-server.md](checklists/resource-server.md).

**Acceptance Scenarios**:

1. **Given** the 2026-07-28 authorization pages and security considerations, **When** the
   checklist is read, **Then** every MUST and SHOULD on an MCP server is there, quoted, with a
   status and the place in the code or the reason it does not apply.
2. **Given** a requirement that was not met, **When** this change is merged, **Then** it is met
   and a test holds it.

### User Story 2 - A token with a broader scope is accepted (Priority: P1)

An identity provider gives `mcp:admin`, which by its own rules includes `mcp:tools`. The operator
requires `mcp:tools` and states the hierarchy. A token that carries only `mcp:admin` is accepted.

**Independent Test**: `test/transport/oauth.test.ts`, `test/config-server.test.ts`.

**Acceptance Scenarios**:

1. **Given** `impliedScopes` naming a broader scope and what it implies, in one or several steps,
   **When** a token carries the broader scope, **Then** it satisfies a requirement for the implied
   one.
2. **Given** the same configuration, **When** a token carries only a narrower scope, **Then** it
   does not satisfy a requirement for the broader one, and the answer is 403.
3. **Given** a hierarchy that refers to itself, **When** a token is checked, **Then** the check
   ends and grants nothing that is not stated.
4. **Given** no `impliedScopes`, **When** a token is checked, **Then** scopes are compared by name
   as before.
5. **Given** any hierarchy, **When** a challenge is sent, **Then** it names `requiredScopes` only.

### User Story 3 - The server never asks clients for a refresh token scope (Priority: P2)

**Independent Test**: `test/config-server.test.ts`.

**Acceptance Scenarios**:

1. **Given** `requiredScopes` containing `offline_access`, **When** the configuration is loaded,
   **Then** it is refused with the reason, so the scope reaches neither a challenge nor
   `scopes_supported`.

### User Story 4 - An operator sets up client registration from current information (Priority: P1)

**Independent Test**: review of `docs/how-to/sign-in-with-oauth.md`.

**Acceptance Scenarios**:

1. **Given** the guide, **When** the registration section is read, **Then** Client ID Metadata
   Documents come first and are named as the recommended way, Dynamic Client Registration is named
   as deprecated, and the order clients try them in is given.
2. **Given** the provider table, **When** a row is read, **Then** it says whether the provider
   supports each way and whether an administrator must act, with a source and the date it was
   read.

### User Story 5 - The revision is stated once (Priority: P2)

**Independent Test**: `test/docs-revision.test.ts`.

**Acceptance Scenarios**:

1. **Given** the documentation, **When** it is searched for the authorization revision, **Then**
   it is named in `docs/configuration.md` and nowhere else under `docs/` or in `README.md`, and it
   is the revision the checklist is for.

## Requirements *(mandatory)*

- **FR-001**: The repository MUST hold a checklist of the requirements revision 2026-07-28 places
  on a resource server, each with a status.
- **FR-002**: `server.auth` MUST accept `impliedScopes`, a map from a scope to a non-empty list of
  scopes it implies. A token MUST be treated as carrying every scope implied, directly or through
  other scopes, by a scope it carries. The default MUST be no hierarchy.
- **FR-003**: `impliedScopes` MUST NOT change what a challenge or the metadata names.
- **FR-004**: `requiredScopes` MUST refuse `offline_access`.
- **FR-005**: A configuration with `impliedScopes` MUST be refused by `instant-mcp env`, as with
  `requiredScopes`, because no variable can state it.
- **FR-006**: The guide MUST present Client ID Metadata Documents as the recommended registration
  method and Dynamic Client Registration as deprecated, with dated sources for each provider.
- **FR-007**: `docs/configuration.md` MUST state the revision the implementation was checked
  against, and no other page under `docs/` may state it.
- **FR-008**: The end-to-end OAuth tests MUST pass without a change to an existing test.

## Not done

- **The server does not speak protocol revision 2026-07-28.** The issue asks to check that the
  bundled SDK negotiates the new revision and to update it if needed. It does not: the newest
  `@modelcontextprotocol/sdk` (1.32.2) stops at 2025-11-25, and the revision is implemented by the
  2.x packages under other names. That move is a change to the transport and the server (no
  handshake, no sessions, `server/discover`, new required headers and result fields), not a
  version bump, and it is not an authorization change. It is left for an issue of its own. What
  happens today is tested: a 2026-07-28 request gets the same sign-in challenge, and with a valid
  token a 400 that names the revisions the server speaks.
- **`Origin` on a non-loopback address** (T-1 in the checklist) is unchanged from 2025-11-25 and
  is a transport question.
- **No provider or client was connected for this change.** The provider and client tables are
  from the vendors' documentation. What has been connected (Claude Desktop through Auth0 with
  Dynamic Client Registration, 2026-12-08) is recorded in the guide; Client ID Metadata Documents
  have not been tried with any provider. See #88.

## Out of scope

Per-operation scopes, an authorization server inside Instant MCP, and opaque tokens, as in
[034-inbound-oauth](../034-inbound-oauth/spec.md).
