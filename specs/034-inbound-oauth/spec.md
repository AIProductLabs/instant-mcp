# Feature Specification: Inbound OAuth for the HTTP transport (MCP authorization)

**Feature Branch**: `fv/34-work` (issue AIProductLabs/instant-mcp#34)

**Created**: 2026-12-06

**Status**: Implemented, except the record of connecting Claude and ChatGPT to a deployed instance
(see "Not verified")

**Input**: "Hosted chat clients add an MCP server by URL and expect to sign in with OAuth; many
give no way to paste a static header. Instant MCP validates access tokens. It does not issue them.
Sign-in, consent, client registration and token issuance belong to an authorization server the
operator already has."

Checked against the MCP authorization specification, version `2025-11-25`, which is the version
`@modelcontextprotocol/sdk` 1.32 implements. Checked again against `2026-07-28` in
[133-mcp-authorization-2026-07-28](../133-mcp-authorization-2026-07-28/spec.md).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A signed-in caller reaches the tools (Priority: P1)

An operator sets `server.auth.type: oauth` with the issuer of their identity provider and this
server's URL as the audience. A client that presents an access token the issuer signed for this
server lists and calls tools. Every other request to `/mcp` reaches neither a tool nor the
upstream API.

**Independent Test**: `test/cli-oauth.test.ts`, `test/transport/oauth.test.ts`.

**Acceptance Scenarios**:

1. **Given** a token signed by the issuer for this audience, **When** an MCP client connects,
   **Then** it can list and call tools.
2. **Given** no token, **When** `/mcp` is requested, **Then** the answer is 401 with
   `WWW-Authenticate: Bearer resource_metadata="..."`.
3. **Given** a token that is expired, from another issuer, for another audience, signed by another
   key, unsigned (`alg: none`), or signed with a shared-secret algorithm, **When** it is
   presented, **Then** the answer is 401 with `error="invalid_token"`.
4. **Given** `requiredScopes` and a valid token without one of them, **When** it is presented,
   **Then** the answer is 403 with `error="insufficient_scope"` and the scopes named.

### User Story 2 - A client finds where to sign in (Priority: P1)

**Independent Test**: `test/cli-oauth.test.ts` ("protected resource metadata"),
`test/transport/oauth.test.ts`.

**Acceptance Scenarios**:

1. **Given** `server.auth.type: oauth`, **When** `GET /.well-known/oauth-protected-resource` or
   the same path followed by the path of the server's URL is requested without a token, **Then**
   the answer is the RFC 9728 document naming the configured resource, issuer and scopes.
2. **Given** any refusal, **When** the `WWW-Authenticate` header is read, **Then** its
   `resource_metadata` is the URL of that document.

### User Story 3 - The access token goes no further (Priority: P1)

**Independent Test**: `test/cli-oauth.test.ts`.

**Acceptance Scenarios**:

1. **Given** an authenticated call, **When** the upstream request is inspected, **Then** it
   carries the upstream credential and contains the access token nowhere.
2. **Given** an authenticated call, **When** the log line is read, **Then** it carries the token's
   subject and no other part of the token.
3. **Given** a caller that passes the token as a tool argument, **When** the call is logged and
   answered, **Then** both show `[REDACTED]`.

### User Story 4 - Keys are fetched safely and follow rotation (Priority: P1)

**Independent Test**: `test/transport/oauth.test.ts` ("discovery", "key refresh"),
`test/cli-oauth.test.ts` ("key rotation").

**Acceptance Scenarios**:

1. **Given** the issuer replaces its signing key, **When** a token signed with the new key
   arrives, **Then** it is accepted without a restart.
2. **Given** tokens naming key ids that do not exist, **When** many arrive, **Then** the keys are
   downloaded at most once per interval.
3. **Given** an issuer or `jwks_uri` on plain http or a private address, **When** `serve` starts
   without `allowPrivateNetwork`, **Then** it exits 1 and sends nothing.
4. **Given** an issuer whose metadata names another issuer, is missing, redirects, or is too
   large, **When** `serve` starts, **Then** it exits 1 with the URL and the reason.

### User Story 5 - An operator can set it up from the documentation (Priority: P2)

**Independent Test**: review of `docs/how-to/sign-in-with-oauth.md`.

## Requirements *(mandatory)*

- **FR-001**: The configuration MUST accept `server.auth` with `type: oauth`, `issuer`,
  `audience`, and optionally `resource`, `requiredScopes` and `allowPrivateNetwork`. It holds no
  secret. `type: bearer` MUST keep working unchanged.
- **FR-002**: The server MUST serve OAuth Protected Resource Metadata (RFC 9728) without
  authentication, with `resource`, `authorization_servers` and, when configured,
  `scopes_supported`.
- **FR-003**: A request to `/mcp` without a valid token MUST be answered 401 with a
  `WWW-Authenticate: Bearer` header carrying `resource_metadata`, and `scope` when scopes are
  required, before the body is read.
- **FR-004**: A token MUST be accepted only when its signature verifies against a key published by
  the issuer, its `iss` equals the configured issuer, it carries an `exp` that has not passed, and
  its `aud` contains the configured audience.
- **FR-005**: Only public-key signature algorithms MUST be accepted. `none` and HMAC algorithms
  MUST be refused.
- **FR-006**: A valid token that lacks a required scope MUST be answered 403 with
  `error="insufficient_scope"` and the required scopes in `scope`.
- **FR-007**: The access token MUST NOT be sent to the upstream API, logged, or returned. The
  token's subject MUST be added to the per-call log line.
- **FR-008**: The issuer's metadata and keys MUST be fetched over https only, with the private
  network check used for upstream requests, without following redirects, and with a size and a
  time limit. `allowPrivateNetwork` under `server.auth` is the only way to lift the https and
  address rules.
- **FR-009**: Keys MUST be cached, downloaded again when a token names an unknown key, and not
  downloaded more often than a minimum interval because of unknown keys.
- **FR-010**: `serve` over HTTP MUST exit 1 when the issuer's metadata or keys cannot be read.
  `validate` and `serve` over stdio MUST NOT contact the issuer.
- **FR-011**: With `type: oauth` the host MAY be a non-loopback address, as with `type: bearer`.
- **FR-012**: The documentation MUST contain one worked example with a named identity provider,
  the settings other providers need, what each client needs for registration, and which clients
  were tested.
- **FR-013** (added for #90): The documentation MUST state that every token the issuer gives for
  the audience is accepted, tell the reader to restrict sign-in at the identity provider before
  the server is reachable, with the steps for the worked example's provider, and give a check
  with an account that must be refused. `SECURITY.md` MUST name this as the operator's
  responsibility.
- **FR-014** (added for #90): `serve` over HTTP with `type: oauth` and no `requiredScopes` MUST
  print one line on stderr saying that every token for the audience is accepted.

## Decisions on the issue's open points

- **Per-operation scopes (a separate write scope): later.** Authentication runs before the request
  body is read, so that an unauthenticated caller cannot make the server read or parse anything.
  Which tool a request calls is in the body. A write scope therefore needs a second enforcement
  point inside the MCP server and a decision on what `tools/list` shows a caller without it. That
  is a design of its own and is left to a follow-up issue. This version has one `requiredScopes`
  for every request. Done since in [091-write-scope](../091-write-scope/spec.md): `writeScopes`.
- **One shared set of tools for every signed-in user: yes,** as the issue proposes.
- **Identity provider for the worked example: Auth0.** It has a free plan and supports both Client
  ID Metadata Documents and Dynamic Client Registration, and its issuer has the trailing slash the
  issue's example shows. The maintainer may prefer another; the provider-independent part of the
  guide does not change.
- **An allowlist of people in the configuration (`allowedSubjects`, `requiredClaims`), raised in
  #90: not added, proposed.** It would be a second place where access is decided, beside the
  identity provider, and the two can disagree. Subjects are opaque identifiers the operator has
  to look up at the provider anyway, and a required claim needs the provider to be set up to
  emit it, which is the same work as restricting sign-in there. The guide instead tells the
  operator to restrict sign-in at the provider and to check it. The maintainer's decision is
  recorded in #90.

## Not verified

- The acceptance item "a written record of connecting at least Claude and ChatGPT to a deployed
  instance" is **not done**. It needs a deployed instance, an identity provider tenant, and
  accounts with both clients. The Auth0 steps and the client and provider tables in the guide are
  taken from the vendors' documentation and are marked as untested there.

## Out of scope

An authorization server inside Instant MCP, per-user upstream credentials, per-user tool
allowlists, per-operation scopes, opaque tokens (token introspection), and logging of refused
requests.
