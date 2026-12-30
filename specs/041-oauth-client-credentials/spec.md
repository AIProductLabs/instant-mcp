# Feature Specification: Upstream OAuth client credentials as a credential type

**Feature Branch**: `fv/41-work` (issue AIProductLabs/instant-mcp#41)

**Created**: 2026-12-08

**Status**: Implemented.

**Input**: "'An API URL and a token' assumes the upstream API accepts a long-lived token. Many
business APIs do not: they issue short-lived access tokens through the OAuth 2.0 client
credentials grant, given a client id and secret. Today an operator would have to fetch a token by
hand and replace it when it expires, often within the hour."

This is about how Instant MCP authenticates to the API behind it. Inbound OAuth (#34), which
decides who may call Instant MCP, is separate and unchanged.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The server gets and renews its own token (Priority: P1)

An operator names a token endpoint and two environment variables. Tool calls succeed without
anyone fetching a token, for as long as the server runs.

```yaml
credentials:
  type: oauth2-client-credentials
  tokenUrl: https://auth.example.com/oauth/token
  clientIdEnv: EXAMPLE_CLIENT_ID
  clientSecretEnv: EXAMPLE_CLIENT_SECRET
  scopes: [read:items] # optional
  audience: https://api.example.com # optional
```

**Independent Test**: `test/executor/client-credentials.test.ts`, "obtaining the token";
`test/client-credentials.test.ts`, "serve with oauth2-client-credentials".

**Acceptance Scenarios**:

1. **Given** a local token endpoint and API, **When** several tools are called, one after another
   and at the same time, **Then** every call succeeds and the token endpoint was asked once.
2. **Given** a token that is about to expire, **When** a tool is called, **Then** a new token is
   asked for first and sent.
3. **Given** `scopes` and `audience`, **Then** the token request carries them, with
   `grant_type=client_credentials`, and the client id and secret in an HTTP Basic header.
4. **Given** no tool call, **Then** no token is asked for: starting the server sends nothing.

### User Story 2 - A refused token is replaced once, and a write is not repeated (Priority: P1)

**Independent Test**: `test/executor/client-credentials.test.ts`, "a 401 from the API".

**Acceptance Scenarios**:

1. **Given** a cached token the API now refuses, **When** a read gets a `401`, **Then** one new
   token is asked for, the read is sent once more, and the agent gets the second answer.
2. **Given** the same for a write, **Then** the write is sent once and the agent gets the `401`;
   the next call has the new token.
3. **Given** an API that refuses every token, **Then** a read is sent at most twice per call, and
   the token endpoint is not asked on every call.

### User Story 3 - Neither secret is ever shown (Priority: P1)

**Independent Test**: `test/executor/client-credentials.test.ts`, "secrets stay out of results and
logs".

**Acceptance Scenarios**:

1. **Given** an API that repeats the access token and the client secret in its body and in a
   redirect path, **Then** both are `[REDACTED]` in the tool result and the log line.
2. **Given** a token endpoint that refuses the client with a body that quotes the secret, **Then**
   the tool error is fixed text with the status code, and nothing of the body is in the result or
   the log.
3. **Given** `validate --check-credentials`, **Then** neither the token nor the secret is printed,
   with `--json` or without.

### User Story 4 - The token endpoint is reached under the rules of the API (Priority: P1)

**Independent Test**: `test/executor/client-credentials.test.ts`, "what is refused before a token
is asked for"; `test/client-credentials.test.ts`, "configuration".

**Acceptance Scenarios**:

1. **Given** a `tokenUrl` on a private or loopback address, by number or by a name that resolves
   to one, and no `http.allowPrivateNetwork`, **Then** the call is a `credential-unavailable` tool
   error, and nothing is sent to the token endpoint or to the API.
2. **Given** `http.allowPrivateNetwork: true`, **Then** the token is obtained.
3. **Given** a `tokenUrl` on plain `http` and no `http.allowPrivateNetwork`, **Then** the
   configuration does not load.
4. **Given** a token endpoint that redirects, **Then** the redirect is not followed.

### User Story 5 - `validate` and `init` know the type (Priority: P2)

**Independent Test**: `test/client-credentials.test.ts`, "validate with
oauth2-client-credentials", "init with a client credentials flow".

**Acceptance Scenarios**:

1. **Given** one of the two variables unset, **Then** `validate` and `serve` stop and name it.
2. **Given** `validate --check-credentials`, **Then** a token is asked for; the exit status is 0
   when one is given and 1, with the reason, when not. Without the flag `validate` makes no
   request.
3. **Given** an OpenAPI document that declares an OAuth 2.0 `clientCredentials` flow with an
   `https` token endpoint, **When** `init` runs without `--token-env`, **Then** the configuration
   has the section as a comment, with `tokenUrl` and the scopes of the selected operations.
4. **Given** `--token-env`, **Then** `init` writes a bearer credential as before.

## Requirements *(mandatory)*

- **FR-001**: `credentials.type` MUST accept `oauth2-client-credentials` with `tokenUrl`,
  `clientIdEnv`, `clientSecretEnv`, and optional `scopes` and `audience`. Unknown fields MUST be
  rejected, so a secret written inline is an error. `bearer` and `header` MUST NOT change.
- **FR-002**: `tokenUrl` MUST be an absolute URL without user info or a fragment. It MUST be
  `https` unless `http.allowPrivateNetwork` is true.
- **FR-003**: The token request MUST go through the outbound HTTP boundary with the
  private-network rule of `http.allowPrivateNetwork` and the time limit of `http.timeoutMs`, and
  MUST NOT follow a redirect.
- **FR-004**: A token MUST be requested on first use, kept in memory only, and requested again
  shortly before it expires. At most one token request MUST be in flight; concurrent calls share
  its answer.
- **FR-005**: After a `401` from the upstream the provider MUST drop the token and ask for one
  new token. The executor's rule (specs/134) decides the repeat: once, and only for a read.
- **FR-006**: A failing token endpoint or an API that refuses every token MUST NOT cause a token
  request per tool call: after a failed request, and after a `401` on a token obtained moments
  ago, no new request is made for five seconds.
- **FR-007**: The client secret and the access token MUST NOT appear in a log line, a tool
  result, an error message, or the output of any command, and MUST NOT be written to disk.
  Nothing the token endpoint answers is passed on except the token and the status code, and since
  [#314](../314-signed-tokens/spec.md) an error code from the list of RFC 6749, section 5.2.
- **FR-008**: An answer MUST be refused unless it is a JSON object whose own `access_token` is a
  non-empty string of visible ASCII and whose `token_type`, when present, is `Bearer` in any case.
- **FR-009**: `validate` and `serve` MUST fail at startup when either variable is unset or empty.
  `validate --check-credentials` MUST obtain a token and report whether one was given.
- **FR-010**: `init` MUST propose the type, as a comment, when the scheme chosen for the selected
  operations declares a `clientCredentials` flow with an `https` token endpoint, with the scopes
  those operations' `security` names. A value from the document MUST NOT become live
  configuration without the operator's edit.
- **FR-011**: `install` and `connect` MUST handle both variables as they handle one. `env` MUST
  refuse the configuration: no variable states a token endpoint.
- **FR-012**: The feature MUST work over stdio and MUST NOT depend on the HTTP transport.

## Out of scope

- Per-user upstream sign-in (authorization code flow): #136.
- Mutual TLS, signed client assertions, and sending the client secret in the form body
  (`client_secret_post`).
- `serve --api`, a server configured from the environment alone, and `init` flags that name the
  two variables: these keep sending a bearer token from one variable.
- Keeping the token between restarts in the store (#135). A restart asks again.
