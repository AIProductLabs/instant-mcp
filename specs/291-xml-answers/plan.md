# Implementation Plan: Return an XML answer as JSON, when asked

**Spec**: [spec.md](spec.md)

## Design

- **`src/xml/read.ts`**: text and a rule for lists in, a value or a reason out. The only module that
  imports the parser.
- **`src/xml/decode.ts`**: bytes to text. Loads no parser.
- **`src/response/shape.ts`**: `isList` answers from the `[]` in `select` and `omit`.
- **`src/executor/result.ts`**: decode, redact, convert, redact, shape. `executor.ts` imports the
  reader when an answer needs it, and passes it in.
- **`src/config`**: the key, and its refusal with `api.mcp` and `api.graphql`.

## The parser: `saxes`

| | `saxes` 6.0.0 | `fast-xml-parser` 5.12.2 |
| --- | --- | --- |
| License | ISC | MIT |
| Dependencies | 1 (`xmlchars`, MIT) | 6 |
| What it gives | Events, so depth is checked while reading | A tree, by its own rules |
| `DOCTYPE` | Reported, nothing expanded | Processed, with options that limit it |
| Last release | November 2021 | Active |

`saxes` is small, checks that a text is well-formed, and has no entity expansion to turn off. The
cost is that it is not actively released. It is used in one module, so it can be replaced there.
Node.js has no XML parser.

## Constitution check

- **II**: nothing in an answer causes a request: no entity or schema is loaded.
- **III**: redaction before and after the conversion; the log has sizes only.
- **IV, V**: one pure JavaScript dependency, loaded when used.
- **VI**: each refusal and both redactions have a test; two property tests cover the reader.

No deviation.

## Limits

The conversion is synchronous, so other calls wait for it. The prototype of #269 measured 0.2 to 0.6
seconds for 5 MiB.
