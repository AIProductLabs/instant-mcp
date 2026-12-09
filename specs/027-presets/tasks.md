# Tasks: Presets

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: The presets

- [x] T001 [US1] `presets/nws/`: `instant-mcp.yaml`, `README.md`
- [x] T002 [US1] `presets/github/`: `instant-mcp.yaml` (eight reads, `GITHUB_TOKEN`), `README.md`
  (the token and its least access)
- [x] T003 [US1] `package.json`: `presets` in `files`

## Phase 2: The commands

- [x] T004 [US1] `src/presets/index.ts`: `listPresets`, `readPreset`, `PRESET_NAME`
- [x] T005 [US1] `src/cli/init.ts`: `targetBlocker` and `writeFiles` taken out of `initCommand`
- [x] T006 [US1] [US2] `src/cli/preset.ts`: `initPresetCommand`
- [x] T007 [US3] `src/cli/preset.ts`: `presetsCommand`
- [x] T008 [US1] [US3] `src/cli/run.ts`: the `presets` command, a preset name as `init`'s
  argument, the refused options, help
- [x] T009 [US1] [US3] `schema/cli-output.v1.schema.json`: `presets`, and `preset` for `init`

## Phase 3: Tests

- [x] T010 `test/presets.test.ts`: the shipped presets as they are; `presets`; `init <name>` for
  both against a local server; a changed description; a removed operation and a read that became a
  write; the download rules; existing files; `--dry-run` and `--json`; unknown names
- [x] T011 `scripts/pack-smoke.mjs`, `scripts/smoke-lib.mjs`: the presets' files in the tarball and
  nothing else under `presets/`; `presets` from the installed package

## Phase 4: Keeping them current

- [x] T012 [US4] `scripts/check-presets.mjs`, `npm run presets:check`
- [x] T013 [US4] `.github/workflows/presets.yml`: weekly, opens or updates one issue

## Phase 5: Documentation

- [x] T014 `docs/how-to/start-from-a-preset.md`, `docs/how-to/README.md`
- [x] T015 `docs/json-output.md`, `docs/how-to/fix-common-errors.md`,
  `docs/how-to/start-from-an-api-url.md`, `README.md`, `examples/nws/README.md`,
  `examples/github/README.md`
- [x] T016 `CONTRIBUTING.md`: "Presets", the rules for a new one, and how one is kept current
