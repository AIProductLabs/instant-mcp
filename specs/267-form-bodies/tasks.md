# Tasks: Send form bodies, and JSON bodies with a +json media type

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 [US2] `src/openapi/media-type.ts`, `src/openapi/normalize.ts`: the choice of media type
- [x] T002 [US1] `src/openapi/form-body.ts`: fields, encoding, and the narrowed schema
- [x] T003 [US1] `src/openapi/swagger2.ts`: `formData` parameters
- [x] T004 [US1] `src/executor/form.ts`, `src/executor/request.ts`, `src/executor/executor.ts`
- [x] T005 Tests: `test/request-bodies.test.ts` with fixtures for 3.0, 3.1 and 2.0, and
  `test/property/form.property.test.ts`
- [x] T006 `docs/configuration.md`, `docs/how-to/fix-common-errors.md`, `README.md`
- [x] T007 One real API with form writes, run by hand and recorded in the spec
