# Implementation Plan: Describe an HTTP call by hand

**Branch**: `fv/269-work` | **Date**: 2026-12-28 | **Spec**: [spec.md](spec.md)

## Summary

Issue #269 asks for a specification and a decision, and no runtime code. Nothing in `src/` changes
with it.

**Recommendation: build a `request` section in `operations`, converted in memory to OpenAPI.** Then
XML bodies, then XML answers. The first part is useful alone.

## What was tried

A throwaway prototype, run on 2026-12-28 against this repository's normalizer, argument schema and
`ApiExecutor`. The pull request's first commit adds it under `specs/269-describe-by-hand/prototype/`
and the next removes it, so it can be read there and is not merged.

| # | Question | What happened |
| --- | --- | --- |
| P1 | Is the tool the same as from an OpenAPI file? | Yes. The input schemas of two reads were equal to those of the same calls written in OpenAPI. |
| P2 | Does a described `GET` run through `ApiExecutor`? | Yes, against a local server. `../x`, `a/b` and `%2e%2e%2fx` were refused and not sent. |
| P3 | Can a value change a JSON body? | Not in 5,000 random cases, with any JSON value. |
| P4 | Can a value change an XML body? | Not in 5,000 random cases. Every accepted value was read back exactly. 1,629 cases held a character XML cannot carry and were refused. |
| P5 | Can XML answers be converted within limits? | 5 MiB took 0.2 to 0.6 seconds on a developer machine. A `DOCTYPE`, an unknown entity and deep nesting were refused. The largest growth seen was from 4.7 to 6.1 MiB. |
| P6 | What does a missing quote do? | `text: {text}` is valid YAML and means `{"text": null}`. |
| P7 | Does it reach SOAP? | A public calculator service answered an envelope from the XML writer with 200 and 42. |
| P8 | Can two calls share `POST /rpc`? | Yes, when each entry is converted on its own. In one OpenAPI document they cannot. |

For size: three calls took 32 lines in this format and 48 lines in OpenAPI. The saving is mostly
in what has to be known, not in length.

### Findings that changed the design

- **One OpenAPI object for each entry** (P8), not one for the configuration. This is also why a
  command that writes one file does not fit.
- **The quoting mistake is silent** (P6), so the loader must look for it.
- **A body with only fixed values** would not be sent today: `buildRequest` sends a body when there
  is a `body` argument. A template is always sent.

### Not verified

- `ApiExecutor` ran a `GET` only. Templates were filled and serialized next to it, not inside it.
- The form body, the content types, the character sets and the configuration schema were not
  prototyped.
- Speed was measured once on one machine, and memory was not measured. The conversion is
  synchronous, so other calls wait for it.
- The SOAP service is a public demonstration. No real internal service was tried.
- Whether people find this format easier than OpenAPI was not tested with anyone.

## Design decisions

**The existing normalizer is the only reader.** The converter makes an OpenAPI 3.1 object with one
path and one method, and gives it to `normalizeOpenApiDocument`. Path rules, reserved headers,
schema limits and text cleaning then apply without a second copy. Any warning it returns becomes
an error, because the text is the operator's.

**Templates and fixed values are fields of `NormalizedOperation`, set after normalizing.** The
normalizer never writes them, so an API description cannot (FR-007).

**The body schema is flat and the template gives it structure.** The agent fills named inputs. The
executor validates them as today, puts them in the template, and hands the value to the serializer.

**XML is written from the template and the arguments together.** Filling first and writing after
would lose which names came from an argument.

**The XML reader is a function of text and a rule for lists.** #271 can pass a rule made from an
XSD.

## What changes in the code

| Place | Change | Issue |
| --- | --- | --- |
| `src/config/schema.ts`, `loader.ts`, `schema/` | `request`, its rules, `access: write` on a `GET`; the JSON schema is regenerated | 1 |
| `src/described` (new) | The converter and an `ApiDescriptionSource` over the configuration | 1 |
| `src/openapi/types.ts` | Optional template, fixed query and fixed headers; `DescriptionFormat` gains a name | 1 |
| `src/executor/request.ts`, `form.ts` | Fill the template; add fixed values; send a body with no arguments | 1 |
| `src/runtime/runtime.ts`, `src/lib` | Choose the source | 1 |
| `src/cli` | `validate` output; clear refusals in `fetch`, `refresh`, `env` and `serve --manage` | 1 |
| `src/xml` (new) | The writer, then the reader | 2, 3 |
| `src/executor/result.ts`, `src/response` | `xmlToJson`, character sets | 3 |
| `vitest.config.ts` | The new directories join the safety-critical coverage floors | 1, 2 |

## Constitution Check

Checked against version 1.1.0.

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | **Holds.** The operator writes each call. Writes need `allowWrite`. A builder cannot write one. |
| II. Fixed, validated upstream destinations | **Holds.** `api.baseUrl` and the existing path rules. |
| III. Secrets | **Holds.** Fixed values follow the rules of `api.headers`; credentials stay in `credentials`. Converted answers are redacted before and after. |
| IV. Small internal interfaces | **Holds.** One more `ApiDescriptionSource`. A template has no expressions, conditions or functions. |
| V. Portable core on the official SDK | **Holds.** One pure JavaScript dependency for reading XML, loaded only when used. |
| VI. Safety boundaries are tested | **Planned** in the specification, "Fixtures and the real runs". |
| Operational constraints | The new keys are additive inside version 1 of the schema. |

No amendment is needed.

## Follow-up issues

To be opened when the decision is recorded in #269. Each is one pull request with its own spec
directory.

1. **Describe an HTTP call in the configuration.** `request`, inputs, fixed values, JSON and form
   bodies, `validate`, the guide, and a public JSON API run by hand.
2. **XML request bodies.** The writer, `body.xml` and `body.contentType` for XML. Blocked by 1.
3. **XML answers as JSON.** `response.xmlToJson`, the parser, character sets. Independent of 1 and
   2, since it also serves OpenAPI files.

#271 (SOAP) would be blocked by 2 and 3. #274 (JSON-RPC) by 1.

On its own decision, as #209 also lists: `access: read` for a `POST`.

## Risks

- **The format may grow into a second OpenAPI.** The answer to a larger need is an OpenAPI file.
  Conditions, expressions and text joining stay out.
- **A wrong description is found at the first call**, not at load: there is nothing to compare it
  with. The guide has the operator try each call once.
- **An operator may put a secret in a fixed value.** The rules catch the known headers and the
  credential's own name, not a key under another name. The guide says so.
