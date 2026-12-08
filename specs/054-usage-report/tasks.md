# Tasks: Usage report

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: The report

- [x] T001 [US1] `src/stats/report.ts`: `parseLogLine`, `UsageCollector`, the suggestions
- [x] T001a [US1] `src/stats/median.ts`: `RunningMedian`, a median in bounded memory
- [x] T002 [US1] [US3] `src/stats/render.ts`: the report as text and as JSON

## Phase 2: The log file

- [x] T003 [US2] `src/cli/log-file.ts`: `RotatingLogFile`
- [x] T004 [US2] `src/cli/run.ts`: `--log-file` and `--log-max-bytes` on `serve`; the logger writes
  the line to stderr and to the file

## Phase 3: The command

- [x] T005 [US1] `src/cli/stats.ts`, `src/cli/run.ts`: `stats --config --log [--json]`

## Phase 4: Tests

- [x] T006 `test/stats.test.ts`: a session through `serve --log-file` and `stats` on its log; the
  file identical to stderr; rotation; a file that cannot be written
- [x] T007 `test/stats.test.ts`: `parseLogLine` and `UsageCollector`: kinds of error, medians,
  names not exposed, operations not in the configuration, search mode, suggestions, bounds
- [x] T008 `test/stats.test.ts`: `stats` without the OpenAPI document or the credential, with no
  connection opened; unreadable files; arguments

## Phase 5: Documentation

- [x] T009 `docs/how-to/see-which-tools-are-used.md`, and its entry in `docs/how-to/README.md`
- [x] T010 `docs/configuration.md` ("Usage report"), `docs/how-to/read-the-logs.md`,
  `docs/how-to/fix-common-errors.md`, `README.md`, `docs/roadmap.md`
