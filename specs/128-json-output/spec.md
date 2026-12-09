# Feature Specification: JSON output for `init`, `fetch` and `refresh`, and a command that lists an API's operations

**Feature Branch**: `fv/128-work` (issue AIProductLabs/instant-mcp#128)

**Created**: 2026-12-08

**Status**: Implemented. What was left out is listed under "Not done here" in [plan.md](plan.md).

**Input**: "`validate --json` prints its result as JSON. `init`, `fetch` and `refresh` print text
for a person. A program that drives Instant MCP (a setup script, a CI job, a web interface that
lets someone pick operations before deploying) has to parse that text, which changes between
releases. The step such a program needs most has no command at all: given an API URL, list every
operation so that a person can choose, without writing any file."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A program lists an API's operations (Priority: P1)

`instant-mcp operations <url-or-file> --json` loads the description exactly as `init` does and
prints every operation: operationId, the MCP tool name it would get, method, path, tags, summary,
read or write, whether a tool can be made from it (and the reason if not), and the estimated token
cost of its tool definition. The document also has the API's title and version, the base URL that
would be used, the credential scheme found (type and header name), the document's URL and SHA-256,
and the loader's warnings. Nothing is written.

**Independent Test**: `operations` against a local HTTP server, in an empty directory.

**Acceptance Scenarios**:

1. **Given** an API with three reads and one write, **Then** all four are listed with the fields
   above, the directory is still empty, and the sizes are the ones `validate` gives the same tools.
2. **Given** `https://api.weather.gov`, **Then** all 69 operations of the NWS API are listed.
3. **Given** a local file with no `servers` entry and no `--base-url`, **Then** the operations are
   listed, `baseUrl` is `null`, and a warning says so.

### User Story 2 - A program previews and applies `init` (Priority: P1)

`init --dry-run` does everything except write. `init --json` reports the files written (or that
would be), the operations selected and why the rest were not, the base URL, the credential
variable named, and the warnings. With `--json` the configuration's text is in the output.

**Acceptance Scenarios**:

1. **Given** `init --dry-run --json`, **Then** the directory is unchanged and `configuration` is
   byte for byte the file the same command writes without `--dry-run`.
2. **Given** an existing configuration and no `--force`, **Then** the dry run fails as the real
   run does.
3. **Given** more read operations than the limit, **Then** the exit status is 1 as without
   `--json`, the error is `no-operations-selected`, and `files` names the file that was written.

### User Story 3 - `fetch` and `refresh` say what they did (Priority: P2)

`fetch --json`: the saved path, the URL downloaded, the SHA-256 and the size. `refresh --json`:
whether the document changed, the old and new SHA-256, and the operations added, removed and
changed, as lists.

### User Story 4 - One format, also on failure (Priority: P1)

All of them, and `validate --json`, print one format: a top-level `ok`, the command's result, and
`errors` and `warnings` as lists of objects with a stable `code` and a `message`.

**Acceptance Scenarios**:

1. **Given** an unreachable URL or an unsupported document, **Then** stdout is
   `{"ok": false, "errors": [...]}` with a stable code, and the exit status is the one the command
   has without `--json`.
2. **Given** wrong arguments and `--json`, **Then** stdout is one document with the code `usage`
   and the exit status is 2.
3. **Given** any of the commands, **Then** its output matches the schema kept in the repository.

## Requirements *(mandatory)*

- **FR-001**: With `--json`, stdout MUST hold exactly one JSON document, also on failure, and
  nothing else. Exit statuses MUST be the ones the command has without `--json`.
- **FR-002**: The text output of `init`, `fetch`, `refresh` and `validate` MUST NOT change.
- **FR-003**: `operations` and `init --dry-run` MUST write no file.
- **FR-004**: No credential value MUST appear in any output. A credential is a variable's name, a
  type and a header name.
- **FR-005**: Text from the API description MUST be sanitized as it is in the text output.
- **FR-006**: `operations` MUST find, download and check a description through the code `init`
  uses, so the same URL rules, limits and address checks apply.
- **FR-007**: The format MUST be described by a JSON Schema in the repository, and a test MUST
  check the output of each command against it.
- **FR-008**: The format MUST be documented in `docs/`, with the statement that fields are only
  added within a major version.

## Success Criteria *(mandatory)*

- **SC-001**: A script chooses operations, previews the configuration and applies it without
  reading any text meant for a person (the example at the end of `docs/json-output.md`).
- **SC-002**: Every error a command can end with has a code listed in `docs/json-output.md`.
