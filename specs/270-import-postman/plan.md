# Implementation Plan: Import a Postman collection as an OpenAPI file

**Spec**: [spec.md](spec.md)

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. The command writes a description; it exposes nothing. |
| II. Fixed, validated upstream destinations | Compliant. No address is taken from the collection, and requests to two hosts are not mixed. |
| III. Secrets out of config, logs, output | Compliant. Values are not copied, and are looked for in the text that is. |
| IV. Small internal interfaces | Compliant. No new source: the loader reads the file that was written. |
| V. Portable core on the official SDK | Compliant. No new dependency; the runtime never reads a collection. |
| VI. Safety boundaries are tested | Compliant. A property test plants secrets everywhere and looks for them in the result. |

No deviations.

## Design

- `src/postman/secrets.ts` collects every value first, then removes them from prose and tests names
  and path segments for them.
- `src/postman/value-set.ts` finds the values in a text, in time that does not grow with how many
  there are.
- `src/postman/infer.ts` guesses a schema from an example and keeps no value.
- `src/postman/convert.ts` builds the document and the lists for the summary.
- `src/cli/import.ts` reads, converts, loads the result with the loader of `validate`, and writes.
