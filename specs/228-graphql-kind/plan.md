# Implementation Plan: GraphQL, the kind, the configuration, the snapshot and the documents

**Spec**: [spec.md](spec.md)

## Layout

```text
src/openapi/types.ts     OperationKind gains graphql; OPERATION_KINDS; GraphqlOperation,
                         GraphqlInputSchema; operationKind gives undefined for an unknown kind;
                         isHttpOperation, isMcpOperation, isGraphqlOperation
src/catalog/index.ts     GraphqlCatalogTool; buildTool by kind, an unknown kind refused;
                         isHttpTool through isHttpOperation
src/runtime/runtime.ts   executorByKind: a graphql executor, an unknown kind refused; the source
                         for api.graphql; no executor for it yet
src/config/              api.graphql; one of three upstreams; setGraphqlSha256
src/graphql/             the GraphQL library is imported here and in src/cli/graphql.ts only
  snapshot.ts            SDL or introspection to a schema; the sorted SDL snapshot
  documents.ts           the document: parse, rules, validation, printed text, comments
  variables.ts           variables to JSON Schema, $defs, the limits
  source.ts              GraphqlSource: the pinned snapshot and the document
  fetch.ts               introspection, or a published schema
  diff.ts                what refresh says
src/init/render-graphql.ts  the configuration and the document init --graphql writes
src/cli/graphql.ts       init --graphql, operations --graphql, refresh for api.graphql
src/cli/run.ts, fetch.ts the options and the dispatch
src/lib/description.ts   loadGraphqlOperations
```

## Constitution Check

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** Only a named operation of the operator's document that `operations` lists is a tool. A mutation needs `allowWrite`. Nothing the endpoint says makes a read. |
| II. Fixed, validated upstream destinations | **Holds.** The address is `api.graphql.url`; the snapshot is pinned and bounded; the document is bounded and validated against the snapshot. No call is made yet. |
| III. Secrets | **Holds.** The credential goes with the introspection query to `api.graphql.url` only; a redirect is refused; it is redacted from the messages. `--schema-url` is downloaded without it. |
| IV. Small internal interfaces | **Holds.** A third kind through the existing source and executor interfaces. |
| V. Portable core | **Holds.** `graphql` 16 is pure JavaScript with no dependency, loaded only when needed. |
| VI. Safety boundaries are tested | **Holds** for what is built: FR-002, the allowlist, reads and writes, the pin, the document rules, the credential's destination. |
