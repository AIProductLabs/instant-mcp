# Tasks: A separate OAuth scope for write operations

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Configuration

- [x] T001 [US4] `src/config/schema.ts`: `server.auth.writeScopes` and its rules
- [x] T002 [US4] `src/cli/serve-env.ts`: `instant-mcp env` refuses `writeScopes`
- [x] T003 `schema/instant-mcp.v1.schema.json` regenerated

## Phase 2: Enforcement

- [x] T004 [US1] Read what revision 2026-07-28 says about scope challenges at runtime
- [x] T005 [US1] [US2] `src/transport/oauth.ts`: the decision and the challenge;
  `scopes_supported`
- [x] T006 [US1] `src/transport/request-context.ts`, `src/transport/http.ts`: the 403 once the
  tool is known
- [x] T007 [US1] `src/transport/server.ts`: the same rule at the call
- [x] T008 [US3] `src/runtime/runtime.ts`: `refuseWrite`, with the log entry
- [x] T009 `src/cli/run.ts`, `src/lib/server.ts`, `src/transport/inbound.ts`: wiring and the
  startup notice

## Phase 3: Tests

- [x] T010 [US1] [US2] [US3] `test/cli-oauth-write-scope.test.ts`: `serve` end to end, and the
  rule at the call
- [x] T011 [US2] `test/transport/oauth.test.ts`: decisions, challenges, metadata
- [x] T012 [US4] `test/config-server.test.ts`, `test/config-json-schema.test.ts`,
  `test/serve-env.test.ts`

## Phase 4: Documentation

- [x] T013 `docs/configuration.md`: the field and the OAuth rules
- [x] T014 `docs/how-to/sign-in-with-oauth.md`: "A separate scope for write tools"
- [x] T015 `docs/how-to/fix-common-errors.md`, `docs/how-to/read-the-logs.md`,
  `docs/how-to/allow-a-write.md`, `docs/how-to/configure-from-environment.md`
- [x] T016 `docs/architecture.md`, `SECURITY.md`
- [x] T017 `specs/133-mcp-authorization-2026-07-28/checklists/resource-server.md`,
  `specs/034-inbound-oauth/spec.md`: point to this change
- [ ] T018 Connect a hosted identity provider and a client, and see the step-up. Not done; see
  "Not done" in spec.md
