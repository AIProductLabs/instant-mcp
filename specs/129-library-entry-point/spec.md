# Feature Specification: A supported library entry point

**Feature Branch**: `fv/129-work` (issue AIProductLabs/instant-mcp#129)

**Created**: 2026-12-08

**Status**: Implemented.

**Input**: "The npm package can only be used as a command. `package.json` has `bin` and no
`exports`, `main` or `types`, and `src/index.ts` exports only the CLI's `run`. A program that
wants to load a description, list operations, validate a configuration or run the server in its
own process has to start a child process, or import files under `dist/` that can move in any
release."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - List the tools of a configuration from a program (Priority: P1)

A developer installs `instant-mcp` in a project and writes
`import { loadApiDescription, buildCatalog } from "instant-mcp"`. The import resolves, the editor
shows the types, and the program prints the tools a configuration exposes without starting a
server or a child process.

**Independent Test**: `npm run smoke:pack` installs the packed tarball into an empty project,
imports it by name, and type-checks a program against its declarations.

**Acceptance Scenarios**:

1. **Given** the example configuration `examples/nws`, **When** the program loads it with
   `loadConfig`, loads its description with `loadApiDescription` and calls `buildCatalog`,
   **Then** it gets the tools `alerts_active_area`, `gridpoint_forecast` and `point`, each with its
   input schema.
2. **Given** a configuration that lists a write without `allowWrite`, **Then** the write is not
   among the tools and is in `excluded` with the reason `write-not-allowed`.
3. **Given** a TypeScript program, **When** it passes a number where a description source is
   expected, **Then** the compiler reports it: the functions are typed, not `any`.

### User Story 2 - Check a configuration while it is edited (Priority: P1)

A web interface checks a configuration on every edit. An invalid configuration is the normal case
there, so it is an answer and not an exception.

**Independent Test**: `test/library.test.ts`, "validateConfig" and "loadConfig".

**Acceptance Scenarios**:

1. **Given** an object, **When** `validateConfig` is called, **Then** it returns
   `{ ok: true, config }` with defaults filled in, or `{ ok: false, source, issues }` with every
   problem, and does not throw for any input.
2. **Given** the text of a file being edited, **When** `loadConfig({ text })` is called, **Then**
   text that does not parse is reported as a problem with a position, and the text is not quoted.
3. **Given** a file that does not exist, **Then** `loadConfig` reports `file not found` the same
   way.

### User Story 3 - Run the server inside an existing process (Priority: P1)

A service that already has an HTTP server, or a test suite of another project, runs Instant MCP
in its own process: `createRuntime`, then `createMcpServer` for a transport of its own, or
`createHttpHandler` for a `(req, res)` handler.

**Independent Test**: `test/e2e/serve.test.ts` runs its assertions three times: against `serve`
over stdio, against `serve --transport http`, and against a server this process builds with
`createHttpHandler` from the built package.

**Acceptance Scenarios**:

1. **Given** the same configuration, **Then** the in-process server lists the same tools and
   returns the same results as `serve --transport http`, refuses an operation that is not listed
   and a write that is not allowed, and does not let an argument change the upstream origin.
2. **Given** `server.auth` of type `bearer`, **Then** a caller without the token gets `401` and no
   upstream request is made; the upstream gets its own credential, never the caller's token.
3. **Given** a request with a foreign `Origin` on a loopback connection, **Then** it gets `403`.
4. **Given** an unreachable upstream API, **Then** `/healthz` still answers `200`, and another
   path answers `404`.

### User Story 4 - Embedding does not weaken the safety rules (Priority: P1)

The library applies the rules the CLI applies, and an embedder opts out the way an operator does:
in the configuration, or with an option that says what it does.

**Independent Test**: `test/library.test.ts`, "createRuntime" and "createHttpHandler".

**Acceptance Scenarios**:

1. **Given** no `env` option, **Then** no function reads `process.env`: an override variable set
   in the process does not change the configuration, the upstream credential is not found, and a
   `server.auth` token set in the process is not accepted.
2. **Given** a configuration without `http.allowPrivateNetwork`, **Then** a call to an upstream
   on a loopback address is refused and no request is sent. A description URL on plain `http:` or
   a private address is refused unless `allowPrivateNetwork` is passed.
3. **Given** a configuration without `server.auth`, **When** a request reaches the HTTP handler
   on a connection that was not accepted on a loopback address, **Then** it gets `403` and no
   tool runs, unless the handler was made with `allowUnauthenticated: true`.
4. **Given** a caller who passes the inbound token as a tool argument, **Then** the token is in
   neither the result nor the log entry.
5. **Given** an object that is not a description `loadApiDescription` returned (a copy, or one
   made by hand), **Then** `buildCatalog` and `createRuntime` refuse it.
6. **Given** the package is imported, **Then** nothing is written to stdout or stderr.

### User Story 5 - The entry is stable and nothing else is reachable (Priority: P2)

A maintainer cannot change the public surface by accident, and a user cannot depend on a file
that may move.

**Independent Test**: `test/library.test.ts`, "the exported names"; `test/e2e/serve.test.ts`,
"the package's entry points"; `npm run smoke:pack`.

**Acceptance Scenarios**:

1. **Given** a name is added to or removed from `src/index.ts`, value or type, **Then**
   `npm test` fails until `test/library-exports.json` says the same.
2. **Given** an installed package, **When** a program imports `instant-mcp/dist/cli/run.js`,
   **Then** Node.js refuses with `ERR_PACKAGE_PATH_NOT_EXPORTED`.
3. **Given** the packed tarball, **Then** it contains `dist/index.js` and `dist/index.d.ts`, and
   the names it exports are the listed ones.

### User Story 6 - The CLI and the library cannot drift (Priority: P2)

`validate` and `serve` load the configuration and build the runtime through the public functions.

**Independent Test**: the existing CLI tests pass unchanged; `test/library.test.ts`, "the CLI".

**Acceptance Scenarios**:

1. **Given** any existing configuration, **Then** `validate` and `serve` print what they printed
   before, including every error message and log line.

## Requirements *(mandatory)*

- **FR-001**: `package.json` MUST declare `exports` with the single entry `"."`, with type
  declarations. No other path of the package may be importable.
- **FR-002**: The entry MUST export `loadConfig`, `validateConfig`, `loadApiDescription`,
  `buildCatalog`, `createRuntime`, `createMcpServer` and `createHttpHandler`, the types of their
  arguments and results, and the error classes they throw.
- **FR-003**: `loadConfig` and `validateConfig` MUST return problems and MUST NOT throw for an
  invalid configuration.
- **FR-004**: `loadApiDescription` MUST accept a file path, a URL and a string, and MUST apply the
  CLI's size limit, download rules (no credentials, private addresses refused, redirects
  rechecked) and sanitizing.
- **FR-005**: No function may read `process.env` unless the caller passes it. Secrets are passed
  in an `env` object.
- **FR-006**: Importing the entry MUST have no side effect, and no function may write to stdout
  or stderr. Tool calls are reported to a logger the caller supplies.
- **FR-007**: `createHttpHandler` MUST apply the authentication, CORS, request size limit, time
  limit and token redaction of `serve --transport http`.
- **FR-008**: Without `server.auth`, the HTTP handler MUST answer only connections accepted on a
  loopback address, unless the embedder opts out explicitly.
- **FR-009**: Every exported error class MUST have a `code` that does not change between
  releases.
- **FR-010**: A test MUST compare the exported names, values and types, with a list kept in the
  repository, and the packed-tarball smoke test MUST import the package by its name.
- **FR-011**: `validate` and `serve` MUST use `loadConfig` and `createRuntime` from the entry.
- **FR-012**: `docs/library.md` MUST have one example per function.

## Out of scope

- A browser build.
- A plugin system, hooks into request handling, or a public form of the provider interfaces
  (credentials, policy, outbound HTTP, cache). See the plan's constitution check.
- A CommonJS build. Node.js 22.12, the minimum the package supports, loads an ES module with
  `require`.
- The search for a description under an API's base URL that `init` does. `loadApiDescription`
  takes the document's own URL.

## Success Criteria

- **SC-001**: In an empty project, `import { loadApiDescription, buildCatalog } from "instant-mcp"`
  works with types and lists the NWS tools.
- **SC-002**: A server built with `createHttpHandler` passes the end-to-end assertions that
  `serve --transport http` passes.
- **SC-003**: `import "instant-mcp/dist/cli/run.js"` fails to resolve.
- **SC-004**: The existing test suite passes with no change to an expected message.
