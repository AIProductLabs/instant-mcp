# Feature Specification: OpenAPI 3.2 descriptions

**Feature Branch**: `fv/311-work` (issue AIProductLabs/instant-mcp#311)

**Created**: 2026-12-29

**Status**: Implemented

**Input**: "OpenAPI 3.0 and 3.1 are read. A 3.2 document is refused by its version. Read 3.2 documents into
the same normalized operations, and decide for each addition whether it is supported or skipped with a
warning."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Use an API described with OpenAPI 3.2 (Priority: P1)

**Independent Test**: `npx vitest run test/openapi32.test.ts`.

**Acceptance Scenarios**:

1. **Given** a 3.1 document marked 3.2, **Then** its tools are the same.
2. **Given** an operation in `query`, **Then** it is offered as a read, and sent as `QUERY` with its body.
3. **Given** a reference that starts with the document's own `$self`, **Then** it is followed inside the
   document, and nothing is requested.

### User Story 2 - An unknown method stays off (Priority: P1)

**Acceptance Scenarios**:

1. **Given** an operation in `additionalOperations`, **Then** it is not exposed without `allowWrite: true`.
2. **Given** `access: read` in its entry, **Then** it is exposed as a read.
3. **Given** `access: read` for a `POST`, **Then** the configuration is refused, as before.

### User Story 3 - Know what was left out (Priority: P2)

**Acceptance Scenarios**:

1. **Given** an addition that is not supported, **Then** a warning names it.

## Requirements *(mandatory)*

- **FR-001**: Versions `3.2.x` MUST be read by the rules of 3.1. The fields below MUST be read only in a
  document that declares 3.2.
- **FR-002**: Each addition is decided as follows.

  | Addition | Decision |
  | --- | --- |
  | `query` | Supported, as a read. |
  | `additionalOperations` | Supported, as a write unless the entry has `access: read`. |
  | `in: querystring` | Supported as `application/x-www-form-urlencoded` with an object of plain values. Any other form: an optional parameter is left out and an operation that requires it is skipped, with a warning. |
  | `itemSchema`, `prefixEncoding`, `itemEncoding` | Not read, with a warning. The operation is offered. |
  | `$self` | Supported: a reference to it is one inside the document. |
  | A security requirement that names a scheme by its address | Supported for `#/components/securitySchemes/...`. |
  | `oauth2MetadataUrl`, `deviceAuthorization`, `deprecated` of a security scheme | Not acted on, with a warning. |

- **FR-003**: A method in `additionalOperations` that has a field of its own, `CONNECT`, and one that is not
  an HTTP token in upper case MUST be skipped with a warning.
- **FR-004**: No key of a whole query MUST be able to set the parameter that carries the credential.
- **FR-005**: `access` MUST stay refused for a method that OpenAPI has a field for.

## Out of scope

- Answers that arrive as a stream (#312).
- The device authorization flow.
- `style: cookie`, which gets the warning any unknown style gets, and additions that only document
  (tags, examples, XML).

## Success Criteria *(mandatory)*

- **SC-001**: Each addition the issue names has a 3.2 fixture.
- **SC-002**: A 3.1 fixture marked 3.2 gives the same tools.
