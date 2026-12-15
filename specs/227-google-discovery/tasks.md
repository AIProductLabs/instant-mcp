# Tasks: Google Discovery documents as an API description

**Input**: [spec.md](spec.md); the design in [209-more-sources/plan.md](../209-more-sources/plan.md).

- [x] T001 Move the canonical JSON of the MCP snapshot to `src/openapi/canonical.ts`, shared.
- [x] T002 `DescriptionFormat` gains `Google Discovery`; `detectFormat` and `openApi3View` recognize
      it (`src/openapi/types.ts`, `swagger2.ts`).
- [x] T003 The converter, `src/discovery/convert.ts`: schemas, parameters, global parameters,
      `flatPath`, tags, scopes, skipped methods with warnings in Discovery's words.
- [x] T004 `normalizeOpenApiDocument` converts a Discovery document first and adds the method id
      to the normalizer's own warnings.
- [x] T005 Canonical bytes where a downloaded document is saved: `fetch`, `refresh`, `init` and
      `serve --api` (through `locateByUrl`), and `loadApiDescription` from a URL
      (`src/discovery/saved.ts`). A file name from the API's name when the URL gives none.
- [x] T006 Fixtures: `test/discovery/fixtures/small.discovery.json` (one case for each row of
      "Mapping" and "Paths"), Calendar's document as downloaded on 2026-12-15.
- [x] T007 Tests: `test/discovery/*.test.ts`; property tests in
      `test/property/discovery.property.test.ts`.
- [x] T008 `src/discovery` joins the safety-critical coverage floors (`vitest.config.ts`,
      CONTRIBUTING.md).
- [x] T009 Reference documentation: `docs/configuration.md`, "Google Discovery documents"; README.
