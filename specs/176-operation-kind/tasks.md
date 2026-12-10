# Tasks: An operation has a kind

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 `src/openapi/types.ts`: `kind` on `NormalizedOperation`, `McpOperation`, `Operation`,
  `operationKind`, `isHttpOperation`, `ApiDescription<O>`
- [x] T002 [US2] `src/catalog`: a tool for each kind; the same allowlist, policy and name checks
- [x] T003 [US2] `src/runtime`: `OperationExecutor<O>`, `executorByKind`, arguments and log
  entries without a method
- [x] T004 [US2] `src/search`: results and the index without a method, a path and tags
- [x] T005 [US2] `src/cli/summary.ts`, `src/cli/operations.ts`, `src/cli/response-check.ts`:
  text and `--json` without a method and a path
- [x] T006 [US2] `src/lib/catalog.ts`: `ExposedTool.operation.kind`
- [x] T007 [US2] `test/operation-kind.test.ts`
- [x] T008 [US1] Every existing test passes and typechecks with no test file changed
- [x] T009 `docs/library.md`, `docs/architecture.md`, `docs/roadmap.md`;
  `specs/137-mcp-upstream/tasks.md` T013
