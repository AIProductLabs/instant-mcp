# Tasks: Import a Postman collection as an OpenAPI file

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 [US2] `src/postman/secrets.ts`: what must not get out
- [x] T002 [US1] `src/postman/infer.ts`, `src/postman/convert.ts`: schemas, paths, bodies, ids
- [x] T003 [US1] `src/cli/import.ts`, `src/cli/run.ts`: the command and the summary
- [x] T004 Tests: `test/import-postman.test.ts` with a written fixture, and
  `test/property/postman.property.test.ts`
- [x] T005 `docs/how-to/import-a-postman-collection.md`, `docs/configuration.md`,
  `docs/how-to/fix-common-errors.md`, `docs/roadmap.md`, `README.md`
- [x] T006 One published collection imported and served, recorded in the spec
