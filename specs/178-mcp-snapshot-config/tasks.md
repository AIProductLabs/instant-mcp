# Tasks: The snapshot, the pin and the configuration of an MCP upstream

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 [US1] `src/config`: `api.mcp`, `access`, `description`; an API or an MCP server; the
  rules that go with `api.mcp`; `setMcpSha256`; the JSON schema generated again
- [x] T002 [US4] `src/mcp-upstream/snapshot.ts`: the file, canonical JSON, the fingerprint
- [x] T003 [US2] [US4] `src/mcp-upstream/source.ts`: `McpSnapshotSource`, the checks on a
  definition, reads and writes by the entry
- [x] T004 [US3] `src/mcp-upstream/diff.ts`: two tool lists compared
- [x] T005 [US2] `src/catalog`: the entry's description; `src/runtime`: the source by
  configuration, and no API executor for `api.mcp`
- [x] T006 [US1] `src/init/render-mcp.ts`, `src/cli/mcp.ts`, `src/cli/run.ts`: `init --mcp`,
  `operations --mcp`
- [x] T007 [US3] `refresh` and `refresh --write` for `api.mcp`
- [x] T008 [US1] `validate` offline; `serve` stops; `env` refuses
- [x] T009 `src/lib`, `src/index.ts`: `loadToolSnapshot` and the types;
  `test/library-exports.json`
- [x] T010 [US1] [US2] [US3] `test/mcp-config.test.ts`, `test/mcp-cli.test.ts`
- [x] T011 [US4] `test/mcp-upstream/snapshot.test.ts`, `source.test.ts`,
  `test/property/mcp-fingerprint.property.test.ts`
- [x] T012 Decision 3: `specs/137-mcp-upstream/spec.md` amended ("Reads and writes", the example,
  User Story 2, FR-006, decision 3); `plan.md`, constitution check; `tasks.md` T016, T017
- [x] T013 `docs/configuration.md`, `docs/json-output.md`, `docs/library.md`,
  `docs/architecture.md`, `docs/roadmap.md`
