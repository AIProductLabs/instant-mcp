# Feature Specification: A limit of calls per minute

**Feature Branch**: `fv/219-work` (issue AIProductLabs/instant-mcp#219)

**Created**: 2026-12-13

**Status**: Implemented

**Input**: "An agent in a loop can send many calls in a short time. Instant MCP limits the time and
the size of one request, and has no limit for how many there are."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Protect an API from an agent in a loop (Priority: P1)

An operator writes `http.maxCallsPerMinute: 60`. The agent is told when it is over the limit, and
the API receives nothing more until there is room.

**Independent Test**: `npx vitest run test/call-limit.test.ts test/executor/call-limit.test.ts`

**Acceptance Scenarios**:

1. **Given** a limit of 3, **When** a fourth call is made in the same minute, **Then** no request is
   sent, and the tool error says in how many seconds to try again. After that time a call works.
2. **Given** a limit of 3, **When** ten calls are made at the same moment, **Then** three are sent.
3. The same over stdio and HTTP, in direct and in search mode, and with `api.mcp`.

### User Story 2 - See that the limit was reached (Priority: P2)

The log has each refused call with the errorCode `call-limit`, and `stats` counts them apart.

### User Story 3 - A wrong value is refused (Priority: P1)

The server does not start, and the error names `http.maxCallsPerMinute`.

## Requirements *(mandatory)*

- **FR-001**: `http.maxCallsPerMinute` is optional, an integer from 1 to 10000, with no default.
  Without it nothing changes.
- **FR-002**: No 60 seconds, wherever they begin, have more counted calls than the limit.
- **FR-003**: The limit is for the runtime, so for the process and all its callers together.
- **FR-004**: Room is taken in one step, before anything is awaited or sent: the credential's token
  request and, with `api.mcp`, the comparison with the pin included.
- **FR-005**: A call counts from when its request leaves. A call to an API that ends before that
  gives its room back. With `api.mcp` a call that was let through counts in every case but a missing
  credential, because a comparison or a handshake may have been sent for it.
- **FR-006**: A repeat that Instant MCP makes itself counts. Without room it is not sent, and the
  call ends with `call-limit`. A redirect is part of its request.
- **FR-007**: Not counted: `tools/list`, the search tools, and a call refused before a request.
- **FR-008**: The refusal is a tool error with a fixed text: the limit and the seconds to wait.
  There is no queue.
- **FR-009**: The log entry has the outcome `rejected` and the errorCode `call-limit`. `stats` has
  `errors.callLimit`, and a column when it is not zero.
- **FR-010**: `env --config` refuses a file with the setting: no variable states it, and a hosted
  server without it would have no limit.

## Out of scope

- A limit for each operation or person, a limit several processes share, and `Retry-After`.

## Success Criteria *(mandatory)*

- **SC-001**: Each acceptance scenario has a test.
- **SC-002**: The tests that existed before pass, with `callLimit: 0` added to what `stats` reports.
