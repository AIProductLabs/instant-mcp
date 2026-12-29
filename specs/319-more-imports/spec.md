# Feature Specification: Import Insomnia, Bruno, HAR and curl requests

**Feature Branch**: `fv/319-work` (issue AIProductLabs/instant-mcp#319)

**Created**: 2026-12-29

**Status**: curl and Insomnia implemented. Bruno and HAR follow, one pull request each.

**Input**: "People keep the same information in other tools, or have only a recorded browser session
or a curl command."

Earlier work: [270-import-postman](../270-import-postman/spec.md), whose rules hold here, and
[334-import-postman-json](../334-import-postman-json/spec.md), whose output this uses.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Serve a call known only as a curl command (Priority: P1)

**Independent Test**: `npx vitest run test/import-curl.test.ts`.

**Acceptance Scenarios**:

1. **Given** a curl command in a file or on standard input, **When** `instant-mcp import curl <file>`
   runs, **Then** an OpenAPI document with one operation is written that `init`, `validate` and
   `serve` take like any other.
2. **Given** a command that is not one request, or needs a shell or another file to be understood,
   **Then** nothing is written and the message says what to change.

### User Story 2 - No secret of the command gets out (Priority: P1)

**Independent Test**: `npx vitest run test/import-curl.test.ts test/property/curl.property.test.ts`.

**Acceptance Scenarios**:

1. **Given** a command with a secret in every place curl takes one, **Then** none is in the document
   or on the terminal, with and without `--json`.
2. **Given** a command that is refused, **Then** the error does not quote it.

### User Story 3 - Serve an API known only as requests in Insomnia (Priority: P2)

**Independent Test**: `npx vitest run test/import-insomnia.test.ts test/property/insomnia.property.test.ts`.

**Acceptance Scenarios**:

1. **Given** an export of version 4 or 5, **When** `instant-mcp import insomnia <file>` runs, **Then**
   both give the same operations.
2. **Given** an export with a secret in every place the format allows, **Then** none is in the document
   or on the terminal, also when a name or description quotes one.
3. **Given** gRPC, WebSocket or Socket.IO requests, **Then** each is listed as left out, and their hosts
   do not count as hosts of the API.

## Requirements *(mandatory)*

- **FR-001**: The command MUST be parsed and MUST NOT be run. No file it names may be opened, and no
  variable looked up.
- **FR-002**: The requirements FR-003 to FR-010 of 270-import-postman MUST hold for every format.
- **FR-003**: An option curl does not have MUST be refused, by its place and not by its text: its
  value could be taken for the URL, and it may be a value itself.
- **FR-004**: A second command, URL or request MUST be refused, not ignored.
- **FR-005**: The JSON output MUST have the fields and codes of `import postman --json`.
- **FR-007**: No script or template tag may be run, and no variable of an environment filled in.
- **FR-006** (not built): From a HAR file, only the one origin the operator states is read.

## Decisions

- **The command is read into the form of a Postman collection with one request.** One converter and one
  search for secrets then serve every format.
- **`$NAME` is a placeholder, like `{{NAME}}` in Postman.** `$(...)` and `${NAME:-x}` are refused.
- **What the output is piped into or written to is ignored.** Documentation often ends in `| jq`.
- **JSON sent with `-d` and no `Content-Type` is imported as JSON.** curl would call it a form, and the
  header is most often only forgotten.
- **Headers a browser adds to every request are left out** without a note: they are noise in the
  operation, and a copied command has a dozen.
- **`-` reads standard input,** so that a command with a token need not be saved. It works for every
  format.
- **`--host` is refused with curl**: a command has one host.
- **`authBlocks` counts `--user` and `--oauth2-bearer`.** A credential in a header is in `dropped`.

Of Insomnia:

- **Versions 4 and 5.** 5 is what a current Insomnia writes; 4 is what older ones wrote, as JSON or YAML.
  The fields were read from Insomnia's own schema and test files.
- **Every value in the file is looked for,** also those of environments, cookies, certificates, saved
  examples and requests that are not imported. The arguments of a template tag count as values.
- **`{{ _.name }}` is `{{name}}`, and a tag is its name.** An expression is `value`: its text may hold a
  secret.
- **Headers of folders are part of each request,** as Insomnia sends them. A folder with more than 200
  is refused: each request has a copy.
- **The base URL in an environment is not printed.** It is a value like the others, and there can be
  several.
- **The OpenAPI description of a design document is not read.** The guide says to use it directly.

## Limits

- The syntax is that of bash. A command for the Windows command prompt or PowerShell is refused.
- The options are those of curl 8.18, and must be written in full.
- URL patterns of curl (`[1-9]`, `{a,b}`) are not expanded.
- A word in the path stays as it is, as with Postman. The summary says to look.

- A secret written only in an Insomnia script is not looked for, as with Postman.

## The real run

On 2026-12-29, with a build of this branch, `curl "https://api.weather.gov/alerts/active/area/$AREA"`
was imported from standard input; `init --base-url https://api.weather.gov` and `validate` took the
file and listed one tool. The API was not called.

On the same day, 16 exports from the tests of Insomnia itself (`Kong/insomnia`, branch `develop`) were
imported. 12 are collections of HTTP requests, and each gave a document that loads, four of them once
a host was named. The others were refused with the reason: only gRPC, only GraphQL, an environment, and
an OpenAPI file. The run changed the code: Insomnia once wrote version 4 as YAML that starts with a
brace, which was taken for JSON.
