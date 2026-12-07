# Feature Specification: Exercise the published package in the Release run

**Feature Branch**: `fv/81-work` (issue AIProductLabs/instant-mcp#81)

**Created**: 2026-12-06

**Status**: Implemented. The `verify-published` job itself first runs on the next release tag
(see "Not verified here" in [plan.md](plan.md)).

**Input**: "The `verify-published` job only checks `npx instant-mcp@X.Y.Z --version`. A package
that starts but cannot load a configuration, serve over stdio or listen over HTTP would pass.
Validate the NWS example, list the tools over HTTP and over stdio, with no call to the upstream
API, reusing the script behind `npm run smoke:pack`."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A release that cannot serve fails (Priority: P1)

A maintainer merges the release pull request. If the version on npm cannot list its tools over
stdio or HTTP, the Release run is red, so the maintainer knows before users do.

**Independent Test**: `node scripts/published-smoke.mjs <version>` from a checkout of that
version's tag.

**Acceptance Scenarios**:

1. **Given** a version on npm installed into an empty directory, **When** `validate` runs against
   `examples/nws/instant-mcp.yaml`, **Then** it lists the three NWS tools.
2. **Given** the same install, **When** `serve --transport http` starts on a free loopback port,
   **Then** `GET /healthz` answers 200, and `initialize` and `tools/list` on `POST /mcp` return
   the three tools; the process exits 0 on SIGTERM.
3. **Given** the same install, **When** `serve` starts over stdio and receives `initialize` and
   `tools/list`, **Then** it returns the same tool names as over HTTP, and exits 0 at end of
   input.
4. **Given** a published version where any of these fail, **When** the job runs, **Then** it
   fails and prints what failed, with the server's stderr.

### User Story 2 - The same checks before publishing (Priority: P1)

A contributor's pull request runs the same checks against the packed tarball, so a package that
cannot serve is caught before it is published.

**Independent Test**: `npm run smoke:pack`.

## Requirements *(mandatory)*

- **FR-001**: The checks on an installed package MUST be one piece of code, used by both
  `npm run smoke:pack` and the `verify-published` job.
- **FR-002**: The checks MUST NOT call the upstream API. Only `initialize` and `tools/list` are
  sent.
- **FR-003**: Every server the checks start MUST be stopped before the script exits, including
  when a check fails or times out. Each wait has a time limit.
- **FR-004**: The published-package check MUST install an exact version, not a range or a
  dist-tag.
- **FR-005**: No runtime behavior changes. No file under `src/` changes.
- **FR-006** (added for issue #104): Before the published version is run or installed, the job
  MUST wait until the registry lists the version, in the metadata that `npm install` reads and in
  the full metadata, and serves its tarball. The wait MUST end after 20 minutes with a message
  that says re-running is safe. For v0.3.0 the job ran `npx` seconds after the upload and failed
  with `ETARGET`, then `E404`; npm served the tarball about 10 minutes later.

## Out of scope

Calling a tool (that needs the upstream API), and running the smoke test on Windows or macOS
runners.
