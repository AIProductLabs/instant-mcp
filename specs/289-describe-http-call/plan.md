# Implementation Plan: Describe an HTTP call in the configuration

**Spec**: [spec.md](spec.md)

## Design

- **Configuration** (`src/config/schema.ts`): the shape of `request`. The loader decides which source a
  configuration has, then asks `src/described` for what is wrong with each entry.
- **Description** (`src/described`): `describe.ts` checks one entry and makes it an OpenAPI object with
  one path and one method, which `normalizeOpenApiDocument` reads. A warning of the normalizer is an
  error here. `source.ts` does this for the whole configuration.
- **What only the configuration can say** (`NormalizedOperation.described`): fixed query parameters and
  headers, and the body template. It is attached after the normalizer has run.
- **Sending** (`src/executor/request.ts`, `src/executor/template.ts`): arguments replace their places in
  the template as values; `JSON.stringify` or the form encoder writes the result.
- **Library**: `loadDescribedOperations`. The type of `RuntimeConfig.api` has one more member, so this
  is a breaking change for a program that reads `api.openapi` without a check.

## Constitution check

- **I**: an entry is the allowlist. `serve --manage` cannot write one.
- **II**: the destination is `api.baseUrl`; the path rules are the normalizer's and the executor's.
- **III**: fixed values follow `api.headers`: `Authorization` and the credential's own name are refused.
- **VI**: every refusal has a test, and three property tests cover JSON, form, and query, headers and
  path.

No deviation.
