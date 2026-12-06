# Feature Specification: Tool catalog generation with allowlist and write policy

**Feature Branch**: `fv/5-work` (issue AIProductLabs/instant-mcp#5)

**Created**: 2026-12-06

**Status**: Implemented

**Input**: "MVP 4/7: Build a tool catalog from normalized operations and validated config. Only
allowlisted operations become tools; write operations are excluded and rejected at invocation unless
`allowWrite: true`. Authorization sits behind an internal `PolicyProvider`."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Expose exactly the allowlisted operations as tools (Priority: P1)

An operator lists operationIds in the configuration. The runtime turns each one into an MCP tool with
a safe name, a bounded description, and an input schema built from the operation's parameters and
JSON body. Nothing else in the API description becomes a tool.

**Why this priority**: the tool list is what agents can reach (Constitution I).

**Independent Test**: build a catalog from the petstore fixture with a partial allowlist and compare
the tool names, input schemas, and annotations.

**Acceptance Scenarios**:

1. **Given** an allowlist of `listPets` and `showPetById`, **When** the catalog is built, **Then** it
   contains exactly those two tools.
2. **Given** an allowlisted operationId that is not in the description, **When** the catalog is built,
   **Then** it fails with a `CatalogError` naming that operationId.
3. **Given** an operation with path, query, and header parameters and a JSON body, **When** its tool
   is built, **Then** the input schema has one property per parameter plus `body`, path parameters
   and required parameters are listed in `required`, and no URL/host/origin argument exists.

### User Story 2 - Keep writes off unless the operator opts in (Priority: P1)

Write operations are hidden by default and refused at invocation, even if an agent names one
directly.

**Independent Test**: unit tests for the catalog and for `authorizeInvocation`.

**Acceptance Scenarios**:

1. **Given** an allowlisted write operation without `allowWrite`, **When** the catalog is built,
   **Then** it is absent and listed in `excluded` with reason `write-not-allowed`.
2. **Given** the same operation with `allowWrite: true`, **When** the catalog is built, **Then** it is
   present.
3. **Given** a write operation without `allowWrite`, **When** its invocation is checked directly with
   `authorizeInvocation`, **Then** a `PolicyDeniedError` is thrown.

### Edge Cases

- Two parameters in different locations with the same name (or a parameter named `body` when there is
  a request body) are renamed `<in>.<name>`; if the renamed arguments still clash, building fails.
- A parameter named `__proto__` stays an ordinary schema property.
- A custom policy cannot widen exposure past the allowlist; it can only narrow it.
- Mutating the map passed to `AllowlistPolicyProvider` afterwards does not change its decisions.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Only operations whose operationId is in `RuntimeConfig.operations` AND that the
  `PolicyProvider` allows MUST become tools.
- **FR-002**: Allowlisted operationIds absent from the description MUST fail catalog construction
  with a `CatalogError` that lists every such id (sanitized).
- **FR-003**: The tool name MUST be derived from the operationId by replacing each character outside
  `[A-Za-z0-9_.-]` with `_` and truncating to 128 characters (`toolNameFor`), so an operationId that
  is already a valid MCP tool name is used unchanged. The allowlist stays keyed by the original
  operationId. If two allowlisted operationIds present in the description derive the same name,
  catalog construction MUST fail with a `CatalogError` naming both, regardless of write policy; no
  suffix is ever added, so names stay stable as the API grows (#17).
- **FR-004**: The tool description MUST be built from the sanitized summary and description
  (`Deprecated.` prefix when deprecated), bounded to 4096 characters, falling back to
  `METHOD /path`. The summary, when present, is also the tool title.
- **FR-005**: `inputSchema` MUST be a JSON Schema object with `additionalProperties: false`, one
  property per path/query/header parameter, and `body` for the JSON request body. Schemas are copied,
  not shared with the operation. No URL, host, or origin argument is ever added. The `body` schema is
  the request view the executor validates against: a `readOnly` property is not required.
- **FR-006**: Each tool MUST carry `bindings` mapping every argument to its parameter location and
  name (or the body) for the executor.
- **FR-007**: Annotations MUST be derived from the method: `readOnlyHint` for reads,
  `destructiveHint` for PUT/PATCH/DELETE, `idempotentHint` for reads and PUT/DELETE, and
  `openWorldHint: true`. They are hints only.
- **FR-008**: Authorization MUST sit behind `PolicyProvider { evaluate(op): PolicyDecision }` with the
  default `AllowlistPolicyProvider`: not allowlisted → `not-allowlisted`; `isWrite` without
  `allowWrite: true` → `write-not-allowed`.
- **FR-009**: `authorizeInvocation(policy, op)` MUST throw `PolicyDeniedError` for a denied operation.
  The invocation path (sibling #6) MUST call it before every upstream request; the catalog is not
  the enforcement point.

### Key Entities

- **ToolCatalog**: sorted `tools`, `excluded` (allowlisted but denied), `get(name)`.
- **CatalogTool**: `name`, `title?`, `description`, `inputSchema`, `annotations`, `operation`,
  `bindings`.
- **PolicyDecision**: `{ allowed: true }` or `{ allowed: false, reason }`.

## Success Criteria *(mandatory)*

- **SC-001**: Non-allowlisted operations are absent from the catalog (tested).
- **SC-002**: A write operation is absent by default and present with `allowWrite` (tested).
- **SC-003**: Policy rejects a write invocation requested directly (tested).

## Assumptions

- The operation list comes from `ApiDescriptionSource` (#4), whose operationIds are already unique;
  the catalog re-checks that and derives MCP-safe names from them.
- Registering tools with the MCP SDK and executing HTTP requests are sibling sub-issues.
