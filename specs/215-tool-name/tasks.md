# Tasks: Choose the name of a tool in the configuration

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 [US2] `operations.<id>.name` in `src/config/schema.ts`;
  `schema/instant-mcp.v1.schema.json` regenerated
- [x] T002 [US1] `buildToolCatalog` uses it; messages for a shared and a reserved name
- [x] T003 [US1] Tests: `test/catalog.test.ts`, `test/search-mode.test.ts`,
  `test/mcp-serve.test.ts` (list, call, log, `stats`)
- [x] T004 [US2] Tests: `test/mcp-config.test.ts`, `test/config-json-schema.test.ts`,
  `test/mcp-serve.test.ts`
- [x] T005 `docs/configuration.md`, `docs/how-to/choose-operations.md`,
  `docs/how-to/use-an-mcp-server.md`, `docs/how-to/fix-common-errors.md`
