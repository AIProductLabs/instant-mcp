# Feature Specification: `install` command: add Instant MCP to an MCP client's configuration

**Feature Branch**: `fv/28-work` (issue AIProductLabs/instant-mcp#28)

**Created**: 2026-12-06

**Status**: Implemented for a configuration file (`--config`). The `--api` form is not built: it
needs `serve --api`, which is issue #26 and is still open (see "Not done here" in
[plan.md](plan.md)).

**Input**: "Connecting a client is the last manual step in setup: find the client's configuration
file, write JSON by hand with absolute paths, and restart. `docs/getting-started.md` step 5 explains
it, and it is where path and quoting mistakes happen. `install` writes the entry."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - One command adds a working entry (Priority: P1)

An operator has a configuration that validates. They run
`instant-mcp install claude-desktop --config ./instant-mcp.yaml --name weather`. The client's
configuration file gets one new server entry that starts
`npx -y instant-mcp@<this version> serve --config <absolute path>`. The command prints the file it
changed, the backup it made, and whether the client needs a restart.

**Independent Test**: follow `docs/how-to/connect-a-client.md`.

**Acceptance Scenarios**:

1. **Given** a client file with other servers and settings, **When** `install` runs, **Then** the
   file has the new entry, every other field is equal after re-serialization and in the same order,
   and a copy of the previous file is beside it as `<file>.<UTC time>.bak`.
2. **Given** macOS, Linux, or Windows, **Then** the file is the one that client reads on that
   system, and on Windows the entry starts `cmd /c npx ...`.
3. **Given** no `--name`, **Then** the name is derived from the API's title.
4. **Given** `install claude-code`, **When** `claude` is on `PATH`, **Then** `claude mcp add` is
   run; otherwise the command is printed.

### User Story 2 - The client's file is never damaged (Priority: P1)

**Acceptance Scenarios**:

1. **Given** an entry with the same name, **When** `install` runs without `--force`, **Then** it
   exits non-zero and no file is changed or created.
2. **Given** a client file that is not valid JSON, or not a JSON object, **Then** it is left
   untouched, no backup is made, and the error names the file.
3. **Given** `--dry-run`, **Then** the entry and the file are printed and no file or directory is
   changed or created.
4. **Given** a configuration that does not validate, **Then** the client's file is not read.

### User Story 3 - A credential is not copied unless asked (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a configuration with `credentials.env: NAME` and `NAME` set in the environment,
   **When** `install` runs without `--copy-env`, **Then** the file has `"NAME": ""`, does not
   contain the value, and the output says where to put it.
2. **Given** `--copy-env`, **Then** the file has the value, and the output does not.
3. **Given** `--copy-env` and `NAME` not set, **Then** the command fails and writes nothing.

### User Story 4 - Remove an entry (Priority: P2)

`instant-mcp uninstall <client> --name <name>` removes that entry, with the same backup rule. A
name that is not there is an error and changes nothing.

### User Story 5 - See which clients are supported (Priority: P3)

`instant-mcp install --list` prints each client, whether it was detected, and the file (or command)
it is changed through.

## Requirements *(mandatory)*

- **FR-001**: Clients: `claude-desktop`, `claude-code`, `cursor`, `vscode`. Each is an adapter that
  knows the file location per operating system and the entry shape.
- **FR-002**: The entry MUST run `npx -y instant-mcp@<running version> serve --config <absolute
  path>`. When the configuration sets `server.transport: http`, `--transport stdio` is added.
- **FR-003**: Before writing, `install` MUST load the configuration and the OpenAPI description
  with the checks `validate` makes, without requiring the credential variable to be set.
- **FR-004**: `install` and `uninstall` MUST change only the named entry, MUST write a timestamped
  backup beside an existing file first, and MUST never overwrite an earlier backup.
- **FR-005**: A file that is not a JSON object, or whose servers field is not an object, MUST be
  left untouched; the error MUST name the file and MUST NOT quote its content.
- **FR-006**: An existing entry with the same name MUST stop `install` unless `--force` is given.
- **FR-007**: A credential value MUST NOT be written unless `--copy-env` is given, and MUST NOT be
  printed in any case, including in the output of a command `install` runs.
- **FR-008**: `--dry-run` MUST write nothing and run nothing.
- **FR-009**: A file `install` creates MUST be readable by its owner only; a file it replaces keeps
  its permission bits, and the backup has the bits of the original.
- **FR-010**: The server name MUST be 1 to 64 letters, digits, `-` or `_`. A name derived from the
  API's title (untrusted text) MUST be reduced to that set.
- **FR-012**: On Windows, where the entry runs through `cmd`, `install` MUST refuse an argument
  (the configuration path) that contains a character `cmd` does not pass on as written
  (`& | < > ^ % !`), and MUST write and print nothing.
- **FR-011**: Tests MUST use temporary directories in place of real client locations and MUST NOT
  run a real client command.

## Out of scope

Clients that only accept a remote server (ChatGPT, Claude on the web), one-click install links, any
change to how `serve` runs, project-level client files (`.cursor/mcp.json`, `.vscode/mcp.json`,
`.mcp.json`), and files with comments (JSONC).
