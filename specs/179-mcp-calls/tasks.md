# Tasks: Calls to an MCP upstream

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 [US2] `src/openapi/types.ts`, `src/mcp-upstream/source.ts`: `PinnedDefinition`;
  `pinned` and `outputSchema` on an operation made from a snapshot
- [x] T002 [US2] `src/mcp-upstream/verify.ts`: `DefinitionCheck`
- [x] T003 [US4] `src/mcp-upstream/result.ts`: `renderToolResult`
- [x] T004 [US3] `src/executor`: the error codes and the outcome `tool-error`;
  `src/transport/upstream/client.ts`: `upstream-unsupported`, `redact`
- [x] T005 [US1] `src/mcp-upstream/executor.ts`: `McpExecutor`
- [x] T006 [US1] `src/runtime/runtime.ts`, `src/lib/runtime.ts`: the client and the executor for
  `api.mcp`; `notify`; `checkUpstream`; `close`
- [x] T007 [US1] [US2] `src/cli/run.ts`: `serve` starts, compares once, ends the session;
  `--manage` refuses; `validate` no longer warns
- [x] T008 [US4] `src/cli/response-check.ts`: paths against an output schema
- [x] T009 [US4] `src/stats`: `tool-error`
- [x] T010 [US2] `test/mcp-upstream/verify.test.ts`
- [x] T011 [US4] `test/mcp-upstream/result.test.ts`
- [x] T012 [US1] [US2] [US3] [US4] `test/mcp-upstream/executor.test.ts`
- [x] T013 [US1] [US2] [US4] `test/mcp-serve.test.ts`; `test/stats.test.ts`,
  `test/mcp-cli.test.ts`, `test/mcp-upstream/source.test.ts` for what changed
- [x] T014 `src/index.ts`, `test/library-exports.json`: `PinnedDefinition`
- [x] T015 `docs/configuration.md`, `docs/library.md`, `docs/json-output.md`,
  `docs/architecture.md`, `docs/how-to/read-the-logs.md`, `docs/how-to/fix-common-errors.md`
