# Tasks: A limit of calls per minute

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 [US3] `http.maxCallsPerMinute` in `src/config/schema.ts`; schema regenerated
- [x] T002 [US1] `src/executor/call-limit.ts`, and one limiter for each runtime
- [x] T003 [US1] The limit in the API executor
- [x] T004 [US1] The limit with `api.mcp`, and for a call the client sends again
- [x] T005 [US2] `stats` counts `call-limit` apart
- [x] T006 `env --config` refuses the setting
- [x] T007 Tests: `test/executor/call-limit.test.ts`, `test/call-limit.test.ts`,
  `test/config-json-schema.test.ts`
- [x] T008 Documentation
