# Feature Specification: Tool names that strict clients accept

**Feature Branch**: `fv/239-work` (issue AIProductLabs/instant-mcp#239)

**Created**: 2026-12-23

**Status**: Implemented.

**Input**: "Some MCP clients refuse a tool name with a dot, or one longer than 64 characters. Every
method of a Google Discovery document gets a tool name that such a client refuses. Today a user has
to set `operations.<id>.name` for each operation by hand."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A strict client accepts every tool (Priority: P1)

The operator writes `tools.names: strict`. `youtube.videos.list` is served as
`youtube_videos_list`.

**Independent Test**: `npx vitest run test/catalog.test.ts test/search-mode.test.ts`.

**Acceptance Scenarios**:

1. **Given** the setting, **Then** a derived name has only `A-Z a-z 0-9 _ -` and at most 64
   characters.
2. **Given** the setting and `operations.<id>.name`, **Then** the tool has the set name, as written.
3. **Given** the setting and two names that are equal without case, **When** the server starts,
   **Then** it stops and the message names both operationIds.
4. **Given** no setting, **Then** every name is what it was.

## Requirements *(mandatory)*

- **FR-001**: `tools.names` is optional; `strict` is its only value.
- **FR-002**: With it, each character outside `[A-Za-z0-9_-]` becomes `_` and the name is cut to 64
  characters. A set name wins and is not changed or refused for its form.
- **FR-003**: With it, names are compared without case, set or derived, writes that policy keeps
  out included, and the three search tools' names in search mode. A clash is an error, never
  resolved with a suffix.
- **FR-004**: Without it, names and their comparison, which is with case, do not change.
- **FR-005**: `env --config` refuses the file when the setting changes the name of an operation it
  would print: no variable carries it.

## Success Criteria *(mandatory)*

- **SC-001**: Every test that existed before passes unchanged.
- **SC-002**: The JSON schema accepts and rejects the same values as the loader.
