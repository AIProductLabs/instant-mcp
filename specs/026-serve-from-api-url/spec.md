# Feature Specification: Run from an API URL with no configuration file

**Feature Branch**: `fv/26-work` (issue AIProductLabs/instant-mcp#26)

**Created**: 2026-12-06

**Status**: Implemented

**Input**: "With `init`, setup is two steps: create a configuration, then point a client at it.
This issue makes it one step, so an MCP client entry can be just an API URL and, if needed, a
token: `npx -y instant-mcp serve --api https://api.example.com`."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - One client entry, no file (Priority: P1)

A user adds `serve --api <url>` to an MCP client. The first start finds and downloads the
description, pins it, and serves the API's read operations. Later starts use the pinned copy and
make no network request at startup.

**Independent Test**: `test/serve-api.test.ts`, "exposes the reads, never a write, and sends the
token": against the offline pet store, `listPets` and `showPetById` are tools and `deletePet` is
not; after the server is closed, a second start succeeds from the cache.

**Acceptance Scenarios**:

1. **Given** the pet store mock and `INSTANT_MCP_TOKEN`, **When**
   `serve --api http://127.0.0.1:4010/v1 --allow-private-network` starts, **Then** the read
   operations are tools, no write is, and calls carry the token.
2. **Given** a first start that succeeded, **When** the network is unavailable, **Then** a second
   start succeeds and says the description came from the cache.
3. **Given** `--refresh`, **When** the server starts, **Then** the description is downloaded again
   and the cached copy replaced; if the download fails, the cached copy stays.
4. **Given** `--api` together with `--config`, **Then** the command exits 2.

### User Story 2 - A large API is narrowed by the user, not by the tool (Priority: P1)

An API with more read operations than the limit does not start. The message lists the tags with
their operation counts, or the read operationIds with their paths when there are no tags, and
says how to narrow.

**Independent Test**: `test/serve-api.test.ts`, "stops and lists the operationIds when the
description has no tags" (the NWS description, 69 read operations, no tags) and "starts with
exactly the operations named".

### User Story 3 - The token never reaches a file, and goes only where the user said (Priority: P1)

The token is read from `INSTANT_MCP_TOKEN`, or the variable `--token-env` names, when a request
is made. It is not written to the cache or the log. A start that needs it and does not have it
fails and names the variable.

**Independent Test**: the pet store test reads every file in the cache directory and the log;
"does not start without the token, and names the variable"; "does not send a credential to an
origin only the description names".

### User Story 4 - Moving to a reviewed file (Priority: P2)

`--print-config` writes the generated configuration to stdout and exits. `validate` accepts the
output unchanged.

## Requirements *(mandatory)*

- **FR-001**: `serve --api <url-or-file>` MUST accept what `init` accepts: an API base URL, an
  OpenAPI document URL, or a local file. `--api` with `--config` MUST be a usage error.
- **FR-002**: The configuration MUST be built by the code `init` uses. There is one function that
  turns a description and options into a configuration.
- **FR-003**: Only read operations (GET, HEAD, OPTIONS) MUST be exposed. No option enables a
  write. A write named in `--operations` MUST be an error.
- **FR-004**: With at most `--max-operations` (default 20) read operations and no selection, all
  are exposed. With more, startup MUST stop, list the choices, and name `--operations`, `--tag`
  and `instant-mcp init`. A subset MUST NOT be picked.
- **FR-005**: A downloaded description MUST be saved in a per-user cache directory keyed by the
  URL, with its SHA-256. Later starts MUST make no network request at startup. A cached document
  whose hash differs from the record MUST stop startup. `--refresh` MUST download again.
- **FR-006**: When the description declares bearer or header API-key security, the value MUST be
  read from the variable `--token-env` names, or `INSTANT_MCP_TOKEN`. If the exposed operations
  require a credential and the variable is not set, startup MUST fail and name the variable.
- **FR-007**: No credential value MUST be written to the cache, stdout, or the log.
- **FR-008**: `--print-config` MUST write the configuration to stdout and exit 0 without needing
  a credential. In every other case stdout MUST carry only the MCP protocol.
- **FR-009**: The startup log on stderr MUST state the description's source, its hash, whether it
  came from the cache, and the tool count.
- **FR-010**: With `--config`, the options that decide exposure (`--operations`, `--tag`,
  `--max-operations`, `--token-env`, `--base-url`, `--allow-private-network`) MUST be refused.
- **FR-011**: Origin pinning, the private-network guard, and write protection MUST behave as with
  a configuration file. `--allow-private-network` is an explicit flag.
- **FR-012**: A credential MUST NOT be sent to an origin that only the description names. When
  the base URL comes from `servers`, is on another origin than the `--api` URL, and a credential
  would be sent, startup MUST fail until `--base-url` names it.
- **FR-014**: The credential MUST be sent with the scheme the exposed operations' effective
  security names. Operations that need credentials one scheme cannot meet MUST be refused.
- **FR-015**: A configuration from `--print-config` MUST NOT refer to a document in the cache,
  and `refresh --write` MUST NOT rewrite a cached document.
- **FR-013**: Tests MUST run against a local HTTP server and need no outside network access.

## Clarifications

- **"The API declares security" means the exposed operations require a credential.** A `security`
  list holds alternatives. The NWS description lists `userAgent` or `apiKeyAuth`; instant-mcp
  always sends a User-Agent, so no token is needed, and the acceptance command in the issue
  (`serve --api https://api.weather.gov --operations ...` with no token) must start. A credential
  the description only offers is sent when the variable is set.
- **`INSTANT_MCP_TOKEN` is not sent to an API that declares no such scheme.** A token set for one
  entry should not go to an API that did not ask for it. `--token-env` says explicitly that it
  should.

## Out of scope

- Serving over HTTP in this mode, and configuration from environment variables alone.
- Ready-made configurations for named APIs.
- Enabling a write without a configuration file.

## Success Criteria *(mandatory)*

- **SC-001**: `serve --api https://api.weather.gov` stops and lists 69 operationIds; with
  `--operations point,gridpoint_forecast,alerts_active_area` it serves exactly those three tools.
- **SC-002**: The pet store acceptance, the offline second start, and the token-free cache each
  have a test that fails if the behavior regresses.
