# Feature Specification: Import Insomnia, Bruno, HAR and curl requests

**Feature Branch**: `fv/319-work` (issue AIProductLabs/instant-mcp#319)

**Created**: 2026-12-29

**Status**: Implemented: curl, Insomnia, Bruno and HAR.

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

### User Story 4 - Serve an API known only as a Bruno collection (Priority: P2)

**Independent Test**: `npx vitest run test/import-bruno.test.ts test/property/bruno.property.test.ts`.

**Acceptance Scenarios**:

1. **Given** a collection as a folder of `.bru` files, a folder of `.yml` files or the exported file,
   **When** `instant-mcp import bruno <path>` runs, **Then** all three give the same operations.
2. **Given** a collection with a secret in every place the format allows, **Then** none is in the
   document or on the terminal, also when a name or the docs quote one.
3. **Given** a link in the folder, **Then** what it leads to is not read.
4. **Given** a request whose file has a mistake, **Then** it is listed as left out, and the others are
   imported.

### User Story 5 - Serve an API known only from a recorded session (Priority: P2)

**Independent Test**: `npx vitest run test/import-har.test.ts test/property/har.property.test.ts`.

**Acceptance Scenarios**:

1. **Given** a HAR file and the origin of an API, **When** `instant-mcp import har <file> --origin
   <origin>` runs, **Then** the calls to that origin are written, each method and path once.
2. **Given** a session with a secret in every place the format allows, **Then** none is in the document
   or on the terminal, also when a path or a name has one.
3. **Given** no origin, or one the file does not have, **Then** nothing is written, and the origins of
   the file are not named.

## Requirements *(mandatory)*

- **FR-001**: The command MUST be parsed and MUST NOT be run. No file it names may be opened, and no
  variable looked up.
- **FR-002**: The requirements FR-003 to FR-010 of 270-import-postman MUST hold for every format.
- **FR-003**: An option curl does not have MUST be refused, by its place and not by its text: its
  value could be taken for the URL, and it may be a value itself.
- **FR-004**: A second command, URL or request MUST be refused, not ignored.
- **FR-005**: The JSON output MUST have the fields and codes of `import postman --json`.
- **FR-007**: No script or template tag may be run, and no variable of an environment filled in.
- **FR-008**: From a folder, only regular files inside it may be read, and all of them together MUST
  stay under the size limit of one file.
- **FR-006**: From a HAR file, only the requests to the one origin the operator states MUST be imported.
  The rest MUST be read for one purpose, to look for its values, and no other origin may be printed.
- **FR-009**: A part of a recorded path that is a number, an email address or an id, or that the session
  gives as the name of a user, MUST become a parameter.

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

Of Bruno:

- **The folder and the YAML export.** The folder is what people have, often in Git. Bruno's older JSON
  export is refused, with a hint: Bruno opens it.
- **The Bru language is read by a parser of our own,** `src/bruno/bru.ts`. Bruno's is a grammar for a
  parser library, which would be a new dependency.
- **`.env` files are read,** only so that their values are looked for in the text.
- **A mistake in one request leaves that one out,** as Bruno does; its lines are still searched for
  values. A mistake in the file of a folder, or of the collection, stops the import: its headers would
  be missing from every request.
- **The query of the URL counts,** and `params` adds the descriptions: Bruno sends the URL.
- **A sign-in's member decides whether it is a secret,** not its text. One we do not know is a secret.

Of a HAR file:

- **The origin is required and never guessed.** Without it the command could only list the sites a person
  visited.
- **All of the session is searched for values,** also other origins: a token comes from a sign-in page
  and is used at the API. This can only take something out of the document.
- **A request is called by its method and path,** with the values out. A recording has no names, and its
  URLs are private.
- **Requests to one method and path are joined.** A page asks for the same thing again and again, each
  time with other parameters.
- **What a page is made of is not listed,** by the type of the answer, unless a script asked for it.
- **Names of sessions and CSRF tokens are credentials here,** more than in a collection: an agent has no
  way to know the value.
- **A body that was sent and is not in the file** is imported as any JSON when its type says so, and is
  otherwise a reason to leave the request out.

## Limits

- The syntax is that of bash. A command for the Windows command prompt or PowerShell is refused.
- The options are those of curl 8.18, and must be written in full.
- URL patterns of curl (`[1-9]`, `{a,b}`) are not expanded.
- A word in the path stays as it is, as with Postman. The summary says to look.
- A word in a recorded path that is a value and that nothing else in the session names, such as a search
  term, stays in the path. The guide and the summary say to look.
- Answers that are not JSON, such as pages, are not searched for values.
- A secret written only in an Insomnia or Bruno script is not looked for, as with Postman.

## The real run

On 2026-12-29, with a build of this branch, `curl "https://api.weather.gov/alerts/active/area/$AREA"`
was imported from standard input; `init --base-url https://api.weather.gov` and `validate` took the
file and listed one tool. The API was not called.

On the same day, 16 exports from the tests of Insomnia itself (`Kong/insomnia`, branch `develop`) were
imported. 12 are collections of HTTP requests, and each gave a document that loads, four of them once
a host was named. The others were refused with the reason: only gRPC, only GraphQL, an environment, and
an OpenAPI file. The run changed the code: Insomnia once wrote version 4 as YAML that starts with a
brace, which was taken for JSON.

The 301 collections in the repository of Bruno itself (`usebruno/bruno`, branch `main`) were imported
too: 298 folders and 3 exported files. 208 gave a document that loads, 18 of them once their hosts were
named. The other 93 were refused with the reason: 74 have no request, and 19 have none that can be
imported, such as only gRPC, WebSocket or GraphQL. The parser of the Bru language was compared with
Bruno's own on the 795 `.bru` files there: 786 were read alike, and 6 are refused by both. Of the other
3, one is refused by Bruno alone, and 2 differ in how a variable's value is shown. No API was called.

Of HAR, the public test file of `alufers/mitmproxy2swagger` was imported on the same day: 18 MB, a real
session with a shop's app. The 213 requests to its API became 13 operations, with the ids of products,
shops and categories as parameters; `init` and `validate` took the file. The origins of its images were
refused: they have only images. Small files from the tests of `grafana/har-to-k6` and
`microsoft/playwright` were imported, or refused with the reason. No API was called.
