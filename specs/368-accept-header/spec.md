# Feature Specification: The operator sets the `Accept` header

**Feature Branch**: `fv/368-work` (issue AIProductLabs/instant-mcp#368)

**Created**: 2026-12-30

**Status**: Implemented

**Input**: "Instant MCP sends `Accept: application/json, */*;q=0.5` with a call. Some APIs answer an
error to that, and the configuration cannot change it."

The rules a user sees are in [`docs/configuration.md`](../../docs/configuration.md), "The Accept header".

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Call an API that refuses the default header (Priority: P1)

**Independent Test**: `npx vitest run test/accept-header.test.ts`.

**Acceptance Scenarios**:

1. **Given** `api.accept`, **Then** every operation is sent with it.
2. **Given** neither setting, **Then** the header is the one of before.

### User Story 2 - Ask one operation for another version or form (Priority: P1)

1. **Given** `operations.<id>.accept`, **Then** that operation is sent with it and no other is.
2. **Given** both settings, **Then** the operation's wins.

### User Story 3 - A value that cannot work is refused (Priority: P2)

1. **Given** a value that is not a list of media types, **Then** the configuration does not load, and
   the message does not quote it.

## Requirements *(mandatory)*

- **FR-001**: The header MUST be the first that is set of: `operations.<id>.accept`; what
  `response.files` and `response.stream` ask for; `api.accept`; the default.
- **FR-002**: A value MUST be a list of media ranges (RFC 9110, section 12.5.1) of at most 2048
  characters, without a line break.
- **FR-003**: The agent MUST NOT see the value or change it, and an API description MUST NOT set it.
- **FR-004**: `api.accept` MUST go with the login and the logout of `credentials.type: login` at the
  API's own origin, and to no other host.
- **FR-005**: Both MUST be refused with `api.mcp`, `api.graphql` and `api.soap`, and by `env --config`.
- **FR-006**: `api.headers` MUST keep refusing `Accept` and the other managed headers.

## Decisions

- **Fields of their own, not `Accept` in `api.headers`.** `api.headers` has no form for one operation,
  except in a `request`, and it wins over everything the executor sets, so there `Accept` would undo
  `response.files`. A field also has a check that knows what the header may be. The message for
  `api.headers.Accept` names the field.
- **An order, not a refusal, with `response.files` and `response.stream`.** `api.accept` is written for
  the API as a whole, and an operation with `files` asks for something else by name, so refusing the
  pair would make `api.accept` unusable for an API with one download. The operation's `accept` wins,
  because the API may refuse the list that `files` makes too.
- **The login has it too**, as it has `api.headers`: an API that refuses the default would refuse it.

## Run by hand

On 2026-12-30 the runtime of a build of this branch read `/uniprotkb/P05067?fields=accession` of
rest.uniprot.org, a public API without a key.

| Configuration | Result |
| --- | --- |
| Without the setting | 500 |
| `api.accept: application/json` | 200, with the entry |

## Out of scope

- Trying another `Accept` when the API answers an error.
- The headers of `init`, `fetch` and `refresh`, which download a description.
