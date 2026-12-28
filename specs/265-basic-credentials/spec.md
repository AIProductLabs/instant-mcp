# Feature Specification: Send a username and password as HTTP Basic authentication

**Feature Branch**: `fv/265-work` (issue AIProductLabs/instant-mcp#265)

**Created**: 2026-12-27

**Status**: Implemented

**Input**: "Many APIs sign in with HTTP Basic, often with an account id as the username and a key as
the password. There is no credential type for it. `init` recognises the scheme in a description and
cannot propose anything for it."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Call an API that takes a username and a password (Priority: P1)

An operator writes `credentials: { type: basic, username: my-account, env: API_PASSWORD }`. Every
tool call carries `Authorization: Basic` with the two values.

**Independent Test**: `npx vitest run test/executor/basic-credentials.test.ts`.

**Acceptance Scenarios**:

1. **Given** non-ASCII values, **Then** the pair is encoded as UTF-8 before base64.
2. **Given** `usernameEnv` and `emptyPassword: true`, **Then** `<key>:` is sent.
3. **Given** an API that repeats what it was sent, **Then** the password, the pair and its base64
   form are `[REDACTED]` in the result and absent from the log.
4. **Given** a redirect to another origin, **Then** it is refused and that origin receives nothing.

### User Story 2 - A value that cannot be sent stops startup (Priority: P1)

`validate` and `serve` name the field and the variable or keychain entry, never the value.

**Independent Test**: `npx vitest run test/basic-credentials.test.ts`, "configuration" and
"validate".

### User Story 3 - Start from a description that declares Basic (Priority: P2)

`init` and `serve --api` propose the type for `http`/`basic` (OpenAPI 3) and `basic` (Swagger 2.0).

**Independent Test**: the same file, "init" and "serve --api".

## Requirements *(mandatory)*

- **FR-001**: `credentials.type: basic` takes the username from exactly one of `username` (plain),
  `usernameEnv` and `usernameKeychain`, and the password from exactly one of `env`, `keychain` and
  `emptyPassword: true`.
- **FR-002**: An empty password is only ever stated: a variable that is unset or empty is an error.
- **FR-003**: `emptyPassword` with a plain `username` is refused, because the username is then the
  secret and a secret never goes in the file.
- **FR-004**: A username with `:` (RFC 7617) and a value with a control character are refused at
  startup, and at a call when the value changed since.
- **FR-005**: Redacted: the password, the pair, its base64 form, and a username that came from a
  variable or the keychain. A username written in the file is not.
- **FR-006**: The header goes to the origin of `api.baseUrl` only, as the other credentials do.
- **FR-007**: The username's variable is `INSTANT_MCP_USERNAME` unless `--username-env` names
  another. `--username-env` asks for HTTP Basic whatever the description declares.
- **FR-008**: A description from which a token could be chosen before still gives that token: Basic
  is chosen only when the operations share no other credential.
- **FR-009**: `env --config` prints a plain username and refuses an empty username or password,
  which no variable can state.

## Out of scope

- HTTP Digest, and any other `http` scheme.
- A username field in the Claude Desktop extension, the Claude Code plugin and `server.json`.

## Success Criteria *(mandatory)*

- **SC-001**: Encoding, an empty password, non-ASCII text and the redaction of all three forms have
  tests.
- **SC-002**: Configurations of the other types load and behave as before.
