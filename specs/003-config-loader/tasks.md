# Tasks: Versioned runtime configuration schema and local loader

**Input**: [spec.md](./spec.md), [plan.md](./plan.md)

## Phase 1: Setup

- [x] T001 Add `yaml` dependency in `package.json`

## Phase 2: Foundational

- [x] T002 [P] `ConfigError` / `ConfigIssue` in `src/config/errors.ts`
- [x] T003 Version 1 zod schema, defaults, and `RuntimeConfig` types in `src/config/schema.ts`

## Phase 3: User Story 1 - Load a valid configuration (P1) 🎯 MVP

- [x] T004 [US1] `ConfigProvider`, `LocalFileConfigProvider`, `loadConfigFile`, `parseConfig` in `src/config/loader.ts` (YAML/JSON by extension, OpenAPI path resolved from config dir)
- [x] T005 [US1] Export the public surface from `src/config/index.ts`
- [x] T006 [P] [US1] Tests for valid YAML/JSON, defaults, relative/absolute path resolution, baseUrl normalization in `test/config.test.ts`

## Phase 4: User Story 2 - Actionable, secret-free errors (P1)

- [x] T007 [US2] Path-qualified issue formatting; position-only YAML/JSON syntax errors in `src/config/loader.ts`
- [x] T008 [US2] Reject `__proto__` operationIds instead of silently dropping them
- [x] T009 [P] [US2] Tests for invalid version, baseUrl, operations, credentials, http bounds, inline secrets, syntax errors, with sentinel-secret checks in `test/config.test.ts`

## Phase 5: User Story 3 - Credentials by reference and env overrides (P2)

- [x] T010 [US3] Documented env overrides (`INSTANT_MCP_BASE_URL`, `INSTANT_MCP_HTTP_TIMEOUT_MS`, `INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES`) applied before validation
- [x] T011 [US3] Credential env-var presence check that names only the variable
- [x] T012 [P] [US3] Tests for missing/empty credential env var, overrides, invalid overrides, ignored unrelated env vars

## Phase 6: Polish

- [x] T013 Operator reference `docs/configuration.md`
- [x] T014 lint, typecheck, test, build pass
