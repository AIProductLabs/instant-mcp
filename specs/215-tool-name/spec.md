# Feature Specification: Choose the name of a tool in the configuration

**Feature Branch**: `fv/215-work` (issue AIProductLabs/instant-mcp#215)

**Created**: 2026-12-13

**Status**: Implemented.

**Input**: "The name of a tool comes from the `operationId`. Some tools that generate OpenAPI
descriptions write a hash there. The client then shows a list of hashes, and the model has only
the description to choose a tool by. `operations.<id>.description` already replaces the
description of a tool. There is nothing like it for the name."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - An agent sees a name it can choose by (Priority: P1)

The operator writes `name: get_order` in the entry of an operation whose operationId is a hash.
Clients list and call the tool as `get_order`.

**Independent Test**: `npx vitest run test/catalog.test.ts test/search-mode.test.ts
test/mcp-serve.test.ts`.

**Acceptance Scenarios**:

1. **Given** a `name`, **When** a client lists the tools, **Then** the tool has that name, and a
   call by it runs the operation.
2. **Given** `tools.mode: search`, **Then** the name is the operation's id in the search, the
   description and the call.
3. **Given** `api.mcp`, **Then** the same holds, and the MCP server is called with its own name.
4. **Given** a `name`, **When** a client calls the name made from the operationId, **Then** it is
   an unknown tool.

### User Story 2 - A wrong name stops the start (Priority: P1)

**Independent Test**: `npx vitest run test/mcp-config.test.ts test/mcp-serve.test.ts`.

**Acceptance Scenarios**:

1. **Given** a name with another character, an empty one, or one over 128 characters, **When**
   `serve` or `validate` runs, **Then** it stops and the message names the field and the rule.
2. **Given** two allowlisted operations with one name, set or derived, **Then** it stops and the
   message names both operationIds.

## Requirements *(mandatory)*

- **FR-001**: `operations.<id>.name` is optional: 1 to 128 of `A-Z a-z 0-9 _ - .`, the rule for
  tool names today. It is used as written and never changed to fit.
- **FR-002**: The operation is still selected by its operationId, under `operations` and in
  `tools.direct`. Policy does not see the name.
- **FR-003**: Names are compared over all allowlisted operations, including writes policy keeps
  out, so that the result does not depend on `allowWrite`.
- **FR-004**: In search mode, the names of the three search tools stay reserved, for a set name
  as for a derived one.
- **FR-005**: Log entries and `stats` identify an operation by its operationId.
- **FR-006**: `env --config` refuses a name other than the derived one, for an operation it would
  print: no variable carries a name.
- **FR-007**: Without `name`, nothing changes.

## Success Criteria *(mandatory)*

- **SC-001**: Every test that existed before passes unchanged in what it expects of tool names.
- **SC-002**: The JSON schema accepts and rejects the same names as the loader.
