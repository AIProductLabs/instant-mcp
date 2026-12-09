# Tasks: Inbound OAuth checked against MCP authorization 2026-07-28

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: The check

- [x] T001 [US1] Read the 2026-07-28 authorization pages, security considerations, best practices,
  transport, lifecycle and changelog
- [x] T002 [US1] `checklists/resource-server.md`: every requirement on a server, quoted, with its
  status

## Phase 2: Fix what was not met

- [x] T003 [US2] `src/config/schema.ts`: `server.auth.impliedScopes`
- [x] T004 [US2] `src/transport/oauth.ts`: a token carries what its scopes imply
- [x] T005 [US2] `src/cli/serve-env.ts`: `instant-mcp env` refuses `impliedScopes`
- [x] T006 [US3] `src/config/schema.ts`: refuse `offline_access` in `requiredScopes`
- [x] T007 `schema/instant-mcp.v1.schema.json` regenerated
- [x] T008 [US2] [US3] Tests: `test/transport/oauth.test.ts`, `test/config-server.test.ts`,
  `test/config-json-schema.test.ts`, `test/serve-env.test.ts`

## Phase 3: The SDK

- [x] T009 Check which revisions `@modelcontextprotocol/sdk` 1.32.2 speaks, and whether a newer
  release of it exists
- [x] T010 `test/e2e/conformance.test.ts`: a 2026-07-28 request gets the same challenge, and with
  a token a 400 naming the supported revisions
- [ ] T011 Move to an SDK that speaks 2026-07-28. Not done; see "The SDK" in plan.md

## Phase 4: Documentation

- [x] T012 [US4] `docs/how-to/sign-in-with-oauth.md`: registration section, client and provider
  tables with dated sources, scope hierarchy, changing the issuer
- [x] T013 [US5] `docs/configuration.md`: the revision checked against, `impliedScopes`,
  `offline_access`
- [x] T014 [US5] `test/docs-revision.test.ts`: the revision is stated in one place
- [x] T015 `specs/034-inbound-oauth/spec.md`: point to this check
