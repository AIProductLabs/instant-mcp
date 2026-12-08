# Feature Specification: List Instant MCP in the official MCP Registry

**Feature Branch**: `fv/115-work` (issue AIProductLabs/instant-mcp#115, listing 1 of #29)

**Created**: 2026-12-07

**Status**: Implemented. The `publish-registry` job itself first runs on the next stable release
tag (see "Not verified here" in [plan.md](plan.md)).

**Input**: "List Instant MCP in the official MCP Registry, and have each release update the
listing. Start by reading the registry's current publishing documentation. Prefer the
GitHub-based namespace proven from the release workflow, so that no personal account or manual
login is needed. Pre-releases are not listed."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A release updates the listing (Priority: P1)

A maintainer merges the release pull request for a stable version. After the package is on npm
and has been run, the Release workflow publishes `server.json` to the registry. Nobody edits a
listing or logs in.

**Independent Test**: the `publish-registry` job of a Release run, then
`curl https://registry.modelcontextprotocol.io/v0.1/servers/io.github.AIProductLabs%2Finstant-mcp/versions/latest`.

**Acceptance Scenarios**:

1. **Given** a stable version tag whose package is on npm, **When** the Release workflow runs,
   **Then** the registry lists that version of `io.github.AIProductLabs/instant-mcp`.
2. **Given** a version the registry already lists, **When** the job is re-run, **Then** it
   publishes nothing and succeeds.
3. **Given** a pre-release version tag, **When** the Release workflow runs, **Then** the job is
   skipped and the listing does not change.

### User Story 2 - A wrong listing is caught in the pull request (Priority: P1)

A contributor changes `server.json`, `package.json` or the README's first sentence. CI fails if
the listing would be rejected by the registry, or if it says something the package does not do.

**Independent Test**: `npx vitest run test/server-json.test.ts test/release-check.test.ts` and
`node scripts/release-check.mjs`.

## Requirements *(mandatory)*

- **FR-001**: `server.json` MUST validate against the schema the registry publishes, in CI.
- **FR-002**: The server name MUST be `io.github.AIProductLabs/instant-mcp`, and `package.json`
  MUST carry it as `mcpName`, which is how the registry checks who owns the npm package.
- **FR-003**: `server.json` MUST name the npm package and its version, and both versions MUST be
  the `package.json` version. Release Please MUST set them in the release pull request.
- **FR-004**: The description in `server.json`, the description in `package.json` and the first
  sentence of the README MUST be the same text. A check MUST fail when they differ.
- **FR-005**: The listing MUST NOT claim support that is not tested. Every argument and
  environment variable in `server.json` MUST be covered by a test that starts the server with
  the command line the listing describes.
- **FR-006**: The publish step MUST run after `verify-published`, for stable versions only, and
  MUST be safe to re-run.
- **FR-007**: The publish step MUST NOT need a personal account, a stored token or a manual
  login.
- **FR-008**: The tool that publishes MUST be pinned to a version and verified before it runs.
- **FR-009**: No runtime behavior changes. No file under `src/` changes.

## Out of scope

Listing the container image or the HTTP transport, the other listings in #29 (Claude Desktop
extension, Claude Code plugin, other directories), and a README "Install" section that links the
listing, which belongs with the first release that is listed.
