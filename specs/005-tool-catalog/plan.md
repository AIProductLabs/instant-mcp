# Implementation Plan: Tool catalog generation with allowlist and write policy

**Branch**: `fv/5-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

Add `src/policy` (`PolicyProvider`, `AllowlistPolicyProvider`, `authorizeInvocation`,
`PolicyDeniedError`) and `src/catalog` (`buildToolCatalog`), turning `ApiDescription` plus
`RuntimeConfig.operations` into frozen MCP tool definitions with argument bindings.

## Technical Context

**Language/Version**: TypeScript 5.9, Node.js ≥ 22.12 (ESM)
**Primary Dependencies**: none new. Tool types are local and match the MCP `Tool` shape, so the
transport sub-issue can pass them to the SDK without the catalog depending on it.
**Testing**: Vitest (`test/catalog.test.ts`, `test/policy.test.ts`) using the petstore fixture and
inline documents.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. Tools require allowlist membership and a policy allow; writes need `allowWrite`; runtime policy is re-checked by `authorizeInvocation`; annotations are hints only. |
| II. Fixed, validated upstream destinations | Compliant. Arguments come only from described path/query/header parameters and the body; no URL/host/origin argument. Metadata is re-sanitized and bounded before entering the catalog. |
| III. Secrets out of config, logs, output | Not affected. Errors quote sanitized operationIds only. |
| IV. Small internal interfaces | Compliant. `PolicyProvider` with one implementation; no public extension point. |
| V. Portable core | Compliant. Pure TypeScript. |
| VI. Safety boundaries are tested | Compliant. Allowed and rejected paths for allowlisting and write opt-in have tests, at catalog and invocation level. |

No deviations.

## Design notes

- Argument names default to the parameter name; clashes across locations become `<in>.<name>`, and a
  residual clash fails the build rather than silently dropping a parameter.
- `CatalogTool.bindings` lets the executor map arguments back to request locations without
  re-deriving names.
- A custom `PolicyProvider` can only narrow the allowlist: the catalog checks allowlist membership
  itself before asking policy.
