# Feature Specification: `import postman --json`

**Feature Branch**: `fv/334-work` (issue AIProductLabs/instant-mcp#334)

**Created**: 2026-12-29

**Status**: Implemented.

**Input**: "A script that imports collections, for example in CI, cannot read reliably what was left
out, which hosts there are, or why an import failed."

Earlier work: [128-json-output](../128-json-output/spec.md), whose format this uses, and
[270-import-postman](../270-import-postman/spec.md).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A script imports a collection (Priority: P1)

**Independent Test**: `npx vitest run test/import-postman-json.test.ts`.

**Acceptance Scenarios**:

1. **Given** a collection, **When** `import postman <file> --json` runs, **Then** stdout is one JSON
   document with the file, the API, the hosts, and what was left out or is to be checked.
2. **Given** a request whose name has a comma, a colon and a line break, **Then** its name and the
   reason are separate fields, and the name is on one line.
3. **Given** requests to several hosts, **Then** the error lists each host with its number of
   requests, and `--host` takes each host as it is listed.
4. **Given** a file that cannot be imported, **Then** the error has a code for the reason.

## Requirements *(mandatory)*

- **FR-001**: The output MUST follow the rules of 128-json-output and match its JSON Schema.
- **FR-002**: Every entry of what was left out or is to be checked MUST have a stable `code`.
- **FR-003**: No value from `auth`, a saved variable, an example or a removed header may be in the
  output, also not in an error.
- **FR-004**: The text output MUST NOT change.
- **FR-005**: Every code MUST be listed in `docs/json-output.md`.

## Decisions

- **An environment and a collection of format 1 have codes of their own, and the message they had.**
  The text output does not change, so only `code` tells them from another JSON file.
- **A host is `null` when `--host` cannot name it**: there is none, it has a comma, or it is not
  written down as it is because it holds what may be a secret. A placeholder would look like a host.
- **What holds for every import is not in the document**: that types are guessed, for example. It is
  in the documentation.
- **`no-operations` lists every request.** The message names the first five.
