# Implementation Plan: Send file uploads (multipart/form-data)

**Spec**: [spec.md](spec.md)

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. More operations can be listed; none is exposed by itself, and an upload needs `allowWrite`. |
| II. Fixed, validated upstream destinations | Compliant. Only the body and its media type change. |
| III. Secrets out of config, logs, output | Compliant. No file is read from the machine. Bodies are not logged; an error names a field, never its content. |
| IV. Small internal interfaces | Compliant. One optional field of a form field, `part`, and one optional setting. |
| V. Portable core on the official SDK | Compliant. No new dependency. |
| VI. Safety boundaries are tested | Compliant. Property tests cover names, types and content; the path, size and write rules have tests of the refusal. |

No deviations.

## Design

- `src/openapi/part.ts` decides when the description is loaded how each field is written, and
  replaces a file's schema. `src/openapi/form-body.ts` reads the body's fields for both kinds of
  form.
- `src/openapi/swagger2.ts` writes `type: file` as `format: binary`, so 2.0 takes the same path.
- `src/executor/multipart.ts` writes the body, and checks every name, type and size again: it does
  not rely on the input schema. `src/executor/form.ts` keeps the rules both kinds share.
- `http.maxUploadBytes` is optional in `HttpSettings`, so a program that builds one still compiles.
  Absent means 1 MiB, never unlimited.
