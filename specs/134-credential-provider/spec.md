# Feature Specification: Resolve the upstream credential per call, behind one interface

**Feature Branch**: `fv/134-work` (issue AIProductLabs/instant-mcp#134)

**Created**: 2026-12-08

**Status**: Implemented.

**Input**: "The upstream credential is read once at startup from an environment variable and
applied to every request. That is all `bearer` and `header` credentials need, but it blocks every
credential that changes over time or differs by caller."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Nothing changes for a `bearer` or `header` credential (Priority: P1)

An operator with a `credentials` section of type `bearer` or `header` upgrades. The same
configuration starts the same server: the value is read from the same variable, sent in the same
header, checked at startup the same way, and redacted the same way.

**Independent Test**: the existing suite, with no change to a configuration file or to an
expected message.

**Acceptance Scenarios**:

1. **Given** an existing configuration, **When** a tool is called, **Then** the upstream request
   carries the same credential header as before.
2. **Given** the variable is unset when a tool is called, **Then** the result is
   `Error (credential-unavailable): the upstream credential is not available (environment variable NAME is unset or empty)`,
   and no request is sent.

### User Story 2 - A credential can differ by caller (Priority: P1)

A credential provider is asked once per upstream request and is told who the request is for: the
subject that inbound OAuth established. Over stdio, or with a shared inbound bearer token, there
is no subject.

**Independent Test**: `test/executor/credential-provider.test.ts`,
`test/transport/credential-subject.test.ts`.

**Acceptance Scenarios**:

1. **Given** a provider that returns a different token per subject, **When** two callers call the
   same tool, **Then** the two upstream requests carry different credentials.
2. **Given** an upstream that echoes the token it was sent, in its body and in a redirect path,
   **Then** each caller's token is redacted from that caller's result and log line.
3. **Given** a value the provider lists as secret that is not a header value, **Then** it is
   redacted too.
4. **Given** an inbound access token, **Then** only its subject reaches the provider; the token
   is never passed on.

### User Story 3 - A refused credential is renewed once, for a read (Priority: P2)

A credential that expires is refused by the upstream with `401`. The provider is told, and when
it says a new credential may work the request is repeated once. A write is never sent twice.

**Independent Test**: `test/executor/credential-provider.test.ts`, "retry after a 401".

**Acceptance Scenarios**:

1. **Given** a provider whose token changes after `invalidate`, **When** a read operation gets a
   `401`, **Then** it is sent once more with the new token, and the agent gets the second answer.
2. **Given** the same for a write operation, **Then** it is sent once, and the agent gets the
   `401`. The provider is still told, so the next call has the new token.
3. **Given** a second `401`, a provider without `invalidate`, an `invalidate` that returns false
   or fails, or a status other than `401`, **Then** nothing is sent again.

### User Story 4 - A credential that cannot be provided is a safe error (Priority: P2)

**Acceptance Scenarios**:

1. **Given** a provider that answers that it has no credential, or that throws, **Then** the
   result is a `credential-unavailable` tool error whose text is fixed, no request is sent, and
   nothing the provider said or threw is in the result or the log.

## Requirements *(mandatory)*

- **FR-001**: The executor MUST obtain the upstream credential only through `CredentialProvider`,
  once per upstream request it starts (the first, and a retry). It MUST NOT read the environment.
- **FR-002**: `bearer` and `header` MUST be implementations of the interface with unchanged
  behavior, configuration and startup checks.
- **FR-003**: The provider MUST be given the caller's subject when inbound authentication
  established one, and nothing else about the caller. The subject MUST be the verified value,
  exactly as issued: it is cleaned and cut only where it is written to the log.
- **FR-004**: Redaction for a request MUST use the header values the provider returned for it and
  the values the provider lists as secret for it, on every attempt.
- **FR-005**: After a `401`, the executor MUST call `invalidate` when the provider has one. It
  MUST retry at most once, only when `invalidate` returned true, and only for a read operation.
- **FR-006**: An unavailable credential MUST be reported with a message chosen by the executor
  from a closed set of reasons.
- **FR-007**: Every wait for the provider (`resolve` and `invalidate`, for a read and for a
  write) MUST count against the call's time budget and end when the call is cancelled, whether
  or not the provider honors the signal it is given. When `invalidate` has not answered by then,
  the call ends without a retry.
- **FR-008**: No credential type is added.

## Out of scope

- OAuth client credentials (#41), which becomes a new implementation of the interface.
- A log field that says a call was retried.
