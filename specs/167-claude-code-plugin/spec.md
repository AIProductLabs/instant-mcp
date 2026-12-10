# Feature Specification: Claude Code plugin that registers the Instant MCP server

**Feature Branch**: `fv/167-work` (issue AIProductLabs/instant-mcp#167, listing 3 of #29)

**Created**: 2026-12-09

**Status**: Implemented. A tool has not been called from a signed-in Claude Code session (see
"Not verified here" in [plan.md](plan.md)).

**Input**: "Add the plugin metadata and a marketplace file to this repository, so a user can add
the repository as a marketplace and install the plugin, which registers the Instant MCP server.
Start by reading Claude Code's current plugin and plugin-marketplace documentation. Decide between
one generic server entry that asks the user for the API URL (and an optional token), if the
plugin format supports user-supplied settings, or a plugin that documents `claude mcp add` only.
Keep the plugin's version in step with the package at each release."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Two commands add an API to Claude Code (Priority: P1)

A Claude Code user runs `claude plugin marketplace add AIProductLabs/instant-mcp` and
`claude plugin install instant-mcp@instant-mcp --config api_url=<url>`. Claude Code starts
Instant MCP for that API and offers its read operations as tools.

**Independent Test**: `npx vitest run test/claude-code-plugin.test.ts`; by hand, the two commands
in an empty `CLAUDE_CONFIG_DIR`, then `claude mcp list`.

**Acceptance Scenarios**:

1. **Given** the API URL and three operationIds as options, and the token left empty, **When**
   Claude Code starts the plugin's server, **Then** it connects and the server lists exactly
   those operations.
2. **Given** a token option, **When** the server is started, **Then** it reads the token from
   `INSTANT_MCP_TOKEN`, and the token is not on the command line or in `settings.json`.
3. **Given** an API that declares a credential and an empty token option, **When** the server is
   started, **Then** it stops and names the variable; a token in Claude Code's own environment is
   not used.

### User Story 2 - The plugin follows each release (Priority: P1)

A maintainer merges the release pull request. The plugin's version and the package version it
starts are the new version, with no step by hand.

**Independent Test**: the release pull request's diff of `plugin/.claude-plugin/plugin.json`; the
test fails on a pull request where they differ from `package.json`.

## Requirements *(mandatory)*

- **FR-001**: The repository MUST hold a marketplace file that lists one plugin, and the plugin's
  manifest, such that Claude Code's own validation passes with warnings treated as errors.
- **FR-002**: The plugin MUST declare three options: the API URL (required), an operations list
  (optional), and a token (optional, marked sensitive).
- **FR-003**: The plugin MUST register one stdio server that starts the published package at the
  plugin's version, with the options passed in the environment only.
- **FR-004**: A variable in the environment Claude Code was started in MUST NOT change which
  operations are exposed, where requests go, the credential, or the transport.
- **FR-005**: The listing text MUST be the `description` in `package.json`.
- **FR-006**: Release Please MUST set the plugin's version and the package version it starts, and
  a test MUST fail when either differs from `package.json` or when a file does not parse.
- **FR-007**: The README's "Install" section MUST give the two commands.
- **FR-008**: The documentation MUST say what was checked in Claude Code, with its version, and
  what was not.
- **FR-009**: No runtime behavior changes. No file under `src/` changes.

## Out of scope

Submitting the plugin to a directory of plugins, an icon, more than one API per installation, and
the other listings in #29.
