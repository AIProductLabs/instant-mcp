# Tasks: `validate` reports the context cost of the tool list

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Measurement

- [x] T001 [US1] `src/transport/tool-list-size.ts`: `toolListSize`, `toolListWarning`, the ratio and
  the default limit

## Phase 2: Commands

- [x] T002 [US1] `src/cli/summary.ts`: the `bytes` and `approx. tokens` columns and the total row
- [x] T003 [US2] `src/cli/run.ts`: `--max-tool-tokens` and the warning on stderr
- [x] T004 [US3] `src/cli/summary.ts`, `src/cli/run.ts`: `--json`
- [x] T005 [US4] `src/cli/init.ts`: the same table, and the note

## Phase 3: Tests

- [x] T006 [US1] `test/tool-list-size.test.ts`: the figures equal the `tools/list` payload of the
  NWS example; totals; the other lines are unchanged
- [x] T007 [US2] The warning, its limit, and the three largest tools
- [x] T008 [US3] `--json` content; empty stdout on an invalid configuration; option validation
- [x] T009 [US4] `test/init.test.ts`: the note

## Phase 4: Documentation

- [x] T010 `docs/how-to/check-a-configuration.md`: the columns, the method, the warning, `--json`
- [x] T011 Outputs in `docs/getting-started.md`, `docs/how-to/choose-operations.md`,
  `docs/how-to/allow-a-write.md`, `examples/github/README.md`
- [x] T012 `docs/how-to/fix-common-errors.md`: the option's usage error and the warning

## Phase 5: Polish

- [x] T013 `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke:pack` pass
