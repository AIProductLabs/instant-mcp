# Feature Specification: Claude Desktop extension bundle built on each release

**Feature Branch**: `fv/116-work` (issue AIProductLabs/instant-mcp#116, listing 2 of #29)

**Created**: 2026-12-07

**Status**: Implemented. The `publish-extension` job itself first runs on the next release tag,
and nobody has installed the file in Claude Desktop by hand (see "Not verified here" in
[plan.md](plan.md)).

**Input**: "Build a Claude Desktop extension bundle at each release, so that a non-developer can
install Instant MCP, fill in a short form and call a tool, without a terminal or JSON. Start by
reading Anthropic's current documentation for Claude Desktop extensions. The manifest declares
the user settings as a form: the API URL, an optional operations list, and an optional token
marked as sensitive. It runs `serve --api` with those values. The release workflow builds the
bundle from the published package version and attaches it to the GitHub Release."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Install from a file and a form (Priority: P1)

A person who does not use a terminal downloads `instant-mcp.mcpb` from the latest release and
opens it with Claude Desktop. They enter an API's URL, and a token if the API needs one. Claude
Desktop starts Instant MCP with those values and offers the API's read operations as tools.

**Independent Test**: `npm run smoke:extension`, which builds the file, unpacks it and starts its
server with the form values in the environment; `npx vitest run test/extension.test.ts`.

**Acceptance Scenarios**:

1. **Given** the form with an API URL and two operationIds, and the token left empty, **When**
   the client starts the bundle's server entry, **Then** the server lists exactly those two
   operations as tools and no token is sent to the API.
2. **Given** a token in the form, **When** the server is started, **Then** `serve --api` reads it
   from `INSTANT_MCP_TOKEN` and it is not on the command line.
3. **Given** the API URL left empty, **When** the server is started, **Then** it stops with a
   message that says which setting to fill in.

### User Story 2 - Each release carries the file (Priority: P1)

A maintainer merges the release pull request. After the package is on npm and has been run, the
Release workflow builds the bundle from that version and attaches it to the GitHub Release.

**Independent Test**: the `publish-extension` job of a Release run, then
`https://github.com/AIProductLabs/instant-mcp/releases/latest/download/instant-mcp.mcpb`.

### User Story 3 - A broken bundle is caught in the pull request (Priority: P1)

A contributor changes the manifest, the server entry or the CLI. CI builds the bundle from the
pull request's code, validates it with the packaging tool and runs it.

## Requirements *(mandatory)*

- **FR-001**: The manifest MUST declare three settings: the API URL (required), an operations
  list (optional), and a token (optional, marked sensitive so the client stores it in the
  operating system's secure store).
- **FR-002**: The bundle's server entry MUST start `serve --api` with the form's values. A
  setting left empty MUST be left out, whether the client passes it as an empty value or as an
  unfilled placeholder. A test MUST cover the mapping, including the empty token.
- **FR-003**: The token MUST reach the server in the environment only, never in an argument, a
  file, or the log.
- **FR-004**: CI MUST build the bundle, validate it with the packaging tool's own validation, and
  start the packed server.
- **FR-005**: The Release workflow MUST build the bundle from the published package version, after
  `verify-published`, and attach it to the GitHub Release. The job MUST be safe to re-run.
- **FR-006**: The packaging tool MUST be pinned and checked before it runs, and MUST NOT become a
  dependency of the package.
- **FR-007**: The README MUST have an "Install" section that links the bundle from the latest
  release.
- **FR-008**: The documentation MUST say that the bundle has not been installed in Claude Desktop
  by hand, and the client table MUST record it as unverified.
- **FR-009**: No runtime behavior changes. No file under `src/` changes.

## Out of scope

Installing the bundle in Claude Desktop by hand (recorded in `docs/clients.md`, #39), signing the
bundle, an icon, listing it in a directory of extensions, and the other listings in #29.
