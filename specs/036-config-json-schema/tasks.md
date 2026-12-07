# Tasks: Publish a JSON Schema for `instant-mcp.yaml`

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Schema

- [x] T001 [US3] `src/config/schema.ts`: a description on every field and section; JSON Schema
  keywords for the rules written as functions
- [x] T002 [US2] `src/config/json-schema.ts`: `configJsonSchema`, `renderConfigJsonSchema`,
  `configSchemaUrl`, `yamlSchemaComment`
- [x] T003 [US2] `scripts/generate-schema.mjs` and `npm run schema`;
  `schema/instant-mcp.v1.schema.json` committed
- [x] T004 `package.json` `files`, `scripts/pack-smoke.mjs`: the schema is in the tarball

## Phase 2: Tests

- [x] T005 [US2] `test/config-json-schema.test.ts`: the committed file equals the generated one
- [x] T006 [US1] The examples and the configurations in the documentation match the schema
- [x] T007 [US2] The schema and the loader accept and reject the same documents; the loader-only
  rules are listed
- [x] T008 [US3] Every field has a description and a row in `docs/configuration.md`

## Phase 3: `init`

- [x] T009 [US1] `src/init/render.ts`, `src/cli/init.ts`: the schema line, with the release tag of
  the running version
- [x] T010 [US1] `test/init.test.ts`: the first line, and the written file matches the schema

## Phase 4: Documentation

- [x] T011 [US1] `docs/how-to/editor-completion.md`, listed in `docs/how-to/README.md`
- [x] T012 `docs/configuration.md` "Editor support"; `docs/how-to/start-from-an-api-url.md`
- [x] T013 `CONTRIBUTING.md`: "The configuration's JSON Schema"

## Phase 5: Polish

- [x] T014 `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke:pack` pass
- [x] T015 [US1] Completion, hover, and the unknown-field error seen in yaml-language-server
- [ ] T016 A maintainer submits the catalog entry to the JSON Schema Store, after the merge
