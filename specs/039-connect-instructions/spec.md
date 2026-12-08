# Feature Specification: Connect instructions from the server, and a tested client compatibility matrix

**Feature Branch**: `fv/39-work` (issue AIProductLabs/instant-mcp#39)

**Created**: 2026-12-07

**Status**: Implemented. What was not verified is listed under "Not verified" in
[plan.md](plan.md).

**Input**: "Running the server is half of setup. The other half is adding it to a client, and each
client does that differently: a JSON file, a command, a settings screen, a link. Today the docs
describe two clients by hand. Users should be told exactly what to do for their client, and 'works
with X' should be a tested statement."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The exact step for my client, for a local configuration (Priority: P1)

A person has a configuration. `instant-mcp connect --config <path> --client claude-code` prints a
command they paste, and Claude Code starts the server.

**Independent Test**: paste the printed command; `claude mcp list` reports the server connected.

**Acceptance Scenarios**:

1. **Given** a configuration that serves over stdio, **When** `connect --client claude-code` runs,
   **Then** it prints `claude mcp add <name> -- npx -y instant-mcp@<version> serve --config
   <absolute path>`.
2. **Given** the same configuration, **When** `connect` runs without `--client`, **Then** it prints
   a section for each of the six clients, and says for Claude on the web and ChatGPT that they
   connect to a URL only.
3. **Given** a client `install` can change, **When** `connect` prints its entry, **Then** the entry
   is the one `install --dry-run` prints.

### User Story 2 - The exact step for a hosted server (Priority: P1)

A person runs the server over HTTP behind a public address. `connect` prints steps that use that
address and say which authentication the client will use.

**Acceptance Scenarios**:

1. **Given** `--url https://mcp.example.com/mcp` and a configuration with bearer authentication,
   **When** `connect --client claude-code` runs, **Then** it prints
   `claude mcp add --transport http <name> <url> --header "Authorization: Bearer $<VARIABLE>"`, and
   the token is nowhere in the output.
2. **Given** `INSTANT_MCP_PUBLIC_URL`, **When** `connect --config` runs, **Then** the steps use it.
3. **Given** an OAuth configuration, **When** `connect` runs, **Then** the URL is
   `server.auth.resource`, and the steps for Claude on the web and ChatGPT name the settings screen
   and the values to enter.
4. **Given** a URL and no configuration, **When** `connect --url <url> --auth oauth` runs,
   **Then** it prints the steps for a server it has not contacted.

### User Story 3 - "Works with X" is a recorded check (Priority: P1)

A person who wants to know whether their client works opens `docs/clients.md` and sees, per client,
transport and authentication, whether it was verified, when, and with which versions.

**Acceptance Scenarios**:

1. **Given** `docs/clients.md`, **Then** every cell for the six clients is `Verified` or `Stale`
   with a date, `Unverified`, or `Not supported`.
2. **Given** a client added to `connect` without a row in the table, **When** the tests run,
   **Then** they fail.

### User Story 4 - The server's side is tested on every change (Priority: P1)

A conformance test drives the built server with the MCP SDK client over stdio, HTTP without
authentication, HTTP with a bearer token, and HTTP with OAuth.

### User Story 5 - The server says how to connect (Priority: P2)

On startup over HTTP, `serve` logs its MCP URL and one line with the `connect` command.

## Requirements *(mandatory)*

- **FR-001**: `instant-mcp connect` MUST print, for a configuration (`--config`) or a server URL
  (`--url`), the step for each supported client: a command, a JSON entry with the file it goes in,
  or a settings path with the values to enter. `--client <name>` MUST print one client.
- **FR-002**: For a client that has install links (Cursor, VS Code), `connect` MUST print the link
  when the entry can be carried in one.
- **FR-003**: `connect` MUST NOT write to any file, run any client command, contact the server, or
  read the value of a credential or an inbound token. Its output MUST NOT contain a secret.
- **FR-004**: Over HTTP the URL MUST be, in order: `--url`, `INSTANT_MCP_PUBLIC_URL`,
  `server.auth.resource` for OAuth, the address the configuration listens on. When the last is
  used, the output MUST say that only this machine reaches it. A port of 0 MUST be an error.
- **FR-005**: The output MUST state the authentication the client will use: from `server.auth`
  with `--config`, from `--auth` (default `none`) with `--url` alone.
- **FR-006**: When a client cannot connect to the server described (a hosted client and stdio, a
  non-public URL, or a bearer token), `connect` MUST say why instead of printing steps; with
  `--client` it MUST exit 1.
- **FR-007**: What is known about a client MUST live in one file per client, read by both `install`
  and `connect`.
- **FR-008**: `serve` over HTTP MUST log the `connect` command for its configuration at startup,
  and the public URL when `INSTANT_MCP_PUBLIC_URL` is set.
- **FR-009**: `docs/clients.md` MUST hold the matrix for Claude Code, Claude Desktop, Claude on the
  web, ChatGPT, Cursor and VS Code, against stdio and HTTP with no authentication, a bearer token
  and OAuth, each cell marked as in User Story 3, with the versions in notes.
- **FR-010**: `CONTRIBUTING.md` MUST have a release step: re-verify the matrix before a minor
  release, or mark cells stale.
- **FR-011**: A conformance test MUST drive the server with the MCP SDK client over stdio, HTTP
  with a bearer token, and HTTP with OAuth (and HTTP without authentication).

## Out of scope

Writing into client configuration files (`install`, #28); marketplace listings (#29); contacting
the server at `--url` to discover its authentication; clients beyond the six (they are added when
someone has verified them).
