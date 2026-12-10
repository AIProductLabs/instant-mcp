# Tasks: Configuration for per-person sign-in

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 [US1] `src/config/schema.ts`: `server.auth.type: upstream` (provider, allow, clients,
  tokens, allowPrivateNetwork), `credentials.type: person`, and the types the rest of the program
  reads
- [x] T002 [US2] `allow`: required, never empty, `anyone: true` alone; a `__proto__` claim refused
- [x] T003 [US3] `src/config/loader.ts`: the two types name each other; `server.transport: http`;
  a `store` section
- [x] T004 [US1] `schema/instant-mcp.v1.schema.json` regenerated; accepted, rejected and
  loader-only cases in `test/config-json-schema.test.ts`
- [x] T005 [US4] `src/transport/inbound.ts`: the client secret's variable, then the refusal;
  `src/executor/defaults.ts`: no credential for a person yet
- [x] T006 [US3] [US4] `src/cli/run.ts`, `serve-env.ts`, `connect.ts`, `preset.ts`: `serve
  --transport stdio`, the `validate` warning, `env` refusal, `connect`
- [x] T007 `test/per-person-config.test.ts`
- [x] T008 [US5] Every existing test passes; one changed assertion (the list of credential types)
- [x] T009 `docs/configuration.md`, `docs/how-to/fix-common-errors.md`,
  `docs/how-to/configure-from-environment.md`, `docs/json-output.md`, `docs/roadmap.md`;
  `specs/136-per-person-upstream/tasks.md` T016
