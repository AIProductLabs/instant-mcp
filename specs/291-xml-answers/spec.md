# Feature Specification: Return an XML answer as JSON, when asked

**Feature Branch**: `fv/291-work` (issue AIProductLabs/instant-mcp#291)

**Created**: 2026-12-28

**Status**: Implemented

The design is [269-describe-by-hand](../269-describe-by-hand/spec.md), "Converting XML", with its
user story 3 and FR-009. This document records what that design left open. The rules a user sees are
in [`docs/configuration.md`](../../docs/configuration.md), "An XML answer as JSON".

## Decisions

1. **The result includes the root element**, so a path starts with its name.
2. **Names that are equal once prefixes are dropped** become an array, for attributes as for
   elements. Nothing is lost silently.
3. **White space** in an element without children is kept. Between child elements it is dropped
   when there is nothing else.
4. **The first bytes come before `Content-Type`** for the character set, as RFC 7303 says of a byte
   order mark. A declaration of UTF-16 that can be read one byte at a time is wrong, and the answer
   is then read as UTF-8. An unknown character set is a reason not to convert, and so are bytes that are not valid in it.
5. **A converted answer has the content type `application/json`** in the result, so that the agent
   is not told that JSON is XML. No line is added for the conversion alone.
6. **An answer that stays text** keeps `maxBytes`, as a body that is not valid JSON does. The note
   gives a fixed reason and never quotes the parser, whose messages can hold text of the answer.
7. **A secret is found however XML writes it.** Each character can be written as it is, by name or
   by number, so with the option on the references are read before the secret is looked for. An
   answer that stays text would show it otherwise.
8. **Refused with `api.mcp` and `api.graphql`**, at load: neither answers in XML.
9. **`validate` compares no path** of an operation with the option: a description says what the
   JSON answer is, not what the converted one is.

## User Scenarios & Testing *(mandatory)*

1. **Given** an answer with one `item` and `select: [order.item[]]`, **Then** `item` is an array.
2. **Given** a `DOCTYPE`, an unknown entity, 65 levels, an unknown character set or an answer cut at
   the limit, **Then** it is text with a note, and nothing is loaded.
3. **Given** ISO-8859-1 in the `Content-Type` or in the declaration, **Then** `é` is `é`.
4. **Given** a credential written with a character reference, **Then** the JSON has `[REDACTED]`.
5. **Given** no `xmlToJson`, **Then** the answer is the same text as before, and the parser is not
   loaded.

## Requirements *(mandatory)*

- **FR-001**: XML answers MUST be converted only with `xmlToJson: true`, only with a 2xx status.
- **FR-002**: A `DOCTYPE` MUST be refused, and elements MUST NOT nest more than 64 deep.
- **FR-003**: Secrets MUST be redacted before the conversion and again after it.
- **FR-004**: The parser MUST be loaded only when an XML answer is to be converted.

## Not included

- XML request bodies. Lists known from a schema (#271): the reader takes the rule for lists as an
  argument, so that issue can pass its own.
