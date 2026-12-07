# Feature Specification: Official container image, published on release

**Feature Branch**: `fv/36-work` (issue AIProductLabs/instant-mcp#36)

**Created**: 2026-12-06

**Status**: Implemented, except starting with no configuration file, which waits for issue #35
(see "Not done here" in [plan.md](plan.md)). The publishing job first runs on the next release tag.

**Input**: "A container image is the portability baseline named in `docs/product-direction.md`: it
is what Fly.io, container services and a local Docker run all consume. There is no image today."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Serve over HTTP from a container (Priority: P1)

An operator mounts a configuration, passes a server token, and gets an MCP server on a published
port, with no Node.js on the machine.

**Independent Test**: `node scripts/docker-smoke.mjs <image>`.

**Acceptance Scenarios**:

1. **Given** a configuration with `server.auth` mounted at `/config/instant-mcp.yaml` and the
   token in the environment, **When** the container starts with no command, **Then** `/mcp`
   lists and calls tools for a caller with the token, answers `401` without it, and Docker
   reports the container healthy.
2. **Given** a configuration without `server.auth`, **When** the container starts with no command,
   **Then** it exits non-zero and stderr says that inbound authentication is missing.
3. **Given** the image, **When** it is inspected, **Then** its user is not root and its
   `org.opencontainers.image.version` label is the version `instant-mcp --version` prints.

### User Story 2 - Use the image from a local client over stdio (Priority: P2)

A person without Node.js adds `docker run -i --rm ... serve --config ...` to an MCP client. The
client starts the container and talks to it over standard input and output.

**Acceptance Scenarios**:

1. **Given** a mounted configuration, **When** `docker run -i <image> serve --config <path>`
   receives `initialize` and `tools/list`, **Then** it answers on stdout and exits 0 at end of
   input.

### User Story 3 - A release publishes the image (Priority: P1)

A maintainer merges the release pull request. After the package is on npm and has been run, the
image for that version is on GitHub Container Registry for both architectures.

**Acceptance Scenarios**:

1. **Given** a stable version tag, **When** the Release workflow finishes, **Then**
   `ghcr.io/aiproductlabs/instant-mcp` has the tags `X.Y.Z`, `X.Y` and `latest`, each with a
   `linux/amd64` and a `linux/arm64` image, a provenance attestation and an SBOM.
2. **Given** a pre-release version tag, **When** the workflow finishes, **Then** the tags are
   `X.Y.Z-rc.N` and `next`; `latest` and `X.Y` have not moved.
3. **Given** a version whose image tag exists, **When** the workflow is re-run, **Then** nothing is
   pushed.

### User Story 4 - A broken image is caught in the pull request (Priority: P2)

A contributor changes the `Dockerfile` or the Docker example. The pull request builds the image
from the pull request's code, starts it, and calls `/healthz` and one tool. Nothing is pushed.

## Requirements *(mandatory)*

- **FR-001**: The image MUST install the npm package. It MUST NOT build from source: there is one
  build path, the one that produces the npm package.
- **FR-002**: The base MUST be an official Node.js LTS slim image, pinned by digest. The image
  MUST NOT add tools to the base.
- **FR-003**: The image MUST run as a non-root user, named by number.
- **FR-004**: The default command MUST be
  `serve --config /config/instant-mcp.yaml --transport http --host 0.0.0.0`, with the port from
  `PORT`. Any other `instant-mcp` command MUST be runnable as `docker run <image> <command>`.
- **FR-005**: The image MUST NOT weaken the rule of issue #32: without inbound authentication the
  server does not listen on a non-loopback address, so the container exits.
- **FR-006**: The image MUST declare a `HEALTHCHECK` against `/healthz` that needs nothing but
  Node.js and follows `PORT`.
- **FR-007**: The version label MUST equal the installed package version; a build where they
  differ MUST fail.
- **FR-008**: The Release workflow MUST publish only after `verify-published` succeeded, for
  `linux/amd64` and `linux/arm64`, with build provenance and an SBOM, and MUST run the image
  before pushing it.
- **FR-009**: A pre-release MUST NOT move `latest` or a minor tag. A re-run MUST NOT move any tag
  of a version that is already published.
- **FR-010**: A pull request MUST NOT push an image.
- **FR-011**: No secret is written into the image, the example files or the logs. Tokens are
  passed as environment variables named by the configuration.
- **FR-012**: No runtime behavior changes. No file under `src/` changes.

## Out of scope

Docker Hub and the Docker MCP catalog (issue #29), Kubernetes manifests, Helm charts, and TLS
termination.
