# Implementation Plan: GraphQL, calls

**Spec**: [spec.md](spec.md)

## Layout

```text
src/executor/exchange.ts   the shared exchange: credential, call limit, time budget,
                           redirects by the executor's rule, one retry of a read after 401
src/executor/executor.ts   ApiExecutor on the shared exchange; its redirect rule
src/executor/result.ts     the code graphql-error
src/graphql/executor.ts    GraphqlExecutor: arguments, the POST, the answer
src/graphql/selection.ts   dataSchema: what an operation's data can hold
src/graphql/documents.ts, source.ts   dataSchema on each operation
src/openapi/types.ts       GraphqlOperation.dataSchema
src/runtime/runtime.ts     the executor of the graphql kind, loaded with api.graphql
src/cli/response-check.ts  paths of a graphql operation against dataSchema
src/search/index.ts        root fields searched
src/stats/                 graphqlError, its column
```

## Constitution Check

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** Policy runs before the executor, unchanged. The executor sends only the listed operation's printed text. |
| II. Fixed, validated upstream destinations | **Holds, tested.** The address is `api.graphql.url`; a redirect is followed only on its origin and only with 307 or 308; the HTTP client's address checks apply. Arguments are validated first and are only variables. |
| III. Secrets | **Holds, tested.** The credential is redacted from errors, data and the log; the log has no query text and no variables. |
| IV. Small internal interfaces | **Holds.** One shared function; the executor interface is unchanged. |
| V. Portable core | **Holds.** No new dependency. |
| VI. Safety boundaries are tested | **Holds.** Allowed and refused cases for: arguments, the query text, redirects, the 401 rule for reads and writes, the call limit, the error table, redaction. |
