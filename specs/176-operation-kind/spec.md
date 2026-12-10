# Feature Specification: An operation has a kind

**Feature Branch**: `fv/176-work` (issue AIProductLabs/instant-mcp#176)

**Created**: 2026-12-10

**Status**: Implemented.

**Input**: "Part of the build of #137 (MCP server as the upstream). Step 1 of 5.
`NormalizedOperation` becomes one of two kinds. The catalog, runtime, search, usage report,
`--json` output and library types handle an operation with no method or path. No new behavior;
every existing test passes unchanged."

Builds on [137-mcp-upstream](../137-mcp-upstream/spec.md), "Catalog source", and its
[plan](../137-mcp-upstream/plan.md), "What changes in the code" and "Follow-up issues".

## What this is

An operation from an API has a method and a path. A tool of an MCP server has neither, and #137
decided not to invent them. This step gives an operation a kind, `http` or `mcp`, and makes every
place that reads a method or a path able to do without them.

Nothing gives an `mcp` operation yet: there is no configuration for one, no source and no
executor. Those are steps 2 to 4 (#177, #178, #179). So an operator and an agent see no change.
The new paths are reached only by the tests of this step, which make `mcp` operations by hand.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Nothing changes for an API (Priority: P1)

**Independent Test**: `npm test` and `npm run typecheck`, with no existing test file changed.

**Acceptance Scenarios**:

1. **Given** any existing configuration, **Then** the tool list, the requests, the log lines, and
   the text and `--json` output of every command are what they were.
2. **Given** the existing tests, **Then** each passes and typechecks without an edit.

### User Story 2 - An operation without a method and a path is a tool (Priority: P1)

**Independent Test**: `npx vitest run test/operation-kind.test.ts`.

**Acceptance Scenarios**:

1. **Given** a listed `mcp` operation that is a read, **Then** it is a tool with the operation's
   own input schema, no bindings, and read-only hints.
2. **Given** a listed `mcp` operation that is a write, without `allowWrite`, **Then** it is not a
   tool and is reported with `write-not-allowed`. An operation that is not listed is not a tool.
3. **Given** a call to such a tool, **Then** policy is checked again, the arguments reach the
   executor as the client sent them, and arguments that are not an object are `invalid-arguments`.
4. **Given** no executor for the `mcp` kind, **Then** the call is `request-rejected`, is logged
   once, and no request is made.
5. **Given** `tools.mode: search`, **Then** an `mcp` read is found, described and called through
   the three tools, a result for it has `id` and `summary` only, and an `mcp` write stays a tool
   of its own.
6. **Given** `validate`, **Then** its row has the name, the class and the sizes; with `--json` it
   has `kind: "mcp"` and no `method` and `path`.
7. **Given** a log line with no `method`, `path` or `status`, **Then** the usage report counts it.

## Requirements *(mandatory)*

- **FR-001**: An operation MUST be one of two kinds. An operation without a `kind` MUST be `http`,
  so that what the OpenAPI loader gives, and every operation a test writes, is unchanged.
- **FR-002**: An `mcp` operation MUST have an operation id, a read or write class, an object input
  schema, and optionally a title, a description, an output schema and what the definition says of
  a write (destructive, idempotent). It MUST NOT have a method, a path, parameters or a body.
- **FR-003**: `buildToolCatalog` MUST apply the same allowlist, the same policy and the same
  tool-name rules to both kinds. For `mcp` the input schema MUST be a copy of the operation's and
  there MUST be no bindings. An input schema that is not an object schema MUST be a
  `CatalogError`.
- **FR-004**: The hints of an `mcp` tool MUST come from its class, as in 137, "Reads and writes":
  `readOnlyHint` for a read; `destructiveHint` for a write unless the operation says it is not
  destructive; `idempotentHint` for a read, and for a write only when the operation says so.
- **FR-005**: Title and description of an `mcp` operation MUST pass `sanitizeLine` and
  `sanitizeText` with today's limits before they are in a tool.
- **FR-006**: The runtime MUST check policy before either kind runs, MUST skip the grouping of
  arguments for `mcp`, and MUST hand an operation to the executor for its kind. Without one, the
  call MUST be refused and nothing sent.
- **FR-007**: Search results, `validate`, `validate --json`, the operations list and log entries
  MUST leave the method and the path out for `mcp`. `--json` MUST say `kind: "mcp"` there, and
  MUST NOT gain a field for an API operation.
- **FR-008**: The library's `ExposedTool.operation` MUST have `kind`, with `method` and `path`
  optional.
- **FR-009**: No existing test file MAY change.

## Decisions

1. **The name `NormalizedOperation` stays with the `http` kind.** The union is `Operation`, and
   the second kind is `McpOperation`. The issue's sentence can be read as making
   `NormalizedOperation` itself the union. That reading cannot hold with "every existing test
   passes unchanged": tests are typechecked, and they read `.parameters` and `.requestBody` from a
   `NormalizedOperation` and pass one to the API executor. It would also change a published type
   for every library user who reads `operation.method`. With the name kept, the OpenAPI loader,
   `init`, `fetch`, `refresh`, the builder and the API executor are untouched, and the compiler
   shows that none of them can be handed an `mcp` operation.
2. **`kind` is optional on the `http` kind and the loader does not write it.** The existing tests
   make API operations by hand without one, and they are typechecked. Only `mcp` has to say what
   it is.
3. **The catalog's types take the kind as a parameter that defaults to `http`**
   (`ApiDescription<O>`, `ToolCatalog<O>`, `CatalogTool<O>`). A catalog built from an OpenAPI
   description is still known to hold API tools; the runtime and search mode hold
   `ToolCatalog<Operation>`.
4. **An executor for each kind, chosen per operation** (`executorByKind`), not per process, as
   137 asks under "Several upstreams in one deployment". An executor passed to `createRuntime`
   by a caller is given every operation, as before.
5. **Without an `mcp` executor a call is refused, with `request-rejected`.** No new error code:
   the codes of an MCP upstream belong to step 4.

## Published types that change

For the release notes. All in the library entry (`docs/library.md`):

- `ExposedTool.operation` gains `kind` (`"http"` for every tool there can be today). `method` and
  `path` are now optional in the type. A TypeScript program that reads them as always present
  needs a check; the values are unchanged.
- `ExposedTool.inputSchema` and `ListedTool.inputSchema` are `ToolInputSchema` or an object
  schema with any keywords. The values are unchanged.
- `ApiDescription` takes a type parameter that defaults to what it was.

## Not done

- No source, configuration or executor for an MCP upstream (#177, #178, #179).
- `operations`, `init`, `fetch`, `refresh` and the builder still read an OpenAPI description
  only. `listOperations`, the function behind `operations --json`, takes either kind.
- `Operation` and `McpOperation` are not exported from the library entry: nothing a library user
  can call returns one yet. They are exported with the configuration, in #178.
- The outcome `tool-error` of the usage report (#179).
- `docs/json-output.md` and `docs/configuration.md`: `kind: "mcp"` cannot appear in any output
  yet. They are written with the guide (#180).
