# Tasks: Load a local OpenAPI document and normalize operations

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Setup

- [x] T001 Add the `yaml` dependency in `package.json`

## Phase 2: Foundational

- [x] T002 [P] Define boundary types and `OpenApiLoadError` in `src/openapi/types.ts`
- [x] T003 [P] Text sanitization helpers in `src/openapi/sanitize.ts`
- [x] T004 Local `$ref` resolution and bounded schema inlining in `src/openapi/refs.ts`

## Phase 3: User Story 1 - Normalize a local OpenAPI file (P1)

- [x] T005 [US1] Bounded file read and JSON/YAML parsing in `src/openapi/parse.ts`
- [x] T006 [US1] Document validation and operation normalization in `src/openapi/normalize.ts`
- [x] T007 [US1] `OpenApiFileSource` in `src/openapi/source.ts`; exports in `src/openapi/index.ts`
- [x] T008 [P] [US1] Petstore fixtures in `test/openapi/fixtures/` (3.0 YAML, 3.1 JSON)
- [x] T009 [US1] Fixture tests in `test/openapi/source.test.ts`

## Phase 4: User Story 2 - Reject hostile or unsupported documents (P1)

- [x] T010 [US2] File, size, UTF-8, and YAML safety tests in `test/openapi/source.test.ts`
- [x] T011 [US2] Validation, unsupported-construct, `$ref`, bounds, prototype, and sanitization tests
  in `test/openapi/normalize.test.ts`

## Phase 5: Polish

- [x] T012 `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` pass

## Phase 6: Large real-world documents (#17)

- [x] T013 Accept any safe non-empty operationId (FR-006) in `src/openapi/normalize.ts`; tests in
  `test/openapi/normalize.test.ts`
- [x] T014 Configurable document size limit with a 64 MiB ceiling and file-sized read buffer (FR-002)
  in `src/openapi/parse.ts`, `src/config/schema.ts`, `src/runtime/runtime.ts`, and
  `--max-document-bytes` in `src/cli/run.ts`; tests in `test/openapi/source.test.ts`,
  `test/config.test.ts`, `test/cli.test.ts`
