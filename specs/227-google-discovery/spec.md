# Feature Specification: Google Discovery documents as an API description

**Feature Branch**: `fv/227-work` (issue AIProductLabs/instant-mcp#227)

**Created**: 2026-12-14

**Status**: Implemented.

**Input**: Build item 1 of #209. The design, the measurements and the decisions are in
[209-more-sources/spec.md](../209-more-sources/spec.md), "First: Google Discovery", and
[plan.md](../209-more-sources/plan.md), "Follow-up issues". This document records what this pull
request builds of it, and what it leaves to the follow-up issues.

## Scope

| In this pull request | Left to |
| --- | --- |
| Detection: `kind: discovery#restDescription` under `api.openapi`, reported as `Google Discovery`; `protocol` must be `rest` (decision 2 of 209) | |
| The converter to OpenAPI 3.1 in memory (`src/discovery/convert.ts`), with `flatPath` for every `{+name}` path and ids as arguments; the rule that refuses `/` in a path value is unchanged (decision 3, FR-004) | |
| Global parameters: `fields` kept, the credentials and the others dropped, an unknown one dropped with a warning (FR-006) | |
| Canonical form for a downloaded document in `init`, `fetch`, `refresh` and `serve --api`, and in `loadApiDescription` from a URL; the canonical JSON is shared with the MCP snapshot (`src/openapi/canonical.ts`) (FR-005) | |
| A method that reads with `POST` is a write (decision 4) | `access: read` for a `POST`: its own issue |
| Methods that cannot be represented are skipped with a warning that names the method id; listing one is a `CatalogError` | Recursive request schemas: their own issue |
| Fixtures (a written document, Calendar's as downloaded) and property tests (FR-011) | The guide for a Google API and the run by hand with a real credential: item 2 of 209 |
| | `init` printing the narrowest scopes for the chosen operations as a hint: the guide's issue |

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A Google API without writing a description (Priority: P1)

**Independent Test**: `npx vitest run test/discovery test/property/discovery.property.test.ts`.

**Acceptance Scenarios** (from 209, User Story 1):

1. **Given** the URL of a Discovery document, **When** the operator runs `init`, **Then** a
   configuration and a canonical document are written, and `validate` accepts them
   (`test/discovery/cli.test.ts`, "init"). Calendar's published document converts all 38 methods
   (`test/discovery/convert.test.ts`).
2. **Given** the same document served with its members in another order, **When** `refresh` runs,
   **Then** it reports no change (`cli.test.ts`, "refresh").
3. **Given** a method with `{+name}`, **When** it is called with a value that contains `/`, `..`
   or `%2f`, **Then** nothing is sent (`convert.test.ts`, "paths"; the property test).
4. **Given** a document whose `rootUrl` was changed, **Then** calls still go to `api.baseUrl`: the
   document only proposes `servers`, and the property test builds every call against a fixed base.
5. **Given** a listed `POST` without `allowWrite`, **Then** it is not a tool
   (`convert.test.ts`, "reads and writes").

### Edge Cases

- A `{+name}` path without `flatPath`, or a `flatPath` with `{+…}`: skipped with a warning.
- A pattern that lets one variable span any number of segments (`.*`): the method is kept; the last
  argument's description says that only one segment can be given.
- A variable that is not a plain name (`{/name}`, `{name*}`), a path variable with no parameter, a
  parameter outside the path and the query, an `httpMethod` that is not an HTTP method, a path
  that starts with `/`, two methods with the same method and path: skipped with a warning.
- A document with more methods than the operation limit: refused as a whole (`limit-exceeded`).
- A document nested too deeply to write in canonical form: saved as received; the loader decides.

## Requirements *(mandatory)*

FR-003 to FR-006 and FR-011 of [209](../209-more-sources/spec.md#requirements-mandatory), for
Google Discovery. The rules every source keeps (209, "Rules every source keeps") hold because the
converted document goes through the OpenAPI normalizer unchanged: limits, sanitizing, reserved
headers, unique ids, the allowlist and `allowWrite`.

## Success Criteria

- Calendar's published document loads with 38 operations and no warning.
- The property tests hold: for any document, no operation has a host of its own, no path value adds
  a segment or changes the origin, and no dropped global parameter is an argument.
- Every existing configuration makes the same requests and keeps its pin: only Discovery documents
  are rewritten when saved.
