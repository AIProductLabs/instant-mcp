# Implementation Plan: Resolve the upstream credential per call, behind one interface

**Branch**: `fv/134-work` | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

## Summary

`CredentialProvider` in `src/executor/types.ts` gets the shape the issue proposes. The executor
asks it before each upstream request, takes the secrets to redact from it, and holds the one
retry rule. `EnvCredentialProvider` implements it for `bearer` and `header`. The transport passes
the caller's subject down with the call. No configuration, schema, command or message changes.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Not affected. |
| II. Fixed, validated upstream destinations | Not affected. A retry is built from the same prepared request and follows the same redirect rules. |
| III. Secrets out of config, logs, output | Strengthened. Secrets are collected per request, so a token obtained after startup is redacted like a configured one. A provider's error text is never shown. The inbound token is still never forwarded: only its subject is passed. |
| IV. Provider boundaries | This feature: the credential boundary becomes a real contract with one caller. |
| V | Not affected. |
| VI. Safety boundaries are tested | Per-caller redaction, the no-retry-for-writes rule and the fixed error each have a test that asserts the refusal. |

No deviations.

## Design decisions

- **The provider is bound to its `credentials` section when it is built**, not handed it on each
  call. `resolve` then takes only what varies per request: the subject and a signal.
  `credentialProviderFor(ref, env)` is the one place that maps a credential type to its
  implementation; #41 adds a case there.
- **The executor has no credential of its own.** `ApiExecutorOptions.credentials` is gone, and
  with no `credentialProvider` a request carries none. The runtime builds the provider from
  `config.credentials`; the CLI gives it the environment the configuration was checked against.
- **`AppliedCredential` is `{ headers }`**, so a credential can set more than one header and the
  type can grow without touching the providers there are. Header names are lower-cased by the
  executor, and a credential header still wins over a header parameter of the same name.
- **`CredentialUnavailable` is a closed set of reasons, not text**: `env-unset` (with the
  variable's name, which comes from the configuration) and `not-obtained`. The executor owns the
  messages. A provider that throws is reported as `not-obtained`.
- **Redaction is the union** of the header values that were sent (and a bearer value without its
  scheme, as before) and `provider.secrets(context)`. A provider that forgets to list its token
  still has it redacted.
- **`invalidate` is called after every `401`, also for a write**, so that a refused token is not
  handed out again. Only the repeat of the request is limited to reads (`isWrite` false).
- **One time budget.** `http.timeoutMs` now starts before the credential is obtained and covers
  the retry. Every wait for the provider goes through one helper in the executor (`bounded`):
  it gives the provider a signal that aborts on cancellation or when the budget is spent, and
  stops waiting when that signal aborts even if the provider does not. `resolve` and
  `invalidate` are both called through it. When `invalidate` does not answer in time, the agent
  is given the `401` the upstream sent.
- **The subject travels in `ExecuteOptions`**, set by the MCP request handler from the request
  context. The executor does not import the transport.
- **One log line per call**, describing the answer the agent was given.

## Files

- `src/executor/types.ts`, `defaults.ts`, `executor.ts`, `index.ts`
- `src/runtime/runtime.ts`, `src/cli/run.ts`, `src/transport/server.ts`
- `test/executor/credential-provider.test.ts`, `test/transport/credential-subject.test.ts`
- `docs/architecture.md`
