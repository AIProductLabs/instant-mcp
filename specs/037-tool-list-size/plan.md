# Implementation Plan: `validate` reports the context cost of the tool list

**Branch**: `fv/52-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

`src/transport/tool-list-size.ts` measures each catalog tool as `serve` would send it.
`src/cli/summary.ts` adds the two columns and the total to the text summary and builds the JSON
form. `validate` gets `--json` and `--max-tool-tokens`; `init` prints the same table and a note.
No dependency is added.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Supported. The cost of each allowlisted operation becomes visible; nothing is exposed or removed because of it. |
| II. Fixed, validated upstream destinations | Not affected. Nothing is requested. |
| III. Secrets out of config, logs, output | Compliant. The output adds numbers and tool names that the summary already prints. |
| IV. Small internal interfaces | Compliant. One module with two functions, next to `toMcpTool`. |
| V. Portable core | Not affected. |
| VI. Safety boundaries are tested | Not affected; no boundary changes. |

No deviations.

## Design decisions

- **The measured value is the `tools/list` entry**, `JSON.stringify(toMcpTool(tool))`, in UTF-8
  bytes. That is the function `createMcpServer` builds the list with and the serialization the SDK's
  transports use, so the figure is what a client receives, including the title and the annotations
  (the issue names "name, description and input schema"; the entry has two more fields, and leaving
  them out would make the figure differ from the payload). A test compares the figures with the
  message `serve` sends.
- **The module is in `src/transport/`** because the entry's shape is decided there.
- **4 bytes per token, rounded up per tool.** Bytes, not characters: a non-ASCII character takes
  several bytes and usually more than a quarter of a token, so bytes are the closer of the two. The
  estimate depends on no model.
- **Totals are column sums**, so the table adds up. The `tools` array is the sum plus one byte per
  comma and two brackets; the documentation says so.
- **Default limit 10000 tokens.** About 5% of a 200,000-token context; the GitHub example's four
  tools are about 3500.
- **A warning, not an error.** A large list is valid. Exit status 0 keeps `validate && ...` working;
  a script that wants to fail reads `toolList.overLimit` from `--json`.
- **Text layout**: the columns are right-aligned after the longest row; the left part of each
  existing line is unchanged. With no tools, the heading is printed as before, without columns.

## Not done here

- **`serve --api`.** The issue names it, but no such option exists in this repository.
- **`init` deciding by size.** `init` still decides whether an API is too large for a default
  selection by the number of read operations (`--max-operations`). It now prints the size table and
  a note above the default limit, but does not refuse a selection because of its size. Refusing
  changes which configurations `init` writes and is left for a follow-up.

## Verified

- `validate` on `examples/nws`: 1829, 1835 and 509 bytes, total 4173, about 1045 tokens; the same
  byte counts as the entries in the `tools/list` result sent by `serve` (test
  `test/tool-list-size.test.ts`).
- The outputs in the documentation were produced by this build, including the GitHub example with
  its description downloaded.
