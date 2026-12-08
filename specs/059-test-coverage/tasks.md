# Tasks: Measure test coverage and hold a floor

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Measure

- [x] T001 [US1] `@vitest/coverage-v8` in `devDependencies`; `coverage` block in
  `vitest.config.ts`; `npm run test:coverage`
- [x] T002 [US1] Record the baseline on `main`

## Phase 2: Close the safety gaps

- [x] T003 [US2] List the uncovered branches of `src/policy`, `src/executor`, `src/openapi`
- [x] T004 [US2] Tests for the ones that guard a safety rule (table in plan.md)
- [x] T005 [US2] `src/executor/address.ts`: NAT64 address with one trailing group

## Phase 3: Hold the floor

- [x] T006 [US1] [US2] Thresholds in `vitest.config.ts` from the measured figures
- [x] T007 [US1] `ci.yml`: run `npm run test:coverage` in place of `npm test`
- [x] T008 [US3] `ci.yml`: upload `coverage/` as the `coverage-report` artifact

## Phase 4: Documentation and polish

- [x] T009 `CONTRIBUTING.md`: "Coverage", and `npm run test:coverage` under "Checks"
- [x] T010 `npm run lint`, `npm run typecheck`, `npm run test:coverage` pass
