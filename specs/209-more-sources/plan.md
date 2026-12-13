# Implementation Plan: Sources beyond OpenAPI

**Branch**: `fv/209-work` | **Date**: 2026-12-12 | **Spec**: [spec.md](spec.md)

## Summary

Issue #209 asks for a specification and a decision, and no runtime code. Nothing in `src/` changes
with it.

**Recommendation: build Google Discovery, then GraphQL with named operations, then a Postman
import.** Leave OData, Arazzo and gRPC until someone asks for one.

## Why this order

| Source | What it opens | Cost | Why here |
| --- | --- | --- | --- |
| Google Discovery | Hundreds of APIs, some of the most used | Small: a converter and a canonical form. No executor, no key, no dependency. | The most reach for the least code. #186 had to write Calendar's description by hand. |
| GraphQL | GitHub, Shopify, Linear and many more | Medium: a kind, an executor, a schema snapshot, one dependency | Common, and the allowlist has a clear meaning once operations are named. |
| Postman | APIs that publish nothing else | Small: one command that writes a file | No runtime surface. After GraphQL because the result depends on guessed schemas. |
| OData | Microsoft and SAP systems | Medium: an XML parser, and rules for query options | `$expand` can step around the allowlist, so it needs care for a narrower audience. |
| Arazzo | Nothing new; fewer calls per task | Medium: an engine with its own failure modes | Before gRPC because it adds no network code and works over every `http` source. |
| gRPC | Internal services | Large: HTTP/2 and protobuf | The network rules would exist twice. Gateways that publish OpenAPI work today. |

## What was tried

Throwaway scripts, run on 2026-12-12 against public documents. The pull request's first commit
adds the main ones under `specs/209-more-sources/` and the next removes them, so they can be read there and
are not merged.

| # | Question | What happened |
| --- | --- | --- |
| P1 | Does Discovery convert to what the loader reads? | 30,858 of 31,275 methods became tools. The rest were skipped with a warning; no document was rejected as a whole. |
| P2 | Do `{+name}` paths work? | Not as written: the executor refuses a slash, and Pub/Sub answers 404 to an encoded one. `flatPath` exists for all 19,142 such methods. |
| P3 | Is a Discovery document's hash stable? | No. Six downloads of each of five documents gave six hashes each, and one after sorting keys. |
| P4 | Does a converted method run? | `discovery.apis.list` answered 200 through `ApiExecutor`, without an account. |
| P5 | Can large GraphQL schemas be used? | GitHub's and Linear's were parsed in 102 ms and 41 ms, and two named operations validated against each. |
| P6 | What do input types cost? | Linear's `IssueFilter` is 87 types and 71 KB. `IssueCreateInput` is 1.2 KB. |
| P7 | What does a failing query look like? | One public server answered an unknown field with 200 and `errors` under `application/json`, and with 400 under `application/graphql-response+json`. |

### Findings that changed the design

- **Conversion alone was not enough for Google** (P2). Without `flatPath`, 61% of methods would
  load and then fail on every call.
- **The pin needs a canonical form** (P3). With the bytes as received, every `refresh` would
  report a change, and an operator learns to ignore it.
- **The status cannot be trusted for GraphQL** (P7), which is why it is a kind and not a `POST`
  operation made to look like OpenAPI.
- **Variables should be narrow** (P6). The guide and the token estimate carry this.

### Not verified

- No call with a real Google, GitHub or Linear credential. `flatPath` was read from the documents
  and routing was seen from a 403; no `flatPath` method has returned data.
- Five of the 523 listed documents did not download (two 404, two 502, one timeout).
- The prototype converter gave the last path variable no pattern text and did not drop global
  parameters. It read the documents without the 5 MiB limit.
- The GraphQL executor was not prototyped, nor was introspection of a large schema.
- The GraphQL-over-HTTP specification is a working draft.
- Postman's 3.0.0 format was not studied. OData, Arazzo and gRPC were read about and not tried,
  apart from the two `$metadata` documents and two Northwind reads.

## Design decisions

**Discovery is converted to a whole OpenAPI 3.1 object in memory, before `normalizeOpenApiDocument`.**
Every check the loader has then applies without a second copy: limits, sanitizing, reserved
headers, unique ids. Swagger 2.0 is converted piece by piece inside the normalizer because it is
nearly OpenAPI already; Discovery is not. The file on disk stays Google's document, so a person
can compare it with the published one.

**The converter writes warnings in Discovery's words.** The normalizer names an operation as
`METHOD /path`; the method id is added so that the operator can find it.

**Canonical bytes are made where a document is saved, not where it is loaded.** The loader keeps
its one rule, that the hash is over the bytes it parses.

**The GraphQL executor shares the exchange with `ApiExecutor`.** The credential, the time budget,
redirects and the retry after a 401 are inside `ApiExecutor.run` today. They move to a function
both use, with the redirect rule as a parameter. The `mcp` kind is not moved to it.

**GraphQL documents are parsed once, at startup.** The text sent is fixed before the first call.

## What changes in the code

| Place | Change | Issue |
| --- | --- | --- |
| `src/discovery` (new) | The converter | 1 |
| `src/openapi/parse.ts`, `source.ts`, `swagger2.ts` | Recognize the format; `DescriptionFormat` gains `Google Discovery` | 1 |
| `src/mcp-upstream/snapshot.ts` | Its canonical JSON moves to a shared module | 1 |
| `src/cli/fetch.ts`, `init.ts`, `serve-api.ts` | Save and hash the canonical form of a Discovery document | 1 |
| `src/openapi/types.ts`, `src/catalog`, `src/runtime`, `src/lib`, `src/search`, `src/stats` | A third kind; every test of a kind names what it accepts | 3 |
| `src/graphql` (new) | Snapshot, documents, variables to JSON Schema, source, executor | 3, 4 |
| `src/executor` | The shared exchange | 4 |
| `src/config` | `api.graphql`; `access: write` on a query | 3 |
| `src/cli` | `init --graphql`, `refresh`, `validate`, `operations` | 3 |
| `vitest.config.ts` | The new directories join the safety-critical coverage floors | 1, 3 |

## Constitution Check

Checked against version 1.1.0.

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** Operations are listed by name. A GraphQL tool is one text the operator wrote. No upstream text makes a read. A builder cannot write a GraphQL document. |
| II. Fixed, validated upstream destinations | **Holds.** The address is the configuration's. `flatPath` keeps the rule on path values. Documents are untrusted and bounded. |
| III. Secrets | **Holds.** Credential parameters of a Discovery document are not offered. `init --graphql` and `refresh` send the credential to the configured URL only. Query text and variables are not logged. |
| IV. Small internal interfaces | **Holds.** Existing interfaces, more implementations. No plugin system for sources. |
| V. Portable core on the official SDK | **Holds.** One pure JavaScript dependency, not tied to a platform. |
| VI. Safety boundaries are tested | **Planned** in the specification, "Fixtures and the real runs". |
| Operational constraints | `api.graphql` is additive inside version 1 of the schema. A write is never sent twice. |

No amendment is needed.

## Follow-up issues

To be opened when the decision is recorded in #209. Each is one pull request with its own spec
directory.

1. **Google Discovery documents as an API description.** Detection, the converter with
   `flatPath`, global parameters, canonical form in `init`, `fetch`, `refresh` and `serve --api`,
   fixtures and property tests.
2. **Guide for a Google API**, replacing the hand-written Calendar description, with the methods
   that cannot be used, and the run by hand. Blocked by 1.
3. **GraphQL: the kind, the configuration, the snapshot and the documents.** First the kind tests
   of FR-002. `init --graphql`, `refresh`, `validate`, `operations`. No calls.
4. **GraphQL: calls.** The shared exchange, the executor, the error table, shaping, search, stats.
   Blocked by 3.
5. **GraphQL guide**, and the run by hand with one mutation. Blocked by 4.
6. **`import postman`**, with its own short specification first.

Independent of the order, each on its own decision:

- Recursive request schemas for `http` operations (382 Google methods, Gmail's send among them).
- `access: read` for a `POST`, for OpenAPI and Discovery.
- A Google service account as a credential type.

OData, Arazzo and gRPC get an issue when someone asks, starting from "The other sources".

## Risks

- **`flatPath` is documented as a supplement to `path`.** A method without it is skipped, not
  guessed at, so if Google stops publishing it `refresh` shows the operations as removed and the
  pinned copy goes on working.
- **Ids in place of resource names** may confuse an agent that copies a `name` from a result. The
  guide's run by hand looks for this.
- **Operators must write GraphQL.** That is the price of an allowlist that means something. The
  guide gives worked examples for GitHub and Linear.
- **Large tool lists.** Vertex AI has more than 1100 methods. The allowlist and search mode are
  the answer, as they are for GitHub's REST API.
