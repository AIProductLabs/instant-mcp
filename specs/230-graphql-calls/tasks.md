# Tasks: GraphQL, calls

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 `src/executor/exchange.ts`: the shared exchange; `ApiExecutor` on it, unchanged in behavior
- [x] T002 `src/graphql/executor.ts`: the request, the redirect rule, the table of results and errors
- [x] T003 `src/runtime/runtime.ts`: the executor of the `graphql` kind, loaded with `api.graphql`
- [x] T004 `src/graphql/selection.ts`: `dataSchema`; `validate` checks response paths against it
- [x] T005 Search: root fields; `stats`: `graphql-error`
- [x] T006 `test/graphql-calls.test.ts`; the tests of #228 updated; `test/helpers/graphql-upstream.ts` runs operations with their variables
- [x] T007 `docs/configuration.md`, `docs/architecture.md`, `docs/library.md`, `docs/roadmap.md`, `docs/how-to/fix-common-errors.md`, `docs/how-to/read-the-logs.md`
