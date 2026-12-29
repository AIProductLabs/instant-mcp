# Feature Specification: Import a Postman collection as an OpenAPI file

**Feature Branch**: `fv/270-work` (issue AIProductLabs/instant-mcp#270)

**Created**: 2026-12-28

**Status**: Implemented.

**Input**: "Some APIs publish only a Postman collection. Schemas have to be guessed, and a guess
belongs in a file that a person reviews."

Earlier work: [209-more-sources](../209-more-sources/spec.md) ("The other sources"),
[258-made-operation-ids](../258-made-operation-ids/spec.md),
[267-form-bodies](../267-form-bodies/spec.md).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Serve an API that has only a collection (Priority: P1)

**Independent Test**: `npx vitest run test/import-postman.test.ts`.

**Acceptance Scenarios**:

1. **Given** a 2.1 collection, **When** `instant-mcp import postman <file>` runs, **Then** an OpenAPI
   document is written that `init`, `validate` and `serve` take like any other.
2. **Given** an existing output file, **Then** nothing is written without `--force`.
3. **Given** requests that cannot be imported, **Then** the summary names each with the reason.

### User Story 2 - No secret of the collection gets out (Priority: P1)

**Independent Test**: `npx vitest run test/import-postman.test.ts test/property/postman.property.test.ts`.

**Acceptance Scenarios**:

1. **Given** a collection with scripts, `auth` blocks, saved variables and example values, **Then**
   none of the values is in the document or on the terminal, also when a description quotes one.
2. **Given** a file that is not JSON, **Then** the error does not quote it.

## Requirements *(mandatory)*

- **FR-001**: Only Collection Format 2.1 MUST be read. Another version is refused.
- **FR-002**: A script MUST NOT be run or copied. An `auth` block MUST NOT be copied.
- **FR-003**: No value of a variable, parameter, header, body or saved response may become a
  default, an example, an enum or part of a message.
- **FR-004**: A value the collection holds MUST be removed from names and descriptions that quote it,
  also when it shows only once hidden characters are taken out.
- **FR-005**: A header or query parameter that carries a credential MUST NOT become a parameter.
- **FR-006**: `{{variable}}` and `:variable` in a path become path parameters. A host MUST NOT become
  a parameter or a `servers` entry: the operator states the base URL.
- **FR-007**: Requests to several hosts MUST be refused until the operator names the host.
- **FR-008**: Every guessed schema MUST be marked `x-inferred: true`.
- **FR-009**: The document MUST load before it is written.
- **FR-010**: The summary MUST say what was left out and what to check.

## Decisions

- **Nothing is required but path parameters.** A collection does not say what is.
- **Ids come from the request's name**, `List pets` giving `listPets`. Where two requests share a
  name, or it gives no usable id, the id is made from the method and path as in #258. Neither depends
  on the order of the file.
- **The first request for a method and path is taken**, the others are listed as left out. Merging
  examples would describe a request nobody wrote.
- **Requests to one path share its variables' names**, as OpenAPI requires: `/pets/:petId` and
  `/pets/:id` are both `/pets/{petId}`, from the first request, and the summary says so.
- **A number in a query, header or form is `number`**, never `integer`, and one with leading zeros
  is text. A number in a path is text: it is most often an id.
- **A path segment that looks like a value becomes a parameter**: a long run of mixed letters and
  digits, a UUID, coordinates, a number of three digits or more. A date such as `2010-04-01` and a
  version such as `v2` stay.
- **A credential in a body or a path is kept and pointed out**: signing in, or accepting an
  invitation, may be what the operation is for.
- **Saved responses are not read**, so results have no documented shape.
- **`--json` came later**, with [334-import-postman-json](../334-import-postman-json/spec.md).

## Limits

- A secret is found where it is a value of the collection or looks random. One written only in prose,
  as ordinary words, or shorter than four characters, is not. The summary says to look.
- A username shorter than eight characters is removed from prose and not from a path: it is often a
  word such as `admin`.
- Multipart, file, XML, text and GraphQL bodies are not imported.
- Formats 2.0 and 3.0.0 are not read.

## The real run

On 2026-12-28, the published [Postman Echo](https://postman-echo.com) collection, 37 requests in
format 2.1, as kept in `glideapps/quicktype` at `2889102c`
(SHA-256 `858fce4abfd270d268c155c83b26ff35886dac573ebba8b4dc14b7afa0e91d0b`):

- 30 operations written, 7 requests left out: 3 for a method and path already taken, 4 with a text
  body. The document loaded with no warning.
- `init openapi.yaml --base-url https://postman-echo.com` with three reads, and `postFormData` added
  by hand with `allowWrite: true`; `validate` listed 4 tools.
- Over stdio, `getRequest`, `timestampValidity`, `responseStatusCode` and `postFormData` were each
  called against `https://postman-echo.com` and returned `HTTP 200 OK`.
- The run changed the code: names of authentication schemes were removed as if they were secrets, and
  a password quoted in clear beside its base64 form was not.

Three other published collections were converted and not called.
