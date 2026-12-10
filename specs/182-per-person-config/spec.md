# Feature Specification: Configuration for per-person sign-in

**Feature Branch**: `fv/182-work` (issue AIProductLabs/instant-mcp#182)

**Created**: 2026-12-10

**Status**: Implemented. The configuration is read and checked. Nothing serves it: that is
#183 to #185.

**Input**: "Part of the build of #136 (each person calls the upstream API as themselves, option 3:
a built-in authorization server). Step 2. Schema and JSON schema, startup checks, `instant-mcp
env` refusal. `allow` is required; admitting everyone must be written as `anyone: true`. No
runtime."

Earlier work: [136-per-person-upstream](../136-per-person-upstream/spec.md) specifies the mode and
proposes its field names, to be settled "with the JSON schema" by this change.
[135-encrypted-store](../135-encrypted-store/spec.md) is the store it uses.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - An operator writes the mode's configuration and has it checked (Priority: P1)

An operator writes `server.auth.type: upstream` with the provider, who may sign in, and
`credentials.type: person`. `validate` accepts it, with no secret set, and says that this version
does not serve it. The editor's completion and the published JSON Schema know the fields.

**Independent Test**: `test/per-person-config.test.ts`, "server.auth.type: upstream" and "the
commands"; `test/config-json-schema.test.ts`.

**Acceptance Scenarios**:

1. **Given** the GitHub and the Google configuration of spec 136, in the field names settled
   here, **Then** both load, and the loaded configuration holds the name of the variable with the
   client secret and no secret.
2. **Given** a field that is not in the schema, such as an inline `clientSecret`, **Then** the
   file is refused and the message names the field and not its value.
3. **Given** any document, **Then** the JSON Schema and the loader agree on it, except for the
   rules listed as the loader's alone.

### User Story 2 - Nobody is admitted unless the operator says so (Priority: P1)

**Independent Test**: `test/per-person-config.test.ts`, "who may sign in".

**Acceptance Scenarios**:

1. **Given** no `allow`, an empty one, an empty `subjects` or an empty `claims`, **Then** the file
   is refused.
2. **Given** `anyone` with any value but `true`, **Then** the file is refused.
3. **Given** `anyone: true` beside `subjects` or `claims`, **Then** the file is refused.
4. **Given** a claim named `__proto__`, **Then** the file is refused and the claim is not dropped
   without a message.

### User Story 3 - Half a configuration does not load (Priority: P1)

**Independent Test**: `test/per-person-config.test.ts`, "the two halves name each other".

**Acceptance Scenarios**:

1. **Given** `server.auth.type: upstream` with a shared credential or with none, **Then** the file
   is refused.
2. **Given** `credentials.type: person` with `bearer` or `oauth` inbound authentication, or with
   none, **Then** the file is refused.
3. **Given** the mode with `server.transport: stdio` or without a `store` section, **Then** the
   file is refused. **Given** `serve --transport stdio`, **Then** `serve` stops.

### User Story 4 - Nothing starts in a mode that has no server (Priority: P1)

**Independent Test**: `test/per-person-config.test.ts`, "nothing serves the mode yet" and "the
commands".

**Acceptance Scenarios**:

1. **Given** a valid configuration in the mode, **When** `serve` runs, **Then** it stops before it
   listens: with the client secret's variable unset, naming the variable; with it set, saying
   that this version does not serve the mode. The secret is in neither message.
2. **Given** the library's `createHttpHandler`, **Then** it rejects in the same way.
3. **Given** a call that needs a person's credential, **Then** it gets none, and fails with
   `credential-unavailable` and sends nothing without a credential.
4. **Given** `instant-mcp env`, **Then** it refuses the configuration and prints no variable.

### User Story 5 - Existing configurations are read as before (Priority: P1)

**Independent Test**: every test that existed before this change passes; the one changed
assertion is the text that lists the credential types.

## Requirements *(mandatory)*

- **FR-001**: `server.auth.type` MUST accept `upstream` with `publicUrl`, `provider`, `allow`,
  and optionally `clients`, `tokens` and `allowPrivateNetwork`. `credentials.type` MUST accept
  `person`, with no other field.
- **FR-002**: `provider` MUST take `name`, `clientId`, `clientSecretEnv` and `identity`; either
  `issuer`, or both `authorizationEndpoint` and `tokenEndpoint`, and not both forms; optionally
  `scopes`, `authorizationParams` and `revocationEndpoint`. `identity` MUST take `subject` and
  exactly one of `idToken: true` and `endpoint`. `idToken` MUST be refused without `issuer`.
- **FR-003**: `authorizationParams` MUST refuse the parameters Instant MCP sets itself:
  `client_id`, `client_secret`, `redirect_uri`, `response_type`, `response_mode`, `scope`,
  `state`, `nonce`, `code_challenge`, `code_challenge_method`, `request`, `request_uri`, in any
  letter case.
- **FR-004**: `allow` MUST be present and MUST admit somebody: `subjects` (strings only, at least
  one), `claims` (at least one; a value is a string, a number or a boolean), or `anyone`, which
  MUST be `true` and MUST NOT stand beside `subjects` or `claims`.
- **FR-005**: `publicUrl` and every URL of the provider MUST use https unless
  `allowPrivateNetwork` is true. No message may quote a URL.
- **FR-006**: A registered client MUST have `clientId`, `name` and at least one redirect URI. A
  redirect URI MUST be https, or http on `127.0.0.1`, `[::1]` or `localhost`, with no fragment and
  no user info. A client MUST NOT have a secret.
- **FR-007**: `tokens.accessTokenMinutes` MUST be 5 to 60 (default 15) and
  `tokens.refreshTokenDays` 1 to 365 (default 30).
- **FR-008**: Each of `server.auth.type: upstream` and `credentials.type: person` MUST be refused
  without the other. The mode MUST be refused without `server.transport: http` and without a
  `store` section, and `serve` MUST refuse `--transport stdio` with it.
- **FR-009**: The published JSON Schema MUST be generated from the same definitions, and every
  field MUST have a description there and a row in `docs/configuration.md`.
- **FR-010**: `serve`, the library's HTTP handlers and the Lambda entry MUST NOT start in the
  mode. The message MUST say that this version does not serve it. Before that, a client secret
  variable with no value MUST be reported by name.
- **FR-011**: A `person` credential MUST give no credential until there is a sign-in to take it
  from, so that a call fails and is not sent without one.
- **FR-012**: `instant-mcp env` MUST refuse a configuration in the mode. `connect` MUST read the
  address from `publicUrl` and describe the mode as OAuth.
- **FR-013**: A configuration that does not use the two new values MUST load as before.

## What differs from the proposal in spec 136

Spec 136 says its field names are a proposal that this change settles.

| Spec 136 | Here | Why |
| --- | --- | --- |
| `server.auth.store` with `path` and `keyEnv`; a key of at least 32 characters | The top-level `store` section, required with the mode | The store of #135 exists, is keyed by owner, and has its own key rule (32 random bytes, `instant-mcp store key`), key rotation and startup checks. A second section would be a second key rule for the same file. #183 builds on that store. |
| "three forms that can be combined" under `allow` | `subjects` and `claims` combine; `anyone: true` stands alone | With "a person must satisfy each form present", `anyone` beside a list adds nothing, and a reader who takes the forms as alternatives would believe the list is not a limit. Refusing the pair leaves no reading to chance. |
| No `allowPrivateNetwork` | `server.auth.allowPrivateNetwork`, as `oauth` mode has | The offline test provider of #184 and #185 is on loopback over plain http. |
| `identity.idToken: true` | The same, and refused without `provider.issuer` | An ID token is verified against the issuer's keys (D-20). |
| `clients.registered` with "exact redirect URIs" | Also a `name` per client; https or loopback http only | The consent page names the client (D-03). A private-use scheme (`cursor://`) is left for the change that runs real clients (#186). |

## Out of scope

- Everything that runs: the store's use (#183), the upstream client and the credential provider
  (#184), the authorization server, its startup output and its defenses (#185), the guide (#186).
- The line in the startup output that says `anyone: true` is the setting (spec 136, "Who may sign
  in"): it belongs to the server that prints the startup output, #185.
- Reading the store's key in this mode. `serve` stops before the store is opened; the store's
  own checks (missing key, a value that is not a key, records under another key) are spec 135's
  and apply as soon as a server opens it.
