# Tasks: Search-and-call mode for large APIs

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Configuration

- [x] T001 [US1] `src/config/schema.ts`: the `tools` section (`mode`, `direct`), `ToolSettings`
- [x] T002 [US4] `src/config/loader.ts`: `tools.direct` entries must be under `operations`
- [x] T003 `schema/instant-mcp.v1.schema.json` regenerated

## Phase 2: Runtime

- [x] T004 [US1] `src/search/index.ts`: `exposeTools`, the three tool definitions, the text search
- [x] T005 [US1] `src/runtime/runtime.ts`: dispatch of the three tools; `call_operation` continues
  on the direct tool's path
- [x] T006 [US2] Unknown, non-allowlisted and policy-denied operations answered as unknown tools
- [x] T007 [US3] Writes and `tools.direct` stay listed; `call_operation` refuses them
- [x] T008 `src/transport/`: `toMcpTool` and `toolListSize` take a listed tool

## Phase 3: Commands

- [x] T009 [US5] `src/cli/summary.ts`, `src/cli/run.ts`: the listed tools, the operations behind
  `call_operation`, the size by mode, in text and `--json`; the note on stderr
- [x] T010 `src/cli/run.ts`: the `serve` start line names the mode
- [x] T011 `src/cli/serve-env.ts`: `env` refuses `tools.mode: search`
- [x] T012 `src/cli/init.ts`: the same size-by-mode block

## Phase 4: Tests

- [x] T013 `test/search-mode.test.ts`: configuration; list size at 1, 40, 400 operations; search
  ranking and determinism; allowlist, write, direct and policy boundaries; the same executor call,
  upstream request and result as the direct tool; log entries; over MCP; the commands
- [x] T014 `test/tool-list-size.test.ts`: the new lines of `validate`

## Phase 5: Documentation

- [x] T015 `docs/configuration.md`: the fields and "Search mode", with the trade-offs
- [x] T016 `docs/how-to/serve-a-large-api.md`, and its row in `docs/how-to/README.md`
- [x] T017 `docs/clients.md`: clients that load tools on demand
- [x] T018 Outputs and notes in `docs/how-to/check-a-configuration.md`, `docs/getting-started.md`,
  `examples/github/README.md`, `docs/how-to/read-the-logs.md`, `docs/how-to/fix-common-errors.md`,
  `docs/how-to/configure-from-environment.md`, `docs/architecture.md`

## Phase 6: Polish

- [x] T019 `npm run lint`, `npm run typecheck`, `npm run test:coverage`, `npm run build`,
  `npm run smoke:pack` pass
