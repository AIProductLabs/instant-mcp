# Implementation Plan: Send form bodies, and JSON bodies with a +json media type

**Spec**: [spec.md](spec.md)

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. More operations can be listed; none is exposed by itself, and a write needs `allowWrite`. |
| II. Fixed, validated upstream destinations | Compliant. Only the body and its media type change. The media type is checked before it becomes a header. |
| III. Secrets out of config, logs, output | Compliant. Bodies are not logged; an error names a field, never its value. |
| IV. Small internal interfaces | Compliant. One optional field of a request body, `form`. |
| V. Portable core on the official SDK | Compliant. `URLSearchParams` is the serializer. |
| VI. Safety boundaries are tested | Compliant. A property test covers any names and values; the write rule is tested for a form. |

No deviations.

## Design

- `src/openapi/form-body.ts` decides when the description is loaded: which fields can be written,
  and how. It narrows the schema to them and closes it, so the agent is told what will be accepted.
- `src/openapi/swagger2.ts` writes `formData` parameters as an OpenAPI 3 form with an `encoding`, so
  2.0 takes the same path.
- `src/executor/form.ts` writes the body. It does not trust the schema to have caught everything:
  a value without a defined form is refused there too.
- `NormalizedRequestBody.contentType` was the literal `application/json` and is now a `string`. A
  program that compares it still compiles.
