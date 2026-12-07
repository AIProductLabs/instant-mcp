# Tasks: `install` command

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Core

- [x] T001 [US1] `src/install/clients.ts`: the four adapters, file locations per operating system
- [x] T002 [US2] `src/install/edit.ts`: parse a client file, add, replace, or remove one entry
- [x] T003 [US1] `src/install/entry.ts`: the `npx` command, the server name, quoting for display

## Phase 2: Commands

- [x] T004 [US1] `src/cli/install.ts`: `installCommand` for file clients: validate, backup, replace
- [x] T005 [US3] Credential placeholder, `--copy-env`, and no value in any output
- [x] T006 [US1] Claude Code: find `claude`, run `claude mcp add`, or print the command
- [x] T007 [US4] `uninstallCommand`
- [x] T008 [US5] `install --list`
- [x] T009 `src/cli/run.ts`: the two commands, their options and help

## Phase 3: Tests

- [x] T010 [US1] `test/install.test.ts`: the right file and entry on macOS, Linux, and Windows;
  other entries unchanged; backup
- [x] T011 [US2] Second run fails without `--force`; invalid file untouched; `--dry-run` writes
  nothing
- [x] T012 [US3] The value is not written without `--copy-env` and never printed
- [x] T013 [US1] Claude Code through an injected command runner; no real command is run
- [x] T014 [US4] [US5] `uninstall`, `--list`, usage errors

- [x] T020 [US2] Windows: a configuration path with a `cmd` metacharacter is refused, for every
  client; the same path is accepted on macOS and Linux

## Phase 4: Documentation

- [x] T015 `docs/how-to/connect-a-client.md`, listed in `docs/how-to/README.md`
- [x] T016 `docs/getting-started.md` step 5, `README.md`, `docs/roadmap.md`,
  `docs/product-direction.md`

## Phase 5: Polish

- [x] T017 `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke:pack` pass
- [ ] T018 `--api` form, after #26
- [ ] T019 A run against real Claude Desktop on macOS and Windows
