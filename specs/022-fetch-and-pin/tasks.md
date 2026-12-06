# Tasks: Fetch an OpenAPI description from a URL and pin it

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Pin

- [x] T001 [US2] `api.source` in `src/config/schema.ts` and `src/config/loader.ts`
- [x] T002 [US2] Hash check in `src/openapi/source.ts` (`expectedSha256`, `hash-mismatch`), passed
  from `src/runtime/runtime.ts`
- [x] T003 [US2] Tests: `test/config-source.test.ts`, `test/openapi/source.test.ts`

## Phase 2: Download

- [x] T004 [US1] `src/fetch/download.ts`: scheme rule, address guard, redirects, timeout, size cap
- [x] T005 [US1] `fetch` command in `src/cli/fetch.ts` and `src/cli/run.ts`
- [x] T006 [US1] Tests against a local HTTP server in `test/fetch.test.ts`

## Phase 3: Refresh

- [x] T007 [US3] `src/fetch/diff.ts`: added, removed, changed, affected allowlist entries
- [x] T008 [US3] `src/config/pin.ts`: set `api.source.sha256` in YAML or JSON text
- [x] T009 [US3] `refresh` command, with `--write`
- [x] T010 [US3] Tests in `test/fetch.test.ts`

## Phase 4: Documentation

- [x] T011 `docs/configuration.md`, `docs/getting-started.md`, `README.md`, `CHANGELOG.md`
- [x] T012 `examples/nws`: `api.source` in the configuration; README uses `refresh`

## Phase 5: Polish

- [x] T013 `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke:pack` pass
- [ ] T014 Maintainer: publish a version that includes this change (see "Release note" in
  [plan.md](plan.md))
