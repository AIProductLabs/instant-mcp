# Tasks: CORS on `/mcp` for MCP clients that run in a browser

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Configuration

- [x] T001 [US1] `src/config/schema.ts`: `server.cors.allowedOrigins`, `ServerCors`
- [x] T002 [US1] `schema/instant-mcp.v1.schema.json`: regenerated with `npm run schema`

## Phase 2: Transport

- [x] T003 [US4] `src/transport/http.ts`: a listed origin passes the `Origin` check
- [x] T004 [US1] `src/transport/http.ts`: the preflight, before authentication
- [x] T005 [US1] `src/transport/http.ts`: the headers on the other responses from `/mcp`
- [x] T006 [US1] `src/cli/run.ts`: pass the list to the adapter; the two startup lines

## Phase 3: Tests

- [x] T007 [US3] `test/transport/cors.test.ts`: nothing configured
- [x] T008 [US1] The preflight, the `401` and `403` challenges, other answers, no credentials header
- [x] T009 [US1] The SDK client under a browser's rules
- [x] T010 [US2] Other origins get no CORS header and are refused
- [x] T011 [US4] DNS rebinding with CORS configured: foreign `Origin`, foreign `Host`
- [x] T012 `test/config-server.test.ts`, `test/config-json-schema.test.ts`: accepted and rejected entries
- [x] T013 `test/cli-http.test.ts`: `serve` with `server.cors`, with and without `server.auth`

## Phase 4: Documentation

- [x] T014 `docs/configuration.md`: the field, the section, the `Host` and `Origin` paragraph
- [x] T015 `docs/how-to/connect-from-a-browser.md`, and its row in `docs/how-to/README.md`
- [x] T016 `docs/how-to/fix-common-errors.md`, `docs/architecture.md`
