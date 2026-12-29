# Feature Specification: Cookie parameters and the remaining parameter styles

**Feature Branch**: `fv/309-work` (issue AIProductLabs/instant-mcp#309)

**Created**: 2026-12-28

**Status**: Implemented

**Input**: "One style per place is supported: `simple` in a path or header, `form` in a query. The rest
are left out, or the operation is skipped when the parameter is required."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Call an operation whatever style its parameters have (Priority: P1)

**Independent Test**:
`npx vitest run test/property/parameters.property.test.ts test/executor/parameter-styles.test.ts`.

**Acceptance Scenarios**:

1. **Given** a parameter in any style the specification defines for its place, **Then** the value that
   is sent reads back as it was given, or the call is refused and nothing is sent.
2. **Given** a combination without a defined form, **Then** an optional parameter is left out and an
   operation that requires it is skipped, each with a warning that names it.
3. **Given** a parameter described with JSON `content`, **Then** the value is sent as JSON text.

### User Story 2 - Send a secret as a cookie (Priority: P1)

**Independent Test**: `npx vitest run test/cookie-credentials.test.ts`.

**Acceptance Scenarios**:

1. **Given** `credentials.type: cookie`, **Then** every request carries the cookie, and no result, error
   or log line has its value.
2. **Given** a cookie parameter with the credential's name, **Then** the agent is not offered it.
3. **Given** an answer with `Set-Cookie`, **Then** the next request carries the same cookies as before.

## Requirements *(mandatory)*

- **FR-001**: Query: `deepObject`, `spaceDelimited`, `pipeDelimited`, and `ssv`, `tsv` and `pipes` of
  Swagger 2.0. Path: `label` and `matrix`. Cookie: `form`. Any place: `content` with one JSON type.
- **FR-002**: What has no defined form MUST be refused, not guessed: when the description is read if it
  says so, otherwise when the call is made.
- **FR-003**: No argument may add or set another parameter, cookie or path segment.
- **FR-004**: `credentials.type: cookie` MUST have the rules of the other single values: `env` or
  `keychain`, a place in a list, redaction, the origin pin.
- **FR-005**: A credential's value that would start another cookie MUST NOT be sent, also when it
  changed after startup.
- **FR-006**: `init` and `serve --api` propose a cookie only when the operations take nothing else.

## Out of scope

- `cookies` in a call described by hand (`operations.<id>.request`).
- `ssv`, `tsv` and `pipes` in a path, a header or a form.
- `allowReserved`, and `content` that is not JSON.

## Success Criteria *(mandatory)*

- **SC-001**: A property test for each style that the value reads back as it was given.
- **SC-002**: A description that loaded before gives the same tools, and more when it had these styles.
