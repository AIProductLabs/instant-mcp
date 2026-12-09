# Tasks: Manager tools

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: The manager

- [x] T001 [US1] `src/manage/manager.ts`: `find_api` on `locateByUrl`; loaded descriptions by id
- [x] T002 [US1] `search_api_operations`: text search over the description's operations
- [x] T003 [US3] `propose_tools` on `buildConfiguration`; refusals for writes, unknown arguments,
  `tokenEnv` that is not a set variable, reserved names
- [x] T004 [US4] The approval text; the one-time code and its printing on stderr
- [x] T005 [US2] `apply_proposal`: dialog or code, expiry, attempts, single use, stale files,
  writing, loading, putting the previous files back

## Phase 2: The server and the command

- [x] T006 `src/transport/server.ts`: `callRuntimeTool`, shared with the ordinary server
- [x] T007 [US1] `src/manage/server.ts`: the tool definitions, `listChanged`, the elicitation
  dialog, the runtime swap, log entries
- [x] T008 [US5] `src/cli/run.ts`: `--manage`, its usage rules, a start without the file, help

## Phase 3: Tests

- [x] T009 `test/manage.test.ts`: every acceptance scenario of the spec

## Phase 4: Documentation

- [x] T010 `docs/how-to/add-an-api-from-chat.md`, listed in `docs/how-to/README.md`
- [x] T011 `docs/how-to/fix-common-errors.md`: the command-line messages and the tools' errors
- [x] T012 `docs/clients.md`: tool-list-changed and elicitation per client
- [x] T013 `docs/architecture.md`, `docs/product-direction.md`, `docs/roadmap.md`: the builder MCP
  is built, for a local server

## Not done

- [ ] T014 The hosted form over HTTP (needs a design for who may approve)
- [ ] T015 Check Claude Code, Cursor and VS Code by hand and record it in `docs/clients.md`
