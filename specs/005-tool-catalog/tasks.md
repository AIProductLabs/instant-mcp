# Tasks: Tool catalog generation with allowlist and write policy

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Foundational

- [x] T001 `PolicyProvider`, `AllowlistPolicyProvider`, `authorizeInvocation`, `PolicyDeniedError` in
  `src/policy/index.ts`

## Phase 2: User Story 1 - Allowlisted tools (P1)

- [x] T002 [US1] `buildToolCatalog`: allowlist filtering, missing-id errors, names, descriptions,
  input schemas, bindings, annotations in `src/catalog/index.ts`
- [x] T003 [US1] Catalog tests in `test/catalog.test.ts`

## Phase 3: User Story 2 - Write policy (P1)

- [x] T004 [US2] Write exclusion tests in `test/catalog.test.ts`
- [x] T005 [US2] Policy and direct-invocation tests in `test/policy.test.ts`

## Phase 4: Polish

- [x] T006 Document allowlist-to-tool behavior in `docs/configuration.md`
- [x] T007 `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` pass

## Phase 5: Derived tool names (#17)

- [x] T008 Derive tool names with `toolNameFor` and fail on allowlisted name collisions (FR-003) in
  `src/catalog/index.ts`; tests in `test/catalog.test.ts`; document in `docs/configuration.md`
