# Implementation Plan: `serve` from the environment

**Branch**: `fv/35-work` | **Date**: 2026-12-07 | **Spec**: [spec.md](spec.md)

## Summary

`serve --api` already builds a read-only configuration from a description and a handful of
arguments (`prepareApi` in `src/cli/serve-api.ts`). This feature reads those arguments from the
environment instead. `src/cli/serve-env.ts` reads and checks the variables (`readServeEnv`) and
returns the arguments for `prepareApi` plus a `server` section, which it validates with the
schema a file's `server` section goes through. `run.ts` chooses the mode: `--config`, `--api`, or,
with neither and `INSTANT_MCP_API` set, the environment. From there the code path is the one a
file uses: `load`, `createRuntime`, the stdio or HTTP transport, the inbound-authentication
checks.

`prepareApi` gets two arguments. `expectedSha256` is checked against the description before a
download is saved. `fromEnv` makes the messages name variables instead of options. The mode
passes `refresh: true` for a URL, so nothing is read from an earlier start.

`envCommand` loads a configuration, lists what no variable can say, and runs
`buildConfiguration` with the file's operations to learn how the environment mode would send the
credential; if that differs from the file's `credentials`, the file is refused.

## Technical Context

**Language/Version**: TypeScript, Node.js ≥ 22.12 (ESM)
**Primary Dependencies**: none new.
**Storage**: the description is saved in the `serve --api` cache directory before it is loaded,
because the runtime reads `api.openapi` from a file. Nothing is read back from it on a later
start.
**Testing**: Vitest, in process, against a local HTTP server (`test/serve-env.test.ts`).

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. The allowlist is every read operation of a small API or exactly what the two variables name. Above the limit nothing starts. No variable enables a write. |
| II. Fixed, validated upstream destinations | Compliant. The base URL is fixed at startup. The credential-origin rule of `serve --api` holds. The description is pinned by `INSTANT_MCP_API_SHA256`. |
| III. Secrets out of config, logs, output | Compliant. Tokens are read by name. Messages name a variable and never its value. `env` prints no secret. Tests check the log for both tokens. |
| IV. Small internal interfaces | Compliant. `readServeEnv` returns plain settings; `prepareApi` stays the one place the mode's configuration is built. |
| V. Portable core on the official SDK | Compliant. No runtime, executor, or transport change. |
| VI. Safety boundaries are tested | Compliant. The conflict, the ignored variables, the write refusal, the pin, the loopback rule, and each `env` refusal have a test. |

**Deviation, recorded:** the rule that exposure comes only from a reviewed file gets a second
exception beside `serve --api`: with no file, it comes from the service's environment.
`docs/getting-started.md`, `docs/configuration.md` and the how-to guide state it. The variables
are not read when `--config` is given, so a file cannot be widened from the environment.

## Decisions

- **The conflict is an error for `--api` too.** One place decides what is exposed.
- **A warning, not silence, for the other variables with `--config` or `--api`.** An operator who
  set `INSTANT_MCP_OPERATIONS` beside a file should learn that it narrowed nothing.
- **Download at every start, not "when the cache is empty".** A cache that happens to persist
  would pin silently, and differently from one host to the next. The variable is the pin.
- **`env` refuses instead of approximating.** Dropping `requiredScopes` would let in callers the
  file refuses; dropping `allowWrite` would change what the server does. A refusal lists every
  such setting.
- **`env` prints `INSTANT_MCP_BASE_URL` always.** The base URL is then the operator's own
  statement, as `--base-url` is, and does not depend on the description's `servers`.
- **The connect hint** names `--url` and `--auth`, because the generated configuration in the
  cache has no `server.auth` for `connect --config` to read.
