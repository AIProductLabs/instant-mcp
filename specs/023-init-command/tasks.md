# Tasks: `init` command

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Reading the document

- [x] T001 [US2] Tags on `NormalizedOperation` in `src/openapi/normalize.ts`
- [x] T002 [US1] `src/init/document.ts`: base URL from `servers`, security schemes
- [x] T003 [US2] `src/init/select.ts`: the selection rule

## Phase 2: Writing the configuration

- [x] T004 [US1] [US3] `src/init/render.ts`: the file text, one line per operation
- [x] T005 [US2] `src/config/schema.ts`: `operations:` with only comments, and its message
- [x] T006 [US1] `src/cli/summary.ts`: `validate`'s output, shared

## Phase 3: The command

- [x] T007 [US1] `src/cli/init.ts`: find the description, base URL, credentials
- [x] T008 [US3] Parse the text back, refuse to overwrite, write both files
- [x] T009 [US1] Client setup output; options and help in `src/cli/run.ts`
- [x] T010 [US1] Pet store example: security scheme, description served by the mock

## Phase 4: Tests

- [x] T011 `test/init.test.ts` against a local HTTP server
- [x] T012 `test/examples.test.ts`: the acceptance command against the pet store mock
- [x] T013 `test/openapi/normalize.test.ts`, `test/config.test.ts`

## Phase 5: Documentation

- [x] T014 `docs/how-to/start-from-an-api-url.md`, `docs/how-to/README.md`
- [x] T015 `README.md`, `docs/getting-started.md`, `docs/configuration.md`,
  `docs/how-to/fix-common-errors.md`, `examples/petstore/README.md`

## Phase 6: Polish

- [x] T016 `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke:pack` pass
