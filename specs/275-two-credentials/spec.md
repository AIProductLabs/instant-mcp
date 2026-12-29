# Feature Specification: Send two secrets with one request

**Feature Branch**: `fv/275-work` (issue AIProductLabs/instant-mcp#275)

**Created**: 2026-12-28

**Status**: Implemented

**Input**: "One configuration sends one secret. Some APIs need two together, such as an API key and an
application key in separate headers."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Call an API that asks for two secrets (Priority: P1)

An operator writes `credentials` as a list. Every request carries every entry.

**Independent Test**: `npx vitest run test/executor/together-credentials.test.ts`.

**Acceptance Scenarios**, each for two headers, a bearer token and a header, a bearer token and a query
parameter, a header and a query parameter, and two query parameters:

1. **Given** an API that repeats what it was sent, **Then** both were sent and both are redacted from the
   result and absent from the log.
2. **Given** a redirect to another origin, **Then** it is refused and that origin receives nothing.
3. **Given** a connection failure, **Then** neither is in the error.
4. **Given** one without a value, **Then** nothing is sent and the error names it.

### User Story 2 - A mistake is found at startup (Priority: P1)

**Independent Test**: `npx vitest run test/together-credentials.test.ts`, "configuration".

### User Story 3 - `init` proposes the list (Priority: P2)

**Independent Test**: `npx vitest run test/together-credentials.test.ts`, "init".

1. **Given** a `security` requirement that names two schemes that can be sent, **Then** the file has the
   list as a comment, which loads once the variables are named.
2. **Given** one that names a scheme that cannot be sent, **Then** `init` names that scheme and writes no
   section, also with `--token-env`.

## Requirements *(mandatory)*

- **FR-001**: `credentials` is one section, as before, or a list of 2 to 8. An entry is `bearer`, `header`
  or `query`, with exactly one of `env` and `keychain`.
- **FR-002**: Two entries for the same header or query parameter are refused at startup. `bearer` is in
  `Authorization`. Query names are compared as in specs/266-query-credentials.
- **FR-003**: A missing variable or keychain entry stops startup and is named by its place in the list.
- **FR-004**: Each entry keeps the rules its type has alone: redaction, the origin pin, the refusal of
  arguments that would set it, the warning of a key in the URL.
- **FR-005**: `init` proposes the list when an operation is met only by schemes that apply together. One
  scheme that is enough is still preferred.
- **FR-006**: When not all of them can be sent, `init` says which is missing and does not write a
  configuration that looks complete.
- **FR-007**: What takes one secret by argument or variable (`serve --api`, the environment, `--manage`)
  sends the credential it sent before, and says that an operation needs more.

## Out of scope

- `basic`, `oauth2-client-credentials` and `person` in a list, and cookies.
- A credential for some operations only: every entry is sent with every request.

## Success Criteria *(mandatory)*

- **SC-001**: Every configuration that loaded before loads the same.
- **SC-002**: A description that names no schemes together gives the configuration it gave before.
