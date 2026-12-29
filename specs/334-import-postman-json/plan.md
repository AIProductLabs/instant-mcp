# Implementation Plan: `import postman --json`

**Spec**: [spec.md](spec.md)

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. Nothing is exposed. |
| II. Fixed, validated upstream destinations | Compliant. A host is listed, never used. |
| III. Secrets out of config, logs, output | Compliant. The document has the names and reasons of the text output, cleaned by the same code. |
| IV. Small internal interfaces | Compliant. `CommandOutput` as it is. |
| V. Portable core on the official SDK | Compliant. No new dependency. |
| VI. Safety boundaries are tested | Compliant. The fixture with secrets, and errors about files that hold one. |

No deviations.

## Design

- `src/postman/convert.ts` gives each reason a `ReasonCode`, and an error the hosts or the requests
  it is about.
- `src/cli/import.ts` reports through `CommandOutput`, as `fetch` does.
- `schema/cli-output.v1.schema.json` has the command, its fields, and `hosts` of an error.
