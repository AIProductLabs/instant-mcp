# Implementation Plan: Versioned runtime configuration schema and local loader

**Branch**: `003-config-loader` (work branch `fv/3-work`) | **Date**: 2026-12-06 | **Spec**: [spec.md](./spec.md)

## Summary

Add `src/config`: a Zod schema for configuration version 1, a `ConfigProvider` interface with a `LocalFileConfigProvider` that reads YAML/JSON, applies three documented env overrides, validates, resolves the OpenAPI path, and returns a typed `RuntimeConfig`. Failures raise `ConfigError` with path-qualified issues and no values.

## Technical Context

**Language/Version**: TypeScript 5.9, Node >= 22.12 (ESM)

**Primary Dependencies**: zod 4 (existing), yaml 2 (new, zero dependencies)

**Storage**: local files only

**Testing**: vitest

**Target Platform**: Node CLI / container

**Project Type**: CLI + library

**Constraints**: no secret values in errors; bounded HTTP settings

## Constitution Check

| Principle | How this feature complies |
| --- | --- |
| I. Explicit allowlisted exposure | Operations are an explicit non-empty allowlist; `allowWrite` defaults to false; env vars cannot change the allowlist or writes. |
| II. Fixed upstream destination | One validated http(s) `baseUrl`, no user info/query/fragment; `allowPrivateNetwork` defaults to false (enforcement is in the executor sub-issue). |
| III. Secrets out of config/logs | Credentials are env-var references only; strict objects reject inline secret fields; parser and validation errors never echo values (tested with a sentinel). |
| IV. Small interfaces | `ConfigProvider` with one local implementation. |
| V. Portable core | Pure Node + zod/yaml; same schema for local and container. |
| VI. Safety boundaries tested | Allowed and rejected paths tested for allowlisting, write opt-in, origin validation, and secret redaction in errors. |
| Operational: versioned schema | `version: 1`, documented in `docs/configuration.md`. |

No violations.

## Project Structure

```text
specs/003-config-loader/   spec.md, plan.md, tasks.md
src/config/
├── index.ts     # public exports
├── schema.ts    # zod schema, RuntimeConfig types, defaults
├── loader.ts    # ConfigProvider, LocalFileConfigProvider, parseConfig, env overrides
└── errors.ts    # ConfigError / ConfigIssue
test/config.test.ts
docs/configuration.md
```

**Structure Decision**: single project; follows the existing `src/<boundary>/` layout.

## Complexity Tracking

None.
