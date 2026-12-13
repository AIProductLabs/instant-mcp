# Feature Specification: Fixed, non-secret headers with every API request

**Feature Branch**: `fv/214-work` (issue AIProductLabs/instant-mcp#214)

**Created**: 2026-12-13

**Status**: Implemented

**Input**: "Some APIs need a fixed, non-secret header on every request, next to the credential: the
name of the client, the version of the app, or the version of the API. Instant MCP sends one
credential and has no setting for another header, so these APIs refuse every call."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Call an API that needs a token and a fixed header (Priority: P1)

An operator writes `api.headers: { X-Client-Name: my-agent }` beside `credentials`. Every tool call,
read or write, carries both.

**Independent Test**: `npx vitest run test/fixed-headers.test.ts`, "requests".

**Acceptance Scenarios**:

1. **Given** an API that refuses a request without a bearer token and the header, **When** a read
   and a write are called, **Then** both are answered with 200.
2. **Given** an operation with a header parameter of the same name, **Then** the tool does not offer
   it, also when it is required, and the fixed value is sent.
3. **Given** a redirect that leaves `api.baseUrl`, **Then** it is refused and the other address
   receives nothing.
4. **Given** `oauth2-client-credentials`, **Then** the token endpoint does not get the headers.

### User Story 2 - A header that must not be there is refused (Priority: P1)

The server does not start, and the error names the header and never its value.

**Independent Test**: the same file, "refused at startup".

### User Story 3 - Learn which header is missing (Priority: P2)

`validate` warns when an exposed operation needs several headers together and the configuration does
not send all of them.

**Independent Test**: the same file, "validate and env".

## Requirements *(mandatory)*

- **FR-001**: `api.headers` is an optional map of header names to strings.
- **FR-002**: Refused: `Authorization`; the header of `credentials.header`; the headers the HTTP
  client or the executor sets (including `Content-Type`, `Accept`, `Accept-Encoding`, `User-Agent`);
  a name that is not a header name or is given twice in another case; a value that is empty, has a
  line break or other character outside printable ASCII, or has a space at either end.
- **FR-003**: The headers go only to `api.baseUrl`, under the rules of the credential.
- **FR-004**: A header parameter of the same name, in any case, is removed from the tool.
- **FR-005**: The documentation says that the values are not secret. They are not redacted.
- **FR-006**: `validate` warns with the code `header-not-configured`, once for each set of headers.
  It does not warn when an alternative of the `security` list is met, when a call needs nothing, or
  when the operation needs a single header.
- **FR-007**: `env --config` refuses a file with `api.headers`: no variable states them.
- **FR-008**: `api.headers` is refused with `api.mcp`.
- **FR-009**: A configuration without `api.headers` behaves as before.

## Out of scope

- Two secrets in one request.
- `init` writing `api.headers`: it cannot know the value.

## Success Criteria *(mandatory)*

- **SC-001**: Each refused case has a test.
- **SC-002**: The tests that existed before pass unchanged.
