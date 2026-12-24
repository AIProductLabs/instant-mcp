# Feature Specification: Use operations that have no operationId

**Feature Branch**: `fv/258-work` (issue AIProductLabs/instant-mcp#258)

**Created**: 2026-12-24

**Status**: Implemented.

**Input**: "`operationId` is optional in OpenAPI, and many public descriptions leave it out. Today
those operations are skipped with "no operationId", so an API without any ids gives zero tools."

Earlier work: [128-json-output](../128-json-output/spec.md),
[239-strict-tool-names](../239-strict-tool-names/spec.md).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Use an API whose description has no ids (Priority: P1)

**Independent Test**: `npx vitest run test/made-operation-id.test.ts`.

**Acceptance Scenarios**:

1. **Given** a description without ids, **When** `operations` runs, **Then** each operation is
   listed with a made id, marked as made in the text and with `--json`.
2. **Given** a configuration that names a made id, **Then** `validate` lists the tool and `serve`
   runs a call of it. A write is left out without `allowWrite: true`.
3. **Given** the same paths in another order, **Then** the ids are the same.
4. **Given** an operation whose own `operationId` equals the id made for another, **Then** the
   first keeps it, and the second is skipped with a warning.

### User Story 2 - The description adds its own ids later (Priority: P2)

**Independent Test**: the same file.

**Acceptance Scenarios**:

1. **Given** a configuration that names a made id, **When** the new document gives that operation
   an `operationId`, **Then** `refresh` names it and says what to change.

## Requirements *(mandatory)*

- **FR-001**: The made id MUST depend on the method and the path only.
- **FR-002**: Two operations MUST NOT share an id, also when compared without case. An
  `operationId` in the document MUST win over a made one.
- **FR-003**: A made id MUST match `[A-Za-z0-9_-]{1,64}`, so that it is a tool name unchanged, also
  with `tools.names: strict`.
- **FR-004**: Policy MUST treat the operation like any other.
- **FR-005**: `operations` MUST mark made ids, in its text and as `madeId` in `--json`.
- **FR-006**: `refresh` MUST say when an operation listed by a made id has an `operationId` in the
  new document, in its text and as `affected[].newOperationId`.
- **FR-007**: It MUST work for OpenAPI 3.0, 3.1 and Swagger 2.0. An operation that is skipped for
  another reason, an invalid `operationId` among them, MUST still be skipped.

## Decisions

- **The operation whose made id is taken is skipped, not given another id.** Another id would
  depend on the rest of the document, which FR-001 forbids.
- **Upper case gets a hash.** `/Pets` and `/pets` would otherwise differ only in case, which
  strict clients do not tell apart.
- **Where nothing is selected, "every read operation" now includes these operations** (`init`,
  `serve --api`, a server configured from the environment). An API can so pass the limit of 20.
