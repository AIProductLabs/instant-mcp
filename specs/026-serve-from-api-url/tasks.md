# Tasks: `serve --api`

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: One code path for building a configuration

- [x] T001 [US1] `src/cli/init.ts`: `buildConfiguration`, used by `initCommand`; export the
  locate functions
- [x] T002 [US3] `src/init/document.ts`: `requiresCredential`
- [x] T003 [US1] `src/init/render.ts`: the generating command in the file's first lines

## Phase 2: The mode

- [x] T004 [US1] `src/cli/serve-api.ts`: cache directory, record, read and write
- [x] T005 [US2] The over-limit and no-reads messages
- [x] T006 [US3] The token rule, the origin rule, the notes for stderr
- [x] T007 [US1] [US4] `src/cli/run.ts`: `--api`, `--refresh`, `--print-config`, the flag
  separation, help

## Phase 3: Tests

- [x] T008 `test/serve-api.test.ts`: NWS, pet store, cache, credential, local file, usage
- [x] T009 `test/cli.test.ts`: the message when `serve` has neither option

## Phase 4: Documentation

- [x] T010 `docs/how-to/run-from-an-api-url.md`, `docs/how-to/README.md`
- [x] T011 Safety notes in `docs/getting-started.md`; `docs/configuration.md`;
  `docs/how-to/fix-common-errors.md`; `README.md`; `docs/roadmap.md`

## Phase 5: Polish

- [x] T012 `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke:pack` pass
- [x] T013 Run the guide's commands against the built CLI: live NWS and the pet store mock
