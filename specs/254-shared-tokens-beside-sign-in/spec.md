# Feature Specification: Shared tokens beside sign-in

**Feature Branch**: `fv/254-work` (issue AIProductLabs/instant-mcp#254)

**Created**: 2026-12-23

**Status**: Implemented. Not tried with a hosted identity provider.

**Input**: "A server accepts either shared tokens (`type: bearer`) or sign-in (`type: oauth`), not
both. A script, a scheduled job or a health check cannot open a sign-in page, so a server that
people sign in to cannot serve them. Moving a server from a token to sign-in also cuts off every
client at the same moment."

Earlier work: [033-bearer-token-auth](../033-bearer-token-auth/spec.md),
[034-inbound-oauth](../034-inbound-oauth/spec.md), [091-write-scope](../091-write-scope/spec.md),
[185-authorization-server](../185-authorization-server/spec.md).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A script calls a server people sign in to (Priority: P1)

**Independent Test**: `npx vitest run test/cli-oauth-shared-tokens.test.ts`.

**Acceptance Scenarios**:

1. **Given** `type: oauth` with `tokens.env`, **When** a caller sends the shared token or an
   accepted access token, **Then** the call runs. Any other token is answered as without `tokens`.
2. **Given** `requiredScopes`, **When** the shared token is sent, **Then** it passes.
3. **Given** `writeScopes`, **When** the shared token calls a write tool, **Then** the answer is
   403 and nothing is sent to the API, unless `tokens.allowWrite` is `true`.
4. **Given** no variable that is set, or a token under 32 characters, **Then** `serve` stops.

### User Story 2 - The script works while the identity provider is down (Priority: P1)

**Independent Test**: the same file, and `npx vitest run test/transport/oauth.test.ts`.

**Acceptance Scenarios**:

1. **Given** a provider that cannot be reached, **When** `serve` starts, **Then** it warns, serves
   the shared token, and answers an access token 401.
2. **Given** the provider is back, **When** an access token arrives, **Then** the keys are loaded
   and it is accepted, without a restart.
3. **Given** an issuer that is wrong, **Then** `serve` stops, as before.

### User Story 3 - The same beside per-person sign-in (Priority: P2)

**Independent Test**: `npx vitest run test/cli-sign-in.test.ts` (after `npm run build`).

**Acceptance Scenarios**:

1. **Given** `type: upstream` with `tokens.env`, **When** the shared token is sent, **Then** the
   tools are listed, and a call is a `credential-unavailable` error with no request to the API.

## Requirements *(mandatory)*

- **FR-001**: `server.auth.tokens.env` MUST be accepted with `type: oauth` and `type: upstream`:
  one variable name or a list. Without it, behavior MUST be unchanged.
- **FR-002**: The rules of `type: bearer` MUST apply: 32 characters or more, comparison in constant
  time, any of several variables, redaction from logs and results, never sent upstream.
- **FR-003**: A shared token MUST pass `requiredScopes` and `allow`.
- **FR-004**: With `writeScopes`, a shared token MUST NOT call a write tool unless
  `tokens.allowWrite` is `true`. `allowWrite` MUST be refused without `writeScopes` and with
  `type: upstream`.
- **FR-005**: With shared tokens, `serve` MUST start when the provider cannot be reached. Access
  tokens MUST be refused until its keys are loaded, which MUST need no restart, and attempts caused
  by callers MUST be at most one a minute.
- **FR-006**: An issuer that answers with something waiting does not mend MUST stop `serve`.
- **FR-007**: A shared token MUST NOT get any person's upstream credential.
- **FR-008**: `instant-mcp env` MUST refuse a configuration with `tokens` beside OAuth.

## Decision on the issue's open point

**A shared token may not write when `writeScopes` is set, unless the configuration says so,** as
the issue proposes. An operator who set `writeScopes` said that being let in is not enough to
write. The setting is `tokens.allowWrite`, after `operations.<id>.allowWrite`.

## Not done

- No environment variable adds a shared token to OAuth, so the Lambda entry, which is configured
  from the environment, accepts one or the other.
