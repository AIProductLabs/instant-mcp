# Feature Specification: XML request bodies

**Feature Branch**: `fv/290-work` (issue AIProductLabs/instant-mcp#290)

**Created**: 2026-12-28

**Status**: Implemented

**Input**: "Add `body.xml` to an operation's `request`, for services that take XML."

The design is [269-describe-by-hand](../269-describe-by-hand/spec.md), "XML bodies". This builds on
[289-describe-http-call](../289-describe-http-call/spec.md) and records what the design left open.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Call a service that takes XML (Priority: P1)

**Independent Test**: `npx vitest run test/described-xml.test.ts`.

**Acceptance Scenarios**:

1. **Given** the SOAP envelope of the design, **Then** the request has its elements in the order written,
   with the arguments as the text of `intA` and `intB`.
2. **Given** a value `</a><b>1</b>`, **Then** a reader finds it as the text of its element, and no
   element `b`.
3. **Given** a value with a control character or half a surrogate pair, **Then** the call is
   `invalid-arguments` and nothing is sent.
4. **Given** a list for an element, **Then** the element is repeated.

### User Story 2 - A mistake is explained (Priority: P1)

Startup fails and names the place, for every rule below. The same test file has one case for each.

### User Story 3 - Nothing changes for other configurations (Priority: P1)

JSON and form bodies are sent as before. Only the message for a `body` with no kind, or with two,
changed: it names `xml` too.

## Requirements *(mandatory)*

- **FR-001**: `body.xml` is a mapping with one key, the root element. A key is an element, `"@name"` an
  attribute, `"#text"` the text beside attributes. A list repeats the element.
- **FR-002**: Names MUST come only from the configuration and MUST be checked at load, with their
  prefixes. A namespace MUST be fixed text, since it is a part of the names it applies to.
- **FR-003**: Every value MUST be escaped: `&`, `<`, `>`, both quotes, tab and both line-break characters.
  A character outside XML 1.0's `Char` MUST be refused, at load in fixed text and otherwise at the call.
- **FR-004**: No declaration, DTD, comment, processing instruction or CDATA is written.
- **FR-005**: `contentType` is `application/xml` (the default), `text/xml` or a `+xml` type, with
  parameters. A `charset` other than UTF-8 is refused.
- **FR-006**: Fixed values are text. A number is refused with a message that asks for quotes, as in a form.
- **FR-007**: An object, a null, an empty list, a list inside a list, and a list for an attribute, for
  `"#text"`, for the root or for a list entry are refused: at load where the type says so, otherwise at
  the call.
- **FR-008**: The limits of a JSON body hold: 32 levels and 10,000 values.
- **FR-009**: No error repeats a value of the configuration.

## What the design left open

- **`"#text"` beside other elements is refused.** The design gives it a meaning beside attributes only.
- **An optional input in `"#text"`** leaves out the text and keeps the element, whose attributes were
  asked for. An input that is the whole value of an element leaves out the element.
- **No XML declaration.** XML without one is UTF-8. `text/xml; charset=utf-8` says so to a service that
  assumes another character set.
- **`__proto__`** is a valid XML name and is refused, as it is in every other mapping.

## Run by hand

On 2026-12-28 a build of this branch was served over stdio and called.

| Service | Call | Result |
| --- | --- | --- |
| `http://www.dneonline.com/calculator.asmx`, a public SOAP 1.1 calculator, no account; the configuration of the [guide](../../docs/how-to/describe-an-api-by-hand.md#a-service-that-takes-xml) | `add` with `a: 19`, `b: 23` | 200, `<AddResult>42</AddResult>` |
| httpbin.org, which answers with what it received | `text: "</text><b>1</b> & é"`, `id: "a\"b"`, `tags: [one, two]` | `<note id="a&quot;b"><text>&lt;/text&gt;&lt;b&gt;1&lt;/b&gt; &amp; é</text><tag>one</tag><tag>two</tag></note>`, as `application/xml` |
| httpbin.org | A text with the character U+0001 | Nothing sent: `invalid-arguments` |

Not run: a service with a credential, SOAP 1.2, and an MCP client in front.

## Out of scope

- XML answers as JSON (#291), a list of records, and reading a WSDL (#271).
