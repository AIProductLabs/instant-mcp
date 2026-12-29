# Feature Specification: Send a single text or binary body

**Feature Branch**: `fv/308-work` (issue AIProductLabs/instant-mcp#308)

**Created**: 2026-12-28

**Status**: Implemented

**Input**: "A body that is one file or plain text is not sent: the operation is skipped when the body is
required."

Earlier work: [268-file-uploads](../268-file-uploads/spec.md), which left this open, and
[289-describe-http-call](../289-describe-http-call/spec.md).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Send one file or one text (Priority: P1)

**Independent Test**: `npx vitest run test/single-body.test.ts`.

**Acceptance Scenarios**:

1. **Given** an OpenAPI or Swagger 2.0 operation whose body is `text/csv`, `image/png` or
   `application/octet-stream`, **Then** `body` is an object with `content` and `encoding`, and the
   request has exactly those bytes, with that type.
2. **Given** a range such as `image/*`, **Then** the agent must state a type, and one outside the range
   is refused.
3. **Given** invalid base64, a body over `http.maxUploadBytes`, or a path in place of the content,
   **Then** the call is `invalid-arguments` and nothing is sent.

### User Story 2 - The same for a call described by hand (Priority: P1)

`body: { raw: true, contentType: image/* }` gives the same `body` argument, with the same rules.

## Requirements *(mandatory)*

- **FR-001**: The agent MUST give the content. A path or a URL MUST NOT be read.
- **FR-002**: `http.maxUploadBytes` MUST bound the body, and MUST be checked before base64 is decoded.
- **FR-003**: The type sent MUST be one concrete media type that the description or the configuration
  allows.
- **FR-004**: What the description does not define MUST NOT be guessed.
- **FR-005**: An operation that already had a JSON or form body MUST be sent as before.

## Decisions

- **The shape is a file without a name**: `content`, `encoding`, and `contentType` when there is a choice.
  `encoding` is required, for the reason given in 268.
- **It comes last** in the order of preference, after JSON, `+json` and the forms. When none of those is
  offered, every single type is, and the agent chooses among several.
- **XML is not included.** Its schema describes elements, and as one text that structure would be lost
  without notice. An SVG image is a file.
- **Base64 on the wire** (`contentEncoding`, or `format: byte` or `base64`) is left out. Decoded bytes
  would not be what the description says, and the agent's own `encoding` would be confused with it.
- **The schema is not checked** against the content, and a warning says so when it has rules. For
  `application/x-ndjson` it often describes one line.
- **In the configuration, `raw: true`** is a fourth kind of body beside `json`, `form` and `xml`. It is
  not an input: an input is a value inside a template, and this body has none.
- **An empty body** is sent, since an empty file is a file.

## Run by hand

On 2026-12-28 a build of this branch was served over stdio and called against httpbin.org, which answers
with what it received.

| Call | Result |
| --- | --- |
| Described by hand, `image/*`: 8 bytes as base64, `image/png` | 200, the same 8 bytes, `Content-Type: image/png` |
| The same with `contentType: text/html` | refused, nothing sent |
| Described by hand, `text/csv`: `a,b\r\n1,é\n` as text | 200, the same text, 10 bytes, `text/csv` |
| `/etc/passwd` in place of the body | refused, nothing sent |
| 1048577 bytes | refused, nothing sent |
| An OpenAPI 3.0 file, `application/octet-stream`: 8 bytes as base64 | 200, the same 8 bytes |

Not run: a storage API with a credential.

## Out of scope

- Text and file bodies in `import postman`, and media upload in Google Discovery documents.
- XML bodies from a description.
