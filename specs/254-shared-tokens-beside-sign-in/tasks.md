# Tasks: Shared tokens beside sign-in

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 [US1] [US3] `src/config/schema.ts`: `server.auth.tokens`;
  `schema/instant-mcp.v1.schema.json` regenerated
- [x] T002 [US1] `src/transport/auth.ts`, `src/transport/inbound.ts`: both checks, the write rule,
  the notice
- [x] T003 [US2] `src/transport/oauth.ts`: start without the provider, load the keys later
- [x] T004 [US3] `src/cli/run.ts`: shared tokens beside per-person sign-in
- [x] T005 `src/cli/serve-env.ts`: `instant-mcp env` refuses `tokens`
- [x] T006 Tests: `test/cli-oauth-shared-tokens.test.ts`, `test/transport/oauth.test.ts`,
  `test/cli-sign-in.test.ts`, and the configuration tests
- [x] T007 `docs/configuration.md`, the how-to guides, `docs/architecture.md`, `docs/library.md`,
  `SECURITY.md`
- [ ] T008 Try it with a hosted identity provider. Not done
