# Feature Specification: A name for the server that a plugin or extension can set

**Feature Branch**: `fv/173-work` (issue AIProductLabs/instant-mcp#173)

**Created**: 2026-12-09

**Status**: Implemented. What Claude Desktop shows was not checked by hand (see "Not verified
here" in [plan.md](plan.md)).

**Input**: "Feedback from the first hand test of the Claude Code plugin (#170): the server shows
up as `instant-mcp`, whatever API it serves. With the weather API, a user wants to see something
like `weather`, and to tell two APIs apart. Read Claude Code's current plugin documentation
first. Add a way to name the server that a plugin or extension can set. If Claude Code cannot
rename the server key, say so in the plugin docs and show `instant-mcp install claude-code --name
<name>` as the way to get a named server, and to add a second API. Document what the name changes
in each client and what it does not."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The server says what it is called (Priority: P1)

Someone who runs Instant MCP sets `server.name: weather` in the configuration file, or
`INSTANT_MCP_NAME=weather` in the environment. A client that connects is told the server is
`weather` (`serverInfo.name`).

**Independent Test**: `npx vitest run test/config-server.test.ts test/serve-env.test.ts
test/library.test.ts`.

**Acceptance Scenarios**:

1. **Given** neither is set, **When** a client connects, **Then** the name is `instant-mcp`, as
   before.
2. **Given** `INSTANT_MCP_NAME=weather`, **When** `serve` runs from the environment, with
   `--config` or with `--api`, **Then** the name is `weather`; with a file that has `server.name`,
   the variable wins.
3. **Given** a name with a space, **When** the server starts, **Then** it stops and the message
   names the variable or the field.
4. **Given** an empty `INSTANT_MCP_NAME`, **Then** it is the same as unset.

### User Story 2 - The plugin and the extension have the option (Priority: P1)

A user of the Claude Code plugin sets `server_name`; a user of the Claude Desktop extension fills
in "Server name". The server is started with `INSTANT_MCP_NAME` set to it. Left empty, nothing
changes.

**Independent Test**: `npx vitest run test/claude-code-plugin.test.ts test/extension.test.ts`.

### User Story 3 - A user knows how to see `weather` in the client (Priority: P1)

Claude Code lists a plugin's server by the plugin's name and the key in its manifest, which no
option can change, and keeps one set of options for a plugin. The plugin's documentation says so
and shows `instant-mcp install claude-code --name weather` for a named server and for a second
API.

**Independent Test**: by hand, in an empty `CLAUDE_CONFIG_DIR`: `claude mcp list` with the plugin
installed with `server_name=weather`, and with an entry from `install claude-code --name weather`.

## Requirements *(mandatory)*

- **FR-001**: `server.name` is optional: 1 to 64 letters, digits, `-` or `_`, starting with a
  letter or digit (the names `install --name` accepts). It is `serverInfo.name`.
- **FR-002**: `INSTANT_MCP_NAME` overrides it, for a file, for `serve --api` and for `serve` from
  the environment. Empty is unset.
- **FR-003**: Unset, the name is `instant-mcp`. The name is not taken from the API's title: that
  would rename every server now running, and the acceptance of the issue is that unset behaviour
  does not change.
- **FR-004**: The name changes nothing else: not the tools, their names, or what is exposed.
- **FR-005**: `env --config` prints `INSTANT_MCP_NAME` for a file with `server.name`.
- **FR-006**: The library's `createMcpServer` and handlers use `server.name` when their `name`
  option is not given.
- **FR-007**: The plugin and the extension pass the option in the environment, never on the
  command line; the extension does not pass a name from Claude Desktop's own environment.
- **FR-008**: The documentation says, for each client, which name the client lists and what
  `server.name` changes there, and which of that was observed.

## Success Criteria *(mandatory)*

- **SC-001**: With the name set to `weather`, what Claude Code shows is recorded with the Claude
  Code version in `docs/clients.md` and in the pull request.
- **SC-002**: Unset, every test that existed before passes unchanged in what it expects of the
  name.
