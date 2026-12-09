# Tasks: Serverless function adapter (AWS Lambda)

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Investigation

- [x] T001 Establish that no tool result needs a stream, and that the SDK has a web-standard
  transport (spec, "Is response streaming needed?")
- [x] T002 Read the platform limits and the event format in the AWS documentation (spec,
  "Platform limits")
- [x] T003 Measure a cold start with a small and a large description, by memory size (spec, "How
  long is a cold start?")

## Phase 2: A web-standard form of the HTTP transport

- [x] T004 [US1] `src/transport/http.ts`: move the checks out of the `node:http` form; add
  `respond`
- [x] T005 [US2] `src/lib/server.ts`: `createWebHandler`, never local
- [x] T006 [US1] [US2] `test/transport/web.test.ts`

## Phase 3: The adapter

- [x] T007 [US1] `src/lambda/event.ts`: events, results, the size check
- [x] T008 [US1] [US2] [US3] `src/lambda/handler.ts`: the start and its refusals
- [x] T009 [US1] `src/lambda/index.ts` and `./lambda` in `exports`
- [x] T010 [US3] `src/cli/serve-api.ts`: `writeNothing`
- [x] T011 [US1] [US2] [US3] [US4] `test/lambda/handler.test.ts`, `test/lambda/entry.test.ts`,
  with the documented events in `test/fixtures/lambda/`

## Phase 4: The recipe

- [x] T012 [US1] `deploy/lambda/template.yaml`, `function/index.mjs`, `function/package.json`
- [x] T013 [US1] [US4] [US5] `deploy/lambda/README.md`: the sequence, the differences, the limits,
  the cold starts, and what was verified
- [x] T014 [US5] `test/deploy.test.ts`: the template and the function's package
- [x] T015 `release-please-config.json`: the version in the function's package

## Phase 5: The runtime image

- [x] T016 [US1] [US2] `scripts/lambda-smoke.mjs`, and `--measure`
- [x] T017 `.github/workflows/lambda.yml`
- [x] T018 `scripts/smoke-lib.mjs`, `scripts/pack-smoke.mjs`: the entry from the packed tarball
- [x] T019 Build the template with `sam build` and run the result in the image

## Phase 6: Documentation

- [x] T020 `docs/deploy.md`, `docs/how-to/README.md`, `docs/how-to/configure-from-environment.md`,
  `docs/configuration.md`
- [x] T021 `docs/how-to/fix-common-errors.md`: the function's messages
- [x] T022 `docs/library.md`, `docs/architecture.md`, `docs/product-direction.md`,
  `docs/roadmap.md`, `README.md`, `CONTRIBUTING.md`

## Open

- [ ] T023 [US1] Deploy `deploy/lambda` to an AWS account, check `/healthz` and an authenticated
  tool call, and record the date in `deploy/lambda/README.md` and `docs/deploy.md`. Needs the
  maintainer's account.
- [ ] T024 Replace the events in `test/fixtures/lambda/` with events recorded from that function.
