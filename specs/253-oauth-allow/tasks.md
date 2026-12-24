# Tasks: Who may call the server, with inbound OAuth

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 [US1] `allow` for `type: oauth` in `src/config/schema.ts`; `schema/instant-mcp.v1.schema.json`
  regenerated
- [x] T002 [US1] `src/transport/allow.ts`, `OAuthTokenAuth`, the 403 without a challenge
- [x] T003 [US1] The log entry, the startup notice and the warning
- [x] T004 [US2] `env --config` refuses `allow`
- [x] T005 Tests: `test/transport/oauth.test.ts`, `test/cli-oauth-allow.test.ts`,
  `test/config-server.test.ts`, `test/serve-env.test.ts`, `test/config-json-schema.test.ts`
- [x] T006 `docs/configuration.md`, the how-to guides and `SECURITY.md`
