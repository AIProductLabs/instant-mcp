# Feature Specification: `invalidate` is told which credential was refused

**Feature Branch**: `fv/181-work` (issue AIProductLabs/instant-mcp#181)

**Created**: 2026-12-10

**Status**: Implemented.

**Input**: "Tell invalidate which credential was refused, and let a provider renew before expiry.
Part of the build of #136, step 1. Small, in `src/executor`; also useful to #41. No dependency on
the rest."

Earlier work: [134-credential-provider](../134-credential-provider/spec.md) defines the
interface and the rule for a repeat after a `401`.
[041-oauth-client-credentials](../041-oauth-client-credentials/spec.md) is the provider that
obtains tokens today. [136-per-person-upstream](../136-per-person-upstream/plan.md), "Findings
that change the design", 1 and 2, is where the two gaps were found, in a prototype.

## The problem

Three calls at once meet an upstream token that has expired. Each is answered `401`, and each
tells the provider. The first one makes the provider obtain a new token. The `401` of another
call arrives after that is done. The provider is told "a credential was refused" and cannot know
that it was the old one, so it obtains a new token again. With an issuer that ends the old token
with each new one (GitHub, for a person's token), the second new token ends the one the first
calls were just given.

The `oauth2-client-credentials` provider avoided this with a clock: a token obtained less than
five seconds ago was taken to be the replacement. That is a guess. A `401` that arrives six
seconds later is treated as a refusal of the new token.

The second gap is about writes. A write is never sent twice (spec 134), so a write that meets an
expired token returns its `401` to the agent. A provider whose credential expires has to replace
it before that, and every such provider needs the same rule for when.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A refused call does not replace a credential that was already replaced (Priority: P1)

**Independent Test**: `test/executor/credential-provider.test.ts`, "the provider is told which
credential was refused"; `test/executor/client-credentials.test.ts`, "a 401 from the API".

**Acceptance Scenarios**:

1. **Given** a read that the upstream answers `401`, **Then** `invalidate` is given the caller's
   subject, the signal, and the credential that request carried.
2. **Given** a write that the upstream answers `401`, **Then** `invalidate` is given the same, and
   the write is not sent again.
3. **Given** three reads sent with one expired token to an issuer that ends the old token with
   each new one, **Then** one new token is obtained and all three are answered.
4. **Given** an `oauth2-client-credentials` token that was replaced, **When** the `401` of a
   request that carried the old one arrives a minute later, **Then** no token is asked for and
   the read is repeated with the token held.
5. **Given** a request to an MCP upstream that is answered `401`, **Then** `invalidate` is given
   the credential that request carried.

### User Story 2 - A provider that knows what was refused answers exactly (Priority: P2)

**Independent Test**: `test/executor/client-credentials.test.ts`, "is told which token was
refused"; `test/executor/keychain-credential.test.ts`, "told which value was refused".

**Acceptance Scenarios**:

1. **Given** a token obtained a moment ago and refused, **Then** `oauth2-client-credentials`
   says a repeat would not help, and the read is not sent a second time with the same token.
2. **Given** a keychain value that was read again since the refused request was sent, **Then**
   the provider says a repeat may work and does not start the keychain's tool.
3. **Given** a caller that does not say which credential was refused, **Then** both providers
   behave as before this change.

### User Story 3 - A write does not meet an expired token (Priority: P1)

**Independent Test**: `test/executor/client-credentials.test.ts`, "sends a write once, with a new
token, when the token is about to expire"; `test/executor/credential.test.ts`.

**Acceptance Scenarios**:

1. **Given** a token in the last minute of an hour's life, **When** a write is called, **Then**
   it is sent once, with a new token, and no `401` is involved.
2. **Given** a token's life and when it was asked for, **Then** one function says when it is
   replaced and when it is no longer sent, for every provider.

### User Story 4 - Nothing else changes (Priority: P1)

**Independent Test**: every test that existed before this change passes. Two assertions changed:
what `invalidate` is called with, and one request fewer in the scenario of story 2.1.

## Requirements *(mandatory)*

- **FR-001**: After a `401`, the executor and the MCP upstream client MUST pass `invalidate` the
  credential the refused request carried: the object `resolve` returned for that request. This
  holds for a read and for a write, and for the request before the repeat only: a second `401`
  does not call `invalidate` again (spec 134, FR-005).
- **FR-002**: The field MUST be optional. A provider that ignores it, and a caller that does not
  set it, behave as before. `bearer` and `header` from the environment have no `invalidate`.
- **FR-003**: A provider that holds a credential other than the refused one MUST answer true
  without obtaining anything. This applies to `oauth2-client-credentials` and to a keychain
  entry.
- **FR-004**: `oauth2-client-credentials` MUST answer false when the token held is the refused
  one and was obtained less than five seconds ago. The limit of one token request in five seconds
  that a refusing API can cause (spec 041, FR-006) is unchanged.
- **FR-005**: The refused credential is a secret. It MUST reach the provider that issued it and
  nothing else: no log line, no result, no error message.
- **FR-006**: The rule for when a token is replaced MUST be one function: 60 seconds before it
  expires, or a tenth of its life if that is less, counted from when the token was asked for. The
  interface MUST say that a provider replaces an expiring credential in `resolve`.
- **FR-007**: A stated life (`expires_in`) MUST be read by one function that says when none is
  stated, so that a provider can choose what that means: one minute for client credentials, no
  renewal before a `401` for a person's token (spec 136, "Refresh").

## Out of scope

- The `person` credential provider and its one renewal at a time per person: #184. This change
  gives it what it needs from the executor.
- A repeat of a write. A write that is refused is returned, as before.
- Any change to configuration, to the library's exported names, or to a command's output.
