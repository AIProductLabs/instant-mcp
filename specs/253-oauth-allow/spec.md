# Feature Specification: Who may call the server, with inbound OAuth

**Feature Branch**: `fv/253-work` (issue AIProductLabs/instant-mcp#253)

**Created**: 2026-12-23

**Status**: Implemented. Not tried with a hosted identity provider.

**Input**: "`server.auth.allow` exists for `type: upstream`. Accept it with `type: oauth` too,
compared with the claims of the verified access token."

Earlier work: [034-inbound-oauth](../034-inbound-oauth/spec.md),
[091-write-scope](../091-write-scope/spec.md) and
[136-per-person-upstream](../136-per-person-upstream/spec.md), which defined `allow`.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A server for one team (Priority: P1)

One identity provider serves a whole company and cannot refuse a person for one audience. The
operator names the organization, the group or the people that may call the server.

**Independent Test**: `test/transport/oauth.test.ts`, `test/cli-oauth-allow.test.ts`.

**Acceptance Scenarios**:

1. **Given** `allow.claims: { org_id: org_123 }`, **When** a token with that claim calls a tool,
   **Then** the call runs.
2. **Given** the same, **When** a genuine token without it sends any request, **Then** the answer is
   403 without `WWW-Authenticate`, and nothing is sent to the API.
3. **Given** `allow.claims: { groups: ops }`, **When** the token's `groups` is a list with `ops`,
   **Then** it is admitted; a list without it is not.
4. **Given** `subjects` and `claims`, **When** a token satisfies one only, **Then** it is refused.

### User Story 2 - A configuration that admits nobody by mistake is refused (Priority: P2)

**Independent Test**: `test/config-server.test.ts`, `test/serve-env.test.ts`.

1. **Given** an empty `allow`, list or map, or `anyone` beside another form, **When** the
   configuration is loaded, **Then** it is refused with the field and the reason.
2. **Given** a configuration with `allow`, **When** `instant-mcp env` is run, **Then** it is refused.

## Requirements *(mandatory)*

- **FR-001**: `type: oauth` MUST accept `allow` with `subjects`, `claims` and `anyone`, under the
  rules of `type: upstream`. Without it, behavior MUST be unchanged, the startup warning included.
- **FR-002**: Values MUST be compared exactly, type included, and only against the token's own
  members, after the token is verified.
- **FR-003**: A verified token that is not admitted MUST be answered 403 without a challenge,
  before its scopes are considered and before the body is read.
- **FR-004**: Each such refusal MUST produce one log entry, which MUST NOT hold the subject, a claim
  or the token.
- **FR-005**: `anyone: true` MUST admit every accepted token and MUST produce a startup warning.
- **FR-006**: `instant-mcp env` MUST refuse a configuration with `allow`.

## Decisions on the issue's open points

- **For a claim that is a list, containing the value is enough.** `groups` and `roles` are lists at
  most providers, and nobody can write down the exact list of every member. Equality with the whole
  list could not be written in any case, since a value in `allow.claims` is one text, number or
  boolean. A member is compared exactly and by type; a text of several words is not a list.
- **`type: upstream` is unchanged.** It keeps the scalar claims of an identity only.
- **No `WWW-Authenticate` on the 403.** RFC 6750 has no error code for this case, and
  `insufficient_scope` starts a step-up that would end in the same refusal.
- **`allow` is checked before the scopes,** for the same reason.
- **The log entry is a `tool-call` line without a tool.** The execution logger is the one log that
  `serve`, `--log-file`, Lambda and the library share. The request is refused before its body is
  read, so the line cannot say what it asked for. `stats` skips it, since it names no operation.
- **The warning about missing `requiredScopes` is not printed with `subjects` or `claims`:** it says
  that every token is accepted, which is then untrue.

## Out of scope

Different tools for different callers, alternatives between claims, several values for one claim,
and any effect on `type: bearer` or stdio.
