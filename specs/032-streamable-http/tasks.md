# Tasks: Streamable HTTP transport and health endpoint

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Configuration and options

- [x] T001 [US1] `server` section in `src/config/schema.ts` and `src/config/loader.ts`
- [x] T002 [US1] `--transport`, `--host`, `--port`, and `PORT` in `src/cli/run.ts`
- [x] T003 [US1] Tests: `test/config-server.test.ts`, `test/cli-http.test.ts`

## Phase 2: Transport

- [x] T004 [US1] `src/transport/http.ts`: `HttpTransportAdapter`, stateless `POST /mcp`
- [x] T005 [US3] `GET /healthz`; 404 and 405 for everything else
- [x] T006 [US2] Loopback-only binding (`BindRefusedError`)
- [x] T007 [US2] `Host` and `Origin` checks, body cap, request timeout
- [x] T008 [US1] Request id in `src/transport/request-context.ts` and in the stderr log record
- [x] T009 [US3] Shutdown on SIGTERM and SIGINT with a grace period
- [x] T010 Tests: `test/transport/http.test.ts`

## Phase 3: End to end

- [x] T011 [US1] `test/e2e/serve.test.ts` runs the stdio assertions over both transports
- [x] T012 [US2] [US3] End-to-end: non-loopback host exits 1, foreign `Origin` is 403, `/healthz`
  with the upstream unreachable, SIGTERM during a slow call

## Phase 4: Documentation

- [x] T013 `docs/configuration.md`, `docs/getting-started.md`, `docs/architecture.md`
- [x] T014 `README.md`, `docs/how-to/read-the-logs.md`, `docs/how-to/fix-common-errors.md`

## Phase 5: Polish

- [x] T015 `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke:pack` pass
