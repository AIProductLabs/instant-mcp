# Feature Specification: Return chosen response headers

**Feature Branch**: `fv/306-work` (issue AIProductLabs/instant-mcp#306)

**Created**: 2026-12-28

**Status**: Implemented

**Input**: "Of an answer's headers, only `Content-Type` is returned. Some APIs put what the agent needs
next in a header."

The rules a user sees are in [`docs/configuration.md`](../../docs/configuration.md), "Response headers".

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The agent reads the next page (Priority: P1)

**Independent Test**: `npx vitest run test/response-headers.test.ts`.

**Acceptance Scenarios**:

1. **Given** `response.headers: [Link]` and an answer with `Link`, **Then** the result has the header,
   and no request is made to the address in it.
2. **Given** a header that is not listed, **Then** the result does not have it.
3. **Given** `Set-Cookie` or a header that carries a credential in the list, **Then** the configuration
   is refused.
4. **Given** a listed header that repeats the credential, **Then** the credential is redacted.
5. **Given** an error response with a listed `Retry-After`, **Then** the result has it.

## Requirements *(mandatory)*

- **FR-001**: Only headers in the operation's `response.headers` MUST be returned, besides
  `Content-Type`. The default is none.
- **FR-002**: `Set-Cookie`, headers whose name says that they carry a credential, and the header of
  `credentials.header` MUST be refused when the configuration is loaded.
- **FR-003**: A value MUST be redacted, cut to one line without hidden characters, and limited to 4096
  characters.
- **FR-004**: No address in a header MUST be requested because it is there.

## Decisions

- **`Link` is returned as the API sent it**, not as the query parameters that the operation accepts.
  - The agent chooses the arguments of the next call, and they are checked as for any call. The address
    itself cannot be used, so leaving it out would protect nothing.
  - The next page is not always a query parameter of the same operation. GitHub's `Link` even has
    another path than the call had.
  - The previous and last page stay readable, and one rule covers every header.
- **Errors have them too**, unlike the rest of `response`: `Retry-After` comes with a 429 or a 503.
- **Credentials are refused by name**, with the list that the Postman import uses and the names that
  only answers have. `X-Next-Page-Token` can be listed: a name is not refused for ending in `token`.
  A secret in a header with an unusual name is the operator's to leave out, and the reference says so.
- **4096 characters**, because a `Link` with four addresses and long cursors is over 1000. The value is
  redacted before it is cut, so that no part of a credential is left at the end.
- **`Content-Type` is refused in the list**: it is always returned.
- **The name is shown as the operator wrote it.** A header that is not in the answer has no line.
- **Not with `api.mcp` or `api.graphql`**, whose headers belong to the protocol.
- **The library** gets `headers` beside `contentType`.

## Run by hand

On 2026-12-28 a build of this branch was served over stdio, with the configuration of
[the guide](../../docs/how-to/follow-pages.md).

| Call | Result |
| --- | --- |
| api.github.com, tags of `expressjs/express`, `page: 1` | `Link` with `page=2` as `rel="next"` |
| The same with `page: 2`, read from that header | the next two tags, and `Link` with `page=3` |

## Out of scope

- Following a page, or joining pages.
- Waiting for `Retry-After`.
