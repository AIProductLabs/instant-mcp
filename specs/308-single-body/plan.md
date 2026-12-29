# Implementation Plan: Send a single text or binary body

**Spec**: [spec.md](spec.md)

## Design

- **Which types** (`src/openapi/media-type.ts`): `isSingleBodyType`.
- **Reading** (`src/openapi/raw-body.ts`): the argument's schema, the types and what is left out. The
  schema is made by the function that makes a file's (`contentSchema` in `part.ts`).
- **Swagger 2.0** (`swagger2.ts`): an `in: body` parameter keeps the single types of `consumes`.
- **Sending** (`src/executor/content.ts`): the type, the strict base64 reader and the size check, taken out
  of `multipart.ts`, which now uses them too.
- **Configuration**: `body.raw`. The entry becomes an OpenAPI object with one binary body, which the
  normalizer reads, so there is one set of rules.
- **Library**: `NormalizedRequestBody` has an optional `raw`.

## Constitution check

- **I, II**: unchanged. The body does not decide where a request goes, or whether it is a write.
- **III**: no message repeats the content.
- **VI**: every refusal has a test.

No deviation.
