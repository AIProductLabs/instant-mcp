# Feature Specification: Request schemas that contain themselves

**Feature Branch**: `fv/310-work` (issue AIProductLabs/instant-mcp#310)

**Created**: 2026-12-29

**Status**: Implemented

**Input**: "A recursive request schema is refused, so the operation cannot be used. Examples are filters
with nested conditions, trees of comments or folders, and Gmail's `messages.send`."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Call an operation whose body contains itself (Priority: P1)

**Independent Test**: `npx vitest run test/recursive-schemas.test.ts`.

**Acceptance Scenarios**:

1. **Given** a schema that refers to itself directly, through a second schema, or inside a list, **Then**
   the operation is offered, and a wrong value is refused at any depth within the limit.
2. **Given** Google's description of Gmail, **Then** `gmail.users.messages.send` is offered.
3. **Given** a description without such a schema, **Then** its tools are the same as before.

### User Story 2 - An untrusted description or argument cannot stop the server (Priority: P1)

**Acceptance Scenarios**:

1. **Given** references in a ring of any length, **Then** loading ends.
2. **Given** a schema that is only itself (`A: { allOf: [A] }`), **Then** the operation is skipped, with a
   warning that names the reference.
3. **Given** arguments nested past the limit, or ones that take too many steps to check, **Then** the call
   is refused and nothing is sent.

## Requirements *(mandatory)*

- **FR-001**: A schema that contains itself MUST be written once in `$defs` at the root of the tool's
  input schema, and referred to with a local `$ref`. Every other reference is inlined, as before.
- **FR-002**: The first level of an argument MUST be written out, for a client that does not follow
  references.
- **FR-003**: Size is counted on what is emitted: each definition once, each `$ref` as one node, against
  the limits there were (10,000 nodes for one schema, 1,000,000 for a document, 64 levels for one
  definition).
- **FR-004**: The arguments of a tool with such a schema MUST NOT nest deeper than 64 levels, and one check
  MUST NOT apply its definitions more than 100,000 times.
- **FR-005**: Names in `$defs` come from the description, and MUST have only letters, digits, `_` and `-`.
- **FR-006**: A field of a multipart form can hold such a value, as JSON. Where a nested value has no
  defined form (a URL-encoded field), the rules for any nested value apply.

## Out of scope

- Using `$defs` for a schema that is only used often. It would make some large schemas fit, such as
  those of Sheets' `spreadsheets.batchUpdate` and Docs' `documents.create`, which stay over the size limit.
- References in a call described by hand (`operations.<id>.request`).

## Success Criteria *(mandatory)*

- **SC-001**: Direct recursion, recursion through a second schema and recursion inside a list each have a
  test.
- **SC-002**: The six Gmail methods that were skipped are offered.
