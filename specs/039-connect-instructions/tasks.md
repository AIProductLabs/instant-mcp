# Tasks: Connect instructions from the server, and a tested client compatibility matrix

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: One file per client

- [x] T001 [US1] `src/clients/types.ts`, `shared.ts`: the `Client` type (file, command, hosted), steps, the shared helpers
- [x] T002 [US1] `src/clients/claude-code.ts`, `claude-desktop.ts`, `cursor.ts`, `vscode.ts`: moved from `src/install/clients.ts`, with `remote()` and install links
- [x] T003 [US2] `src/clients/claude-web.ts`, `chatgpt.ts`: hosted clients
- [x] T004 [US1] `src/install/clients.ts`, `entry.ts`: re-export from `src/clients`

## Phase 2: The command

- [x] T005 [US1] `src/clients/connect.ts`: steps for a client and a target
- [x] T006 [US1] `src/cli/connect.ts`: `connect` over stdio
- [x] T007 [US2] `src/cli/connect.ts`: `--url`, `INSTANT_MCP_PUBLIC_URL`, `--auth`, the listen address
- [x] T008 [US1] `src/cli/run.ts`: the command, its options and help
- [x] T009 [US5] `src/cli/run.ts`: the two startup lines of `serve` over HTTP

## Phase 3: Tests

- [x] T010 [US1] `test/connect.test.ts`: stdio steps, the entry equals `install --dry-run`'s, install links, no credential value
- [x] T011 [US2] `test/connect.test.ts`: HTTP steps for none, bearer and OAuth; where the URL comes from; hosted clients refused; no token in the output
- [x] T012 [US5] `test/connect.test.ts`: the startup lines
- [x] T013 [US4] `test/e2e/conformance.test.ts`: the SDK client over stdio, HTTP, HTTP with a bearer token, HTTP with OAuth
- [x] T014 [US4] `test/global-setup.ts`, `vitest.config.ts`: build `dist/` once for the files under `test/e2e`
- [x] T015 [US3] `test/connect.test.ts`: `docs/clients.md` has a row per client and a mark in every cell

## Phase 4: Documentation

- [x] T016 [US3] `docs/clients.md`: `connect`, the matrix, what is automated, how to re-verify
- [x] T017 [US3] `CONTRIBUTING.md`: the release step
- [x] T018 `docs/how-to/connect-a-client.md`, `docs/how-to/README.md`, `docs/getting-started.md`, `docs/configuration.md`, `README.md`, `docs/roadmap.md`
- [x] T019 [US5] The startup output shown in `docs/` gets the new line

## Phase 5: Verification by hand

- [x] T020 [US1] Claude Code: stdio, HTTP without authentication, HTTP with a bearer token
- [ ] T021 [US3] Claude Desktop, Claude on the web, ChatGPT, Cursor, VS Code: not done; the cells are `Unverified`
