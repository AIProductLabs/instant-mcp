# Feature Specification: The snapshot, the pin and the configuration of an MCP upstream

**Feature Branch**: `fv/178-work` (issue AIProductLabs/instant-mcp#178)

**Created**: 2026-12-11

**Status**: Implemented.

**Input**: "Part of the build of #137 (MCP server as the upstream). Step 3 of 5. `api.mcp` (`url`,
`tools`, `sha256`, `verifySeconds`), `access` and `description` per operation, the JSON schema; the
snapshot source and the checks on untrusted definitions; `init --mcp`, `operations --mcp`,
`refresh` (`--write`); `validate`, offline. Decision 3 is settled: only the operator's
`access: read` makes a read, and `init --mcp` writes `access: read` for tools whose definition says
`readOnlyHint: true`. Amend spec 137 to match."

Builds on [137-mcp-upstream](../137-mcp-upstream/spec.md) ("Catalog source", "Pinning", "Reads and
writes", "Untrusted text and schemas", "Existing features"), on
[176-operation-kind](../176-operation-kind/spec.md) and on
[177-mcp-upstream-client](../177-mcp-upstream-client/spec.md).

## What this is

An operator can now write a configuration whose upstream is an MCP server, and check it. `init
--mcp <url>` asks the server for its tool list once, saves the definitions as a snapshot, pins the
snapshot by its SHA-256 and writes every tool as a comment. `validate` reads the snapshot from
disk and lists what the configuration would expose, without a request. `refresh` shows what the
server lists now against what was pinned, and with `--write` pins it.

Nothing calls a tool yet: the executor, the check of a live definition against the pin and
`definition-changed` are step 4 (#179). So `serve` stops for such a configuration, with a message,
and `validate` says so in a warning. A configuration with `api.openapi` behaves as before and
loads none of the new code.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A configuration for three tools of a forty-tool server (Priority: P1)

**Independent Test**: `npx vitest run test/mcp-cli.test.ts`.

**Acceptance Scenarios**:

1. **Given** `init --mcp <url>`, **Then** a snapshot and a configuration are written; the
   configuration has `api.mcp` with the URL, the snapshot's path and its SHA-256, and every tool
   of the server as a comment, the ones the server marks read-only first with `{ access: read }`,
   the others with `{ allowWrite: true }`. Nothing is selected.
2. **Given** the same, **Then** the server received the handshake, one `tools/list` and the end of
   the session, and no `tools/call`. The snapshot holds the seven fields of each definition and
   nothing else: no `icons`, no `_meta`, no `instructions`.
3. **Given** `--operations a,b`, **Then** exactly those are written without the comment mark, and
   only when the server marks them read-only. A named tool it does not mark is left a comment,
   with a warning. A name the server does not list is an error and nothing is written.
4. **Given** `--token-env` or `--keychain`, **Then** the token is sent as a bearer token to that
   address, the configuration names the variable or the entry, and the token is in no file and no
   output.
5. **Given** three entries without the comment mark, **When** `validate` runs with the server
   stopped, **Then** it lists those three with their class and size, and no request was made.
6. **Given** `--dry-run`, **Then** nothing is written and the configuration is printed. **Given**
   a file in the way and no `--force`, **Then** nothing is asked of the server.

### User Story 2 - A write stays off, and only the operator makes a read (Priority: P1)

**Independent Test**: `npx vitest run test/mcp-upstream/source.test.ts test/mcp-cli.test.ts`.

**Acceptance Scenarios**:

1. **Given** an entry `get_item: {}` for a tool the server marks `readOnlyHint: true`, **Then** it
   is not a tool and is reported with `write-not-allowed`.
2. **Given** `access: read`, **Then** it is a read, whatever the server says, and it is a tool
   without `allowWrite`.
3. **Given** `access: write`, or no `access`, **Then** it is a write and needs `allowWrite: true`.
   `access: read` never turns a write on.
4. **Given** `access: read` for a tool whose definition says `destructiveHint: true`, **Then**
   `validate` warns.
5. **Given** `access` in a configuration with `api.openapi`, **Then** the configuration is refused:
   there the HTTP method decides.

### User Story 3 - What was approved is what is on disk (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a snapshot edited by hand, **Then** `validate` and `serve` stop with `hash-mismatch`.
2. **Given** a snapshot that was written for another address than `api.mcp.url`, **Then** they
   stop with `invalid-document`.
3. **Given** a server that changed a listed tool's description, **When** `refresh` runs, **Then**
   it prints the description before and now in full, cleaned, and writes nothing; `validate`
   still shows the pinned text.
4. **Given** the same for the input schema, an annotation, a removal, and a tool that is not
   listed, **Then** `refresh` says which fields changed; for a listed tool it says that the schema
   changed, that the server's read-only mark changed and what the entry says, or that the tool is
   gone; the text of a tool that is not listed is not printed.
5. **Given** `refresh --write`, **Then** the snapshot is replaced and then `api.mcp.sha256`, each
   file atomically, and not one other character of the configuration changes.
6. **Given** a change only in characters that are not shown, **Then** `refresh` says so.
7. **Given** `refresh`, **Then** the configured credential is sent, to `api.mcp.url` only.

### User Story 4 - Definitions are untrusted (Priority: P1)

**Independent Test**: `npx vitest run test/mcp-upstream/source.test.ts
test/mcp-upstream/snapshot.test.ts test/property/mcp-fingerprint.property.test.ts`.

**Acceptance Scenarios**: each rule with its allowed and its refused case.

1. **A name** longer than 128 characters, empty, or with a control, bidi, zero-width or tag
   character cannot be listed.
2. **A tool that requires a task** cannot be listed.
3. **An input schema** must be an object schema of at most 256 KiB and 64 levels, with every
   `$ref`, `$dynamicRef` and `$recursiveRef` beginning with `#`, and must compile as JSON Schema
   2020-12. Every `title` and `description` in it is cleaned; data (`enum`, `const`, `default`,
   `examples`) and the names of properties are not touched.
4. **Listing** such a tool is a `CatalogError` that names the tool and the rule. Not listed, it is
   a warning, and the others are served.
5. **The fingerprint** of a definition does not depend on the order of its members, and changes
   when any one of its seven fields changes.

### User Story 5 - Nothing changes for existing configurations (Priority: P1)

**Acceptance Scenarios**:

1. **Given** any configuration with `api.openapi`, **Then** every existing test passes; the two
   lines of `test/library.test.ts` that read `config.api.openapi` as always a string are the only
   edit to an existing test (see "Published types that change").
2. **Given** such a configuration, **Then** the code of the snapshot and of the commands for an MCP
   server is not loaded: it is imported where `api.mcp` or `--mcp` is found.

## Requirements *(mandatory)*

- **FR-001**: `api` MUST be an API (`openapi` with `baseUrl`, optionally `source`) or an MCP server
  (`mcp`), never both. A missing field MUST be reported as `is required`, as before.
- **FR-002**: `api.mcp` MUST have `url`, `tools` and `sha256`, and MAY have `verifySeconds` (0 to
  3600, default 300). The URL MUST be `https` with no user info, query or fragment; `http` only
  with `http.allowPrivateNetwork`. `tools` MUST be a local path.
- **FR-003**: An entry MAY have `access` (`read` or `write`), only with `api.mcp`, and
  `description`, with either kind. The description MUST be cleaned and at most 4096 characters,
  and MUST replace the upstream's description for a client.
- **FR-004**: A tool MUST be a write unless its entry says `access: read`. Nothing in a definition
  MAY make a read.
- **FR-005**: The catalog of an `api.mcp` configuration MUST be built from the snapshot on disk
  through `ApiDescriptionSource`. The file MUST have the pinned hash and MUST have been written
  for `api.mcp.url`. No request MUST be made by `validate` or by loading a runtime.
- **FR-006**: A snapshot MUST hold, for each tool, the seven fields of 137 as received and nothing
  else, sorted by name with members sorted, so that the same list gives the same bytes.
- **FR-007**: A definition MUST pass the checks of User Story 4 before it is an operation.
- **FR-008**: `init --mcp`, `operations --mcp` and `refresh` MUST send `tools/list` and no
  `tools/call`, through the client of #177, under its network rules. They MUST send the credential
  only to the configured address, and MUST print no secret.
- **FR-009**: `init --mcp` MUST write every usable tool as a comment, MUST write `access: read`
  for those whose definition says `readOnlyHint: true`, and MUST select no tool that was not
  named and none the server does not mark read-only.
- **FR-010**: `refresh` MUST write nothing without `--write`, MUST exit 0 whether or not something
  changed, and with `--write` MUST change the snapshot and `api.mcp.sha256` and nothing else.
- **FR-011**: Text of the server that is printed (names, titles, descriptions, the server's name)
  MUST be cleaned of control, bidi, zero-width and tag characters first.
- **FR-012**: `serve` MUST NOT start for an `api.mcp` configuration until a tool can be called.
- **FR-013**: The JSON schema MUST be generated again and MUST state the rule of FR-001.

## Decisions

1. **`serve` stops for `api.mcp`; `validate` warns** (`mcp-upstream-not-served`). The choice not
   taken is a server that lists the tools and answers every call with `request-rejected`, which is
   what a runtime made through the library does. For an operator a server that does not start is
   the clearer of the two. #179 removes the stop and the warning.
2. **`access` is refused with `api.openapi`.** 137 says only that `description` is accepted for
   API operations. `access: read` on a `POST` would let a write be sent twice after a renewed
   credential, and `access: write` on a `GET` would be a second way to say what the method says.
3. **A snapshot written for another address is refused.** A pin says what one server listed. With
   a changed `api.mcp.url` and the old snapshot, the tool list would be a function of two files
   that do not belong together. `refresh --write` pins the new address. Two addresses are the same
   when `new URL` writes them the same.
4. **`$schema` is not read.** Servers commonly name draft-07 there, which the validator would
   look for and not find, and every such tool would be unusable. A schema is compiled as JSON
   Schema 2020-12 without its `$schema`; the schema a client is given still has it. A schema that
   is valid only in an older draft (`items` as a list) does not compile, and the tool cannot be
   listed. `$dynamicRef` and `$recursiveRef` are held to the rule of `$ref`.
5. **`RuntimeConfig.api` is one of two shapes**, `OpenApiSettings` or `McpApiSettings`, and not one
   shape with every field optional or with empty strings. The compiler then shows every place that
   reads `api.openapi` or `api.baseUrl`, and each was decided: the runtime and `validate` take
   both; `env`, presets, `serve --api` and `serve --manage` are for an API.
6. **Which of the two `api` has is checked by the loader on the document as written**, not by a
   union in the schema. A union would report "invalid input" for a missing `baseUrl`; this way the
   messages for an API are what they were. The JSON schema states the rule with `oneOf` under
   `allOf`.
7. **`INSTANT_MCP_BASE_URL` with `api.mcp` is an error**, not ignored: a variable that is set and
   does nothing would be taken to have moved the upstream.
8. **`credentials.type: person` and `server.auth.type: upstream` are refused with `api.mcp`**, as
   137 leaves a session for each person out of the first version.
9. **`init --mcp` selecting nothing is not a failure.** For an API, `init` exits 1 when nothing is
   selected. Here nothing selected is the normal result (137, User Story 1): the operator removes
   comment marks. `validate` refuses the file until one is removed.
10. **The class `operations --mcp` shows is the one `init --mcp` would write**: `read` when the
    definition says `readOnlyHint: true`. It is labelled as the server's own word.
11. **`--mcp <url>` is an option that stands in the place of the argument.** `--base-url`, `--tag`
    and `--max-operations` are refused with it. `--token-env` and `--keychain` give a bearer
    token; a `header` credential is written by hand, and `refresh --write` then pins.
12. **`refresh --write` replaces the hash where it stands in a YAML file.** Writing the document
    again with the YAML library moves comments that follow `operations`, and the file `init --mcp`
    writes is mostly comments.
13. **The description of an entry is applied in the catalog, for both kinds**, after the tool is
    built: to the tool and to its operation, because search mode indexes and summarizes the
    operation's text, and the text that was replaced must not come back there.
14. **`OpenApiLoadError` is the error of a snapshot that does not load**, with its codes
    (`hash-mismatch`, `file-not-found`, `too-large`, `parse-error`, `invalid-document`,
    `unsupported-version`, `limit-exceeded`). The commands and the library already report it.
15. **A snapshot must fit the limit it will be read under.** The file is indented, so it is larger
    than the answer it was made from. `init --mcp` refuses one larger than
    `--max-document-bytes`, which it also writes as `api.maxDocumentBytes`; `refresh` refuses one
    larger than `api.maxDocumentBytes`, whatever its own option says. `init --mcp` also refuses
    two selected names that would be one tool name, as the catalog does.
16. **Fixed bounds**: 128 characters for a name; 256 KiB and 64 levels for an input schema; 96
    levels for a definition as a whole; 5000 tools.

## Published types that change

For the release notes. All in the library entry (`docs/library.md`):

- `RuntimeConfig.api` is `OpenApiSettings | McpApiSettings`. `api.openapi` and `api.baseUrl` are
  `string | undefined` in the type. A TypeScript program that reads them as always present needs
  a check of `api.mcp === undefined`; the values for an API are unchanged. The program that
  `scripts/pack-smoke.mjs` type-checks against the packed library is such a program, and it
  needed that one line: what happened to it happens to a program of a user.
- `OperationPolicy` gains `access` and `description`, both optional.
- `DescriptionFormat` gains `"MCP tool list"`; `LoadWarningCode` gains `unusable-tool` and
  `read-marked-destructive`.
- `buildCatalog` and `CreateRuntimeOptions.description` take a description of either kind.
- New: `loadToolSnapshot`, and the types `McpApiSettings`, `McpUpstreamSettings`,
  `OpenApiSettings`, `Operation`, `McpOperation`, `McpInputSchema`, `OperationKind`.

## Not done

- No call: the executor, argument validation against the pinned schema, the comparison of a live
  definition with the pin, `definition-changed`, results as text (#179). `api.mcp.verifySeconds`
  is read and checked and nothing uses it yet.
- The output schema of a definition is in the snapshot and the fingerprint and is not read:
  `validate` does not check `response.select` paths against it (#179, with response shaping).
- The outcome `tool-error` of the usage report, and search mode and shaping on proxied calls
  (#179).
- The how-to guide, `SECURITY.md`, the README's status table, and one real server run by hand
  (#180). `docs/configuration.md`, `docs/json-output.md` and `docs/library.md` have what this step
  adds, because the tests of the field table require the rows.
- `serve --api`, `serve --manage` and a configuration from environment variables alone, for an MCP
  server (137, "What waits").
