# Implementation Plan: Response shaping

**Branch**: `fv/51-work` | **Date**: 2026-12-07 | **Spec**: [spec.md](spec.md)

## Summary

`src/response/` holds the path parser and `ResponseShaper`, which applies `select`, `omit` and
`maxBytes` to a JSON text. The configuration schema validates the `response` section of an
operation with the same parser. `ApiExecutor` takes the sections by operationId and
`renderResponse` (which replaces `responseResult`) applies the shaper to a successful JSON response and
adds the note; the executor logs `returnedBytes`. `src/openapi/response-schema.ts` collects the
schemas of an operation's 2xx JSON responses and decides whether a path can match them; `validate`
turns a miss into a warning. No dependency is added.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Supported. Shaping is opt-in per allowlisted operation and only removes data from a result. It exposes nothing. |
| II. Fixed, validated upstream destinations | Not affected. The request is unchanged. |
| III. Secrets out of config, logs, output | Compliant. Shaping runs on the redacted body and the result is redacted again, so parsing cannot bring back a credential the upstream wrote with escapes. The malformed-path error gives a position, not the text. The log adds one number. |
| IV. Small internal interfaces | Compliant. One module with a parser and a shaper; the executor takes plain options. |
| V. Portable core | Compliant. No dependency; `JSON.rawJSON` is used when the runtime has it (Node.js 22 does) and skipped otherwise. |
| VI. Safety boundaries are tested | Compliant. Tests cover error responses, non-JSON responses, redaction before and after, and `__proto__` keys. |

No deviations.

## Design decisions

- **Path syntax.** Keys joined by `.`, `[]` for every array element, `\` to escape `.`, `[`, `]`
  and `\`. Real APIs have keys with dots, so the escape is needed; nothing else is. A key applies
  to objects only and `[]` to arrays only, so a path reads the same way as the response.
- **`select` and `omit` together.** `select` first, then `omit`: "keep the periods, without their
  icons" is the natural reading, and the other order would make `omit` pointless.
- **`select` keeps the response's order** and the containers on the way to a field. An array
  element a path cannot apply to is left out; an object with none of the fields stays as `{}`, so
  the number of elements is still visible. When nothing at all matches the result is `{}`.
- **`maxBytes` applies to JSON responses only**, like the rest of the section: the issue says
  non-JSON responses pass through unchanged. `http.maxResponseBytes` already bounds every response.
- **Order: size limit, redaction, shaping, redaction.** The issue asks for shaping after the size
  limit and redaction. Parsing and re-serializing turns `s` back into `s`, so a credential the
  upstream echoed in escaped form would appear in clear text after shaping; the second redaction
  removes it. That second redaction runs inside the shaper, before `maxBytes` is applied and
  before the returned size is measured, so the limit and `returnedBytes` describe the body the
  agent is given.
- **A body that does not parse** (invalid JSON, or cut off by `http.maxResponseBytes`) keeps its
  text, and the note says it was not shaped. Returning nothing would hide data; failing the call
  would turn a successful response into an error.
- **Numbers keep their source text.** `JSON.parse` rounds a 64-bit id and drops the zero of
  `1.10`. With the reviver's source text and `JSON.rawJSON`, a number that does not round-trip is
  written back as the upstream wrote it. Other values are re-serialized without whitespace.
- **The note goes after the body**, where the truncation note already is. `maxBytes` alone adds it
  only when something was cut.
- **`returnedBytes`** is a new log field, present only when the section applied. `responseBytes`
  keeps its meaning, so existing log readers are unaffected.
- **The malformed-path error does not quote the path.** The issue asks for an error that "names
  the operation and the path". The repository's rule is that configuration errors never repeat a
  value (a secret pasted in the wrong place must not reach a log). The error therefore names the
  path by its location, `operations.<id>.response.select[N]`, and gives the rule and the character
  position. The `validate` warning does quote the path: it is a valid path, checked against the
  description.
- **The schema check walks, it does not inline.** Response schemas are often recursive and large;
  inlining them as request schemas are inlined would skip operations and spend the document's
  schema budget. A path is checked one step at a time against the raw document, resolving `$ref`
  as it goes, so recursion is no problem and nothing is charged for operations without a
  `response` section. `allOf` members are put together; a path is accepted if any `anyOf`/`oneOf`
  option, any JSON media type, or any 2xx response has it. A successful response that may carry
  JSON (a JSON type, `*/*` or `application/*`) but has no readable schema counts as an undescribed
  alternative, so it cannot become a miss because another response is described. Anything unclear (no schema, an open
  object, an unresolved reference, too many alternatives) is "unknown" and gives no warning.
- **`documentedResponse` on `NormalizedOperation`** holds the raw schemas and the document they
  resolve against. Collecting it never fails or skips an operation.

## Not done here

- **`init` and presets shipping `select` lists.** The issue says they "can". There are no presets
  in this repository, and `init` has no source of knowledge about which fields of an operation
  matter. `examples/nws` is left as it is because the tutorial's printed output depends on it; the
  new how-to guide shows the forecast `select`.
- **`validate --json`** does not list the path warnings; they go to stderr as the other warnings do.

## Verified

- Against api.weather.gov with this build: the forecast for `TOP/31,80` with the two `select`
  paths returned 1483 of 12891 bytes, and the log line had both sizes. The outputs in
  `docs/how-to/shape-a-response.md` are from that run.
- `validate` on the same configuration with a misspelled path printed the warning in the guide, and
  with a malformed path the error in the guide, exit status 1.
