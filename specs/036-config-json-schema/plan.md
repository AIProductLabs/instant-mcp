# Implementation Plan: Publish a JSON Schema for `instant-mcp.yaml`

**Branch**: `fv/62-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

`src/config/json-schema.ts` turns the loader's Zod schema into JSON Schema with Zod's own
`z.toJSONSchema`. `npm run schema` writes the result to `schema/`, a test compares the two, and
`init` writes the editor comment line. No dependency is added.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Not affected. The allowlist is still decided by the loader; the schema is advice to an editor. |
| II. Fixed, validated upstream destinations | Compliant. The schema line is a comment and nothing at run time reads it or fetches its URL. The editor, not `instant-mcp`, downloads the schema. |
| III. Secrets out of config, logs, output | Compliant. The schema and its descriptions are static text. Unknown fields stay rejected, in the schema as in the loader, so an inline secret is marked in the editor too. |
| IV. Small internal interfaces | Compliant. One module next to the loader's schema; no new extension point. |
| V. Portable core | Not affected. |
| VI. Safety boundaries are tested | Compliant. The loader's behavior does not change; a test asserts the schema and the loader accept and reject the same documents. |

No deviations.

## Design decisions

- **Generated with `z.toJSONSchema(configDocumentSchema, { io: "input" })`.** `input` describes the
  file as written: fields with defaults are optional and carry `default`. Unrepresentable types
  throw instead of becoming "anything".
- **Draft-07.** It is the draft yaml-language-server and the JSON Schema Store handle best.
- **Rules written as functions.** `.refine()` and `.transform()` have no JSON Schema form and Zod
  leaves them out. Where JSON Schema can state the rule, `.meta()` adds the keyword next to the
  function: `minProperties: 1` on `operations`, `uniqueItems` on the two lists,
  `not: { pattern }` on `api.openapi` (built from the same regular expression the refinement
  uses). The minimum length of the `server.auth.env` list became Zod's own `.min(1)`, with the
  same message. The rest (URL form, reserved header names, the cross-field OAuth rules) stays in
  the loader only; the schema is the more lenient of the two, never the stricter.
- **Agreement is tested on documents, not on text.** A table of documents is run through both
  `parseConfig` and Ajv (strict mode, so only standard keywords): "both accept", "both reject",
  and "only the loader rejects".
- **Descriptions live in `schema.ts`** as `.describe()` on each field, in plain text (an editor
  shows them as is). `docs/configuration.md` keeps its own, longer rows with links; a test checks
  that both exist for every field. Sections also get a `title`, which the language server uses in
  messages ("Expected server").
- **`schema/` is not formatted by Prettier.** The file is `JSON.stringify` output and the test
  compares bytes; Prettier would fold short arrays.
- **`npm run schema` builds, then runs `scripts/generate-schema.mjs`**, which imports the built
  module. The project has no TypeScript runner and none is added.
- **File name by configuration version** (`v1`), URL by release tag. `$id` is the URL on `main`,
  the stable address for a catalog. `init` writes
  `.../instant-mcp/v<package version>/schema/instant-mcp.v1.schema.json`, so a file is checked
  against the rules of the version that wrote it.
- **A JSON configuration** gets no `$schema` field: the loader rejects unknown fields and that
  rule is not loosened here. The guide shows the editor setting instead.

## Not done here

- **Submission to the JSON Schema Store.** The catalog entry must name a URL that resolves, and the
  schema is at its `main` URL only after this is merged. It is also a pull request to another
  organization's repository, which a maintainer should open. The entry for
  `src/api/json/catalog.json` in `SchemaStore/schemastore`:

  ```json
  {
    "name": "Instant MCP",
    "description": "Configuration file for instant-mcp",
    "fileMatch": ["instant-mcp.yaml", "instant-mcp.yml"],
    "url": "https://raw.githubusercontent.com/AIProductLabs/instant-mcp/main/schema/instant-mcp.v1.schema.json"
  }
  ```

- **The tagged URL** that `init` writes resolves from the first release that contains `schema/`.
  Until that release, the line written by a build from `main` names the tag of the previous
  release, which has no schema; the editor reports that it cannot load it.

## Verified

- yaml-language-server 1.x, driven over stdio with the generated file: completion under `server:`
  lists the four fields, hover on `baseUrl` shows its description, and an unknown field under
  `api:` is reported as `Property retries is not allowed.`
