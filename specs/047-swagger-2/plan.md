# Implementation Plan: Load Swagger 2.0 (OpenAPI 2.0) descriptions

**Branch**: `fv/47-work` | **Date**: 2026-12-07 | **Spec**: [spec.md](spec.md)

## Summary

`src/openapi/swagger2.ts` rewrites the parts of a 2.0 document that differ from OpenAPI 3.0 into
their 3.0 form: a non-body parameter, the body, the server URL, the security schemes. The
normalizer calls it at two points and otherwise runs the code path of a 3.0 document, so
validation, reference resolution, limits and sanitizing are one implementation. No dependency is
added.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Not affected. The allowlist decides exposure as before. |
| II. Fixed, validated upstream destinations | Compliant. `host` and `basePath` only feed the base URL `init` proposes, through the same validation as a 3.x `servers` entry. Requests go to `api.baseUrl`. |
| III. Secrets out of config, logs, output | Not affected. |
| IV. Small internal interfaces | Compliant. The change is behind `ApiDescriptionSource`; `ApiDescription` gains one field, `format`. |
| V. Portable core | Not affected. |
| VI. Safety boundaries are tested | Compliant. The limits, reference rules and sanitizing are tested for 2.0 documents too. |

No deviations.

## Design decisions

- **Convert the differing parts, then share the normalizer.** A separate 2.0 normalizer would
  repeat the parameter merging, path-template checks, operationId rules and duplicate handling,
  and the two would drift. A 2.0 parameter is turned into a 3.0 Parameter Object and handed to the
  existing `normalizeParameter`; a 2.0 body is turned into a 3.0 Request Body Object and handed to
  `normalizeRequestBody`.
- **Schemas follow the OpenAPI 3.0 rules.** Both are JSON Schema draft 4 subsets: boolean
  `exclusiveMinimum`/`exclusiveMaximum`, siblings of `$ref` ignored, no boolean schemas. References
  stay as written (`#/definitions/...`); they resolve against the document, so nothing is renamed.
- **Unsupported constructs are named in 2.0 terms.** The warning for `collectionFormat: pipes` says
  `collectionFormat "pipes"`, not the 3.x style name, and a form body is called a form body. The
  codes are the existing ones (`unsupported-parameter-style`, `ignored-request-body`,
  `unsupported-construct`), with the same rule as 3.x: optional is ignored, required skips the
  operation.
- **A body with no `consumes` is JSON.** 2.0 names no default. JSON is what 2.0 tooling sends for a
  body with a schema and what converters to 3.x write. A `consumes` list without
  `application/json` is never overridden.
- **Form bodies are not sent.** `NormalizedRequestBody` is JSON only, and adding URL-encoded or
  multipart bodies would change the executor, which the issue excludes.
- **`produces` has no counterpart.** The runtime owns `Accept`, as for 3.x.
- **`init` reads a 3.x view.** `openApi3View` adds `servers` and `components.securitySchemes` to a
  shallow copy of a 2.0 document. Paths and `security` requirements have the same shape in both, so
  the code in `src/init/document.ts` is unchanged.
- **`format` is the printed label** (`"Swagger 2.0"`, `"OpenAPI 3.0"`, `"OpenAPI 3.1"`), so the
  summary and the JSON output need no mapping.
- **`swagger: 2.0` unquoted** parses as the number 2 in YAML and is accepted; it cannot mean
  another version.

## Not done here

- **Deriving an id for operations without an operationId** (the issue's open question for the
  maintainer). They stay skipped, as the issue specifies. A 2.0 document with no operationIds, such
  as OpenFEC's, loads with zero usable operations and one `missing-operation-id` warning per
  operation. Deriving ids affects 3.x documents and the stability of tool names, and needs the
  maintainer's decision.
- **`fetch` and `refresh` do not print the format.** They load 2.0 documents; only `validate` and
  the `init` summary print the line.

## Verified

- `test/openapi/swagger2.test.ts` (42 tests) and the `init` test "starts from a Swagger 2.0
  description".
- The published document is `https://petstore.swagger.io/v2/swagger.json` as downloaded on
  2026-12-07 (`test/openapi/fixtures/swagger2-petstore-published.json`): 20 operations and two
  `ignored-request-body` warnings, for its two optional form bodies.
