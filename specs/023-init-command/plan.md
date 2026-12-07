# Implementation Plan: `init` command

**Branch**: `fv/23-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

`src/init` holds what `init` decides from a document, with no I/O: base URL and security schemes
(`document.ts`), the selection rule (`select.ts`), and the text of the configuration
(`render.ts`). `src/cli/init.ts` does the I/O: finds the description through
`downloadDescription`, writes the two files, and prints the result. The normalizer now keeps each
operation's tags. `validate`'s output moved to `src/cli/summary.ts` so `init` prints the same.

## Technical Context

**Language/Version**: TypeScript 5.9, Node.js ≥ 22.12 (ESM)
**Primary Dependencies**: none new. `yaml` parses the generated text back.
**Testing**: Vitest, in process, against a local HTTP server (`test/init.test.ts`) and the pet
store mock (`test/examples.test.ts`).

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. `init` writes an explicit allowlist of read operations and never `allowWrite`. Above the limit it selects nothing rather than a subset nobody chose. |
| II. Fixed, validated upstream destinations | Compliant. The base URL is written to the file and printed with its origin; a `servers` entry on another origin is called out. Descriptions are downloaded with the `fetch` rules and pinned. |
| III. Secrets out of config, logs, output | Compliant. `init` takes the name of a variable and never reads the environment. A test sets the variable and checks the files, the output, and the requests. |
| IV. Small internal interfaces | Compliant. `src/init` is pure functions over `ApiDescription` and the parsed document. |
| V. Portable core on the official SDK | Compliant. No runtime change; one configuration schema. |
| VI. Safety boundaries are tested | Compliant. Read-only selection, no overwrite, no token, hostile document text, and the private-network refusal each have a test. |

No deviations.

## Design decisions

- **The file is written as text, not serialized.** Each operation needs its own line, selected or
  commented out, so that adding one is removing `# `. Text from the document reaches the file only
  as a key (plain when it is a simple identifier, otherwise a double-quoted ASCII scalar) or after
  `# ` (one line, control characters removed).
- **The text is parsed back before it is written** with the configuration loader. If the allowlist
  differs from the selection, or any entry enables a write, nothing is written. This makes the
  read-only guarantee independent of the escaping being right.
- **`operations:` with only comments is `null` in YAML.** The schema now reads that as an empty
  mapping, and the message for an empty allowlist is "no operations selected; list at least one
  operationId", which is what `validate` says about a file `init` wrote with nothing selected.
- **Nothing selected exits 1.** The files are written, as the maintainer's comment asks, but the
  result is not a configuration that runs, and a script or agent must be able to tell.
  `--operations` or `--tag` with `--force` writes it again.
- **A write named in `--operations` is an error,** not skipped: a file that silently lacks an
  operation the operator asked for is worse than a message.
- **An explicit selection is not limited.** `--max-operations` only governs the default. A note is
  printed when an explicit selection is larger.
- **Base URL fallback.** The issue says "the origin of the URL argument". For a base URL such as
  `http://127.0.0.1:4010/v1` the origin alone would drop `/v1` and every call would miss, so a
  base URL argument is used as given; a document URL lends only its origin.
- **Probing order.** The argument itself, then the common paths under its path, then at the root
  of the origin. Errors that would repeat for every path (plain http, a refused address of the
  origin itself) stop at once. Anything else moves to the next path: a 404, a body that is not
  OpenAPI 3, and also a connection failure or a timeout, since one route can reset or hang while
  another answers. The whole search is bounded by two download time limits.
- **The description never takes the configuration's path.** A download named `instant-mcp.yaml`
  is saved as `openapi.yaml`, and a local document at `<out>/instant-mcp.yaml` is refused.
- **Scalars that must stay strings** (operationIds, the credential variable name, the hash) are
  quoted when YAML would read them as null, a boolean, or a number.
- **Security schemes.** Those named in the top-level `security` come first. A scheme that only
  asks for a `User-Agent` header (NWS) is ignored, since instant-mcp sends its own. Basic, query,
  and cookie schemes get a note, not a guess. `--token-env` with no usable scheme writes a bearer
  section and says so.
- **`--allow-private-network` is written to the file** as `http.allowPrivateNetwork: true`: an API
  whose description is on a private address is called there too.
- **A local file is used in place,** referenced by a relative path, and gets no `api.source`.
- **Tags** are added to `NormalizedOperation` (sanitized, single-line) rather than read from the
  raw document, so path-item `$ref`s and duplicate-id handling stay in one place.
- **The pet store example** gained a bearer security scheme, and its mock serves the description
  without a token at `/v1/openapi.yaml`, so the acceptance command in the issue works offline.

## Project Structure

```text
src/init/
├── document.ts   # normalizeBaseUrl, firstAbsoluteServer, readSecuritySchemes
├── select.ts     # selectOperations, tagCounts
├── render.ts     # renderConfig
└── index.ts
src/cli/init.ts      # initCommand: locate, write, print
src/cli/summary.ts   # summaryLines, shared with validate
src/cli/run.ts       # init options and help
src/openapi/         # tags on NormalizedOperation
src/config/schema.ts # empty-allowlist message; isEnvVarName, isCredentialHeaderName
test/init.test.ts
```
