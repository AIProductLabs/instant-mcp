# Feature Specification: Search-and-call mode for large APIs

**Feature Branch**: `fv/53-work` (issue AIProductLabs/instant-mcp#53)

**Created**: 2026-12-07

**Status**: Implemented, except the parts listed under "Not done here" in [plan.md](plan.md).

**Input**: "Every allowlisted operation becomes one tool, and each tool's definition is sent to the
agent up front. That is right for a handful of operations. For an operator who wants an agent to
reach a few hundred read operations of a large API (GitHub has about 1,300), the tool list alone
would fill much of the agent's context, and many clients cap the number of tools."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A large allowlist is served through three tools (Priority: P1)

An operator sets `tools.mode: search`. `tools/list` returns `search_operations`,
`describe_operation` and `call_operation`, whatever the size of the allowlist. The agent searches,
reads an operation's arguments, and calls it.

**Independent Test**: `validate` and `serve` on a configuration that allowlists every read operation
of `examples/nws/openapi.json` with `tools.mode: search`.

**Acceptance Scenarios**:

1. **Given** allowlists of 1, 40 and 400 read operations, **When** the mode is `search`, **Then**
   the tool list is the three tools each time.
2. **Given** an operation and arguments, **When** it is called through `call_operation`, **Then**
   the upstream request and the result are those of the operation's direct tool.
3. **Given** no `tools` section, **Then** the tool list and every call behave as before.

### User Story 2 - The allowlist is still the boundary (Priority: P1)

An operation that is not allowlisted is in no search result. `describe_operation` and
`call_operation` answer it with the error an unknown tool gets. The same holds for a write that is
allowlisted without `allowWrite`.

### User Story 3 - Writes keep their own approval (Priority: P1)

A write with `allowWrite: true` is listed by its own name in search mode, so a client that approves
per tool asks about each write. `call_operation` refuses it.

### User Story 4 - Operations used all the time stay tools (Priority: P2)

`tools.direct: [a, b]` keeps the named operations as tools beside the three.

### User Story 5 - The operator sees what each mode costs (Priority: P2)

`validate` prints the mode in use and the size of the tool list in each mode for the same
allowlist, and in search mode the operations behind `call_operation`.

## Requirements *(mandatory)*

- **FR-001**: `tools.mode` MUST accept `direct` (default) and `search`. Without it, tool listing and
  invocation MUST be unchanged.
- **FR-002**: In search mode `tools/list` MUST return the three tools, then each allowed write and
  each `tools.direct` operation as a tool of its own, and nothing else.
- **FR-003**: The three tools MUST read only the tool catalog, which holds only allowlisted
  operations that policy allows. Policy MUST be evaluated again on every search, description and
  call.
- **FR-004**: `describe_operation` and `call_operation` MUST answer an operation that is not
  reachable through them and is not a listed tool with the same error as a call to an unknown tool.
- **FR-005**: `call_operation` MUST run the operation through the same policy check, argument
  mapping and executor as the operation's direct tool.
- **FR-006**: `call_operation` MUST NOT run a write. A searchable operation MUST NOT be callable by
  its own name.
- **FR-007**: `tools.direct` entries MUST be operationIds listed under `operations`; anything else is
  a configuration error that does not echo the value.
- **FR-008**: The search MUST be deterministic text matching over names, summaries, paths and tags,
  with no model, no network call and no added dependency.
- **FR-009**: `validate` MUST print the mode in use and the size of the tool list in each mode, in
  text and in `--json`.
- **FR-010**: A search or a description MUST log one entry that carries neither the query nor any
  argument.
- **FR-011**: The trade-offs MUST be documented: no per-operation approval of reads, an extra step
  for the agent, and clients that already defer tool definitions (`docs/clients.md`).

## Out of scope

Semantic or embedding-based search, and changing the tool list during a session.
