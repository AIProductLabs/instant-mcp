# Feature Specification: Return files and images from an API

**Feature Branch**: `fv/307-work` (issue AIProductLabs/instant-mcp#307)

**Created**: 2026-12-28

**Status**: Implemented

**Input**: "A binary answer is replaced with `(binary body of N bytes omitted)`. An operation that returns
an image, a PDF or an export can be called, but its result is lost."

The rules a user sees are in [`docs/configuration.md`](../../docs/configuration.md), "A file as the
answer".

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The agent sees a file (Priority: P1)

**Independent Test**: `npx vitest run test/files-in-answers.test.ts`.

**Acceptance Scenarios**:

1. **Given** `response.files: [image/png]` and a PNG, **Then** the result has a line of text and an
   image with the same bytes.
2. **Given** `application/pdf` and a PDF, **Then** the result has an embedded resource with the same
   bytes.
3. **Given** a file over the limit, or of a type that is not listed, **Then** no part of it is
   returned, and the text says why.
4. **Given** no `files`, **Then** the result is what it was before.
5. **Given** a file that contains the credential, or the caller's own token, **Then** it is not
   returned.

### User Story 2 - The content of a file at Google (Priority: P2)

**Given** a method with `supportsMediaDownload` and `response.files`, **Then** the tool has an argument
`alt`, and `media` answers with the content.

## Requirements *(mandatory)*

- **FR-001**: Files MUST be returned only for an operation whose `response.files` lists the type.
- **FR-002**: The type MUST be the one in the answer's `Content-Type`.
- **FR-003**: The limit MUST be counted after base64. A file MUST be returned whole or not at all.
- **FR-004**: A file in which a credential is found MUST NOT be returned.
- **FR-005**: An answer with a status other than 2xx MUST be handled as before.

## Decisions

- **What each type becomes.** PNG, JPEG, GIF and WebP are image content, which clients show to their
  model. `audio/*` is audio content. Everything else, other images included, is an embedded resource.
- **Asked for per operation, with types.** A file can fill an agent's context, so the default stays.
  `*/*` is refused: the operator names what may come back.
- **Text stays text.** A type that is already returned as text is refused in `files`, so that the key
  never says something that does not happen. SVG was never returned as text, so it is a file.
- **Two limits.** `response.maxFileBytes`, 1 MiB by default, is what the agent is sent.
  `http.maxResponseBytes` is what is read, and a file cut there is not returned.
- **An image is checked by its first bytes.** Some clients cannot continue a conversation that holds
  an image which is not one. The other types are not checked.
- **A credential is looked for in the bytes**, in the forms that text is redacted for, as UTF-8 and
  UTF-16. A file cannot be redacted without damage, so it is left out whole. What a file holds
  compressed is not seen, and the documentation says so.
- **`Accept` names the allowed types first** for such an operation. Otherwise an API that offers both
  would answer with JSON.
- **The address of an embedded resource** is `instant-mcp://file/` and part of the hash of the bytes. The
  protocol requires one. The API's own URL could show arguments, and nothing can be read at this one.
- **The library** gets `file`, with `mimeType` and the bytes in `data`, beside `body`, which is still
  text. A program that reads only `body` works as before.
- **Google's `alt` is offered only with `files`.** An operation selected for a file's metadata must not
  begin to give its content because of an update. The content of a text file is then returned as text.

## Run by hand

On 2026-12-28 a build of this branch was served over stdio.

| Call | Result |
| --- | --- |
| httpbin.org `/image/png`, `files: [image/png]` | an image, 8090 bytes |
| httpbin.org `/image`, which chooses by `Accept`, `files: [image/webp]` | a WebP image |
| httpbin.org `/image/webp`, `files: [image/png]` | not returned: the type |
| httpbin.org `/image/jpeg`, `maxFileBytes: 1000` | not returned: 47452 bytes as base64 |
| httpbin.org `/image/png`, no `files` | `(binary body of 8090 bytes omitted)` |
| A PDF of www.w3.org, `files: [application/pdf]` | an embedded resource, 13264 bytes |
| Claude Code 2.1.358 with a local API that answers with a PNG of nine squares in random colours | the model named all nine colours |

Not run: `alt=media` against Google, which needs an account, and audio in a client.

## Out of scope

- Files from an MCP server that is the upstream, which are still one line of text.
- The file name in `Content-Disposition`, saving a file to disk, and links to a file.
