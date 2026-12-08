# Tasks: List Instant MCP in the official MCP Registry

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Metadata

- [x] T001 [US1] `server.json`: the npm package, stdio, the `serve --api` arguments and
  `INSTANT_MCP_TOKEN`
- [x] T002 [US1] `package.json`: `mcpName`
- [x] T003 [US1] `release-please-config.json`: both `version` fields of `server.json`

## Phase 2: Checks

- [x] T004 [US2] `scripts/release-check.mjs` compares `server.json` with `package.json`, with
  tests in `test/release-check.test.ts`
- [x] T005 [US2] `test/server-json.test.ts`: the registry's schema, the README's first sentence,
  and the command line the listing describes

## Phase 3: Workflow

- [x] T006 [US1] `publish-registry` in `.github/workflows/release.yml`

## Phase 4: Documentation

- [x] T007 `CONTRIBUTING.md`: the job, the "MCP Registry" section, what to do if it fails, and
  the maintainer's one-time steps

## Phase 5: Polish

- [x] T008 `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke:pack` pass
- [ ] T009 First stable release after this change: `publish-registry` passes and the registry
  lists the version
- [ ] T010 After T009: link the listing from the README (#29)
