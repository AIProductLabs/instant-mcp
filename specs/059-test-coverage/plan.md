# Implementation Plan: Measure test coverage and hold a floor

**Branch**: `fv/59-work` | **Date**: 2026-12-07 | **Spec**: [spec.md](spec.md)

## Summary

One development dependency (`@vitest/coverage-v8`), a `coverage` block in `vitest.config.ts`, an
`npm run test:coverage` script, two steps in `ci.yml`, tests for the uncovered safety branches,
and a "Coverage" section in `CONTRIBUTING.md`. One file under `src/` changes: a gap in the
address check that the new tests found.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Not affected. `src/policy` was and stays fully covered. |
| II. Fixed, validated upstream destinations | Strengthened. The origin pin in `buildRequest` had no test; the address check let two NAT64 forms through. Both are fixed or tested here. |
| III. Secrets out of config, logs, output | Compliant. Redaction gets direct tests. The workflow uses no secret and uploads only the coverage report. |
| IV-V | Not affected. |
| VI. Safety boundaries are tested | This feature. |

No deviations.

## Design decisions

- **V8 provider**, as the issue asks. It needs no instrumentation step; Vitest maps V8's data
  back to the TypeScript source.
- **`include: ["src/**/*.ts"]`**, so a source file that no test imports counts as uncovered
  instead of being left out.
- **`npm test` stays without coverage; `npm run test:coverage` is the gate.** CI runs the tests
  once, with coverage, in place of `npm test`. The Release workflow keeps `npm test`: a tag is
  cut from a commit that already passed CI.
- **The rule for a floor**: the measured figure, less half a point, rounded down to a whole
  percent. Coverage was identical in three consecutive runs on Node.js 22, but CI runs `lts/*`,
  and V8 can count a branch differently between versions; the margin keeps that from failing a
  build. `src/policy` (15 statements, all covered) is held at 100 with no margin.
- **Directory floors use Vitest's glob thresholds** (`"src/executor/**"`). Vitest merges the files
  a pattern matches and checks the merged figure, and still counts them in the total.
- **The HTML report is uploaded with `actions/upload-artifact`**, pinned to a commit SHA like the
  other actions, with `if: ${{ !cancelled() }}` so it is there when the floors fail. It is the
  only third-party code added to the workflow and is GitHub's own action.
- **Child processes are not measured.** `src/cli/main.ts` and `src/transport/stdio.ts` are only
  run by tests that start the built CLI, so they show 0%. Measuring them would need
  `NODE_V8_COVERAGE` and a merge step; left out.

## Baseline and floors

Measured on Node.js 22.23.5, `npx vitest run --coverage`. "Before" is `main` at 84da13e, 1163
tests. "After" is this branch, 1211 tests.

| Files | | Statements | Branches | Functions | Lines |
| --- | --- | --- | --- | --- | --- |
| All of `src/` | before | 92.75 | 87.24 | 95.32 | 94.41 |
| | after | 93.69 | 88.36 | 96.22 | 95.36 |
| | **floor** | **93** | **87** | **95** | **94** |
| `src/policy` | before, after | 100 | 100 | 100 | 100 |
| | **floor** | **100** | **100** | **100** | **100** |
| `src/executor` | before | 92.90 | 87.77 | 93.75 | 93.89 |
| | after | 96.69 | 92.47 | 100 | 97.61 |
| | **floor** | **96** | **91** | **99** | **97** |
| `src/openapi` | before | 94.87 | 91.79 | 98.61 | 95.44 |
| | after | 97.82 | 95.41 | 98.61 | 98.48 |
| | **floor** | **97** | **94** | **98** | **97** |

## Safety branches that had no test

| Branch | Rule it guards | Test added |
| --- | --- | --- |
| `request.ts`: the built URL differs from origin + base path + template | Origin pin (II) | `request.test.ts`, "origin and base path pin": dot segments, query, fragment, backslash, characters the parser encodes |
| `request.ts`: template variable with no parameter | Origin pin (II) | same |
| `request.ts`: missing or null path argument | Request building | same |
| `executor.ts`: `OriginPinError` becomes `request-rejected` | Origin pin (II) | `executor.test.ts`, "sends nothing for a request URL ..." |
| `executor.ts`: no time left before the next redirect hop | Bounded timeout | `executor.test.ts`, "does not follow a redirect once the timeout budget is spent" |
| `address.ts`: NAT64 or mapped address whose tail is not two hex groups | Private address rejection (II) | `address.test.ts`; see below |
| `result.ts`: empty secret | Redaction (III) | `result.test.ts` (new) |
| `arguments.ts`: more than five validation errors | Bounded error text | `arguments.test.ts` |
| `arguments.ts`: parameters next to one named `__proto__` | Argument validation | `arguments.test.ts` |
| `refs.ts`: `$ref` into an array, index checks | Reference resolution | `normalize.test.ts`, "resolves a $ref into an array" |
| `refs.ts`: path item not an object, `$ref` not a string | Untrusted description | `normalize.test.ts` |
| `refs.ts`: schema not an object; `nullable` with a type list | Untrusted description | `normalize.test.ts` |
| `parse.ts`: file holds more bytes than its reported size | Document size limit | `source.test.ts`, with `/proc/self/status` (Linux only) |
| `normalize.ts`: malformed operation, parameters, request body | Untrusted description | `normalize.test.ts`, "malformed operations" |
| `normalize.ts`: more than 32 tags | Bounded metadata | `normalize.test.ts` |

**The gap the tests found.** `isBlockedAddress("64:ff9b::1")` returned `false`. A NAT64 address
with one trailing group embeds `0.0.x.y`, which is inside the blocked `0.0.0.0/8`, but
`embeddedV4` only read tails of two groups. It now reads one group as well.

## Branches still uncovered in the three modules

None of these refuses something a safety rule forbids; each is a fallback for a value the
platform always supplies, a pass-through, or an error path that already fails closed.

- `executor/node-http-client.ts`: 31, 37, 135, 136, 191, 200, 201 (`??` fallbacks and header
  joining); 44, 46 (DNS error and empty answer, which fail the request); 52, 58 (a host name that
  resolves to a public address, or to a private one with `allowPrivateNetwork`: tests reach
  loopback by IP literal, so the lookup's allowed path never runs); 75 (signal already aborted;
  the executor checks first).
- `executor/arguments.ts`: 122, 135, 172, 207, 211, 213 (`??` and type-narrowing fallbacks).
- `executor/executor.ts`: 121, 182 (rethrow of an error that is neither kind).
- `executor/result.ts`: 100, 101 (status text that sanitizes to nothing).
- `openapi/normalize.ts`: 166 (`info.version` missing), 204 (rethrow), 228, 271, 378 (`??`
  fallbacks), 260 (rethrow), 456 (document root not an object, refused before this point), 677
  (JSON request body with no schema).
- `openapi/parse.ts`: 14 (no `O_NONBLOCK`, Windows), 20 (`readBoundedFile`, not called by
  tests), 50 (`EISDIR`, Windows), 55, 62 (open fails with another code, such as `EACCES`).
- `openapi/refs.ts`: 74 (`$ref: "#"`). `openapi/request-schema.ts`: 42 (boolean schema).
- `openapi/swagger2.ts`: 25, 106, 119, 222, 301, 303, 308, 311, 316 (Swagger 2.0 conversion of
  malformed or partial input; the converted document is validated again by the normalizer).

## Not verified here

- **The CI steps on GitHub.** The commands were run locally; the upload step and the artifact are
  seen only in the pull request's own CI run.
- **Figures on the Node.js version CI uses** (`lts/*`). The half-point margin is the allowance.
- **Non-canonical spellings of a NAT64 address** (`64:ff9b:0:0:0:0:7f00:1`) are not recognized by
  `isBlockedAddress`. Both callers pass a canonical form (the URL parser's host, the resolver's
  answer), so it is not reachable today; hardening it is a separate change.
