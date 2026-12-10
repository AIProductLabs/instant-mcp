# Feature Specification: The upstream MCP client and a local test MCP server

**Feature Branch**: `fv/177-work` (issue AIProductLabs/instant-mcp#177)

**Created**: 2026-12-10

**Status**: Implemented.

**Input**: "Part of the build of #137 (MCP server as the upstream). Step 2 of 5. `HttpClient`
hands over a body as it arrives. The POST-only transport, the handshake, one session per process,
paged `tools/list`. The local test MCP server. Network-rule tests (private-network refusal, one
origin, no redirects, size and time limits) and the tests that no credential, session id or client
token appears in results, errors or logs."

Builds on [137-mcp-upstream](../137-mcp-upstream/spec.md) ("What is proxied", "When the upstream
requires a session", "Credentials", "Network rules", "Errors", "Testing") and its
[plan](../137-mcp-upstream/plan.md) ("Findings that change the design", "What the prototype did
not test"), and on [176-operation-kind](../176-operation-kind/spec.md).

## What this is

A client that Instant MCP can use to talk to one MCP server: list its tools, call one. And a local
MCP server for tests, with a switch for each way real servers differ.

Nothing uses the client yet. There is no configuration for an MCP upstream (#178) and no executor
that calls it (#179). So an operator and an agent see no change, and an existing configuration
loads none of this code. The client is reached only by the tests of this step.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A body is handed over as it arrives (Priority: P1)

An MCP server may answer with an event stream and leave it open. Waiting for the end of the body
would make every call last until the time limit.

**Independent Test**: `npx vitest run test/executor/node-http-client-open.test.ts`.

**Acceptance Scenarios**:

1. **Given** an answer whose body has not ended, **Then** the reader has the first piece, and
   closing drops the connection.
2. **Given** a body longer than `maxResponseBytes`, **Then** the reader is given that many bytes,
   the body ends, and it is marked as cut. A body of exactly the limit is not.
3. **Given** the time limit, **Then** it ends the wait for the headers and the reading of the body.
4. **Given** a private, loopback, link-local or metadata address, by literal or by name, and no
   `allowPrivateNetwork`, **Then** no connection is made.
5. **Given** a redirect, **Then** it is returned as it is.
6. **Given** `send`, **Then** it is unchanged, and so is every existing test.

### User Story 2 - The handshake, the session and the tool list (Priority: P1)

**Independent Test**: `npx vitest run test/mcp-upstream/client.test.ts`.

**Acceptance Scenarios**:

1. **Given** an upstream with or without a session, answering with JSON or an event stream,
   **Then** the tools are listed and a tool is called with one `POST` for each message to the
   configured URL, and no `GET`. An event stream may end its lines with LF, CRLF or CR; an
   answer is read as soon as its last byte arrived.
2. **Given** several calls, also at once, **Then** there is one handshake for the process. It
   offers no client capability.
3. **Given** a session id, **Then** it and the protocol revision are on every later request.
4. **Given** a list in pages, **Then** every page is read, in order, and each definition has the
   seven fields 137 names as they were sent, without `icons` and `_meta`. The upstream's
   `instructions` are in nothing the client returns.
5. **Given** a list with more than 200 pages, more than 5000 tools, more bytes than the limit, a
   page or a name twice, **Then** it is an error and not a shorter list.
6. **Given** an upstream that forgot the session, **Then** the handshake is done again once, and
   the request is sent again only if it is a read. A write fails with `upstream-session-ended`,
   does not run, and the next call finds the new session.
7. **Given** a 401, **Then** the credential provider is told; a read is sent again once if the
   provider has a new credential, and a write never is.
8. **Given** a cancelled call, **Then** the request is dropped and the upstream is told once.
9. **Given** shutdown, **Then** every exchange that is under way is dropped (a call, a handshake,
   a notification), nothing more is sent for them, and the session is ended with `DELETE` within
   one second. A 405 is accepted.
10. **Given** an upstream that answers the handshake with a revision the SDK does not speak,
    **Then** the error is `upstream-protocol` and names both.

### User Story 3 - The network rules hold (Priority: P1)

**Independent Test**: `npx vitest run test/mcp-upstream/network.test.ts`.

**Acceptance Scenarios**: each rule with its allowed and its refused case.

1. **A private address**: refused without `http.allowPrivateNetwork`, for the list and for a call,
   with no request made; reached with it.
2. **One destination**: whatever the arguments are (a URL, a host, header names), every request
   goes to the configured URL and a second server receives nothing.
3. **Redirects**: a 307 or 308 to the same origin is followed, at most five times, with the
   credential. To another origin, another port, another scheme, with user info, or with a status
   that turns the `POST` into a `GET` (301, 302, 303), it is `redirect-refused`, and nothing is
   sent to the other address.
4. **Size**: an answer within `http.maxResponseBytes` is returned; a longer one is
   `response-too-large` and the connection is dropped.
5. **Time**: an answer within `http.timeoutMs` is returned; a slower one is `timeout`. The limit
   covers the credential, the handshake and every page of a list. For a write the message says
   the tool may have run.

### User Story 4 - Secrets stay out (Priority: P1)

**Independent Test**: `npx vitest run test/mcp-upstream/secrets.test.ts`.

**Acceptance Scenarios**:

1. **Given** an upstream that says the credential and the session id back, in a result, a tool's
   failure, a JSON-RPC error, structured content or a definition, **Then** what the client returns
   or throws has `[REDACTED]` in their place.
2. **Given** each kind of failure, **Then** the error (message, stack, properties) has neither,
   and nothing is written to the console or the standard streams.
3. **Given** a call made inside a request that carried a client's token, **Then** no request to
   the upstream has that token in a header, the body or the URL.

## Requirements *(mandatory)*

- **FR-001**: The outbound HTTP boundary MUST be able to hand over a body as it arrives, under the
  destination checks, the time limit and the size limit of `send`, without following a redirect.
  `HttpClient` and `send` MUST NOT change.
- **FR-002**: Every request to an MCP upstream MUST be made in one place, through that boundary,
  to the configured URL. No `GET` MUST be sent. The one `DELETE` ends a session at shutdown.
- **FR-003**: The URL MUST be `https` with a host and an optional port and path, without user
  info, query or fragment; `http` only with `http.allowPrivateNetwork`.
- **FR-004**: The protocol MUST be the SDK's client. It MUST declare no client capability, and
  MUST send no request other than `initialize`, `tools/list` and `tools/call`.
- **FR-005**: The handshake MUST be done once for the process, on the first request that needs
  it, and shared by the calls that wait for it. One that failed MUST NOT be kept.
- **FR-006**: A session id MUST be sent on every later request, MUST be redacted like the
  credential, and MUST NOT appear in an error. When the upstream answers 404 or 400 to a request
  that carried it, the handshake MUST be done again once, and the request sent again only if it
  is not a write.
- **FR-007**: The credential MUST come from `CredentialProvider` for every request. After a 401
  the provider MUST be told, and only a read MAY be sent again, once.
- **FR-008**: A redirect MUST be followed only with status 307 or 308, to the origin of the
  configured URL, without user info, at most five times.
- **FR-009**: One time limit (`http.timeoutMs`) MUST cover everything a call does. An answer MUST
  be read up to `http.maxResponseBytes` plus 64 KiB; a longer one MUST be `response-too-large`.
- **FR-010**: The tool list MUST be all pages or an error: at most 200 pages, 5000 tools and
  `maxListBytes` (default 5 MiB) in total.
- **FR-011**: Failures MUST be an `UpstreamError` with a code from 137, "Errors", and fixed text.
  Text of the upstream MAY appear only in `upstream-error`: one line, at most 200 characters,
  cleaned and redacted. The body of an HTTP refusal MUST NOT be read.
- **FR-012**: The client MUST write no log line.
- **FR-013**: A local test MCP server MUST be in `test/helpers`, built on the SDK, with the
  switches 137 lists under "Testing".
- **FR-014**: Each rule of User Stories 3 and 4 MUST have a test of the allowed and of the refused
  case, and the new directories MUST have coverage floors.

## Decisions

1. **The code that imports the SDK is in `src/transport/upstream`, not in `src/mcp-upstream`.**
   137's plan proposes one directory. The lint rule of the agent-protocol boundary allows the SDK
   only under `src/transport` and `src/cli`, and says to move code there and not to add a
   directory to the rule. So `src/mcp-upstream` holds what knows no SDK: the interface
   (`UpstreamClient`), the errors, the URL check, the event-stream reader, redaction, and the code
   that makes requests. `src/transport/upstream` holds the SDK's client and the transport under
   it. The executor of #179 depends on the interface.
2. **`StreamingHttpClient` is a second interface beside `HttpClient`.** Adding `open` to
   `HttpClient` would break every test that writes one by hand with `send` alone. The upstream
   client asks for the wider one; `NodeHttpClient` is both.
3. **A redirect to the same origin that keeps the request is followed.** The issue's list says
   "no redirects"; 137 ("Network rules") says a 307 or 308 to the same origin is followed, at most
   five times, and any other is refused. 137 is what was reviewed, and it is what is built. The
   HTTP client itself follows none.
4. **"The upstream forgot the session" is a 404 or a 400 to a request that carried a session
   id.** 137 says "404 for the session, or 400 because it does not know the client". The second
   cannot be read from a status. With a session id sent, both mean it; without one, a 400 or a 404
   is an HTTP error. An upstream that answers 400 to one malformed call inside a live session
   therefore costs one more handshake, and a write gets `upstream-session-ended` where
   `upstream-http` would be truer. Nothing is sent twice that should not be.
5. **The credential provider is asked without a subject.** 137 leaves a session for each person
   out of the first version: one session and one credential for the deployment. Passing a
   caller's subject would let a per-person provider put two people's credentials into one
   session.
6. **The tool list is read loosely, and the SDK's `listTools` and `callTool` helpers are not
   used.** The SDK's schema drops members it does not know and fails the whole list for one tool
   with a wrong schema; the pin of #178 covers a definition "as received", and one bad tool that
   is not listed must not hide the others. The helpers also compile every output schema the
   upstream sends and check results against it. The client calls `request` with a schema of its
   own for the list, and the SDK's schema for a tool result.
7. **Secrets are redacted where the client returns and throws**, in every string of a result and
   of a definition, the names of members included, in the forms `encodedForms` knows. There is no
   shortest secret: an upstream that assigns a session id of one character will find that
   character replaced in its own text.
8. **The limits of a call travel beside the SDK's client** (`AsyncLocalStorage`), because its
   `request` takes none. When a request fails in the transport, the transport keeps the reason
   for the caller and gives the SDK an answer for the request, so that the SDK forgets it; a
   rejected `send` would leave its handler behind for the life of the connection.
9. **The handshake has limits of its own.** A caller that gives up, or runs out of time, stops
   waiting; the handshake goes on for the others.
10. **The upstream is told a fixed reason for a cancelled request** (`cancelled`). The SDK would
    send whatever the caller's signal carries.
11. **Fixed bounds**: 64 KiB beyond `http.maxResponseBytes` for the message around a result;
    1 MiB for a handshake's answers; 5 seconds for a message nobody waits for; 1 second for the
    `DELETE`.

## Not done

- No configuration, source or executor: nothing calls the client (#178, #179).
- A result is returned as the upstream gave it, with secrets redacted. Turning it into text,
  dropping images and links, cutting it at the size limit, and making a tool result of an
  `UpstreamError` are #179.
- The fingerprint, the check against the pin, and `definition-changed` (#178, #179).
- The log line of a call, which the executor writes (#179). The client writes none.
- The client's token through the whole server: here a call is made inside a request's context and
  the requests to the upstream are read. The test through `serve` with inbound authentication
  needs the executor (#179).
- Every upstream in these tests is the SDK's own server, or a handler written for the test. A
  real third-party server is #180.
- An upstream that speaks only revision 2026-07-28 is refused; the SDK here does not speak it.
