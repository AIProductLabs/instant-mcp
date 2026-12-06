# Implementation Plan: Load a local OpenAPI document and normalize operations

**Branch**: `fv/4-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

Add `src/openapi`: read a bounded local file, parse JSON or YAML safely, validate the OpenAPI root,
resolve local references, inline schemas with size and depth bounds, and emit sorted
`NormalizedOperation`s plus warnings, behind `ApiDescriptionSource`.

## Technical Context

**Language/Version**: TypeScript 5.9, Node.js ≥ 22.12 (ESM)
**Primary Dependencies**: `yaml` 2.x (new; zero dependencies) for YAML 1.2 parsing. No OpenAPI
validator library: the loader checks only the structure it uses, which keeps the error messages
specific and avoids pulling in remote-ref resolvers.
**Testing**: Vitest unit tests with fixture documents in `test/openapi/fixtures/`.
**Constraints**: no network or extra file access while loading; bounded input size, operation count,
schema size, and depth.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. The loader exposes nothing; it reports `isWrite` so later policy can keep writes off by default. |
| II. Fixed, validated upstream destinations | Compliant. `servers` is ignored; non-local `$ref`s are never fetched; reserved headers (Host, Forwarded, `X-Forwarded-*`, ...) are dropped so tool arguments cannot steer requests; path templates are restricted to path characters with no dot segments. The description is treated as untrusted (Principle II, last bullet). |
| III. Secrets out of config, logs, output | Not affected. Authorization and Cookie headers are dropped as parameters. |
| IV. Small internal interfaces | Compliant. `ApiDescriptionSource` with a single file implementation; no public extension point. |
| V. Portable core | Compliant. Pure TypeScript, no provider dependencies. |
| VI. Safety boundaries are tested | Compliant. Each rejection path has a unit test. |

No deviations.

## Project Structure

```text
src/openapi/
├── index.ts       # public exports for the boundary
├── types.ts       # NormalizedOperation, ApiDescription, ApiDescriptionSource, OpenApiLoadError
├── source.ts      # OpenApiFileSource
├── parse.ts       # bounded file read, JSON/YAML parsing
├── refs.ts        # JSON Pointer resolution, Reference Object deref, schema inlining
├── normalize.ts   # document validation and operation normalization
└── sanitize.ts    # text sanitization for tool metadata and messages
test/openapi/
├── fixtures/petstore.yaml, petstore.json
├── source.test.ts
└── normalize.test.ts
```

## Design decisions

- **Missing operationId**: skip with a warning rather than derive one. A derived name would change
  if the path changes, silently renaming tools that the operator allowlisted by id.
- **Errors vs warnings**: a broken document throws; a broken operation is skipped and reported, so
  one bad endpoint in a third-party description does not block the rest.
- **Duplicate operationIds**: all copies are skipped so results do not depend on key order.
- **Schemas are fully inlined** so each tool input schema stands alone; recursion is rejected for
  the MVP rather than emitting `$defs`.

## Complexity Tracking

None.
