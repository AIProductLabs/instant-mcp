# Feature Specification: Send file uploads (multipart/form-data)

**Feature Branch**: `fv/268-work` (issue AIProductLabs/instant-mcp#268)

**Created**: 2026-12-28

**Status**: Implemented.

**Input**: "An operation that requires `multipart/form-data` is skipped."

Earlier work: [267-form-bodies](../267-form-bodies/spec.md), which defines how fields become the
input schema.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Upload a file (Priority: P1)

**Independent Test**: `npx vitest run test/uploads.test.ts test/property/multipart.property.test.ts`.

**Acceptance Scenarios**:

1. **Given** an OpenAPI 3.0, 3.1 or Swagger 2.0 operation with a multipart body, **Then** a file
   field is an object with `filename`, `content` and `encoding`, and a call sends each field as a
   part with the content type its `encoding` says.
2. **Given** any file name, content type or content, **Then** the body has exactly the parts that
   were given, or the call is refused and nothing is sent.
3. **Given** a body over `http.maxUploadBytes`, **Then** the call is refused with the limit and the
   setting's name, and nothing is sent.
4. **Given** an entry without `allowWrite`, **Then** the upload is not a tool.

## Requirements *(mandatory)*

- **FR-001**: A tool MUST NOT take a path or a URL for a file. The content is in the arguments.
- **FR-002**: The size of the whole body MUST be bounded by the configuration, and checked before
  a file is decoded.
- **FR-003**: A field name, a file name and a content type MUST be written only when they need no
  escaping. A value MUST NOT add a header or a part.
- **FR-004**: The boundary MUST be random and MUST NOT occur in what is sent.
- **FR-005**: What the description does not define MUST NOT be guessed.

## Decisions

- **The default limit is 1 MiB, for the whole body.** The content passes through the model's
  context, as base64 a third longer, so an agent rarely sends more than some hundred kilobytes. One
  number bounds each file, their total, and the headers of many small parts. A larger limit helps
  only a program that calls the tools itself, and the transports have limits of their own: 4 MiB
  for a request over HTTP, 10 MiB for a message over stdio.
- **A single binary body (`application/octet-stream`) is not included.** It has no file name and no
  fields, so its input would be another shape. It needs a decision of its own.
- **`encoding` is required** in the argument. With a default, base64 sent without it would be
  uploaded as text, and nobody would notice.
- **Base64 is read strictly**: standard alphabet, padding, no line breaks. A lenient decoder drops
  what it does not know, and the file would not be the one that was given.
- **A file name with a quote, a backslash or a slash is refused**, not escaped: servers read the
  escaped forms differently.
- **The content type**: when the description names one, it is sent and the agent is not asked. When
  it names several or a range, the agent must choose. When it names none, the agent may give one,
  and the default is `application/octet-stream`. That type itself in `contentMediaType`, without a
  parameter, counts as none: generators write it for a file of any type. `multipart/*` and `message/*` are refused, since
  their content is read as parts.
- **What a file is**: `format: binary` in every version; in 3.1 also `contentMediaType` other than
  JSON, and a schema that says nothing. A string with a `contentEncoding` is left out: it needs a
  `Content-Transfer-Encoding` header, which RFC 7578 deprecates.
- **An object is one part of JSON, and a list one part for each item**, the defaults of the
  specification. A list in a list has none. Text whose content type is JSON is left out: it could
  mean JSON text or a string to encode.
- **`style` and `explode`** apply in 3.1 and not in 3.0, as each version says. Generators write
  `style: form` next to a file, so a file ignores it.
- **A file and an object in one field** cannot be told apart in the arguments: the first declared
  stays, with a warning.
- **The order of preference** is JSON, `+json`, a URL-encoded form, multipart. Multipart comes
  before a URL-encoded form when it takes a file, which the other cannot carry.
- **Text is UTF-8.** A `charset` other than that is not converted: a text or JSON field is left out,
  and a file must be given as base64.
- **A rule about a value that can be a file** (`enum`, `const`, `not`, `if`, `required` and the
  like) is about the original string. It is left out for a file, with a warning, and stays for text
  where the field also takes text. What stays for a file is its place in alternatives and lists, and
  how many a list has.
- **`allOf` is read as a whole**: when any part of it says a string is a file, the field is one, and
  what the others say of the string is dropped. So are conditions around a file in its
  field, and in the body what a condition or a pattern says of a file. An `if` that depends on a file
  is dropped with its `then` and `else`. Each is a warning, and other fields keep their rules. `contains` in a list of files is read as a file, and in a tuple with files
  the field is left out.
- **A part header the description requires** is not supported, and the field is left out.

## Run against a real API

2026-12-28, a build of this branch over stdio against Swagger's public sandbox,
`https://petstore.swagger.io/v2`, with its published Swagger 2.0 description, operation
`uploadFile`:

| Call | Result |
| --- | --- |
| `note.txt` as text, 14 bytes with line breaks and `--x--`, and `additionalMetadata` = `a "quoted" note` | 200, `additionalMetadata: a "quoted" note`, `Uploaded note.txt, 14 bytes` |
| `pixel.png` as base64, 70 bytes | 200, `Uploaded pixel.png, 70 bytes` |
| file name `../etc/passwd` | refused, nothing sent |
| the text `/etc/passwd` in place of the file | refused, nothing sent |
| 1048577 bytes | refused, nothing sent |

The sandbox reports names and sizes, not content. That content arrives byte for byte is checked by
the tests, with a reader written from the RFCs.
