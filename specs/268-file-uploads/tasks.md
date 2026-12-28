# Tasks: Send file uploads (multipart/form-data)

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 [US1] `src/openapi/part.ts`, `src/openapi/form-body.ts`, `src/openapi/media-type.ts`
- [x] T002 [US1] `src/openapi/normalize.ts`, `src/openapi/swagger2.ts`: choice of type, `type: file`
- [x] T003 [US1] `src/executor/multipart.ts`, `src/executor/form.ts`, `src/executor/request.ts`
- [x] T004 [US1] `src/config/schema.ts`: `http.maxUploadBytes`, and the JSON Schema
- [x] T005 Tests: `test/uploads.test.ts` with fixtures for 3.0, 3.1 and 2.0, and
  `test/property/multipart.property.test.ts`
- [x] T006 `docs/configuration.md`, `docs/how-to/upload-a-file.md`,
  `docs/how-to/fix-common-errors.md`, `README.md`, `CONTRIBUTING.md`
- [x] T007 One real upload, run by hand and recorded in the spec
