# Feature Specification: `init` command

**Feature Branch**: `fv/23-work` (issue AIProductLabs/instant-mcp#23)

**Created**: 2026-12-06

**Status**: Implemented

**Input**: "Getting started means writing a configuration by hand: find the OpenAPI description,
work out the base URL, read through the operationIds, and write the allowlist and credentials
section. `init` does that from one input, so setup is an API URL plus, if the API needs one, the
name of an environment variable that holds the token." The selection rule above the limit comes
from the maintainer's comment on the issue: never pick a subset.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A working configuration from one URL (Priority: P1)

An operator runs `instant-mcp init <api-url> --out <dir>`. The directory then holds the OpenAPI
document and an `instant-mcp.yaml` that `validate` accepts and `serve` runs, exposing read
operations only.

**Independent Test**: `test/init.test.ts` against a local HTTP server; `test/examples.test.ts`
against the pet store mock.

**Acceptance Scenarios**:

1. **Given** an API base URL whose description is at one of the common paths, **When** `init`
   runs, **Then** the description is saved, pinned by SHA-256 in `api.source`, and `validate`
   accepts the configuration with no edits.
2. **Given** the pet store mock, **When** `init http://127.0.0.1:<port>/v1
   --allow-private-network --token-env PETSTORE_TOKEN` runs, **Then** the file has a bearer
   `credentials` section naming `PETSTORE_TOKEN`, selects only read operations, and lists
   `deletePet` as a comment.
3. **Given** a base URL with no description at any common path, **When** `init` runs, **Then** it
   exits 1, says what was tried and what to pass instead, and writes nothing.
4. **Given** the URL of a document or a local file, **When** `init` runs, **Then** the base URL is
   `--base-url`, else the first absolute `servers` entry, else the origin of the URL; the output
   names the one used. A local file with neither is an error.
5. **Given** a successful run, **When** it finishes, **Then** it prints what `validate` prints,
   the JSON `mcpServers` entry with absolute paths, and the `claude mcp add` command.

### User Story 2 - Nothing is selected arbitrarily (Priority: P1)

**Independent Test**: `test/init.test.ts`, "init: selection".

**Acceptance Scenarios**:

1. **Given** at most `--max-operations` (default 20) read operations and no `--operations` or
   `--tag`, **When** `init` runs, **Then** every read operation is selected.
2. **Given** more read operations than the limit and no `--operations` or `--tag`, **When** `init`
   runs, **Then** the file lists every operation as a comment and selects none, the tags with
   counts (or the read operationIds with paths when there are no tags) are printed, the exit code
   is 1, and `validate` on the file fails with "no operations selected".
3. **Given** `--operations a,b` or `--tag t`, **When** `init` runs, **Then** exactly those read
   operations are selected, however many there are.
4. **Given** `--operations` naming an unknown or a write operation, or `--tag` matching no read
   operation, **When** `init` runs, **Then** it exits 1 and writes nothing.

### User Story 3 - `init` is safe to run (Priority: P1)

**Independent Test**: `test/init.test.ts`.

**Acceptance Scenarios**:

1. **Given** the token variable is set in the environment, **When** `init` runs, **Then** its
   value is in no file, no output, and no request.
2. **Given** an existing `instant-mcp.yaml` or description file, **When** `init` runs without
   `--force`, **Then** it exits 1 and both files are unchanged.
3. **Given** a document whose operationIds or summaries contain YAML syntax or line breaks,
   **When** `init` runs, **Then** the file selects exactly the read operations and enables no
   write.
4. **Given** a loopback or private address without `--allow-private-network`, **When** `init`
   runs, **Then** no request is made.

## Requirements *(mandatory)*

- **FR-001**: `init <url-or-file>` MUST accept a local file, the URL of an OpenAPI document, or an
  API base URL. For a URL it MUST try the URL itself (unless it is a bare origin), then
  `/openapi.json`, `/openapi.yaml`, `/swagger.json`, `/v3/api-docs`, `/api-docs` under the given
  path and at the root of the same origin, and use the first that loads as OpenAPI 3.0 or 3.1.
- **FR-002**: Downloads MUST go through `downloadDescription` (the code `fetch` uses). A downloaded
  document MUST be saved in the target directory and recorded in `api.source` with its SHA-256.
- **FR-003**: The base URL MUST be `--base-url`, else the document's first absolute `servers`
  entry, else the URL argument (as given for a base URL, its origin for a document URL). The
  output MUST say which, and MUST say when it is on a different origin from the argument.
- **FR-004**: Credentials MUST be proposed from `components.securitySchemes`: HTTP bearer (and
  OAuth 2.0 and OpenID Connect, whose token is sent as a bearer token) as `type: bearer`; an API
  key in a header as `type: header`. With `--token-env` the section is written; without it, it is
  written as a comment. `init` MUST NOT read the environment or write a credential value.
- **FR-005**: Only GET, HEAD, and OPTIONS operations MUST ever be selected. Every operation not
  selected MUST be in the file as a one-line comment.
- **FR-006**: Selection MUST follow User Story 2. An explicit selection is never truncated.
- **FR-007**: Existing files MUST NOT be replaced without `--force`. Nothing MUST be written when
  the description is not found, the selection is invalid, or the base URL is unknown.
- **FR-008**: The generated text MUST be parsed back before it is written, and `init` MUST refuse
  to write a file whose allowlist differs from the selection or enables a write.
- **FR-009**: `init` MUST work without a terminal: no prompts.

## Out of scope

An interactive picker, `serve --api <url>` (#26), ready-made configurations for named APIs,
writing into a client's configuration file, Swagger 2.0, and a limit based on context cost (#52).
