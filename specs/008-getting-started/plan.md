# Implementation Plan: Getting-started guide and runnable examples

**Branch**: `fv/8-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

Documentation and examples only. Add `docs/getting-started.md`, `examples/nws/` (configuration plus
the committed NWS OpenAPI document), `examples/petstore/` (configuration, the petstore fixture, and
a dependency-free mock API), and `test/examples.test.ts`. Update the README status.

## Technical Context

**Language/Version**: Markdown, YAML; the mock API is plain ESM JavaScript so it runs with `node`
and no build step.
**Testing**: Vitest. `test/examples.test.ts` calls the CLI's `run()` in process with an in-memory
MCP transport (no second `tsc` build racing the e2e test), against the mock API started as a child
process on port 0. The NWS configuration is validated offline only.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. Both examples allowlist a subset; the petstore example shows a write that stays hidden. |
| II. Fixed, validated upstream destinations | Compliant. `allowPrivateNetwork` is set only in the loopback example, with the reason in a comment and the guide. |
| III. Secrets out of config, logs, output | Compliant. The petstore token comes from `PETSTORE_TOKEN`; the test asserts it is absent from logs. |
| IV-V | Not affected. |
| VI. Safety boundaries are tested | Compliant. The example test checks the hidden write and log redaction. |

No deviations.

## Design decisions

- **Commit the NWS description.** NWS states its web content is public domain
  (<https://www.weather.gov/disclaimer>). The file is committed unaltered (excluded from Prettier),
  with its source, date, and a non-endorsement note in `examples/nws/README.md`. This keeps the
  guide working without a download step, since the loader reads local files only.
- **Live verification.** On 2026-12-06 the walkthrough was run against `https://api.weather.gov`
  with the SDK client: `point`, `gridpoint_forecast`, and `alerts_active_area` returned HTTP 200
  with `Content-Type: application/geo+json`, rendered as text (the executor's `+json` rule), and a
  call to the non-allowlisted `alerts_active` was rejected as an unknown tool.
