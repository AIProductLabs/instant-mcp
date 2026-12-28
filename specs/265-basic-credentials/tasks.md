# Tasks: Send a username and password as HTTP Basic authentication

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 [US1] The section in `src/config/schema.ts`; JSON Schema regenerated
- [x] T002 [US1] `src/executor/basic-credentials.ts` and `echoedForms`
- [x] T003 [US2] Startup checks for variables (`src/config/loader.ts`) and keychain entries
  (`src/cli/run.ts`, `src/cli/secret.ts`)
- [x] T004 [US3] The proposal in `src/init`, `init`, `serve --api`, the environment and `--manage`;
  `--username-env`
- [x] T005 `operations`, `install`, `connect`, `env` and presets with two values
- [x] T006 Tests: `test/basic-credentials.test.ts`, `test/executor/basic-credentials.test.ts`
- [x] T007 Documentation: the reference, "Add credentials", and the pages that list credential types
