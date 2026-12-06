# Feature Specification: Getting-started guide and runnable examples

**Feature Branch**: `fv/8-work` (issue AIProductLabs/instant-mcp#8)

**Created**: 2026-12-06

**Status**: Implemented

**Input**: "MVP 7/7: Document minimum configuration and connecting an MCP client. Worked example
against the public US National Weather Service API; a runnable example under `examples/` matching
the e2e test; safety notes; README status."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - From a clean checkout to a working tool call (Priority: P1)

A developer clones the repository, builds it, connects an MCP client to `instant-mcp serve`, and
gets a forecast from the NWS API through the agent.

**Independent Test**: follow `docs/getting-started.md` steps 1-6 against the live NWS API (manual;
CI does not call it). `test/examples.test.ts` validates `examples/nws/instant-mcp.yaml` offline.

**Acceptance Scenarios**:

1. **Given** a clean checkout, **When** the reader runs the install and `validate` commands from
   the guide, **Then** `validate` lists exactly `point`, `gridpoint_forecast`, and
   `alerts_active_area`.
2. **Given** the client configuration from the guide, **When** the agent calls `point`, then
   `gridpoint_forecast` with the returned `gridId`/`gridX`/`gridY`, then `alerts_active_area` with
   the state, **Then** each result is the `application/geo+json` body as text.
3. **Given** the same server, **When** the agent lists tools, **Then** the other 66 NWS operations
   are absent, and calling one by name is rejected.

### User Story 2 - Offline example (Priority: P1)

**Independent Test**: `test/examples.test.ts` starts `examples/petstore/mock-api.mjs` and runs
`serve` with `examples/petstore/instant-mcp.yaml` through the CLI entry point.

**Acceptance Scenarios**:

1. **Given** the mock API and `PETSTORE_TOKEN`, **When** the client lists tools, **Then** it sees
   `listPets` and `showPetById`; `deletePet` (a write without `allowWrite`) is hidden.
2. **Given** a call to `showPetById`, **When** it runs, **Then** the mock receives the bearer token
   from the environment and the result carries the pet; the token never appears in logs.

### User Story 3 - Understand the safety model (Priority: P2)

The guide explains allowlist semantics, write opt-in, origin pinning, `allowPrivateNetwork`, and
secrets via environment only, and the README links to the guide.

## Requirements *(mandatory)*

- **FR-001**: `docs/getting-started.md` MUST cover install/build, the minimum configuration,
  `validate`, `serve`, and a generic `command`/`args`/`env` MCP client configuration that works on
  macOS, Linux, and Windows.
- **FR-002**: `examples/nws/` MUST contain the configuration and the unaltered, public-domain NWS
  OpenAPI document, with its source recorded.
- **FR-003**: `examples/petstore/` MUST run without network access and MUST be exercised by CI.
- **FR-004**: No runtime behavior changes.

## Out of scope

An example that needs a token against a real API (GitHub REST, after #17), npm publishing, and
documentation hosting.
