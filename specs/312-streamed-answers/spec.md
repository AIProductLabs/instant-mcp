# Feature Specification: Read an answer that arrives as a stream

**Feature Branch**: `fv/312-work` (issue AIProductLabs/instant-mcp#312)

**Created**: 2026-12-29

**Status**: Implemented

**Input**: "Some request-and-reply APIs send the reply in pieces: server-sent events
(`text/event-stream`) or one JSON value per line (`application/x-ndjson`)."

The rules a user sees are in [`docs/configuration.md`](../../docs/configuration.md), "An answer that
arrives as a stream".

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The agent gets what a stream has sent (Priority: P1)

**Independent Test**: `npx vitest run test/streamed-answers.test.ts`.

**Acceptance Scenarios**:

1. **Given** a stream that the API closes, **Then** the result is a JSON list of all its items.
2. **Given** a stream that never ends, **Then** the call returns at the first limit with the items so
   far and a note, and the connection is dropped.
3. **Given** a stream that breaks, **Then** the items so far are returned as an error, and the request
   was sent once.
4. **Given** an item over the size limit, **Then** it is left out and the items before it are returned.
5. **Given** a credential split between two pieces of the connection or two items, **Then** it is
   redacted.

## Requirements *(mandatory)*

- **FR-001**: A successful answer MUST be read as a stream only for an operation with
  `response.stream`, and only in a media type of server-sent events or JSON lines.
- **FR-002**: Reading MUST end at the first of: the close, `endEvent`, `endData`, `maxItems`, `maxMs`,
  `http.timeoutMs`, `http.maxResponseBytes`.
- **FR-003**: At a limit the complete items MUST be returned, with a note that names the limit.
- **FR-004**: The items MUST be one JSON list, to which `select`, `omit` and `maxBytes` apply.
- **FR-005**: A request MUST NOT be sent again because its stream broke.
- **FR-006**: A secret MUST be redacted also when its parts are in several items, at the same place.

## Decisions

- **Off by default.** Without the option nothing changes, and a stream can fill an agent's context.
- **An event is its data.** Names and ids are left out, so that a path is `[].title` for both formats.
  APIs that name their events usually repeat the name in the data.
- **A limit is not an error, a break is.** The operator set the limit. After a break the agent has to
  know that the answer is not what the API meant to send, and it still gets the items.
- **`http.timeoutMs` returns items too.** It is an error only when no answer began.
- **The last item needs no line end after it** when the API closed the stream. The rule for
  server-sent events drops such an event; losing data without a word is worse here.
- **1000 items by default.** AI APIs send a few characters in each, so 100 would cut most answers.
- **Redaction between items reads the values at the same place as one text.** That is how an API that
  sends a text in pieces sends it. The first part becomes `[REDACTED]` and the others lose theirs.
  Numbers count, because a part of only digits reads as one.
- **The end markers are the operator's.** `[DONE]` is not recognised unless it is named.

## Known limits

- A credential of which only the first part arrived before a limit is not recognised. The same is true
  of a body cut at `http.maxResponseBytes`.
- Lines of JSON that an API labels `application/json` are not a stream: they are returned as text.

## Run by hand

On 2026-12-29 a build of this branch was served over stdio.

| Call | Result |
| --- | --- |
| stream.wikimedia.org, `/v2/stream/recentchange`, `maxItems: 5` | five items after 0.3 seconds, and the note |
| lichess.org, `/api/games/user/{user}`, `max: 2` (`application/x-ndjson`) | both games, no note |

## Out of scope

- Subscriptions that stay open, and continuing a stream from an event id.
- Handing items to the agent while the call runs.
