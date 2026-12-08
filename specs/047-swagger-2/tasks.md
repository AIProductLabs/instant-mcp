# Tasks: Load Swagger 2.0 (OpenAPI 2.0) descriptions

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Loader

- [x] T001 [US1] `src/openapi/swagger2.ts`: format detection, parameter and body conversion
- [x] T002 [US1] `src/openapi/normalize.ts`: detect the format; convert 2.0 parameters and the body
  before the shared checks
- [x] T003 [US2] `src/openapi/types.ts`: `ApiDescription.format`
- [x] T004 [US3] Warnings for `collectionFormat`, form bodies, file uploads and non-JSON bodies

## Phase 2: Commands

- [x] T005 [US2] `src/cli/summary.ts`: the `Description format:` line and `api.format`
- [x] T006 [US4] `src/openapi/swagger2.ts`, `src/cli/init.ts`: `openApi3View` for the server URL and
  the security schemes

## Phase 3: Tests

- [x] T007 [US1] Fixtures: `swagger2-small.yaml`, its 3.0 form, and the published Petstore document
- [x] T008 [US1] `test/openapi/swagger2.test.ts`: equal operations, tools and requests; parameters;
  bodies; limits; sanitizing; what `init` reads
- [x] T009 [US4] `test/init.test.ts`: `init` from a 2.0 document, then `validate`

## Phase 4: Documentation

- [x] T010 `docs/configuration.md`: "Swagger 2.0 descriptions"
- [x] T011 README, roadmap, how-to guides and example outputs
