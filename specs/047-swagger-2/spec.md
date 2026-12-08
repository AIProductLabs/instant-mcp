# Feature Specification: Load Swagger 2.0 (OpenAPI 2.0) descriptions

**Feature Branch**: `fv/47-work` (issue AIProductLabs/instant-mcp#47)

**Created**: 2026-12-07

**Status**: Implemented. The issue's open question (deriving an id for operations that have no
operationId) is not decided here; see "Not done here" in [plan.md](plan.md).

**Input**: "Instant MCP loads OpenAPI 3.0 and 3.1. Many APIs, including a lot of government and
older enterprise ones, still publish only Swagger 2.0. Of the other description formats on the
roadmap, 2.0 is the closest to what is already supported and the cheapest to add."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A Swagger 2.0 document validates and serves (Priority: P1)

An operator points `api.openapi` at a Swagger 2.0 document. `validate` lists the tools and `serve`
exposes them. A tool call sends the request the OpenAPI 3 form of the same document would send.

**Independent Test**: `test/openapi/swagger2.test.ts`, "sends the same requests as its 3.0 twin":
the fixture `swagger2-small.yaml` and its OpenAPI 3.0 form are served against one upstream and the
recorded requests are compared.

**Acceptance Scenarios**:

1. **Given** a 2.0 document and its 3.0 form, **Then** both normalize to the same operations and
   the same tool list.
2. **Given** the published Swagger Petstore 2.0 document, **Then** its 20 operations load.
3. **Given** a 3.x document, **Then** its operations and warnings are what they were.

### User Story 2 - The operator sees which format was read (Priority: P1)

`validate` prints `Description format: Swagger 2.0` (or `OpenAPI 3.0`, `OpenAPI 3.1`) under the
`API:` line; `validate --json` has it as `api.format`.

### User Story 3 - What cannot be sent is reported, not guessed (Priority: P1)

A `collectionFormat` the executor cannot serialize, a form body, a file upload and a non-JSON body
each produce a coded warning. An optional one is left out of the tool; an operation that requires
one is skipped.

### User Story 4 - `init` starts from a Swagger 2.0 document (Priority: P2)

`init` and `serve --api` accept a 2.0 document: the base URL comes from `host`, `basePath` and
`schemes` (HTTPS preferred), and the credential from `securityDefinitions`.

## Requirements *(mandatory)*

- **FR-001**: A document with `swagger: "2.0"` and no `openapi` field MUST be read as Swagger 2.0.
  The unquoted YAML form (the number 2) is accepted. Any other `swagger` value MUST be rejected
  with `unsupported-version`.
- **FR-002**: A 2.0 document MUST produce the same `NormalizedOperation` values as its OpenAPI 3.0
  form. The catalog, the policy and the executor MUST NOT change.
- **FR-003**: Path, query and header parameters MUST carry their inline keywords (`type`, `format`,
  `items`, `enum`, bounds, `default`, `pattern`) as the schema.
- **FR-004**: `collectionFormat` `csv` (the default) MUST map to comma-joined values, and `multi`,
  in a query, to a repeated name. `ssv`, `tsv`, `pipes`, and any other value MUST give
  `unsupported-parameter-style`: an optional parameter is ignored, a required one skips the
  operation.
- **FR-005**: One `in: body` parameter MUST become the JSON request body when the operation's
  `consumes` (its own, else the document's) includes `application/json` or is absent. Otherwise an
  optional body is ignored (`ignored-request-body`) and a required one skips the operation
  (`unsupported-construct`).
- **FR-006**: `in: formData` parameters, including `type: file`, MUST NOT be sent. Optional ones are
  ignored with `ignored-request-body`; a required one skips the operation with
  `unsupported-construct`. The message says whether it is a form body or a file upload.
- **FR-007**: `#/definitions/...` and `#/parameters/...` references MUST resolve with the limits of
  3.x documents. The size cap, the operation cap and text sanitizing MUST apply unchanged.
- **FR-008**: Operations without an operationId MUST stay skipped with `missing-operation-id`.
- **FR-009**: `ApiDescription.format` MUST state the detected format, and `validate` MUST print it.
- **FR-010**: For `init` and `serve --api`, `host`/`basePath`/`schemes` MUST give the proposed base
  URL. With no `schemes`, the scheme MUST be the one the document was downloaded with, whether or
  not `host` is declared, and HTTPS for a local file. A downloaded document with no `host` MUST
  be served by the host that answered with it, after any redirect, with its `schemes` and its
  `basePath`; with no `basePath` that is the root of the host, also when the document was found
  by probing an API URL that has a path. `serve --api` MUST keep that origin in its cache.
  `securityDefinitions` MUST give the credential hints: `apiKey` in a header as a header credential,
  `oauth2` as a bearer token, `basic` as a scheme that cannot be sent.

## Success Criteria *(mandatory)*

- **SC-001**: The 2.0 fixture and its 3.0 form produce equal operations, equal tool lists and equal
  upstream requests.
- **SC-002**: The existing 3.x tests pass; the only expectations changed are the two that asserted
  Swagger 2.0 is rejected and the two that list every line of the `validate` summary.
