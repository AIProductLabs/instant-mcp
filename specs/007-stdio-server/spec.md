# Feature Specification: stdio MCP server and `serve`/`validate` commands

**Feature Branch**: `fv/7-work` (issue AIProductLabs/instant-mcp#7)

**Created**: 2026-12-06

**Status**: Implemented

**Input**: "MVP 6/7: Wire config → OpenAPI source → catalog → policy check → executor, serve the
catalog over stdio with the official MCP TypeScript SDK, add `instant-mcp serve --config` and
`instant-mcp validate --config`, and prove the safety boundaries end to end."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Run the configured API as a local MCP server (Priority: P1)

An operator points an MCP client at `instant-mcp serve --config <path>`. The client discovers the
allowlisted operations with `tools/list` and invokes them with `tools/call`.

**Independent Test**: `test/e2e/stdio.test.ts` spawns the built CLI with the SDK client against a
local mock HTTP API and the petstore fixture.

**Acceptance Scenarios**:

1. **Given** a configuration allowlisting `listPets` and `showPetById`, **When** the client lists
   tools, **Then** it sees exactly those two tools with the catalog's input schemas.
2. **Given** a call to `showPetById` with `petId: "42"`, **When** it runs, **Then** the mock API
   receives `GET <baseUrl>/pets/42` with the configured credential and the result carries the
   response.
3. **Given** the server is running, **When** it writes logs, **Then** they go to stderr only, one
   JSON line per call, without credentials; stdout carries only MCP messages.
4. **Given** the client closes stdin, **When** the transport ends, **Then** the process exits 0.

### User Story 2 - Safety boundaries hold over the protocol (Priority: P1)

**Independent Test**: `test/e2e/stdio.test.ts` and `test/runtime.test.ts`.

**Acceptance Scenarios**:

1. **Given** an operation that is not allowlisted, **When** the client calls it by name, **Then** the
   call fails with an MCP `InvalidParams` error and no upstream request is sent.
2. **Given** an allowlisted write without `allowWrite`, **When** the client lists or calls it,
   **Then** it is not listed and the call is rejected without a request.
3. **Given** arguments such as `baseUrl`, `url`, or a path value with `/` or `..`, **When** the tool
   is called, **Then** the call is rejected as `invalid-arguments` without a request; values like
   `@evil.test:80` are encoded into the path on the configured origin.
4. **Given** a policy provider that stops allowing a listed tool, **When** the tool is called,
   **Then** the call is refused: policy is re-evaluated on every call.

### User Story 3 - Check a configuration before running it (Priority: P2)

**Independent Test**: `test/cli.test.ts`.

**Acceptance Scenarios**:

1. **Given** a valid configuration, **When** the operator runs `instant-mcp validate --config`,
   **Then** it prints the API, upstream, exposed tools (read/write, method, path) and allowlisted
   operations left out by policy, and exits 0.
2. **Given** an invalid configuration, a missing OpenAPI file, or an allowlisted operationId missing
   from the description, **When** `validate` or `serve` runs, **Then** it prints the error to stderr
   and exits 1; `serve` does not start a transport.
3. **Given** `--config` is missing, **When** either command runs, **Then** it prints usage and exits 2.

## Requirements *(mandatory)*

- **FR-001**: The runtime MUST be assembled by dependency injection from `RuntimeConfig`, an
  `ApiDescriptionSource`, a `PolicyProvider`, and an executor, each with a default.
- **FR-002**: `tools/list` MUST report exactly the catalog's tools; `tools/call` MUST re-check policy
  before every upstream call.
- **FR-003**: A name that is not in the catalog MUST be rejected with the same error whether it is
  absent, not allowlisted, or a write without `allowWrite`.
- **FR-004**: Tool arguments MUST be the flat names the catalog advertises; unknown names MUST be
  rejected before the executor runs.
- **FR-005**: The transport MUST sit behind a `TransportAdapter` interface so Streamable HTTP can be
  added without changing the runtime or server.
- **FR-006**: `serve` MUST write nothing but protocol messages to stdout.

## Out of scope

Streamable HTTP, container image, `init`/`inspect`/`test` commands, and user documentation.
