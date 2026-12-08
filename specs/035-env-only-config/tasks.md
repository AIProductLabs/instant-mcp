# Tasks: `serve` from the environment

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: The shared code path

- [x] T001 [US1] `src/init/select.ts`, `src/cli/init.ts`: selection messages can name the
  variables instead of the options
- [x] T002 [US3] `src/cli/serve-api.ts`: `expectedSha256`, checked before a download is saved
- [x] T003 [US1] `src/cli/serve-api.ts`: `fromEnv` wording for the over-limit, credential,
  base-URL and download messages

## Phase 2: The mode

- [x] T004 [US1] `src/cli/serve-env.ts`: `readServeEnv`, with the `server` section validated by
  the file's schema
- [x] T005 [US2] `src/cli/run.ts`: mode selection, the conflict error, the warning for variables
  that are not read
- [x] T006 [US1] `src/cli/run.ts`: the connect hint and the loopback refusal without a file; help

## Phase 3: `env`

- [x] T007 [US4] `src/cli/serve-env.ts`: `envCommand`, its refusals, its notes for secrets
- [x] T008 [US4] `src/cli/run.ts`: the `env` command and its help

## Phase 4: Tests

- [x] T009 `test/serve-env.test.ts`: exposure, the pin, the conflict, transport and inbound
  authentication, `env`

## Phase 5: Documentation

- [x] T010 `docs/how-to/configure-from-environment.md`, `docs/how-to/README.md`
- [x] T011 Safety notes in `docs/getting-started.md`; `docs/configuration.md`;
  `docs/how-to/fix-common-errors.md`; `docs/how-to/run-with-docker.md`; `README.md`;
  `docs/roadmap.md`

## Phase 6: Polish

- [x] T012 `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke:pack` pass
- [x] T013 Run the guide's commands against the built CLI: the live NWS API over HTTP, the wrong
  pin, and `env` on a configuration from `init`
