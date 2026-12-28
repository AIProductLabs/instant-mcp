# Feature Specification: Send an API key in the query, as an explicit choice

**Feature Branch**: `fv/266-work` (issue AIProductLabs/instant-mcp#266)

**Created**: 2026-12-28

**Status**: Implemented

**Input**: "Some APIs accept their key only as a query parameter. They cannot be used today: a key in
the query is deliberately unsupported, because URLs end up in logs."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Call an API that takes its key only in the query (Priority: P1)

An operator writes `credentials: { type: query, parameter: api_key, env: API_KEY }`. Every request
carries the key, and nothing Instant MCP writes or returns does.

**Independent Test**: `npx vitest run test/executor/query-credentials.test.ts`.

**Acceptance Scenarios**:

1. **Given** an API that repeats the URL, **Then** the key is `[REDACTED]` in the result, as it is and
   percent-encoded, and absent from the log.
2. **Given** a connection failure, a timeout or a refused redirect, **Then** the key is in neither the
   error nor the log.
3. **Given** a redirect to another origin, **Then** it is refused and that origin receives nothing.
4. **Given** a redirect within the API, **Then** the next request carries the key exactly once.

### User Story 2 - The agent cannot touch the key (Priority: P1)

**Independent Test**: `npx vitest run test/property/request.property.test.ts`, "a credential in the
query".

### User Story 3 - The risk is stated, and the type is never a default (Priority: P1)

`validate` warns. `init` and `serve --api` propose the type only when nothing else is offered.

**Independent Test**: `npx vitest run test/query-credentials.test.ts`.

## Requirements *(mandatory)*

- **FR-001**: `credentials.type: query` takes `parameter` and exactly one of `env` and `keychain`.
- **FR-002**: The key is added to the URL as it is sent. The URL that is logged, reported and used to
  resolve a redirect does not have it.
- **FR-003**: A query parameter of the same name is not an argument of any tool. A call whose arguments
  would still set it, through the keys of an exploded object, is refused before a request is sent.
- **FR-004**: Names are the same when a server could read them as the same: without regard to case, and
  as PHP reads them (`api.key`, `api_key[]`).
- **FR-005**: `validate` warns (`credential-in-url`) that the key is in the URL and that the API and any
  proxy in between may log it.
- **FR-006**: From a description, the type is proposed only when no selected operation takes a bearer
  token, OAuth, a header or HTTP Basic. Otherwise that is proposed, and the output says why it is
  better than the query parameter also offered.
- **FR-007**: A value with a control character is refused at startup, without being printed.
- **FR-008**: The type is refused with `api.mcp` and `api.graphql`.

## Out of scope

- Keys in a cookie, and two credentials at once.
- A form body field with the parameter's name: it is part of the body, not of the URL.
- What the API and proxies log. The documentation says so.

## Success Criteria *(mandatory)*

- **SC-001**: Tests prove the key absent from the log, from errors and from results that repeat the URL.
- **SC-002**: A property test shows that no argument changes, repeats or removes the parameter.
- **SC-003**: A description from which another credential was chosen before still gives that one.
