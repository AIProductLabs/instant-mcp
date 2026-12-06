# Feature Specification: Publish to npm

**Feature Branch**: `fv/21-work` (issue AIProductLabs/instant-mcp#21)

**Created**: 2026-12-06

**Status**: Implemented in the repository. The first publication needs the maintainer (see
"Needs the maintainer").

**Input**: "Publish to npm so `npx instant-mcp` works: package metadata, version 0.1.0, a release
workflow on version tags with npm trusted publishing and provenance, a packed-tarball smoke test
in CI, a changelog, release steps, and docs whose main path is `npx instant-mcp`."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Run without a checkout (Priority: P1)

A user with only Node.js runs `npx instant-mcp ...`, and an MCP client starts the server with
`"command": "npx", "args": ["-y", "instant-mcp", "serve", "--config", ...]`.

**Independent Test**: `npm run smoke:pack` installs the packed tarball into an empty directory and
runs the installed binary. The real `npx` path can only be checked after the first publication.

**Acceptance Scenarios**:

1. **Given** the packed tarball installed in an empty directory, **When** `instant-mcp --help`,
   `instant-mcp --version`, and `instant-mcp validate --config examples/nws/instant-mcp.yaml` run,
   **Then** each exits 0, the version equals `package.json`, and `validate` lists three tools.
2. **Given** the tarball, **When** its file list is read, **Then** it holds only `dist/`,
   `README.md`, `LICENSE`, and `package.json`.

### User Story 2 - Release from a tag (Priority: P1)

A maintainer pushes `vX.Y.Z`; the workflow checks, builds, and publishes with provenance, using
an npm token held as a repository secret.

**Acceptance Scenarios**:

1. **Given** a tag that is not `v` plus the `package.json` version, **When** the workflow runs,
   **Then** it fails in its first step after checkout, before anything is installed or published.
2. **Given** a matching tag, **When** lint, typecheck, tests, the build, or the smoke test fail,
   **Then** nothing is published.

### User Story 3 - Docs lead with npx (Priority: P2)

`README.md` and `docs/getting-started.md` use `npx instant-mcp`; build-from-source is a short
section for contributors.

## Requirements *(mandatory)*

- **FR-001**: `package.json` MUST carry `repository`, `homepage`, `bugs`, and `keywords`, and
  version `0.1.0`.
- **FR-002**: CI MUST run the packed-tarball smoke test on every pull request.
- **FR-003**: The release workflow MUST run on `v*` tags, verify the tag against `package.json`,
  run lint, typecheck, tests, build, and the smoke test, and publish with `--provenance` through
  an npm token read from the `NPM_TOKEN` repository secret. The token MUST NOT appear in any
  file. (The issue asked for trusted publishing with no stored token; the maintainer chose a
  token.)
- **FR-004**: `CHANGELOG.md` MUST have the `0.1.0` entry and `CONTRIBUTING.md` MUST document the
  release steps.
- **FR-005**: No runtime behavior changes.

## Needs the maintainer

- Choose the npm account or organization that owns `instant-mcp`, and add an npm access token as
  the `NPM_TOKEN` repository secret.
- Confirm the unscoped name `instant-mcp`.
- Set the release date in `CHANGELOG.md` and push the `v0.1.0` tag.

## Out of scope

Homebrew, a container image, and marketplace listings.
