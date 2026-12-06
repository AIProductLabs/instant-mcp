# Feature Specification: Versioned runtime configuration schema and local loader

**Feature Branch**: `003-config-loader` (work branch `fv/3-work`)

**Created**: 2026-12-06

**Status**: Implemented

**Input**: AIProductLabs/instant-mcp#3 — "MVP 2/7: Versioned runtime configuration schema and local loader" (part of #1).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Load a valid local configuration (Priority: P1)

An operator writes a YAML or JSON file naming a local OpenAPI document, one upstream base URL, and an allowlist of operations. The runtime loads it and gets a typed configuration with safe defaults applied and paths resolved.

**Why this priority**: every later MVP step (OpenAPI parsing, tool generation, HTTP execution) reads this configuration.

**Independent Test**: load a sample file from a temp directory and check the resolved fields.

**Acceptance Scenarios**:

1. **Given** a valid YAML file in `conf/` with `openapi: ../openapi.yaml`, **When** it is loaded, **Then** `api.openapi` is the absolute path next to `conf/`.
2. **Given** an operation listed without options, **When** loaded, **Then** its `allowWrite` is `false`.
3. **Given** no `http` section, **When** loaded, **Then** timeout, response-size, and private-network settings take their safe defaults.

---

### User Story 2 - Actionable errors that never leak secrets (Priority: P1)

An operator with a broken configuration gets every problem in one message, each qualified by its path, with no configuration or secret values echoed.

**Why this priority**: required by issue acceptance and by Constitution Principle III.

**Independent Test**: feed invalid documents containing a sentinel secret and assert the error lists paths and never contains the sentinel.

**Acceptance Scenarios**:

1. **Given** a baseUrl with user info, a non-http scheme, a query, or a fragment, **When** loaded, **Then** the error names `api.baseUrl` and the rule broken.
2. **Given** an inline `credentials.value` or top-level `token`, **When** loaded, **Then** it is rejected as an unknown field and the value is not printed.
3. **Given** a YAML/JSON syntax error, **When** loaded, **Then** the error gives line/column only, never a source excerpt.

---

### User Story 3 - Credentials by reference and env overrides (Priority: P2)

Operators reference an env var for the upstream credential and can override deployment-specific settings (base URL, timeout, response size) through documented env vars.

**Independent Test**: load with and without the referenced env var and with override vars set.

**Acceptance Scenarios**:

1. **Given** `credentials.env: PET_TOKEN` and the variable unset or empty, **When** loaded, **Then** the error names the variable and not any value.
2. **Given** `INSTANT_MCP_BASE_URL`, **When** loaded, **Then** it replaces `api.baseUrl` and is validated identically.
3. **Given** env vars attempting to change operations or writes, **When** loaded, **Then** they have no effect.

### Edge Cases

- Unsupported `version` (or missing) → rejected with the expected version.
- Empty allowlist → rejected (nothing to expose).
- `__proto__` as an operationId → rejected rather than silently dropped.
- Duplicate YAML keys → rejected.
- Unsupported file extension, missing file, directory instead of file → clear message.
- Credential header that the HTTP client owns (`Host`, `Content-Length`, …) → rejected.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The schema MUST carry `version: 1`; other versions MUST be rejected.
- **FR-002**: `api.openapi` MUST be a local path (URLs rejected), resolved relative to the configuration file.
- **FR-003**: `api.baseUrl` MUST be an absolute http(s) URL with no user info, query, or fragment, normalized without a trailing slash. Optional `api.maxDocumentBytes` MUST be an integer from 1 to 67108864 (64 MiB), default 5242880 (5 MiB); the CLI flag `--max-document-bytes` overrides it (#17).
- **FR-004**: `operations` MUST be a non-empty allowlist keyed by operationId; `allowWrite` defaults to `false`.
- **FR-005**: `credentials` MUST reference an env var name and an application method (`bearer` or named `header`); inline secret fields MUST be rejected.
- **FR-006**: `http.timeoutMs` and `http.maxResponseBytes` MUST be bounded positive integers with safe defaults; `http.allowPrivateNetwork` defaults to `false`.
- **FR-007**: The loader MUST read YAML or JSON, apply only the documented env overrides, and validate the result.
- **FR-008**: Errors MUST list every issue with a path and MUST NOT contain configuration or secret values.
- **FR-009**: Loading MUST sit behind a `ConfigProvider` interface with a local-file implementation.

### Key Entities

- **RuntimeConfig**: version, source path, api (openapi path, baseUrl, maxDocumentBytes), operations map, optional credentials reference, http settings. Holds no secret values.
- **ConfigError**: source path plus a list of `{ path, message }` issues.

## Success Criteria *(mandatory)*

- **SC-001**: Every rule above has an allowed-path and rejected-path unit test (Constitution VI).
- **SC-002**: No test that seeds a sentinel secret finds it in an error message.
- **SC-003**: lint, typecheck, test, and build pass in CI.

## Assumptions

- Zod (chosen in #2) is the schema library; `yaml` is added for YAML parsing.
- The loader checks that the credential env var is present at load time for fail-fast feedback; the value itself is read by the credential provider at invocation time (later sub-issue).
- Resolving DNS and rejecting private/loopback/metadata destinations belongs to the outbound HTTP boundary; this feature only carries the `allowPrivateNetwork` operator control.
- Existence of the OpenAPI file is checked by the OpenAPI loader, not here.
