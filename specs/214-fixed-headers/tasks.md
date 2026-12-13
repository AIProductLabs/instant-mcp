# Tasks: Fixed, non-secret headers with every API request

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 [US2] `api.headers` in `src/config/schema.ts` and `src/config/loader.ts`; schema regenerated
- [x] T002 [US1] Send the headers (`src/executor/executor.ts`, `src/runtime/runtime.ts`)
- [x] T003 [US1] Remove the parameters they replace (`src/catalog/index.ts`) for the runtime, the
  library and presets
- [x] T004 [US3] `src/openapi/security.ts`, `src/cli/header-check.ts`, and the warning in `validate`
- [x] T005 `env --config` refuses the section
- [x] T006 Tests: `test/fixed-headers.test.ts`, `test/config-json-schema.test.ts`
- [x] T007 Documentation: `docs/configuration.md`, `docs/how-to/add-credentials.md`,
  `docs/how-to/fix-common-errors.md`, `docs/json-output.md`
