# Tasks: stdio MCP server and `serve`/`validate` commands

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Foundational

- [x] T001 Runtime wiring and invocation path in `src/runtime/runtime.ts`; exports in
  `src/runtime/index.ts`

## Phase 2: User Story 1 - Local MCP server (P1)

- [x] T002 [US1] MCP server from the runtime in `src/transport/server.ts`
- [x] T003 [US1] `TransportAdapter` and stdio adapter in `src/transport/stdio.ts`
- [x] T004 [US1] `serve --config` in `src/cli/run.ts`; async entry point in `src/cli/main.ts`

## Phase 3: User Story 2 - Safety boundaries over the protocol (P1)

- [x] T005 [US2] Runtime tests (argument mapping, unknown tools, policy re-check) in
  `test/runtime.test.ts`
- [x] T006 [US2] End-to-end stdio test in `test/e2e/stdio.test.ts`

## Phase 4: User Story 3 - Validate a configuration (P2)

- [x] T007 [US3] `validate --config` in `src/cli/run.ts`
- [x] T008 [US3] CLI tests in `test/cli.test.ts`

## Phase 5: Polish

- [x] T009 `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` pass
