# Feature Specification: Load a local OpenAPI document and normalize operations

**Feature Branch**: `fv/4-work` (issue AIProductLabs/instant-mcp#4)

**Created**: 2026-12-06

**Status**: Implemented

**Input**: "MVP 3/7: Load a local OpenAPI 3.0/3.1 document (JSON or YAML), validate it, resolve local `$ref`s only, and normalize each operation into an internal `NormalizedOperation` behind a small `ApiDescriptionSource` interface. Treat the document as untrusted input."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Turn a local OpenAPI file into a normalized operation list (Priority: P1)

An operator points instant-mcp at a local OpenAPI file. The runtime reads it and produces a list of
operations — id, method, path template, summary, description, parameters, JSON request body, and
whether the operation writes — that later sub-issues turn into MCP tools.

**Why this priority**: tool generation, policy, and execution all consume this list.

**Independent Test**: load the petstore fixtures (`test/openapi/fixtures/petstore.{yaml,json}`) and
compare the operation list and write flags with the expected values.

**Acceptance Scenarios**:

1. **Given** a petstore-style OpenAPI 3.0 YAML file, **When** it is loaded, **Then** every operation
   with an operationId is returned with the correct method, path, and write flag (GET, HEAD, OPTIONS
   are reads; everything else is a write).
2. **Given** the same API as OpenAPI 3.1 JSON, **When** it is loaded, **Then** the same list results.
3. **Given** an operation with no operationId, **When** the document is loaded, **Then** it is skipped
   and a `missing-operation-id` warning names it.
4. **Given** parameters and bodies that use local `$ref`s, **When** the document is loaded, **Then**
   every schema in the result is self-contained (no `$ref` remains).

### User Story 2 - Reject hostile or unsupported documents clearly (Priority: P1)

The API description is untrusted. A malformed, oversized, or hostile document must fail with a clear
error, never read other files or the network, and never put control or bidi characters into text
that agents will read.

**Independent Test**: unit tests in `test/openapi/` feed oversized, malformed, recursive, and
hostile documents and assert the error code or warning.

**Acceptance Scenarios**:

1. **Given** a file over the size limit, **When** it is loaded, **Then** it fails with `too-large`.
2. **Given** a `$ref` to a URL or another file, **When** it is loaded, **Then** nothing is fetched and
   the affected operation is skipped with an `unsupported-construct` warning.
3. **Given** a recursive schema or a schema that expands exponentially, **When** it is loaded,
   **Then** the operation is skipped rather than expanded without bound.
4. **Given** a summary containing control or bidi-override characters, **When** it is loaded,
   **Then** those characters are removed and the text is length-bounded.

### Edge Cases

- Swagger 2.0, OpenAPI 3.2+, and missing `openapi` fields are rejected (`unsupported-version`).
- Two operations with the same operationId: both are skipped (`duplicate-operation-id`), even when
  one is also skipped for another reason, so the result never depends on document order.
- Specification extensions (`x-*`) in the Paths Object are ignored.
- Path parameters missing from the template (or template variables with no parameter) skip the
  operation.
- Optional request bodies with no `application/json` media type are dropped with a warning; required
  ones skip the operation.
- YAML with duplicate keys, multiple documents, custom tags, merge keys, or excessive aliases is
  rejected as a parse error.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The loader MUST read OpenAPI 3.0.x and 3.1.x documents from a local file path. `.json`
  files parse as JSON; any other extension parses as YAML 1.2 (core schema).
- **FR-002**: The loader MUST reject files that are not regular files, exceed the byte limit, or are
  not valid UTF-8. The limit defaults to 5 MiB and is configurable up to a hard ceiling of 64 MiB
  (`api.maxDocumentBytes`, or `--max-document-bytes` on the command line; see #17). Memory for the
  read is sized from the file, not the limit. Schema-expansion budgets do not change with it.
- **FR-003**: Only same-document `$ref`s of the form `#/...` MUST be resolved. Pointer lookup MUST use
  own properties only. Any other `$ref` MUST NOT be fetched or read. A Path Item with a `$ref`
  MUST keep the fields next to it: operations and other fields from the referenced Path Item are
  merged with the local ones. A field defined in both places MUST keep the local definition and add
  an `unsupported-construct` warning naming it.
- **FR-004**: Each operation MUST normalize to `NormalizedOperation`: `operationId`, upper-case
  `method`, `pathTemplate`, sanitized `summary`/`description`, path/query/header parameters with
  self-contained JSON Schemas, an optional `application/json` request body schema, and `isWrite`
  (true for any method other than GET, HEAD, OPTIONS).
- **FR-005**: Path-level parameters MUST apply to each operation unless the operation redefines the
  same name and location.
- **FR-006**: Operations without an operationId MUST be skipped with a warning. Any non-empty string
  operationId of at most 512 characters, with no surrounding whitespace and no control, bidi,
  zero-width, or tag characters, MUST be accepted as written (for example GitHub's `repos/list-for-org`);
  others are skipped with `invalid-operation-id`. Duplicates are still skipped. The loader does not
  decide tool names; the catalog derives them (005 FR-003, #17).
- **FR-007**: Document-level problems MUST throw `OpenApiLoadError` with a code. Operation-level
  problems MUST skip that operation and add a `LoadWarning` with a code and the operation label.
- **FR-008**: Unsupported constructs (cookie parameters, `content`-style parameters, recursive
  schemas, `$id`/`$anchor`/`$dynamicRef`, non-local refs) MUST skip the operation with an
  `unsupported-construct` warning.
- **FR-009**: Header parameters the runtime owns (Host, Authorization, Content-Type, Accept, Cookie,
  hop-by-hop and framing headers, `Proxy-*`, `X-Forwarded-*`, Forwarded) MUST be dropped with an
  `ignored-parameter` warning so tool arguments cannot set them.
- **FR-010**: Path templates MUST contain only RFC 3986 path characters plus `{}` and no `.` or `..`
  segments.
- **FR-011**: Text that becomes tool metadata MUST be stripped of C0/C1 control, bidi, zero-width, and
  Unicode tag characters (U+E0000 to U+E007F, also in the flag of a region, #283) and of unpaired
  surrogates, and truncated (summary 256, description 4096 characters), including schema `title`,
  `description`, and `$comment` at every level (literal `enum`/`default`/`example` data is left
  as-is). Parameter and schema property names with such characters MUST skip the operation. Untrusted values quoted in warnings MUST be sanitized.
- **FR-012**: Schema inlining MUST be bounded (default 10,000 nodes and depth 64 per schema,
  1,000,000 nodes per document), counting copied data such as `enum` values, and the number of
  operations per document MUST be bounded (default 5,000).
- **FR-013**: Keys such as `__proto__` from the document MUST NOT change object prototypes in the
  output.
- **FR-014**: OpenAPI 3.0 `nullable: true` MUST become a JSON Schema type union with `"null"` and
  MUST NOT change `enum` (with or without an explicit `type`), and
  3.0 boolean `exclusiveMinimum`/`exclusiveMaximum` MUST become numeric JSON Schema bounds.
  Boolean `additionalProperties` is accepted in both versions.
  3.0 `$ref` siblings are ignored; 3.1 `$ref` siblings are kept alongside an `allOf`.
- **FR-015**: The loader MUST sit behind `ApiDescriptionSource { load(): Promise<ApiDescription> }`
  with one implementation, `OpenApiFileSource`.

### Key Entities

- **ApiDescription**: title, version, sorted `operations`, `warnings`.
- **NormalizedOperation**: see FR-004.
- **LoadWarning**: `code`, `message`, optional `operation` label (`METHOD /path`).
- **OpenApiLoadError**: `code` (`file-not-found`, `not-a-file`, `too-large`, `parse-error`,
  `invalid-document`, `unsupported-version`, `limit-exceeded`) and message.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: The petstore fixtures (YAML 3.0 and JSON 3.1) normalize to the expected eight
  operations with correct write flags.
- **SC-002**: Every rejection path in FR-002, FR-003, FR-008–FR-013 has a unit test.
- **SC-003**: No loaded operation contains a `$ref`.

## Assumptions

- `servers` and security schemes are not read here; the upstream origin and credentials come from
  validated configuration (sibling sub-issue).
- Response schemas are not normalized; tool output shaping is out of scope for the MVP.
- Choosing which operations become tools (allowlisting) is policy work in a later sub-issue; this
  feature returns every valid operation.
