# Tasks: Exercise the published package in the Release run

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Scripts

- [x] T001 [US2] `scripts/smoke-lib.mjs`: the checks on an installed package, moved from
  `scripts/pack-smoke.mjs`, plus `serve` over HTTP and over stdio
- [x] T002 [US2] `scripts/pack-smoke.mjs` uses it
- [x] T003 [US1] `scripts/published-smoke.mjs <version>`

## Phase 2: Workflow

- [x] T004 [US1] `verify-published` in `.github/workflows/release.yml` checks out the tag and runs
  `scripts/published-smoke.mjs`

## Phase 3: Documentation

- [x] T005 `CONTRIBUTING.md`: what the smoke test runs, and the `verify-published` row

## Phase 4: Polish

- [x] T006 `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke:pack` pass
- [ ] T007 First release after this change: `verify-published` passes against npm
