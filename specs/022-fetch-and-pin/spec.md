# Feature Specification: Fetch an OpenAPI description from a URL and pin it

**Feature Branch**: `fv/22-work` (issue AIProductLabs/instant-mcp#22)

**Created**: 2026-12-06

**Status**: Implemented

**Input**: "`api.openapi` must be a local file, and Instant MCP never downloads a description.
Add a download step that keeps that property: the description is fetched once by an explicit
command, saved locally, and pinned by hash. `serve` still never touches the network to load a
description."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Download a description once (Priority: P1)

An operator runs `instant-mcp fetch <url> [--out <file>]`. The document is downloaded, checked
with the loader `validate` uses, saved, and its title, version, operation count, and SHA-256 are
printed.

**Independent Test**: `test/fetch.test.ts`, "fetch", against a local HTTP server.

**Acceptance Scenarios**:

1. **Given** a URL serving a valid OpenAPI document, **When** `fetch <url> --out openapi.json`
   runs, **Then** the file holds the served bytes unchanged, `validate` accepts it, and the output
   contains its SHA-256.
2. **Given** a URL that resolves to a private or loopback address, **When** `fetch` runs without
   `--allow-private-network`, **Then** it exits 1 and saves nothing.
3. **Given** a body longer than the size limit, **When** `fetch` runs, **Then** it exits 1 without
   reading the whole body, and saves nothing.
4. **Given** a body that is not a loadable OpenAPI document, **When** `fetch` runs, **Then** it
   exits 1 and saves nothing.

### User Story 2 - The local file cannot change unnoticed (Priority: P1)

The configuration records `api.source.url` and `api.source.sha256`. `validate` and `serve` hash
the local file and stop if it differs.

**Independent Test**: `test/fetch.test.ts`, "api.source.sha256"; `test/openapi/source.test.ts`.

**Acceptance Scenarios**:

1. **Given** `api.source.sha256` set to the file's hash, **When** one byte of the file changes,
   **Then** `validate` and `serve` exit 1 with a message naming the expected and the actual hash,
   and `serve` does not start.
2. **Given** `api.source`, **When** `validate` or `serve` runs, **Then** no request is made to
   `api.source.url`.

### User Story 3 - See what changed upstream (Priority: P2)

An operator runs `instant-mcp refresh --config <file>`. The document at `api.source.url` is
downloaded again and compared with the local file.

**Independent Test**: `test/fetch.test.ts`, "refresh".

**Acceptance Scenarios**:

1. **Given** an unchanged upstream, **When** `refresh` runs with or without `--write`, **Then** it
   reports no change and writes nothing.
2. **Given** a changed upstream, **When** `refresh` runs without `--write`, **Then** it lists the
   operationIds added, removed, and changed in method or path, and the allowlisted operations
   among the removed and changed ones, and writes nothing.
3. **Given** a changed upstream, **When** `refresh --write` runs, **Then** the local file is
   replaced and `api.source.sha256` is updated in the configuration file.

## Requirements *(mandatory)*

- **FR-001**: `fetch` MUST validate the download with the same parser, normalizer, and limits as
  `validate` before saving it, and MUST save the bytes unchanged.
- **FR-002**: `fetch` MUST NOT replace an existing file unless `--force` is given.
- **FR-003**: `api.source` MUST be an optional mapping with a required `url` (http or https, no
  user info, no fragment) and an optional `sha256` (64 hexadecimal characters). It MUST NOT be
  settable from the environment.
- **FR-004**: When `api.source.sha256` is set, loading the description MUST fail unless the bytes
  that are parsed have that hash.
- **FR-005**: `serve` and `validate` MUST NOT make a network request to load a description.
- **FR-006**: Downloads MUST use `https`; `http` only with `--allow-private-network`. They MUST
  refuse private, loopback, link-local, cloud-metadata, and reserved addresses on every
  connection unless `--allow-private-network` is given, follow at most 5 redirects with each
  target rechecked, share one timeout across the redirect chain, stop reading at the size limit,
  and send no credentials.
- **FR-007**: `refresh` MUST write nothing without `--write`, and nothing at all if the new
  document does not load.
- **FR-008**: `refresh` MUST NOT change the operation allowlist.
- **FR-009**: Error messages MUST NOT contain the query string of a URL.

## Out of scope

- Finding a description from an API's base URL (part of `init`).
- Descriptions that need authentication to download.
- Downloading at `serve` time, or any automatic refresh.
- Listing changes to parameters, schemas, or descriptions in `refresh`.
