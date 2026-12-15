# Tasks: GraphQL, the kind, the configuration, the snapshot and the documents

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 FR-002: `operationKind`, `isHttpOperation`, `isHttpTool`, `executorByKind` name the kind
  they accept; an unknown kind is refused in the catalog and at the executor
- [x] T002 `src/openapi/types.ts`: the `graphql` kind and its operation; every kind test in
  `src/cli`, `src/search`, `src/lib` names its kind
- [x] T003 `src/config`: `api.graphql`; the rules that go with it; `setGraphqlSha256`; the JSON
  schema generated again
- [x] T004 `src/graphql/snapshot.ts`, `documents.ts`, `variables.ts`, `source.ts`
- [x] T005 `src/graphql/fetch.ts`, `diff.ts`; `src/init/render-graphql.ts`; `src/cli/graphql.ts`:
  `init --graphql`, `operations --graphql`, `refresh`
- [x] T006 `validate` offline; `serve --manage` and the environment refuse; calls refused
- [x] T007 `src/lib`, `src/index.ts`: `loadGraphqlOperations` and the types;
  `test/library-exports.json`
- [x] T008 `test/graphql-kind.test.ts`, `test/graphql-cli.test.ts`, `test/graphql-loading.test.ts`,
  `test/helpers/graphql-upstream.ts`, `test/fixtures/graphql`
- [x] T009 `vitest.config.ts`: `src/graphql/**` joins the safety-critical coverage floors
- [x] T010 `docs/configuration.md`, `docs/json-output.md`, `docs/library.md`,
  `docs/architecture.md`, `docs/roadmap.md`
