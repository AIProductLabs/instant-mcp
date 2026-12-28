# Feature Specification: Sources beyond OpenAPI

**Feature Branch**: `fv/209-work` (issue AIProductLabs/instant-mcp#209)

**Created**: 2026-12-12

**Status**: Proposed. Nothing here is implemented. This document and [plan.md](plan.md) are the
deliverable of #209: a specification and a recommendation, for a decision. No runtime code changes
with them.

**Input**: "Instant MCP builds tools from an OpenAPI (or Swagger 2) description, and since #137
from an MCP server. Many APIs publish neither. Google publishes Discovery documents and no OpenAPI
for most of its APIs; GraphQL is common; others ship only Postman collections, OData `$metadata`,
gRPC services or JSON-RPC."

Earlier work this builds on: [022-fetch-and-pin](../022-fetch-and-pin/spec.md),
[047-swagger-2](../047-swagger-2/spec.md), [137-mcp-upstream](../137-mcp-upstream/spec.md),
[176-operation-kind](../176-operation-kind/spec.md).

## Recommendation

| Order | Source | Decision proposed | How it fits |
| --- | --- | --- | --- |
| 1 | Google Discovery documents | Build | Converted in memory to OpenAPI. Stays kind `http`; no new executor and no new configuration key. |
| 2 | GraphQL, with operations the operator wrote | Build | A new kind `graphql` with its own executor. |
| 3 | Postman collections | Build next, as an import | A command writes an OpenAPI file once. The runtime never reads a collection. |
| 4 | OData `$metadata` | Specify when someone asks | Converted to kind `http`, with a narrow set of query options. |
| 5 | Arazzo | Specify when someone asks | A new kind over operations that are already allowed. Adds no API that cannot be reached today. |
| 6 | gRPC | Wait | Needs a second network client. |
| 7 | OpenRPC / JSON-RPC, SOAP / WSDL | Wait | Long tail. |
| | TypeSpec, Smithy | Out | Both compile to OpenAPI. |
| | AsyncAPI | Out | Event streams, not request and response. |
| | RAML, API Blueprint | Out | As the issue proposes. |

This is the issue's order with two changes: Postman becomes an import rather than a source, and
Arazzo comes before gRPC. The reasons are in "The other sources".

## Words used here

- **Source**: what the catalog's operations are made from.
- **Convert**: turn a document into the OpenAPI shape the existing loader reads.
- **Kind**: what an operation is run as (`http` or `mcp` today). It selects the executor.
- **Document** (GraphQL): the file of named queries and mutations the operator wrote.

## The seam

Every source is an `ApiDescriptionSource`: it reads local files, makes no request, and gives
operations. `buildToolCatalog`, the allowlist, the policy check, search mode, the usage report and
the transports do not learn where an operation came from.

**The rule for choosing between converting and a new kind:** convert when one call is one HTTP
request whose method, path, query, headers and JSON body OpenAPI can describe, *and* whose HTTP
status says whether it worked. Otherwise the source gets a kind and an executor.

| Source | One request OpenAPI can describe | Status says whether it worked | Result |
| --- | --- | --- | --- |
| Google Discovery | Yes | Yes | Convert |
| GraphQL | Only as one fixed `POST` | No: a 200 can carry `errors` | Kind `graphql` |
| Postman | Yes | Yes | Convert, once |
| OData | Yes | Yes | Convert |
| Arazzo | No: several requests | | Its own kind |
| gRPC | No: HTTP/2 frames and protobuf | No: the status is in trailers | Its own kind |
| JSON-RPC | Only as one fixed `POST` | No | Its own kind |

A new kind is a new member of the `Operation` union. Today `isHttpOperation`, `isHttpTool` and
`executorByKind` ask whether a kind is `mcp` and take everything else as `http`. With a third kind
that test is wrong, and wrong in the direction that sends a request. They MUST name the kind they
accept, and an unknown kind MUST be refused, before `graphql` is added.

One configuration still has one source, one destination and one credential. Several sources in one
configuration stay the separate specification that 137 describes.

## Rules every source keeps

1. **Pinned by hash.** A fetched document is saved beside the configuration and its SHA-256 is in
   the configuration. `serve` and `validate` read the file, make no request to load it, and stop on
   `hash-mismatch`.
2. **The pin is over a canonical form when the publisher's bytes are not stable.** Google's are
   not: see below. What is saved, hashed and read is the same bytes, so the check does not change.
3. **`refresh` accepts a change**, shows it first, and writes only with `--write`. It never edits
   `operations`.
4. **The allowlist.** Nothing is exposed that `operations` does not name.
5. **Writes are off without `allowWrite: true`.** No name, description or annotation in the
   source makes a read. A write is never sent twice.
6. **The destination is the configuration's.** An address inside a document is a suggestion that
   `init` writes down for the operator to see. The runtime never takes one from the document.
7. **Untrusted text.** Titles, descriptions and schemas go through `sanitizeLine`,
   `sanitizeText` and the schema limits (nodes, depth) that exist. Documents are bounded by
   `api.maxDocumentBytes`, and operations by the existing limit of 5000.
8. **Nothing in a document runs.** No script, no template language, and no reference to another
   file or URL is followed.
9. **Network rules.** Downloads use `downloadDescription`; calls use the runtime's `HttpClient`.
   The address checks, redirects, time and size limits are that code, not a copy.
10. **An operation that cannot be represented is skipped with a warning.** Listing it is a
    `CatalogError`. It is never half-converted without saying so.

## Reads and writes

| Source | Read | Write | What the operator states |
| --- | --- | --- | --- |
| Google Discovery | `GET` | Every other method | `allowWrite: true` for a write |
| GraphQL | An operation the operator wrote as `query` | `mutation` | `allowWrite: true` for a mutation; `access: write` for a query known to have an effect |
| Postman | As the OpenAPI file it becomes | | As OpenAPI |
| OData | `GET` on an entity set, a singleton or a function | Actions, and create, update, delete | `allowWrite: true` |
| Arazzo | A workflow whose every step is a read | Any other | `allowWrite: true` on the workflow **and** on each write step's operation |
| gRPC | Only with `access: read` | Every method by default, also with `idempotency_level = NO_SIDE_EFFECTS` | `access: read` or `allowWrite: true` |
| JSON-RPC, SOAP | Only with `access: read` | Every method by default | `access: read` or `allowWrite: true` |

The last two rows follow decision 3 of 137: where the protocol does not separate reads from
writes, an upstream's annotation is a hint and only the operator's word makes a read.

**Google methods that read with `POST` are writes here.** There are many (`testIamPermissions`
alone appears 928 times), and their names cannot be trusted to say so: BigQuery's `jobs.query` can
run a statement that deletes rows. `allowWrite: true` exposes one. Letting `access: read` apply to
a `POST` is useful for OpenAPI too and is left to an issue of its own (decision 4).

## First: Google Discovery

### What it looks like

```sh
instant-mcp init 'https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest'
```

```yaml
version: 1
api:
  openapi: ./calendar.discovery.json # Google's document, in canonical form
  baseUrl: https://www.googleapis.com/calendar/v3
  source:
    url: https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest
    sha256: 5f2c…
operations:
  calendar.events.list: {}
  # calendar.events.insert: { allowWrite: true }
credentials:
  type: bearer
  env: GOOGLE_ACCESS_TOKEN
```

There is no new key. `api.openapi` already takes Swagger 2.0, told apart by a field in the
document, and Discovery is told apart the same way: `kind` is `discovery#restDescription`. The
format is reported as `Google Discovery`. `protocol` must be `rest`.

### What was measured

On 2026-12-12 the 523 documents Google's directory lists were downloaded; 518 arrived. A throwaway
converter turned each into OpenAPI 3.1 and gave it to this repository's loader and catalog.

| Measured | Result |
| --- | --- |
| Methods that became a tool | 30,858 of 31,275 (98.7%) |
| Skipped: recursive request schema | 382 |
| Skipped: a reference the document does not resolve | 28 |
| Skipped: schema over 10,000 nodes | 7 |
| Methods with a `{+name}` path variable | 19,142 (61%), in 434 documents |
| Of those, with a `flatPath` that has none | All |
| Of those, whose pattern lets one variable span any number of segments | 303 |
| Documents over the default 5 MiB as served | 10: nine versions of Compute Engine and one of Vertex AI |
| Hash of one document downloaded six times (five APIs tried) | Six hashes; one once keys were sorted |

Calendar (38 methods), Drive (64), People (24) and Tasks (14) converted completely. The skipped
ones include methods people want: Gmail's `messages.send` (recursive `MessagePart`), Docs'
`documents.create`, and Sheets' `spreadsheets.batchUpdate` (over the node limit). The guide must
name them. Supporting recursive request schemas is an issue of its own, because it changes OpenAPI
too.

### Paths

`{+name}` is filled with a value such as `projects/p/topics/t`, slashes included. The executor
refuses `/` in a path value, and that rule is what keeps an argument from choosing another path
under the same origin. Encoding the slash does not work either: Pub/Sub answered 403 (no
credential) for `/v1/projects/example/topics` and 404 for `/v1/projects%2Fexample/topics`.

**The rule stays, and `flatPath` is used.** Google publishes the same method without `{+…}`:
`v1/projects/{projectsId}/topics/{topicsId}`. Each variable is one segment, the literal words are
fixed by the pinned document, and the agent supplies `projectsId` and `topicsId`.

- When `path` contains `{+`, the template is `flatPath` and its variables are required string
  path parameters. The description of the original variable is given to the last of them, with the
  original pattern.
- When `flatPath` is missing or itself contains `{+`, the method is skipped with a warning.
- For the 303 methods whose variable may span any number of segments, only values of one segment
  in that place can be called. A value with a slash is refused as `invalid-arguments`. The method
  is kept, and `validate` says so for a listed one.
- The tools take ids, not full resource names. A result's `name` (`projects/p/topics/t`) has to be
  taken apart by the agent. The parameter's description says which part it is.

### Mapping

| Discovery | Becomes |
| --- | --- |
| Method `id` | `operationId`, unchanged (`calendar.events.list`; a valid tool name) |
| `rootUrl` + `servicePath` | `servers[0]`, which `init` writes as `api.baseUrl` |
| `httpMethod`, `path` or `flatPath` | Method and path |
| `parameters` | Path and query parameters. `repeated: true` is an array, sent as repeated pairs. |
| `request.$ref`, `response.$ref` | JSON body; documented response |
| `schemas`, referenced by bare name | `components.schemas` |
| `type: any` | No `type` |
| `default`, `minimum`, `maximum` (strings in Discovery) | The type the schema says; dropped where the schema's type is `string` |
| `format: int64`, `uint64` with `type: string` | Kept as a string |
| `annotations.required` | Added to the description, not enforced: it is given per method |
| `enumDescriptions`, `scopes` | Not given to clients. `init` prints the narrowest listed scopes for the operations chosen, as a hint. |
| `resources`, nested | Walked to any depth within the schema depth limit |
| Resource names | Tags, for selecting in `init` |
| `deprecated` | Deprecated |

Parameters that apply to the whole API:

- `fields` is offered on every method as an optional query parameter. Some methods need it, and it
  makes the answer smaller before it is sent.
- All others are dropped: `key`, `access_token`, `oauth_token` and `bearer_token` are credentials
  and an agent must not supply one; `alt`, `callback`, `prettyPrint`, `pp`, `$.xgafv`,
  `uploadType` and `upload_protocol` change the form of the exchange; `quotaUser` and `userIp`
  speak for someone else. A global parameter this list does not know is dropped with a warning.

Not in the first version: media upload (a method with `supportsMediaUpload` is called with its
JSON metadata only), media download (`alt=media`), batch requests, and push subscriptions.

### Fetching and pinning

Google serves the same content with its keys in another order on each request, so a hash of the
bytes as received would report a change every time. `fetch`, `init`, `refresh` and
`serve --api`'s cache therefore write a Discovery document in **canonical form**: JSON with object
keys sorted by code unit, arrays in their order, indented by two spaces, one final newline. The
SHA-256 is over those bytes. The MCP snapshot of 178 is written the same way, and the code is
shared.

- The loader hashes the file as it does today. A Discovery document saved by hand works; the first
  `refresh --write` rewrites it.
- Only Discovery documents are rewritten. OpenAPI documents are saved as received, as today, so no
  existing pin changes.
- `revision` is part of the document. When only it changes, the hash changes and `refresh` says
  that no operation did.
- Size limits apply to the bytes as received.

`init` accepts the document's URL. It does not search Google's directory in the first version.

### Credentials

`bearer` with an access token, and per-person sign-in (#136), as the Calendar example in the guide
does today. An API key goes in the `header` type as `x-goog-api-key`: Google answered a made-up
key in that header with "API key not valid", so it reads it there. A working key has not been
tried. A key in the query is not used, so that it is in no URL (since
[266](../266-query-credentials/spec.md) it can be configured, and is not recommended here).

Service account keys (a signed JWT exchanged for a token) are not supported and are a credential
type, not a source. The guide says how to obtain a token without one.

## Second: GraphQL with named operations

### What it looks like

```yaml
version: 1
api:
  graphql:
    url: https://api.linear.app/graphql # the only address requests go to
    schema: ./linear.schema.graphql #     the snapshot, written by init and refresh
    sha256: 9ab1… #                       the pin of the snapshot
    documents: ./linear.graphql #         the operator's queries and mutations
operations:
  TeamIssues: {}
  CreateIssue: { allowWrite: true }
credentials:
  type: header
  header: Authorization
  env: LINEAR_API_KEY
```

```graphql
# Open issues of one team, newest first.
query TeamIssues($team: ID!, $first: Int = 20) {
  issues(filter: { team: { id: { eq: $team } } }, first: $first) {
    nodes {
      identifier
      title
    }
  }
}

mutation CreateIssue($input: IssueCreateInput!) {
  issueCreate(input: $input) {
    success
  }
}
```

The agent sees two tools. It supplies variables. It never supplies, extends or sees query text.

### Why not arbitrary queries

One endpoint accepts every query, so a tool that takes query text is every read (and, with a
mutation, every write) behind one allowlist entry. A tool for each field of the root types is not
the answer either: something must choose the selection set, and arguments such as `node(id:)`
reach any object. The operator's document settles both, and it is the place where the size of the
answer is decided.

### The documents

- The file is the operator's own, like the configuration. It is not pinned and `refresh` never
  writes it. Its size is bounded by `api.maxDocumentBytes`.
- Every operation has a name, names are unique, and the name is the `operationId`.
- Fragments in the same file can be used. Imports cannot.
- `subscription` is refused. So are `@defer` and `@stream`, whose answers come in parts.
- At load the file is parsed and each operation is validated against the snapshot with the
  standard rules. An invalid listed operation stops startup and names the rule, line and column;
  an invalid unlisted one is a warning.
- The tool's description is the entry's `description`, else the comment lines directly above the
  operation, else the names of the root fields. The first two are the operator's text.

### Variables become the input schema

| GraphQL | JSON Schema |
| --- | --- |
| `String`, `ID` | `string` |
| `Int` | `integer`, within 32 bits |
| `Float`, `Boolean` | `number`, `boolean` |
| Enum | `enum` of its names |
| List | `array` |
| Input object | `object`, no other properties |
| `@oneOf` input object | The same, with exactly one property |
| Custom scalar (`DateTime`, `JSON`) | Any value, with the scalar's name in the description |
| Non-null without a default | Required |
| Nullable | May also be `null` |

Descriptions come from the snapshot and are sanitized. An input type used twice or recursively is
placed in `$defs` with a local `$ref`, as the `mcp` kind already allows. The limits of 137 apply:
256 KiB and 64 levels, else the operation cannot be listed.

**A recursive filter type is costly, and `validate` must show it.** Of Linear's 358 input types 78
are recursive. `IssueFilter` alone needs 87 types and 71 KB of schema before descriptions, in
every tool list. Written with `$team: ID!` as above, the same question costs one string. The guide
teaches that form, and `validate` prints each tool's token estimate as it does today.

### The snapshot

It is SDL, sorted by name and printed by the GraphQL library, so the same schema always gives the
same bytes. SDL is half the size of the introspection result (GitHub: 1.6 MB and 3.4 MB; Linear:
1.6 MB and 3.2 MB).

`init --graphql <url>` and `refresh` obtain it in one of two ways:

- **Introspection**, one `POST` to `api.graphql.url` with the credential, because many servers ask
  for one (Linear answered 401 without). As with 137, `init` and `refresh` send it only there.
- **A published file**, with `api.graphql.schemaUrl`: downloaded without a credential. GitHub
  publishes one. This is also the way when a server has introspection switched off; a file the
  operator saved is the third.

The snapshot must parse and be a valid schema. `refresh` reports, for each listed operation,
whether it still validates, which of its variables' types changed, and which fields it selects
became deprecated or changed type. Other changes are counted, not listed.

There is no check against the live schema before a call, unlike the `mcp` kind. There the tool's
name stands for whatever the server means by it today. Here the request itself carries the fields
asked for, and a server that no longer has one refuses the request.

`init --graphql` writes the snapshot, the configuration and an empty document file with one
commented example. It generates no operations: a generated selection set is either too small to be
useful or the whole graph.

### The call

1. Policy, then arguments against the input schema. Invalid arguments send nothing.
2. One `POST` to `api.graphql.url` with `{ "query", "operationName", "variables" }`. `query` is the
   listed operation and the fragments it uses, printed from the parsed document at startup, with
   no comments. Arguments are only ever in `variables`.
3. `accept: application/graphql-response+json, application/json;q=0.9`. Never `GET`, also for a
   query.
4. A redirect is followed only when it is 307 or 308 and stays on the same origin. A 301, 302 or
   303 would turn the `POST` into a `GET` without its body: `redirect-refused`.
5. A 401 is handled as today: a query may be sent once more with a renewed credential, a mutation
   is not.

### Results and errors

| What came back | The client gets |
| --- | --- |
| `data` and no `errors` | The value of `data`, as JSON text; `response.select`, `omit` and `maxBytes` apply to it, with paths from `data` |
| `errors`, with or without `data` | `isError: true`, code `graphql-error`, and the response's `data` and `errors` as text, redacted and not shaped. For a mutation, a fixed line says that part of it may have taken effect. |
| A status that is not a success | As an API error today |
| An answer over `http.maxResponseBytes` | `response-too-large`. It is not cut: half of the JSON cannot show whether there were `errors`. |
| An answer that is not a GraphQL response | `invalid-response` |

Partial data is an error because an agent that is told `ok` will not look for what is missing.
`errors[].extensions` is passed on as part of the text. `stats` counts `graphql-error` as its own
kind of error. The log has the operation name, outcome and sizes; never the query text or the
variables.

### Reads and writes

`query` is a read and `mutation` is a write. The word is in the operator's own file, not in
something the upstream said, so it satisfies the constitution and decision 3 of 137. A server can
still give a query field an effect, as it can a `GET`; `access: write` on the entry makes it a
write. `access: read` on a mutation is refused, at load.

One mutation document can hold several root fields. It is one tool and one `allowWrite`, and
`validate` prints its root fields so that the operator sees what is allowed.

### Existing features

| Feature | With `graphql` |
| --- | --- |
| Search mode | Unchanged. Queries are searched; `method` and `path` are absent. |
| `operations`, `validate`, `--json`, library | `kind: "graphql"`, no `method` or `path` |
| `serve --api`, environment-only start, `serve --manage` | Not supported: there is no document for an operator to have approved. A builder must not write one. |
| Response path checks in `validate` | Against the types the document selects |
| Inbound `writeScopes` | Unchanged; they follow `isWrite` |

Not in the first version: persisted queries, file uploads, batching, following cursors, and
limits on query cost. The operator wrote the query and its page size.

## The other sources

Each gets its own specification if it is taken up. What is settled here is the fit and the risk.

**Postman collections: an import.** A collection gives method, URL and an example body. It does
not give stable unique ids, required fields or, in general, parameter types, so a schema has to be
guessed from examples. A guess belongs in a file a person reviews. `instant-mcp import postman
<file>` would write an OpenAPI document with generated ids and inferred schemas marked as such;
from there everything is as today, with no second loader to keep. Rules: scripts are never run;
saved variables, `auth` blocks and example values may hold real secrets, so `auth` is dropped and
values are not copied as defaults or examples; `{{variable}}` becomes a parameter, or is refused
in the host. Version 2.1 first; 3.0.0 is also published and has not been studied.

**OData.** Northwind's `$metadata` is 19 KB with 26 entity sets, and an entity is addressed as
`Products(1)`, which a path template can express; string keys need OData's own quoting. Microsoft
Graph's is 1.9 MB with 1265 entity types, 887 actions and 334 functions, and next to nothing that
says which entity sets allow what. So generation must be limited to the sets the operator names.
The risk is in the query options: `$expand` and a path through navigation properties reach entity
sets that were not listed. Only `$top`, `$skip`, `$select`, `$filter` and `$orderby` would be
offered, and each refused when it names a navigation property. It also needs an XML parser, with
DTDs and entities refused.

**Arazzo (1.1.0, 17 May 2026).** A workflow's steps name operations by `operationId` in a source
description. One tool for several calls is worth having, but it reaches nothing new. Rules: every
step's operation must be in the pinned description and in `operations`; no step may name another
origin; the number of steps, the retries and the total time are bounded; a failed write ends the
workflow and is not retried; the result says which steps ran. `asyncapi` sources are refused.

**gRPC.** Unary methods only. The existing client speaks HTTP/1.1; gRPC needs HTTP/2, and the
address checks, size limits and time limits would have to be made and tested a second time. It
also needs protobuf encoding, and `.proto` files import others. The common answer, a gateway that
publishes OpenAPI, already works with Instant MCP and goes into the documentation.

**OpenRPC / JSON-RPC and SOAP / WSDL.** A JSON-RPC kind would be close to `graphql`: one address,
one `POST`, errors in a 200. Nobody has asked. SOAP needs XML in both directions.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A Google API without writing a description (Priority: P1)

1. **Given** the URL of Calendar's Discovery document, **When** the operator runs `init`, **Then**
   a configuration and a canonical document are written, and `calendar.events.list` can be served
   and called.
2. **Given** the same document served with its keys in another order, **When** `refresh` runs,
   **Then** it reports no change.
3. **Given** a method with `{+name}`, **When** it is called with a value that contains `/`, `..`
   or `%2f`, **Then** nothing is sent.
4. **Given** a document whose `rootUrl` was changed, **Then** calls still go to `api.baseUrl`.
5. **Given** a listed `POST` without `allowWrite`, **Then** it is not a tool.

### User Story 2 - Three GraphQL operations and nothing else (Priority: P1)

1. **Given** two listed queries and a third in the document that is not listed, **Then** the
   client has two tools and the third cannot be called.
2. **Given** arguments that contain GraphQL text, **Then** the `query` sent is byte for byte the
   one printed at startup.
3. **Given** a mutation without `allowWrite`, **Then** it is not a tool.
4. **Given** an answer with status 200 and `errors`, **Then** the client gets an error.
5. **Given** a schema that dropped a field a listed query uses, **When** `refresh` runs, **Then**
   it names the operation and the field and writes nothing without `--write`.

### User Story 3 - Nothing changes for existing configurations (Priority: P1)

1. **Given** a configuration with `api.openapi` or `api.mcp`, **Then** it makes the same requests,
   its pin is unchanged, and the GraphQL library is not loaded.

### Fixtures and the real runs

| Source | Fixtures | One real API, run by hand and recorded with the date |
| --- | --- | --- |
| Google Discovery | A small written document with one case for each row of "Mapping" and "Paths"; the same document with its keys shuffled; Calendar's published document, committed as downloaded | `discovery.apis.list`, which needs no account (a converted copy was called through this repository's executor on 2026-12-12 and answered 200); then Calendar with a token |
| GraphQL | A small schema and document, and a local server with switches for each row of "Results and errors", redirects and 401 | `https://countries.trevorblades.com/`, which needs no account; then GitHub or Linear with a token, and one mutation |
| Postman | A written 2.1 collection with scripts, secrets in `auth` and variables | A published collection, imported and served |
| OData | Northwind's `$metadata` | The Northwind service |
| Arazzo | A workflow over the Petstore example | A read-only workflow over the NWS example |
| gRPC | A local server with reflection | To be named in its specification |

Each rule in "Rules every source keeps" has a test of the allowed and of the refused case for each
source built (constitution, principle VI). The two converters get property tests: whatever the
document, no operation has a host, no path value adds a segment, and no GraphQL argument changes
the query text.

## Requirements *(mandatory)*

- **FR-001**: Each source MUST give its operations through `ApiDescriptionSource`, from local
  files, and MUST follow "Rules every source keeps".
- **FR-002**: An operation of a kind that the code at hand does not name MUST be refused, not
  treated as `http`.
- **FR-003**: A Discovery document MUST be accepted wherever an OpenAPI document is, recognized by
  its content, and converted to kind `http`.
- **FR-004**: `{+name}` MUST be served through `flatPath`. The rule that refuses `/` in a path
  value MUST NOT be relaxed.
- **FR-005**: A fetched Discovery document MUST be saved and hashed in canonical form. Documents
  of other formats MUST be saved as received.
- **FR-006**: Global parameters that carry a credential or change the form of the exchange MUST
  NOT become tool arguments.
- **FR-007**: A GraphQL request MUST carry only an operation the operator wrote and listed.
  Arguments MUST be sent only as variables.
- **FR-008**: A GraphQL mutation MUST be a write, MUST need `allowWrite: true`, and MUST NOT be
  sent twice. No GraphQL request MUST be sent with `GET`.
- **FR-009**: A GraphQL response with `errors` MUST be reported as an error, whatever its status.
- **FR-010**: The GraphQL snapshot MUST be pinned, and listed operations MUST validate against it
  before `serve` starts.
- **FR-011**: Each source built MUST ship with its fixtures, a how-to guide, and one real API run
  by hand and recorded.

## Decisions for the reviewer

1. **The order**: Google Discovery, GraphQL, then Postman as an import. OData, Arazzo and gRPC
   only when someone asks.
2. **Discovery goes under `api.openapi`**, as Swagger 2.0 does. The cost is the name. The choice
   not taken, `api.discovery`, would need every command and check that reads `api.openapi` to
   know two keys for the same thing.
3. **`flatPath`, with ids as arguments**, rather than accepting slashes in a path value that match
   the published pattern. The latter keeps Google's resource names but relaxes a safety boundary
   on the word of an untrusted document.
4. **A Google method that reads with `POST` is a write** in the first version. `access: read` for
   a `POST`, for OpenAPI and Discovery together, is a separate issue.
5. **`query` makes a read**, because the operator wrote the word.
6. **The GraphQL document is a file of its own**, not text inside the configuration, so that
   editors and linters for GraphQL work on it.
7. **`errors` beside `data` is an error**, with the data shown.
8. **One new runtime dependency, `graphql` 16** (MIT, no dependencies of its own, 2.2 MB
   unpacked), loaded only with `api.graphql`. Writing a parser and a validator is the choice not
   taken.
