# Feature Specification: Keep an API token in the operating system's keychain

**Feature Branch**: `fv/49-work` (issue AIProductLabs/instant-mcp#49)

**Created**: 2026-12-08

**Status**: Implemented.

**Input**: "Credentials come from environment variables. For a local MCP client that means the
token is written in plain text in the client's configuration file
(`"env": { "MY_API_TOKEN": "..." }`), readable by anything that can read the file, and easy to
paste into a screenshot or a commit. A keychain keeps the secret out of files."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A token in the keychain is sent, with no variable set (Priority: P1)

An operator on a desktop stores a token with `instant-mcp secret set instant-mcp/github` and
writes `keychain: instant-mcp/github` in the `credentials` section where `env` would be. The
server sends that token to the API. No environment variable holds it, and the MCP client's entry
has no `env`.

**Independent Test**: `test/keychain-cli.test.ts`, "sends the stored token upstream with no
variable set, and redacts it"; on the real keychains, `npm run smoke:keychain` (the `Keychain`
workflow, on macOS, Windows and Linux).

**Acceptance Scenarios**:

1. **Given** an entry stored with `secret set`, **When** a tool is called, **Then** the upstream
   request carries the value as a bearer token or in the named header, as `type` says.
2. **Given** `env` and `keychain` together, or neither, **Then** the configuration is refused and
   the message names both fields.
3. **Given** a name that is not `<service>/<account>`, **Then** the configuration is refused and
   the message does not repeat what was given.
4. **Given** an API that repeats the token in its answer, **Then** the tool result has
   `[REDACTED]` in its place, also where JSON or a URL writes the token another way.

### User Story 2 - The value is never in an argument, a file, a log or a result (Priority: P1)

**Independent Test**: `test/keychain/backends.test.ts` (every argument each platform's tool is
started with), `test/keychain-cli.test.ts` (everything `secret` prints).

**Acceptance Scenarios**:

1. **Given** `secret set <name>`, **Then** the value is read from a prompt that does not show it,
   or from standard input when that is not a terminal; no option or argument takes it.
2. **Given** any keychain, **Then** the value reaches the platform's tool on its standard input
   and comes back on its standard output, and is in no process's arguments.
3. **Given** a token typed where the name goes (`secret set <token>`, `--keychain <token>`,
   `keychain: <token>`), **Then** the message does not repeat it.
4. **Given** a tool that fails, **Then** nothing it printed is in a tool result, and the secret is
   removed from what a command prints of it.

### User Story 3 - Without a keychain, startup fails and names the alternative (Priority: P1)

In a container, in CI and on a server without a desktop session there is no keychain.

**Independent Test**: `test/keychain-cli.test.ts`, "does not start without a keychain, and names
the alternative"; `npm run smoke:keychain -- --unavailable`.

**Acceptance Scenarios**:

1. **Given** `credentials.keychain` and no usable keychain, **When** `validate` or `serve` runs,
   **Then** it exits 1 with a message under `credentials.keychain` that says what is missing and
   to use `credentials.env`.
2. **Given** a usable keychain with no entry under the name, **Then** it exits 1 and the message
   gives the `secret set` command.
3. **Given** a configuration that names a variable, **Then** no keychain is touched.

### User Story 4 - The token can be replaced without a restart (Priority: P2)

**Independent Test**: `test/executor/keychain-credential.test.ts`.

**Acceptance Scenarios**:

1. **Given** a running server, **When** the entry is replaced with `secret set`, **Then** a call
   made 30 seconds later sends the new value.
2. **Given** a `401` from the API and an entry that now holds another value, **Then** a read
   operation is sent once more with it; a write is not sent twice.
3. **Given** an entry deleted while the server runs, **Then** the next call is a
   `credential-unavailable` tool error that gives the `secret set` command, and no request is
   sent.

### User Story 5 - `secret`, `init` and `install` (Priority: P2)

**Acceptance Scenarios**:

1. **Given** `secret list`, **Then** the names `secret set` stored are printed, and no value.
2. **Given** `secret delete <name>`, **Then** the entry is gone; deleting what is not there is not
   an error.
3. **Given** `init --keychain <name>`, **Then** the configuration names the entry, and the client
   entry `init` prints has no token to fill in.
4. **Given** `install` for a configuration that names an entry, **Then** the client entry has no
   `env`, and `--copy-env` is refused as having nothing to copy.
5. **Given** `init` or `install` on macOS, Windows or Linux for a credential from a variable,
   **Then** the output says the keychain can hold it instead.

## Requirements *(mandatory)*

- **FR-001**: `credentials` MUST take `keychain: <service>/<account>` in place of `env`, for both
  types. Exactly one of the two MUST be given. The file never contains the secret.
- **FR-002**: The keychains MUST be the macOS Keychain, Windows Credential Manager and the Secret
  Service on Linux, each reached through a command of the platform. No native dependency is
  added.
- **FR-003**: A secret MUST NOT be passed to any process as an argument.
- **FR-004**: `secret set` MUST read the value from a hidden prompt or standard input, never from
  an argument; `secret delete` and `secret list` complete the set, and `list` prints names only.
- **FR-005**: The value MUST be read through `CredentialProvider` when a call needs it. It MAY be
  kept in memory for at most 30 seconds. It MUST NOT be logged, and MUST be redacted from tool
  results.
- **FR-006**: `validate` and `serve` MUST read the entry before starting and exit 1 when the
  keychain cannot be used or has no such entry; the message for an unusable keychain MUST name
  `credentials.env`.
- **FR-007**: No keychain is touched unless a configuration names one, or `secret` is run. The
  library entry touches one only when it is passed one.
- **FR-008**: `init` and `install` MUST offer the keychain on a platform that has one, and a
  client entry for a configuration that names a keychain entry MUST have no `env`.

## Decided in this spec

- **The platform's own command-line tools, not a native module.** `/usr/bin/security` on macOS,
  Windows PowerShell (which calls the credential functions of `advapi32`) on Windows, and
  `secret-tool` on Linux. A native module would be the package's first: it needs a compiler or
  prebuilt binaries for every platform and Node.js version, which complicates `npx` and widens
  the supply chain. The cost is a process start per read, which is why a value is kept for 30
  seconds, and on Linux a package (`libsecret-tools`) that is not always installed, which the
  error message names.

## Out of scope

- Hosted deployments, which use the platform's secret store through environment variables.
  `serve --api`, `serve` from the environment and `env` do not use a keychain.
- External secret managers (Vault, cloud secret services).
- A keychain for `server.auth` tokens and for the key of the encrypted store.
- Values that are not printable ASCII.
