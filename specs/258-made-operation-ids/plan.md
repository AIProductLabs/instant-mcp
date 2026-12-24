# Implementation Plan: Use operations that have no operationId

**Spec**: [spec.md](spec.md)

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. A made id has to be listed like any other, and a write needs `allowWrite`. |
| II. Fixed, validated upstream destinations | Compliant. Unchanged. |
| III. Secrets out of config, logs, output | Compliant. The id is made from the description only. |
| IV. Small internal interfaces | Compliant. One function, and one optional field of an operation. |
| V. Portable core on the official SDK | Compliant. |
| VI. Safety boundaries are tested | Compliant. The id is tested for any two paths; the write rule through `serve`. |

No deviations.

## Design

- `src/openapi/made-id.ts` holds the rule. A path of lower-case letters, digits, hyphens and whole
  `{variable}` segments is written out: no segment has a `_`, so `_` and `__` can be read back in
  one way only. Every other path, and a long one, ends in `___` and 40 bits of a SHA-256. The plain
  form never has `___`, so the two forms cannot meet.
- Two paths with the same 40 bits are improbable by accident but can be made on purpose. The
  loader then drops both, as it does for a repeated `operationId`.
- The loader makes the id where it read `operationId`, and sets `madeId`. All other checks run as
  before.
- `diffDescriptions` finds the operation at the same method and path in the new document.
- The warning code `missing-operation-id` is no longer given. It stays in the exported type
  `LoadWarningCode`, so that programs that name it still compile.
