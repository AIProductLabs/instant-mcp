# Feature Specification: Configure a hosted server from environment variables alone

**Feature Branch**: `fv/35-work` (issue AIProductLabs/instant-mcp#35)

**Created**: 2026-12-07

**Status**: Implemented

**Input**: "Hosting platforms (Fly.io, container services, serverless) configure a service with
environment variables and secrets. Mounting a configuration file is possible on some and awkward
on others. For 'deploy with an API URL and a token' to be true on a host, the server must be able
to start with no file. This is the hosted form of running from an API URL (#26) and uses the same
code path."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Start a hosted server with no file (Priority: P1)

An operator sets `INSTANT_MCP_API`, `INSTANT_MCP_OPERATIONS`, `INSTANT_MCP_TRANSPORT=http` and an
inbound-authentication variable on a host and runs `instant-mcp serve` with no `--config` and no
`--api`. The server starts over HTTP and serves exactly the named operations to callers that
present the token.

**Independent Test**: `test/serve-env.test.ts`, "serves exactly the named operations over http, to
callers with the token": against the offline pet store, `tools/list` without the token is 401,
with it lists `listPets` and `showPetById` only, and a call carries the API's credential upstream.

**Acceptance Scenarios**:

1. **Given** only `INSTANT_MCP_API`, `INSTANT_MCP_OPERATIONS`, `INSTANT_MCP_TRANSPORT=http` and
   `INSTANT_MCP_SERVER_TOKEN`, **When** `serve` starts, **Then** it serves exactly the named
   operations over HTTP and refuses callers without the token.
2. **Given** `INSTANT_MCP_TAGS`, **Then** the read operations with those tags are exposed.
3. **Given** an API with more read operations than the limit and no selection, **Then** startup
   stops and the message names the two variables.
4. **Given** `INSTANT_MCP_HOST=0.0.0.0` and no inbound authentication, **Then** the server refuses
   to listen and names the variables that would allow it.

### User Story 2 - No variable widens a file, and none exposes a write (Priority: P1)

When a configuration file is given, none of the variables changes the allowlist, `allowWrite`,
credentials, or `allowPrivateNetwork`. `--config` together with `INSTANT_MCP_API` is an error, not
a merge. Without a file, only read operations are exposed.

**Independent Test**: "fails and names the conflict when --config and INSTANT_MCP_API are both
given"; "does not let the other variables change what a file exposes"; "never exposes a write"
(three cases); "has no variable that turns a write on".

**Acceptance Scenarios**:

1. **Given** `--config` and `INSTANT_MCP_API`, **Then** startup fails, names both, and makes no
   request. The same holds for `--api`.
2. **Given** `--config` and the other variables set to different values, **Then** the tools, the
   credential, the transport and the private-network rule are the file's, and a warning lists the
   variables that were not read.
3. **Given** `INSTANT_MCP_OPERATIONS` naming a write operation, **Then** startup stops.

### User Story 3 - Pin the description on a disk that does not persist (Priority: P1)

The description is downloaded at every start. The startup log always prints its SHA-256.
`INSTANT_MCP_API_SHA256` pins it: a description with another hash stops startup, and the log shows
the expected and the actual hash.

**Independent Test**: "prints the hash at every start, and says how to pin it"; "stops on another
hash, shows both, and saves nothing"; "downloads the description again at every start"; "pins a
local file too".

### User Story 4 - Move a local configuration to a host (Priority: P2)

`instant-mcp env --config <file>` prints the variables equivalent to a read-only configuration,
one `NAME=value` line each. Secrets are neither read nor printed. A configuration that no set of
variables can express is refused.

**Independent Test**: "prints variables that serve the same tools as the file" starts `serve`
from the printed lines and compares the tool list; "refuses ... and prints nothing" (five cases).

### Edge Cases

- An empty variable is the same as an unset one.
- `INSTANT_MCP_SERVER_TOKEN` together with the OAuth variables, or one OAuth variable without the
  other, stops startup.
- A value that is not valid is named by its variable and never echoed.
- `INSTANT_MCP_API` naming a local file with no absolute `servers` entry needs
  `INSTANT_MCP_BASE_URL`.
- The `--api` options (`--operations`, `--tag`, ...) are refused when the environment configures
  the server; `--transport`, `--host`, `--port` and `--max-document-bytes` win over the variables.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: With neither `--config` nor `--api` and `INSTANT_MCP_API` set, `serve` MUST build
  its configuration from the environment with the code `serve --api` uses.
- **FR-002**: The variables are `INSTANT_MCP_API`, `INSTANT_MCP_OPERATIONS`, `INSTANT_MCP_TAGS`,
  `INSTANT_MCP_TOKEN`, `INSTANT_MCP_TRANSPORT`, `PORT`, `INSTANT_MCP_HOST`,
  `INSTANT_MCP_SERVER_TOKEN`, `INSTANT_MCP_OAUTH_ISSUER`, `INSTANT_MCP_OAUTH_AUDIENCE` and
  `INSTANT_MCP_API_SHA256`.
- **FR-003**: Only read operations MUST be exposed. More read operations than the limit without a
  selection MUST stop startup.
- **FR-004**: The description MUST be downloaded at every start, its SHA-256 MUST be printed, and
  a hash other than `INSTANT_MCP_API_SHA256` MUST stop startup with both hashes in the message,
  before the description is saved.
- **FR-005**: `INSTANT_MCP_API` together with `--config` or `--api` MUST be an error that names
  the conflict. With `--config`, no variable of this feature may be read.
- **FR-006**: `env --config <file>` MUST print variables that expose what the file exposes, MUST
  NOT read or print a secret, and MUST refuse a file it cannot express.
- **FR-007**: The documentation MUST say that with no file the environment is the configuration.

### Additions to the issue's list, recorded

- `INSTANT_MCP_ALLOW_PRIVATE_NETWORK` (`true` or `false`): without it a hosted server could not
  reach an API on the host's private network, and the tests, which use a local HTTP server, could
  not run. It is read only without a file, so it cannot change a file's `allowPrivateNetwork`.
- `INSTANT_MCP_MAX_DOCUMENT_BYTES`: without it a large description (GitHub's, Stripe's) could not
  be loaded with variables alone.
- `INSTANT_MCP_BASE_URL` already overrides `api.baseUrl`. Here it also stands in for `--base-url`,
  which a local description with no `servers` entry needs.
- "Preset name" in the issue's table: `serve --api` has no presets today. `INSTANT_MCP_API` takes
  whatever `--api` takes, so presets arrive in both when they exist.

## Out of scope

- Reading secrets from a platform secret manager at runtime.
- Write operations without a file.
- OAuth `requiredScopes` and `resource`, several inbound tokens, and `server.cors` from variables.
- Changing the container image's default command, which serves `/config/instant-mcp.yaml`.

## Success Criteria *(mandatory)*

- **SC-001**: The five acceptance points of the issue each have a test in
  `test/serve-env.test.ts`.
- **SC-002**: The tests run against a local HTTP server and need no outside network access.
