# Feature Specification: GraphQL, the kind, the configuration, the snapshot and the documents

**Feature Branch**: `fv/228-work` (issue AIProductLabs/instant-mcp#228)

**Created**: 2026-12-14

**Status**: Built. Item 3 of the follow-up issues of #209.

**Input**: [`specs/209-more-sources/spec.md`](../209-more-sources/spec.md), "Second: GraphQL with
named operations", and [`plan.md`](../209-more-sources/plan.md), "Follow-up issues". This
specification says what of that design this pull request builds, and what it leaves to the next
one. Where the two disagree, 209 is the design and this is the record of what was done.

## What is built

1. **FR-002 first.** `isHttpOperation`, `isHttpTool` and `executorByKind` name the kind they
   accept. `operationKind` gives `undefined` for a kind the code does not know. Such an operation
   is not made a tool (`CatalogError`), and is refused at the executor with `request-rejected`,
   logged once, with nothing sent. Every other test of a kind in the code (search, summary,
   operations list, header check, response-path check, library) names the kind it handles.
2. **The `graphql` kind.** `GraphqlOperation`: `operationId` (the operation's name),
   `operationType` (`query` or `mutation`), `document` (the text sent: the operation and the
   fragments it uses, printed without comments), `rootFields`, `description` (the comment lines
   above it), `inputSchema` (made from its variables) and `isWrite`. The catalog makes a
   `GraphqlCatalogTool` of it: no bindings, the input schema as made, hints from `isWrite`.
3. **`api.graphql`**: `url`, `schema`, `sha256`, `documents`, and `schemaUrl` (optional). Not
   with `openapi`, `baseUrl`, `headers`, `source` or `mcp`. `url` follows the rule of
   `api.mcp.url`. `operations.<id>.access` is accepted. `INSTANT_MCP_BASE_URL` is refused with
   it. `credentials.type: person` and `server.auth.type: upstream` are refused with it in this
   first version, as with `api.mcp`.
4. **The snapshot**: SDL, `lexicographicSortSchema` then `printSchema`, one final newline. Read
   back with `buildASTSchema` and `validateSchema`; it must have a query type. Pinned by the
   SHA-256 of its bytes, checked at load (`hash-mismatch`).
5. **The documents** (FR-007 and FR-010). Parsed once at load. The document as a whole is refused
   (`OpenApiLoadError` `parse-error`, with the line and column) when it does not parse, holds
   anything but operations and fragments, has an operation without a name, or two operations or
   fragments of one name. An operation is unusable, with the rule, when it is a subscription,
   uses `@defer` or `@stream` (in itself or a fragment it uses), does not validate against the
   snapshot (the first error of `graphql`'s `validate`, with the line and column), or its input
   schema is over 256 KiB or 64 levels. A listed unusable operation is a `CatalogError`; an
   unlisted one is a warning (`invalid-graphql-operation`). A document of comments only has no
   operation.
6. **Reads and writes** (FR-008, decision 5). `query` is a read; `mutation` is a write, and needs
   `allowWrite: true`. `access: write` makes a query a write. `access: read` on a listed
   mutation is a `CatalogError`.
7. **Variables to JSON Schema**, by the table of 209. `ID` and `String` are strings; `Int` an
   integer within 32 bits; enum names; lists; input objects closed; `@oneOf` with one property;
   a custom scalar any value but `null`, named in the description. Non-null without a default is required;
   nullable adds `null`. A variable's default is the property's `default`. An input object
   referred to more than once from the variables, which includes every recursive one, is in
   `$defs` with a local `$ref`.
8. **Commands.**
   - `init --graphql <url> [--schema-url <url>]`: obtains the schema by introspection (one
     `POST` with the credential of `--token-env` or `--keychain`, to that address only, no
     redirect followed) or by downloading `--schema-url` without a credential; writes the
     snapshot, the configuration with no operation listed, and the document with one commented
     example. An existing document is kept, also with `--force`.
   - `operations --graphql <url> [--documents <file>]`: the schema's root fields, or each
     operation of the document checked and listed with its class and cost. Writes nothing.
   - `refresh` with `api.graphql`: for each listed operation, whether it still validates (or is
     gone from the document), which variables' types changed (the variable's schema with the
     `$defs` it reaches, descriptions left out), and which fields it selects became deprecated or
     changed type. Other changes are counted with `findBreakingChanges` and
     `findDangerousChanges`. `--write` writes the snapshot and the pin, never the document or
     `operations`.
   - `validate`: offline. Each tool's root fields and type are printed; `--json` gives `kind`,
     `operationType` and `rootFields`.
   - `serve --manage`, `serve --api` (no such configuration can come from a URL) and a
     configuration from the environment refuse `api.graphql`.
9. **Library**: `loadGraphqlOperations(config)`, and the types `GraphqlOperation`,
   `GraphqlInputSchema`, `GraphqlOperationType`, `GraphqlApiSettings`, `GraphqlUpstreamSettings`.
10. **Decision 8**: `graphql` 16 is a runtime dependency, imported only by `src/graphql` and
    `src/cli/graphql.ts`, which nothing imports but with `await import`. A test holds the rule.

## Not in this pull request

- **Calls.** There is no executor of the `graphql` kind: a call is refused with
  `request-rejected` ("a GraphQL operation, which this server cannot call yet") and nothing is
  sent. The shared exchange, the error table, shaping, search results and `stats` for GraphQL are
  issue 4 of 209.
- **Response path checks** in `validate` against the selected types: they go with shaping, in
  issue 4.
- **The property test** that no argument changes the query text: there is no request to check
  until calls exist. The text is fixed at load and the tests check it is printed from the
  document without comments.
- **The guide** and the run by hand against a real endpoint: issue 5.
- `api.headers` with `api.graphql`. GitHub asks for a `User-Agent`, which the HTTP client sends
  already. Can be allowed when calls are built.

## Choices made here

- **Introspection asks for what every server answers**: `getIntrospectionQuery()` with its
  defaults. It does not ask for `isOneOf` or for deprecated input values, which some servers
  refuse. A snapshot taken by introspection therefore has no `@oneOf`, and such an input is an
  ordinary closed object in the tool's schema; the server still enforces it. A published SDL file
  keeps it.
- **The snapshot is read with `buildASTSchema`**, which validates the SDL, and then
  `validateSchema`. The bytes are bounded by `api.maxDocumentBytes` and the parser by a number of
  tokens.
  One fault is accepted ([#261](https://github.com/AIProductLabs/instant-mcp/issues/261)): a type
  that deprecates a field its interface does not, a rule `graphql` 17 added. It changes nothing
  about a call, and GitHub's published schema breaks it.
- **A redirect of the introspection query is refused** (`redirect-refused`), in place of
  following a 307 or 308 on the same origin as a call will: the credential goes to
  `api.graphql.url` and no other URL, and the operator can write the address it redirects to.
- **`init` writes `type: bearer`** for `--token-env`. The configuration's comment says to use
  `type: header` for an API that takes its key without `Bearer`, as Linear does.

## User Scenarios & Testing

User stories 2 and 3 of 209, as far as they do not need a call:

1. **Given** two listed queries and a third in the document that is not listed, **Then**
   `validate` lists two tools, and the third is not a tool.
2. **Given** a mutation without `allowWrite`, **Then** it is not a tool.
3. **Given** a schema that dropped a field a listed query uses, **When** `refresh` runs,
   **Then** it names the operation and the field and writes nothing without `--write`.
4. **Given** a configuration with `api.openapi` or `api.mcp`, **Then** the GraphQL library is not
   loaded.
5. **Given** an operation of a kind the code does not know, **Then** it is not a tool, and if it
   reaches the executor it is refused and nothing is sent.

Tests: `test/graphql-kind.test.ts`, `test/graphql-cli.test.ts` (against a local endpoint,
`test/helpers/graphql-upstream.ts`), `test/graphql-loading.test.ts`; fixtures in
`test/fixtures/graphql`.

## Requirements

FR-002, FR-007 (as far as the text is fixed at load), FR-008 (reads and writes), FR-010 of 209.
