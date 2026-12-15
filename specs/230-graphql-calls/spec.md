# Feature Specification: GraphQL, calls

**Feature Branch**: `fv/230-work` (issue AIProductLabs/instant-mcp#230)

**Created**: 2026-12-15

**Status**: Built. Item 4 of the follow-up issues of #209.

**Input**: [`specs/209-more-sources/spec.md`](../209-more-sources/spec.md), "The call", "Results
and errors" and "Existing features", and [`plan.md`](../209-more-sources/plan.md), "Follow-up
issues". Builds on [`specs/228-graphql-kind`](../228-graphql-kind/spec.md), which left calls out.
Where this and 209 disagree, 209 is the design and this is the record of what was done.

## What is built

1. **The shared exchange** (`src/executor/exchange.ts`). What the API executor did around one
   request is now one function both executors use: the credential (bounded in time, its values
   redacted), `http.maxCallsPerMinute`, one time budget for the credential, the redirects and a
   retry, the redirects, and the one repeat after a 401, only for a read. What a redirect may do
   is the executor's: the API executor keeps its rules unchanged (the configured origin and base
   path; 303, and 301 or 302 after a `POST`, become a `GET`).
2. **The executor** (`src/graphql/executor.ts`). One `POST` to `api.graphql.url` with
   `{ "query", "operationName", "variables" }`. `query` is the text printed at load; the arguments
   are checked against the input schema (Ajv 2020-12, one validator for each operation) and are
   only ever the `variables`. Invalid arguments send nothing. `accept:
   application/graphql-response+json, application/json;q=0.9`. Never `GET`.
3. **Redirects**: a 307 or 308 on the endpoint's origin, without userinfo, is followed with the
   method and the body. A 301, 302 or 303, or another origin, is `redirect-refused`.
4. **A 401**: the provider is told which credential was refused; a query is sent once more when
   it says a new one may work. A mutation, and a query with `access: write`, are never sent twice.
5. **Results and errors** (decision 7, FR-009).

   | What came back | The client gets |
   | --- | --- |
   | A 2xx with `data` and no `errors` | `data` as JSON text; `response.select`, `omit`, `maxBytes` apply, with paths from `data` |
   | `errors` (a non-empty list), with or without `data`, any 2xx | `graphql-error`: the `errors` and the `data` as text, redacted, not shaped; for a mutation a fixed line says part of it may have taken effect |
   | A status that is not 2xx | As an API error: the status and the body, unshaped |
   | An answer cut at `http.maxResponseBytes` | `response-too-large`; nothing of it is shown |
   | Not a JSON object with `data` (an object) or `errors`, or not UTF-8 | `invalid-response` |

   The log has the operation name, `POST`, the path, the status, the outcome and the sizes; never
   the query text or the variables. A `graphql-error` is logged as `failed` with that code.
6. **Shaping**: as for an API, on the value of `data`.
7. **Response path checks in `validate`**: each operation carries `dataSchema`, a JSON Schema of
   what its `data` can hold, made at load from its selection set (aliases, fragments, inline
   fragments and `__typename`; built-in scalars and enums typed, custom scalars any value).
   `validate` warns of a `select` or `omit` path that matches nothing in it.
8. **Search mode**: a query's root fields are searched where an API operation's path is. No
   `method` or `path` in the results.
9. **`stats`**: `graphql-error` is its own kind of error (`errors.graphqlError` in `--json`, a
   "GraphQL error" column shown when there is one).

## Choices made here

- **A status that is not a success is an API error**, also when its body holds `errors`: the
  agent sees the status and what the endpoint said. `graphql-error` is for a success status,
  which is where an agent would otherwise be told `ok`. Both are errors (FR-009).
- **`errors: []` counts as no errors**; `data` must then be an object.
- **`graphql-error` has no `status`** in the result, so that the agent's text begins with the code.
- **The executor does not import the GraphQL library**; it is still loaded only for
  `api.graphql`, with `await import`, as the source is.

## Not in this pull request

- The guide and the run by hand against a real endpoint, with one mutation: issue 5 of 209.
- `api.headers` with `api.graphql`.

## User Scenarios & Testing

User story 2 of 209:

1. Two listed queries and a third unlisted: the third cannot be called (#228, unchanged).
2. Arguments that contain GraphQL text: the `query` sent is byte for byte the one printed at
   startup (a property test).
3. A mutation without `allowWrite` is not a tool (#228, unchanged).
4. An answer with status 200 and `errors`: the client gets an error.

Tests: `test/graphql-calls.test.ts` (a scripted client for each row of the table, redirects, the
401 rule, the call limit, shaping, the log, `stats`, search, the path checks, and a local GraphQL
server through the runtime); `test/graphql-kind.test.ts` and `test/graphql-cli.test.ts` updated
from "refused" to "called". The existing executor tests cover the API executor on the shared
exchange.

## Requirements

FR-007, FR-008 (never twice, never `GET`) and FR-009 of 209.
