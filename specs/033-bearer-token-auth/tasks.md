# Tasks: Inbound authentication for the HTTP transport (static bearer token)

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Configuration

- [x] T001 [US1] `server.auth` (`type`, `env` as a name or a list) in `src/config/schema.ts`
- [x] T002 [US1] Tests: `test/config-server.test.ts`

## Phase 2: The check

- [x] T003 [US3] `src/transport/auth.ts`: `resolveBearerTokens`, minimum length, `generateToken`
- [x] T004 [US1] `BearerTokenAuth.check`: constant-time comparison against every token
- [x] T005 Tests: `test/transport/auth.test.ts`

## Phase 3: Transport

- [x] T006 [US1] `auth` option on `HttpTransportAdapter`; 401 with `WWW-Authenticate` on `/mcp`
- [x] T007 [US2] Non-loopback binding only with `auth`; `Host` and `Origin` checks on loopback only
- [x] T008 [US4] `redact` option on `createMcpServer`
- [x] T009 Tests: `test/transport/http.test.ts`

## Phase 4: CLI

- [x] T010 [US3] `serve` reads the tokens for the HTTP transport and exits 1 on a weak or missing one
- [x] T011 [US3] `instant-mcp token`
- [x] T012 [US4] The stderr logger redacts the tokens
- [x] T013 Tests: `test/cli-http.test.ts`, `test/e2e/serve.test.ts`

## Phase 5: Documentation

- [x] T014 `docs/configuration.md`, `docs/how-to/require-a-token.md`
- [x] T015 `docs/getting-started.md`, `docs/architecture.md`, `docs/how-to/fix-common-errors.md`,
  `docs/how-to/read-the-logs.md`, `docs/how-to/README.md`, `README.md`, `SECURITY.md`

## Phase 6: Polish

- [x] T016 `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke:pack` pass
