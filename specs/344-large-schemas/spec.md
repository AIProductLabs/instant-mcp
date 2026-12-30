# Feature Specification: Operations with a very large request schema

**Feature Branch**: `fv/344-work` (issue AIProductLabs/instant-mcp#344)

**Created**: 2026-12-29

**Status**: Implemented

**Input**: "An operation is left out when its input schema expands to more than 10,000 nodes, although most
calls need only a small part of the schema."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Use an operation with a very large schema (Priority: P1)

**Independent Test**: `npx vitest run test/large-schemas.test.ts`.

**Acceptance Scenarios**:

1. **Given** a schema that is too large only because it repeats its types, **Then** the operation is
   offered and the same values are accepted and refused as if every type were written out.
2. **Given** a schema that is too large even so, **Then** its deepest optional parts accept any value, their
   description says so, and `init` and `validate` name them, also with `--json`.
3. **Given** a schema that fits, **Then** the tool is the same as before.

### User Story 2 - An untrusted description cannot stop the server (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a document of many schemas far over the limit, **Then** loading ends quickly and the operations
   are skipped.

## Requirements *(mandatory)*

- **FR-001**: A schema that fits in the limit when inlined MUST NOT change.
- **FR-002**: One that does not MUST be written again with each type once in `$defs`. The levels that the
  loader reads itself stay written out.
- **FR-003**: If it is still over the limit, optional parts below some level MUST be replaced by one with the
  same type and description, keeping as many levels as fit. A required part is never replaced.
- **FR-004**: A changed schema MUST accept every value the original accepts.
- **FR-005**: A warning (`schema-simplified`) MUST name the operation and the parts.
- **FR-006**: The limits stay. The second attempt has its own: 100,000 nodes for one schema and 1,000,000
  for a document. Reaching the second skips operations; it does not refuse a document that loaded before.
- **FR-007**: A form that is sent URL-encoded because its multipart form is too large stays so.

## Out of scope

- Schemas that nest deeper than 64 levels when inlined; they are refused as before.
- References in a call described by hand (`operations.<id>.request`).

## Success Criteria *(mandatory)*

- **SC-001**: The five operations of Notion that were skipped are offered.
- **SC-002**: No operation of the descriptions in [plan.md](plan.md) that loaded before has another schema.
