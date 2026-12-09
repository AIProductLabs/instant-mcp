# Tasks: JSON output and the `operations` command

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: The format

- [x] T001 [US4] `src/cli/output.ts`: `CommandOutput`, `failureDocument`, `configIssues`,
  `catalogIssues`
- [x] T002 [US4] `schema/cli-output.v1.schema.json`
- [x] T003 [US4] codes on failures that had only a message: `Outcome.code` in `src/cli/init.ts`,
  `Selection.code` in `src/init/select.ts`

## Phase 2: The commands

- [x] T004 [US2] `src/cli/init.ts`: `--json`, `--dry-run`; `resolveBaseUrl` taken out of
  `buildConfiguration`
- [x] T005 [US3] `src/cli/fetch.ts`: `--json` for `fetch` and `refresh`
- [x] T006 [US1] `src/catalog/index.ts`: `toolForOperation`; `src/cli/operations.ts`: the command
- [x] T007 [US4] `src/cli/run.ts`: the options, help, `validate --json` in the shared format,
  usage errors as a document

## Phase 3: Tests

- [x] T008 `test/json-output.test.ts`: every command's document against the schema; nothing
  written by `operations` and `--dry-run`; codes and exit statuses on failure; no credential value
- [x] T009 `test/tool-list-size.test.ts`: `validate --json` on an invalid configuration

## Phase 4: Documentation

- [x] T010 `docs/json-output.md`: the format, each command's fields, the codes, the rule that
  fields are only added
- [x] T011 `docs/configuration.md`, `docs/how-to/check-a-configuration.md`,
  `docs/how-to/README.md`, `README.md`
