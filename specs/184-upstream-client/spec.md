# Feature Specification: The upstream OAuth client and the `person` credential

**Feature Branch**: `fv/184-work` (issue AIProductLabs/instant-mcp#184)

**Created**: 2026-12-10

**Status**: Implemented. Nothing serves the mode yet: the authorization server is #185. This
change is the two parts it will use to talk to the API's provider and to send each person's
token, and the offline provider they are tested against.

**Input**: "Part of the build of #136 (each person calls the upstream API as themselves, option 3:
a built-in authorization server). Step 4. Blocked by #181, #182, #183. Against the offline test
provider."

Earlier work: [136-per-person-upstream](../136-per-person-upstream/spec.md) specifies the mode
("Stored upstream tokens", "Who may sign in", D-20, FR-002, FR-003, FR-010) and its plan names this
step. [181-refused-credential](../181-refused-credential/spec.md) gave `invalidate` the refused
credential and the rule for when a token is renewed.
[182-per-person-config](../182-per-person-config/spec.md) is the configuration read here.
[183-per-person-store](../183-per-person-store/spec.md) is the store, and left two things for
this change: renewal, and revocation in `auth remove`.

## Words used here

As in spec 136. A **grant** is what the store keeps for one person: their upstream tokens.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Each person's calls reach the API as that person (Priority: P1)

**Independent Test**: `test/auth-server/credential.test.ts`, "each person's own token" and "calls
through the executor". The store, the upstream client and the executor are the real ones; the
provider and the API are the offline test provider.

**Acceptance Scenarios**:

1. **Given** two people whose tokens are stored, **When** each calls the same operation, **Then**
   the API receives each person's own token and answers each as themselves.
2. **Given** a caller with no subject, or a subject with nothing stored, **Then** the call fails
   with `credential-unavailable` and nothing is sent to the API.
3. **Given** a person removed by a command in another process, **Then** their next call has no
   credential.
4. **Given** any result or log line, also when the API echoes the header it was sent, **Then** it
   contains no upstream token and not the client secret.

### User Story 2 - A token is renewed before it expires, once (Priority: P1)

**Independent Test**: `test/auth-server/credential.test.ts`, "renewal before expiry" and "after
the API refused a token".

**Acceptance Scenarios**:

1. **Given** a token whose expiry the provider stated, **Then** it is replaced a minute before it
   expires, or a tenth of its life before when that is less, and the new tokens are stored.
2. **Given** an expired token, **When** a read or a write is called, **Then** the call is
   answered, and the API received one request, with the new token.
3. **Given** several calls for one person while a renewal runs, **Then** the provider receives
   one refresh request, and every call is answered with its result (FR-010 of spec 136).
4. **Given** a call whose `401` arrives after the token was renewed, **Then** nothing is renewed
   and the call is told to try again (FR-010).
5. **Given** a token with no stated expiry, **Then** it is sent until the API answers `401`, and
   renewed then: a read is sent once more, a write is not.
6. **Given** a provider that does not rotate refresh tokens, **Then** the stored refresh token
   stays in use.
7. **Given** a renewal that fails for a reason that is not about the person, **Then** nothing is
   deleted, the token in hand is sent until it expires, and the provider is asked again no
   sooner than five seconds later.

### User Story 3 - A grant that has ended sends the person to sign in again (Priority: P1)

**Independent Test**: `test/auth-server/credential.test.ts`, "a refresh the provider refuses";
`test/auth-server/person-store.test.ts`, "a grant the provider ended".

**Acceptance Scenarios**:

1. **Given** the provider refuses the refresh token (`invalid_grant`, or GitHub's
   `bad_refresh_token`, also when it is sent with HTTP 200), **Then** the person's tokens are
   deleted, their sign-ins are ended, and the call fails with `credential-unavailable`.
2. **Given** another error, such as `invalid_client`, **Then** nothing is deleted.
3. **Given** the person signed in again while the refused refresh was on its way, **Then** the
   tokens of that sign-in are kept, and sent.
4. **Given** a token that states an expiry and has no refresh token, **Then** it is sent until it
   expires, and then the grant is ended as in 1.

### User Story 4 - A removed person is not brought back by a renewal (Priority: P1)

**Independent Test**: `test/auth-server/credential.test.ts`, "a renewal that was on its way while
the store changed".

**Acceptance Scenarios**:

1. **Given** a renewal held open across `auth remove`, **Then** nothing is stored, the call fails
   with `credential-unavailable`, and the tokens the provider had just issued are revoked at
   `provider.revocationEndpoint` when there is one (D-18 of spec 136).
2. **Given** a new sign-in stored while a renewal was on its way, **Then** the tokens of the new
   sign-in are kept and sent, and nothing is revoked.

### User Story 5 - The provider's answer to a sign-in is checked (Priority: P1)

**Independent Test**: `test/auth-server/upstream.test.ts`.

**Acceptance Scenarios**:

1. **Given** a sign-in that is begun, **Then** the authorization request carries the client id,
   the callback under the origin of `publicUrl`, the configured scopes and parameters, a new
   256-bit `state`, an `S256` PKCE challenge and, with an ID token, a new nonce.
2. **Given** a callback whose `state` is not the one sent, **Then** it is refused before any
   request is made.
3. **Given** a callback with an `iss` that is not the configured issuer, or without one when the
   provider's metadata says it sends one, **Then** it is refused and the code is not sent
   anywhere.
4. **Given** a code and another PKCE verifier, **Then** the provider gives no token.
5. **Given** an ID token that is unsigned, signed with a key the provider does not publish, of
   another issuer, for another client, expired, or without the nonce of this sign-in, **Then**
   the sign-in is refused.
6. **Given** an identity whose subject claim is absent, empty, or not a string or a whole number,
   **Then** the sign-in is refused.
7. **Given** an error from the provider, also one reported with HTTP 200, **Then** its code is
   passed on when it is a short plain word, and its description never.
8. **Given** a discovery document that names another issuer, lacks an endpoint, or names one that
   is not `https`, **Then** nothing is requested from the endpoints it names.

### User Story 6 - Removing a person revokes their tokens at the provider (Priority: P2)

**Independent Test**: `test/auth-cli.test.ts`, "instant-mcp auth remove, with a revocation
endpoint".

**Acceptance Scenarios**:

1. **Given** `provider.revocationEndpoint` and the client secret, **When** `auth remove` runs,
   **Then** the person's refresh token is presented there (their access token when they have no
   refresh token), and the output says the tokens were revoked.
2. **Given** the endpoint does not answer `200`, or the secret's variable is unset, **Then** the
   person is removed all the same and the output says the tokens were not revoked, and why,
   without anything the provider wrote.
3. **Given** no such endpoint, **Then** the output is as before this change.

## Requirements *(mandatory)*

- **FR-001**: `UpstreamClient` MUST make every request through an `HttpClient`, to a URL from the
  configuration or from the configured issuer's discovery document, MUST follow no redirect, and
  MUST refuse a URL that is not `https` unless `server.auth.allowPrivateNetwork` is set.
- **FR-002**: The authorization request MUST carry a new `state` of 256 random bits and an `S256`
  PKCE challenge, and with `identity.idToken` a new nonce. The parameters Instant MCP sets MUST
  win over a query of the configured endpoint, also when it sets none: without configured scopes
  no `scope` is sent, and without an ID token no `nonce`.
- **FR-003**: Completing a sign-in MUST check, in this order and before the code is sent: the
  `state`; the `iss` parameter when it is present or the provider's metadata says it is sent; an
  `error`. (D-20)
- **FR-004**: An ID token MUST be verified against the issuer's keys with an asymmetric
  algorithm, the issuer, this client as audience (and as `azp` when it has one or several
  audiences), its expiry, and the nonce. The keys MUST be downloaded again when they are older
  than 15 minutes, and no more often than every 30 seconds. (D-20)
- **FR-005**: The subject MUST be the configured claim as a string: a string as it is, a whole
  number in digits. Anything else MUST refuse the sign-in.
- **FR-006**: The client secret MUST be read from the environment at each request and MUST be
  sent to the token and revocation endpoints only.
- **FR-007**: Nothing the provider answers MAY leave the client except tokens, the scalar claims
  of an identity, a status code, and an error code that matches `[A-Za-z0-9_.-]{1,64}`.
- **FR-008**: `PersonCredentialProvider` MUST give the stored token of the request's subject and
  none without a subject or a grant; MUST read the store at each call; MUST renew by the rule of
  spec 181 (`tokenTimes`); and MUST NOT send a token past its stated expiry. After a renewal that
  failed, the token in hand MUST be sent only if the store still holds it.
- **FR-009**: One renewal MUST run at a time for one person, and `invalidate` MUST renew nothing
  when the refused credential is not the stored one. (FR-010 of spec 136)
- **FR-010**: A refused refresh token MUST end the grant only if the stored tokens are still the
  ones that were refused. No other failure MAY delete anything.
- **FR-011**: Renewed tokens MUST be stored only if the tokens they replace are still the ones
  kept (`renewGrant`). For a person removed meanwhile, the new tokens MUST be revoked where the
  provider has a revocation endpoint. For tokens superseded by another sign-in, nothing MAY be
  revoked.
- **FR-012**: `instant-mcp auth remove` MUST revoke at `provider.revocationEndpoint` what it
  deletes, MUST remove the person whether or not that succeeded, and MUST say which.
- **FR-013**: A configuration that does not use the mode MUST load none of this code. `serve`
  MUST still refuse the mode.

## What differs from spec 136

| Spec 136 | Here | Why |
| --- | --- | --- |
| The grant keeps "the expiry" | Also when the token was obtained (`obtainedAt`, optional) | Spec 181's rule replaces a token a tenth of its life before expiry when that is less than a minute, and counts its life from when it was asked for. A record without it is replaced a minute before expiry. The store's format version stays 1. |
| "the upstream provider refuses the refresh" | Two error codes end a grant: `invalid_grant` and `bad_refresh_token` | A refusal with `invalid_client` means the operator's secret is wrong. Deleting on any refusal would sign everybody out for a mistake in one variable. |
| Nothing about a token with an expiry and no refresh token | Sent until it expires; then the grant is ended | The stored token is then of no use, and ending the grant is what sends the person to sign in again. |
| "`iss` response parameter is compared when it sends one" | Also required when the discovery document says it is sent (RFC 9207). With written-out endpoints there is no issuer to compare with, and an `iss` is ignored | The first closes stripping the parameter. The second is a limit: see below. |
| "PKCE is used towards it where it supports PKCE" | Always sent | A provider that does not know the parameters ignores them (RFC 6749, 3.1), and with written-out endpoints nothing says whether it does. |

## Limits, stated

- **How the secret is sent is not configurable.** In the body with written-out endpoints, HTTP
  Basic with a discovery document unless it lists only `client_secret_post`. This follows
  GitHub's and Google's documentation as read on 2026-12-10. Neither provider has been run:
  that is #186, which adds a setting if one is needed.
- **A provider configured with written-out endpoints has no issuer**, so a code from another
  provider mixed into the flow is not recognized by `iss`. The `state`, which the server of
  #185 ties to the browser, is what refuses it.
- **Renewed tokens that cannot be stored are lost.** When the store cannot be written after the
  provider answered, the call fails. At a provider that rotates, the stored refresh token has
  ended by then, the next renewal is refused, and the person signs in again.
- **`allow` is not checked here.** `complete` returns the subject and the claims; the server of
  #185 decides who is admitted before it stores anything (D-17).
- **Nothing calls `begin` and `complete` yet**, and nothing gives the runtime the `person`
  provider: `credentialProviderFor` still answers "none" for the type, because it opens no
  store. The server of #185 makes both with the store it opens.

## Out of scope

- The authorization server, the consent page, the callback route, the state cookie, `allow`
  (#185). The guide and real providers (#186).
- Revocation at providers without RFC 7009 (GitHub): spec 136, "What waits".
