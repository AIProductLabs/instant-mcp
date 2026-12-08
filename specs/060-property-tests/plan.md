# Implementation Plan: Property and fuzz tests

**Branch**: `fv/60-work` | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

## Summary

One development dependency (`fast-check`), four test files under `test/property/`, an
`npm run test:property` script, a nightly `Property tests` workflow, and a "Property tests"
section in `CONTRIBUTING.md`. Five files under `src/` change: the properties found seven
defects, listed below with their fixes.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Not affected. |
| II. Fixed, validated upstream destinations | Strengthened. Encoded separators in path values are refused; NAT64 addresses are recognized in every spelling; a path template that could only fail the origin check is skipped at load. |
| III. Secrets out of config, logs, output | Compliant. A property checks the credential reaches its header only. The workflow uses no secret. |
| IV-V | Not affected. |
| VI. Safety boundaries are tested | This feature. |

No deviations.

## Design decisions

- **fast-check** (MIT, one dependency, no install script). It generates, shrinks a failure to a
  small input, and is seeded. It runs inside Vitest, so the property tests are ordinary tests:
  no second runner, and they count toward coverage.
- **The property tests run with the other tests**, as `test/property/*.test.ts`. CI already runs
  `npm run test:coverage`; nothing is added to `ci.yml` but a comment. `npm run test:property`
  runs them alone.
- **Fixed seed (60) and 200 cases in CI.** A pull request then fails only for what it changed.
  `PROPERTY_SEED` and `PROPERTY_RUNS` override both. `test/property/support.ts` wraps
  `fc.check`, so every failure ends with the command that repeats it.
- **New cases come from the nightly workflow**: `github.run_id` as the seed, 5,000 cases, about
  five minutes. The seed is in the log and the run summary. Inputs reach the script through the
  environment only.
- **Operations are generated as documents and loaded**, not built by hand, so the request
  properties also cover what the loader lets through. That is how the two path-template
  defects were found.
- **Loader input comes from four generators**: a grammar of hostile documents (wrong types,
  hostile text, references that dangle or loop), real fixtures with a subtree replaced, real
  fixtures with bytes edited, and documents built to be deep or circular. Three in four grammar
  documents get the path parameters their templates name, so operations survive to the later
  checks; the test asserts that enough did.
- **One oracle for every loaded description** (`checkDescription`): text rules, size bounds,
  ordering, uniqueness, prototypes, that the result is a tree, that the executor can answer a
  call, and that the tool catalog built from it has sanitized names and descriptions.
- **Time budget: 5 seconds per load.** Generated documents load in milliseconds; the budget is
  there to fail on a blow-up, not to measure speed.
- **Memory budget: by size.** The emitted schema nodes are counted and compared with the
  limits. Heap measurements vary too much between runs to assert on.
- **YAML depth is checked on the token stream.** The YAML composer recurses once per level. The
  tokenizer does not, so the loader tokenizes, measures the depth with an explicit stack, and
  only then composes. `MAX_YAML_DEPTH` is 256: real descriptions nest a few dozen levels and
  schemas are cut off at 64.

## Defects found and fixed

| # | Found by | Defect | Fix |
| --- | --- | --- | --- |
| 1 | request: path separators | A path value of `%2f`, `%5c` or `%2e%2e` was accepted and sent as `%252f`: an upstream that decodes twice reads a separator. | `checkPathPiece` checks the value as decoded any number of times (`src/executor/request.ts`). |
| 2 | request: origin and segments | A path template with a brace outside `{name}` (`/{`) loaded, and every call failed the origin check: a URL parser encodes the brace. | The normalizer skips the operation (`src/openapi/normalize.ts`). |
| 3 | request: origin and segments | A path template with an encoded dot segment (`/a/%2e%2e/b`) loaded, and every call failed the origin check: a URL parser removes the segment. | The normalizer reads `%2e` as `.` when it looks for dot segments. |
| 4 | address: IPv6 forms | `64:ff9b:0:0:0:0:a9fe:a9fe`, the metadata address through NAT64 written without `::`, was allowed. The prefix was matched as text. | The groups are parsed and compared (`src/executor/address.ts`). The local-use NAT64 prefix `64:ff9b:1::/48` is refused. |
| 5 | loader: arbitrary bytes | The message of a JSON parse error quotes the document, control and bidi characters included, and went to the terminal as it was. | Parser messages are sanitized to one bounded line (`src/openapi/parse.ts`). |
| 6 | loader: text nested to any depth | Deeply nested YAML exhausts the stack in the YAML composer. The library reports that in most runs; in others the process ends with a fatal V8 error. | Depth is checked before composing; over 256 levels is a `parse-error`. |
| 7 | sanitizer | `sanitizeLine` collapsed spaces before removing hidden characters, so one between two spaces left both, and sanitizing twice changed the text. | Hidden characters are removed first (`src/openapi/sanitize.ts`). |

Defects 2, 3, 5 and 7 could not move a request or hide text from an agent: the origin check and
the emitted text were already safe. They are fixed because the loader accepted operations that
could never be called, and because an error message is read by an operator.

## Behavior changes

- A path argument that holds `%2f`, `%5c`, `%2e%2e` or a further-encoded form of them is now an
  `invalid-arguments` error. `test/e2e/serve.test.ts` expected `http:%2F%2Fevil.test` to be
  sent; it now expects the refusal.
- A YAML description nested deeper than 256 levels is refused.
- An operation whose path template has a stray brace or an encoded dot segment is skipped with
  an `invalid-operation` warning.

## Verification

`npm run lint`, `npm run typecheck`, `npm run test:coverage` (1,532 tests; the property tests
take 8 seconds). The properties also passed 1,500 cases on seeds 21, 22 and 23, and the request
and address properties 5,000 cases on seeds 1, 2 and 3.

## Not changed, noted

- Schema annotations that are data (`enum`, `default`, `example`, extension keywords) are
  copied as written, hidden characters included: changing them would change what the schema
  accepts. Names under `patternProperties`, `$defs` and `dependentSchemas` are not checked the
  way names under `properties` are.
- A lone surrogate in a description passes the sanitizer. It is written out escaped.
- The configuration loader parses YAML with the same library and no depth check. The
  configuration is the operator's own file.
