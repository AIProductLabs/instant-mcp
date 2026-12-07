# Feature Specification: Publish a JSON Schema for `instant-mcp.yaml`

**Feature Branch**: `fv/62-work` (issue AIProductLabs/instant-mcp#62)

**Created**: 2026-12-06

**Status**: Implemented, except the submission to the JSON Schema Store catalog, which can only be
made once the schema is on `main` (see "Not done here" in [plan.md](plan.md)).

**Input**: "The configuration file is the product's main interface, and it is written by hand.
Editors can autocomplete fields, show descriptions and flag mistakes as you type if the file points
to a JSON Schema. Today the rules live only in the loader's code and in `docs/configuration.md`."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The editor completes fields and marks an unknown one (Priority: P1)

An operator edits `instant-mcp.yaml` in an editor with YAML language support. The file's first line
names the schema. The editor offers the field names of the section being edited, shows a field's
description on hover, and marks a field the loader would reject as unknown.

**Independent Test**: follow "Check it worked" in `docs/how-to/editor-completion.md`.

**Acceptance Scenarios**:

1. **Given** a configuration with the schema line, **When** completion is requested under `server:`,
   **Then** the editor lists `transport`, `host`, `port`, and `auth`.
2. **Given** the same file, **When** `retries: 3` is added under `api:`, **Then** the editor reports
   `Property retries is not allowed.`
3. **Given** a new configuration written by `instant-mcp init`, **Then** its first line is the
   schema line, with the URL of the schema at the release tag of the version that wrote it.

### User Story 2 - The schema cannot drift from the loader (Priority: P1)

A contributor changes a rule in `src/config/schema.ts` (a limit, a field, a description) and does
not regenerate the schema. `npm test` fails and names the command to run.

**Independent Test**: change `MAX_TIMEOUT_MS`, run `npm test`: "the committed schema is what the
loader's definitions generate" fails. Run `npm run schema`: it passes.

### User Story 3 - Every field is described where a person reads it (Priority: P2)

Each field has a description in the schema (shown on hover) and a row in the Fields table of
`docs/configuration.md`. Adding a field without both fails a test.

## Requirements *(mandatory)*

- **FR-001**: The schema MUST be generated from `configDocumentSchema`, the Zod schema the loader
  validates with. No field name, type, limit, or pattern is written a second time.
- **FR-002**: The schema MUST be committed as `schema/instant-mcp.v1.schema.json` and MUST be in
  the npm package.
- **FR-003**: A test MUST fail when the committed file differs from the generated one.
- **FR-004**: The schema MUST NOT reject a document the loader accepts. It MAY accept a document
  the loader rejects, where the rule has no JSON Schema form; each such rule is listed in a test
  and in the how-to guide.
- **FR-005**: Every example configuration in the repository, and every whole configuration shown in
  the documentation, MUST match the schema.
- **FR-006**: Every property in the schema MUST have a description, and the set of fields in the
  schema MUST equal the set of rows in the Fields table of `docs/configuration.md`.
- **FR-007**: `init` MUST write the `# yaml-language-server: $schema=...` line with a URL that names
  the release tag of the running version.
- **FR-008**: The schema line is a comment. `serve`, `validate`, and `refresh` MUST NOT read it or
  download anything because of it.
- **FR-009**: Descriptions and the schema MUST NOT contain a configuration value or a secret; they
  are static text.

## Out of scope

Checking operationIds against the OpenAPI description in the editor (that needs the description and
stays in `validate`), accepting a `$schema` field in a JSON configuration, and a command that
prints the schema.
