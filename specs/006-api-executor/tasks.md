# Tasks: Bounded API executor with argument validation and origin pinning

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Setup

- [x] T001 Add the `ajv` dependency in `package.json`

## Phase 2: Foundational

- [x] T002 Add `style`/`explode` to `NormalizedParameter` and the `unsupported-parameter-style`
  warning in `src/openapi/types.ts`; fill them in `src/openapi/normalize.ts`
- [x] T003 [P] Boundary interfaces in `src/executor/types.ts`
- [x] T004 [P] Default providers in `src/executor/defaults.ts`

## Phase 3: User Story 1 - Call an allowlisted operation (P1)

- [x] T005 [US1] Input schema and validation in `src/executor/arguments.ts`
- [x] T006 [US1] Request building and serialization in `src/executor/request.ts`
- [x] T007 [US1] Result mapping in `src/executor/result.ts`
- [x] T008 [US1] `ApiExecutor` in `src/executor/executor.ts`; exports in `src/executor/index.ts`

## Phase 4: User Story 2 - Arguments cannot redirect requests (P1)

- [x] T009 [US2] Address blocklist in `src/executor/address.ts`
- [x] T010 [US2] Default client with connect-time checks in `src/executor/node-http-client.ts`
- [x] T011 [US2] Same-origin, base-path redirect handling in `src/executor/executor.ts`
- [x] T012 [US2] Tests in `test/executor/request.test.ts`, `address.test.ts`, `executor.test.ts`

## Phase 5: User Story 3 - Bounded and secret-safe (P1)

- [x] T013 [US3] Timeout, size cap, no-retry, credential, and logging tests in
  `test/executor/executor.test.ts`
- [x] T014 [US3] Style/explode normalization tests in `test/openapi/normalize.test.ts`

## Phase 6: Polish

- [x] T015 Document request behavior in `docs/configuration.md`
- [x] T016 `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` pass
