# Feature Specification: Bounded API executor with argument validation and origin pinning

**Feature Branch**: `fv/6-work` (issue AIProductLabs/instant-mcp#6)

**Created**: 2026-12-06

**Status**: Implemented

**Input**: "MVP 5/7: Validate tool arguments against the operation's input schema, build the request
from the configured base URL and path template only, send it through a bounded `HttpClient` with
destination checks, resolve credentials at invocation time, and map the response to an MCP tool
result."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Call an allowlisted operation (Priority: P1)

An agent calls a tool with arguments. The runtime validates them, sends one request to the
configured upstream, and returns the status, content type, and body.

**Independent Test**: `test/executor/executor.test.ts` against a local HTTP server.

**Acceptance Scenarios**:

1. **Given** valid path, query, and header arguments, **When** the tool is called, **Then** the
   upstream receives `baseUrl + path` with encoded values, and the result shows status, content
   type, and body.
2. **Given** arguments that fail the input schema (unknown key, wrong type, missing required),
   **When** the tool is called, **Then** a tool error names the problem and no request is sent.
3. **Given** a 4xx or 5xx response, **When** the tool is called, **Then** the result is a tool error
   that still includes the status and body.

### User Story 2 - Tool arguments cannot redirect requests (Priority: P1)

**Independent Test**: `test/executor/request.test.ts` and the redirect and destination tests in
`test/executor/executor.test.ts`.

**Acceptance Scenarios**:

1. **Given** a path argument containing `/`, `\`, or `..`, **When** the tool is called, **Then** it
   is rejected without a request.
2. **Given** path or query values such as `@evil.test:80` or `http://evil.test/`, **When** the tool is
   called, **Then** they are percent-encoded and the request stays on the configured origin.
3. **Given** a redirect to another origin or outside the base path, **When** the tool is called,
   **Then** it is refused and the other host is never contacted.
4. **Given** an upstream that resolves to a private, loopback, link-local, or metadata address,
   **When** `http.allowPrivateNetwork` is false, **Then** the request is refused before connecting.

### User Story 3 - Bounded and secret-safe execution (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a slow upstream, **When** `http.timeoutMs` passes, **Then** the call fails with
   `timeout`.
2. **Given** a body larger than `http.maxResponseBytes`, **When** it is read, **Then** it is cut at the
   limit and the result says it was truncated.
3. **Given** a write whose connection fails, **When** the tool is called, **Then** exactly one request
   was sent.
4. **Given** a configured credential, **When** the tool is called, **Then** it is read from the
   environment at that moment, sent upstream, and absent from the result and logs.

### Edge Cases

- A header argument with the same name as the credential header is overridden by the credential.
- A 303 (and a 301/302 after POST) turns into a GET without a body, as in the Fetch standard.
- Binary response bodies are summarized, not returned.
- An input schema that ajv cannot compile becomes a tool error, not a crash.
- An optional parameter with a style the executor cannot serialize (`deepObject`, `spaceDelimited`,
  `pipeDelimited`, `label`, `matrix`, ...) is dropped at load time with an
  `unsupported-parameter-style` warning; a required one skips the operation.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Tool arguments MUST be grouped as `{ path, query, header, body }` and validated with a
  JSON Schema 2020-12 validator (ajv) before any request. No group accepts unknown keys. There is no
  URL, host, or origin argument.
- **FR-002**: `NormalizedParameter` MUST carry `style` and `explode`, defaulted per OpenAPI (query:
  `form`, explode true; path and header: `simple`, explode false). Parameters MUST be serialized
  per those settings.
- **FR-003**: Path values MUST be percent-encoded; values containing `/`, `\`, `..`, or control
  characters, and empty values, MUST be rejected. The final URL MUST equal the configured origin
  plus base path plus the expanded template, unchanged by URL parsing.
- **FR-004**: Header values MUST be printable ASCII without line breaks.
- **FR-005**: Outbound HTTP MUST go through an `HttpClient` interface. The default client MUST
  enforce the timeout over the whole exchange, cap the body size, not follow redirects, not retry,
  and refuse blocked addresses inside the DNS lookup used for the connection.
- **FR-006**: The executor MUST follow at most 5 redirects, and only within the configured origin
  and base path. Requests MUST NOT be retried.
- **FR-007**: Credentials MUST be resolved through a `CredentialProvider` (environment by default)
  at invocation time and MUST NOT appear in results or logs.
- **FR-008**: Logs MUST contain only operation id, method, path, status, outcome, error code,
  duration, and size; never headers, bodies, or query strings.
- **FR-009**: A `CacheProvider` interface with a no-op default MUST exist.

## Success Criteria *(mandatory)*

- **SC-001**: Every rejection path above has a unit test, and `npm test` passes.
- **SC-002**: No test observes a request on any origin other than the configured one.
