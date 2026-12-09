# Tasks: A supported library entry point

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Shared pieces

- [x] T001 [US3] `transport/http.ts`: `McpRequestHandler` apart from `HttpTransportAdapter`
- [x] T002 [US3] `transport/inbound.ts`: `resolveInboundAuth`, from `run.ts`
- [x] T003 [US4] `transport/log.ts`: `redactingLogger`, from `run.ts`
- [x] T004 [US5] `code` on `CatalogError`, `InboundAuthError`, `UnknownToolError`
- [x] T005 [US2] `config/loader.ts`: `parseConfigText`

## Phase 2: The entry

- [x] T006 [US2] `lib/config.ts`: `loadConfig`, `validateConfig`
- [x] T007 [US1] `lib/description.ts`: `loadApiDescription`; only its results are accepted
- [x] T008 [US1] `lib/catalog.ts`: `buildCatalog`
- [x] T009 [US3] `lib/runtime.ts`: `createRuntime`
- [x] T010 [US3] `lib/server.ts`: `createMcpServer`, `createHttpHandler`
- [x] T011 [US4] `lib/server.ts`: loopback-only without `server.auth`; `allowUnauthenticated`
- [x] T012 [US5] `src/index.ts`, `package.json` `exports` and `types`, `stripInternal`

## Phase 3: The CLI on the entry

- [x] T013 [US6] `cli/run.ts`: `validate` and `serve` through `loadConfig` and `createRuntime`

## Phase 4: Tests

- [x] T014 [US5] `test/library-exports.json` and the comparison of values and types
- [x] T015 [US1-4] `test/library.test.ts`
- [x] T016 [US3] `test/e2e/serve.test.ts`: the shared assertions against `createHttpHandler`
- [x] T017 [US5] `test/e2e/serve.test.ts`: import by name writes nothing; a deep import fails
- [x] T018 [US1] `scripts/smoke-lib.mjs`, `scripts/pack-smoke.mjs`: the library on the tarball

## Phase 5: Documentation

- [x] T019 `docs/library.md`: one example per function
- [x] T020 `README.md`, `docs/how-to/README.md`, `docs/architecture.md`,
  `docs/how-to/fix-common-errors.md`, `CONTRIBUTING.md`, `CHANGELOG.md`
