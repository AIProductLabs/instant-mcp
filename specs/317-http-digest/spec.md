# Feature Specification: Sign in with HTTP Digest, and a decision on NTLM and Kerberos

**Feature Branch**: `fv/317-work` (issue AIProductLabs/instant-mcp#317)

**Created**: 2026-12-30

**Status**: Implemented

**Input**: "Devices, cameras, and older enterprise services often ask for HTTP Digest. Internal
Windows services, many of them SOAP or OData, ask for NTLM or Kerberos."

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Call an API that asks for HTTP Digest (Priority: P1)

An operator writes `credentials: { type: digest, username: my-account, env: API_PASSWORD }`. Every
tool call is signed in with an answer to the server's challenge (RFC 7616).

**Independent Test**: `npx vitest run test/executor/digest-credentials.test.ts`.

**Acceptance Scenarios**:

1. **Given** the right password, **Then** the call succeeds, and the password is in no request.
2. **Given** a wrong password, **Then** the agent gets the API's `401` after two requests.
3. **Given** a nonce that became old, **Then** a read is repeated once with the new one.
4. **Given** a server that changes to Basic, **Then** the call ends with an error that says so, and
   nothing is sent in answer.

### User Story 2 - A write is sent once (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a write with a body, **Then** the first request has no body and no credential, and the
   body is sent once, signed.
2. **Given** a first request that is not answered with `401`, **Then** the body is not sent, and the
   error gives the status.

### User Story 3 - A device that knows MD5 only (Priority: P2)

**Acceptance Scenarios**:

1. **Given** a server that offers MD5 only, **Then** the call fails and the message names
   `credentials.allowMd5`.
2. **Given** `allowMd5: true` and a server that offers both, **Then** SHA-256 is used.

## Requirements _(mandatory)_

- **FR-001**: `credentials.type: digest` takes the username from exactly one of `username`,
  `usernameEnv` and `usernameKeychain`, and the password from exactly one of `env` and `keychain`.
- **FR-002**: The password is never sent, in any form that gives it back. A challenge that is not
  Digest is never answered.
- **FR-003**: A challenge with SHA-256 is used wherever it is in the list. One with MD5, or without
  an algorithm, which means MD5, is used only with `allowMd5: true`.
- **FR-004**: `qop=auth` is supported, with `SHA-256`, `SHA-256-sess`, `MD5` and `MD5-sess`, and so
  are `userhash` and a username that is not ASCII. The form without `qop` (RFC 2069) is accepted
  with MD5 only.
- **FR-005**: The first request of a handshake has the method and the address of the call, without
  its body, without the headers that describe the body, and without a credential.
- **FR-006**: A write always starts with a handshake of its own, and its body is sent at most once
  for each address: a redirect that keeps the body (307, 308) starts a new handshake.
- **FR-007**: A read uses the last accepted challenge again. When that is refused it is answered once
  more with the challenge of the refusal, whether or not the server says `stale`.
- **FR-008**: A first request that is answered with anything but `401` is the answer when the call
  has no body. When it has one, the call ends with an error.
- **FR-009**: The handshake shares the time limit of the call, and counts as one call for
  `http.maxCallsPerMinute`.
- **FR-010**: Redacted: the password, the `Authorization` header, the hash in it, and a username that
  came from a variable or the keychain. Of a challenge, a message has the names Basic, Bearer, NTLM
  and Negotiate at most.
- **FR-011**: It works for an API, GraphQL (with introspection) and SOAP. It is refused with
  `api.mcp`, and in a list of credentials.

## Decisions

### MD5 needs an explicit choice

Whoever sees one exchange can try passwords against it, and with MD5 far faster than the password
deserves. A server, or someone in between, could also offer MD5 to get such an exchange. So MD5 is
never used silently. Many devices offer nothing else, so it is one line, and the error names it.

### NTLM and Kerberos are not built

**Decision**: neither `NTLM` nor `Negotiate` (Kerberos) is a credential type, and neither is planned.

- **They sign in a connection.** RFC 4559 attaches the sign-in to the connection the handshake was on.
  Instant MCP opens a connection for each request, checks its address there, and shares none between
  callers. A signed-in connection that is kept would need rules for who may use it.
- **NTLM is being retired.** Microsoft no longer develops it, has removed NTLMv1 from Windows 11 24H2
  and Windows Server 2025, and plans to disable NTLM by default
  ([FAQ](https://techcommunity.microsoft.com/blog/windows-itpro-blog/retiring-ntlm-frequently-asked-questions/4550522),
  [deprecated features](https://learn.microsoft.com/en-us/windows/whats-new/deprecated-features-resources)).
  It also needs MD4, which OpenSSL 3 does not offer by default.
- **Kerberos needs the system's tickets.** They are reached through GSSAPI or SSPI, which means a
  native module, and a container needs a keytab and a realm configuration. This package has no native
  module, and the credential would be the process's identity, not one the configuration names.

**What to do instead**: turn on another sign-in at the service (Basic over HTTPS, or Digest), or put a
gateway in front of it that holds the Windows identity and takes a token.

**When to look again**: an operator has a service that offers Kerberos only and cannot put a gateway
before it. Kerberos alone would then be specified, outside the core. NTLM would not.

## Out of scope

- `init` and `serve --api` proposing the type from a description. They name the scheme.
- `SHA-512-256`, `qop=auth-int`, `Authentication-Info` (`nextnonce`, `rspauth`).
- A server that checks the body before it asks for a sign-in: see FR-008.

## Success Criteria _(mandatory)_

- **SC-001**: The examples of RFC 7616 (SHA-256 and MD5) and RFC 2069 give the published hashes.
- **SC-002**: Accepted, wrong password, an old nonce and a change to Basic are tested against a local
  server that checks the hash with its own code.
- **SC-003**: Configurations of the other types load and behave as before.
