# Tasks: Response shaping

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Paths and shaping

- [x] T001 [US1] `src/response/path.ts`: `parsePath`
- [x] T002 [US1] [US2] `src/response/shape.ts`: `ResponseShaper` (`select`, `omit`, `maxBytes`) and
  `shapingNote`

## Phase 2: Configuration

- [x] T003 [US1] [US4] `src/config/schema.ts`: `operations.<id>.response`, with paths validated at
  load
- [x] T004 `schema/instant-mcp.v1.schema.json` regenerated

## Phase 3: Runtime

- [x] T005 [US1] [US3] `src/executor/result.ts`: `renderResponse` shapes a 2xx JSON response after
  the size limit and redaction
- [x] T006 [US1] `src/executor/executor.ts`, `src/runtime/runtime.ts`: per-operation shapers, and
  `returnedBytes` in the log

## Phase 4: Commands

- [x] T007 [US4] `src/openapi/response-schema.ts`: documented responses and `matchResponsePath`
- [x] T008 [US4] `src/cli/response-check.ts`, `src/cli/run.ts`: the `validate` warning
- [x] T009 `src/cli/serve-env.ts`: `env --config` refuses a `response` section

## Phase 5: Tests

- [x] T010 `test/response/`: the path syntax; `select`, `omit`, `maxBytes`, numbers, `__proto__`
- [x] T011 `test/executor/shaping.test.ts`: errors and non-JSON unshaped, order with the size limit
  and redaction, the log
- [x] T012 `test/config-response.test.ts`: what loads and what is refused
- [x] T013 `test/openapi/response-schema.test.ts`: matches, misses and unknowns, including the NWS
  description
- [x] T014 `test/response-shaping.test.ts`: the issue's acceptance criteria through the runtime and
  the CLI

## Phase 6: Documentation

- [x] T015 `docs/how-to/shape-a-response.md`, listed in `docs/how-to/README.md`
- [x] T016 `docs/configuration.md`: the fields and "Response shaping"
- [x] T017 `docs/how-to/read-the-logs.md`, `docs/how-to/fix-common-errors.md`

## Phase 7: Polish

- [x] T018 `npm run lint`, `npm run typecheck`, `npm run test:coverage`, `npm run smoke:pack` pass
