# Implementation Plan: Inbound OAuth for the HTTP transport (MCP authorization)

**Branch**: `fv/34-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

Add `type: oauth` to `server.auth`, an `OAuthTokenAuth` class in `src/transport/oauth.ts` that
validates JWT access tokens against the issuer's published keys, and a small `InboundAuthenticator`
interface that both it and the existing `BearerTokenAuth` implement. The HTTP adapter calls the
interface at the point where it already checked the shared token, and serves the protected
resource metadata when the authenticator has one. The CLI builds the authenticator when it starts
the HTTP transport. The runtime and the executor are unchanged.

## Technical Context

**Language/Version**: TypeScript 5.9, Node.js ≥ 22.12 (ESM)
**Primary Dependencies**: `jose` (JWT and JWK verification). It is already installed as a
dependency of `@modelcontextprotocol/sdk`; it becomes a direct dependency because this code imports
it. The SDK's own auth helpers (`requireBearerAuth`, `mcpAuthMetadataRouter`) are Express
middleware and the adapter is plain `node:http`, so they are not used; their behavior (challenge
format, metadata fields) was followed.
**Testing**: Vitest. A local authorization server (`test/helpers/auth-server.ts`) generates its
signing keys in the test and serves metadata and keys on loopback; no outside network is used.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. Authentication runs before a request reaches the MCP server; the catalog and policy are unchanged. |
| II. Fixed, validated upstream destinations | Compliant. The issuer is fixed in validated configuration. Its metadata and keys are fetched with `NodeHttpClient`, so the address check runs on the address connected to, redirects are not followed, and size and time are bounded. A private or plain-http issuer needs the explicit `server.auth.allowPrivateNetwork`. |
| III. Secrets out of config, logs, output | Compliant. The configuration holds no secret. The access token is never forwarded upstream, is redacted from the log line and the tool result of its own request, and only its subject is logged. Challenges carry fixed text. |
| IV. Small internal interfaces | Compliant. `InboundAuthenticator` has one method and one optional property. |
| V. Portable core on the official SDK | Compliant. The check runs in front of the SDK transport. |
| VI. Safety boundaries are tested | Compliant. Every refused token form, the address and https rules, the redirect and size limits, passthrough, and redaction have tests. |

No deviations.

## Design decisions

- **Resource server only.** Nothing here signs anyone in. This keeps passwords, user stores and
  signing keys out of the project.
- **`jose` verifies; this code fetches.** `jose`'s remote key set uses the global `fetch`, which
  has no address check. The keys are therefore downloaded with `NodeHttpClient` and handed to
  `createLocalJWKSet`. Signature and claim checks are `jwtVerify`'s.
- **Algorithms are an allowlist** of public-key algorithms. A key that verifies cannot sign, so the
  algorithm-confusion forgery (HS256 with the public key as the secret) and `alg: none` are refused
  by construction.
- **`exp` is required.** A token that never expires is refused. Clock tolerance is 30 seconds.
- **`issuer` is kept exactly as written** and compared as a string with `iss` and with the
  metadata's `issuer` (RFC 8414, section 3.3). Normalizing a trailing slash would accept a token
  from a different issuer identifier. When the metadata names another issuer, the message quotes
  it, since that is nearly always the fix.
- **`audience` and `resource`.** The token check uses `audience`. The metadata's `resource` and
  the well-known path use `resource`, which defaults to `audience`. Providers that put an
  application id in `aud` need both.
- **Metadata paths.** The document is served at `/.well-known/oauth-protected-resource` and at
  that path followed by the path of the resource URL (RFC 9728, section 3.1), which is the URL in
  `resource_metadata`. It is built from the configuration, not from the `Host` header.
- **Issuer discovery order** is the one the MCP specification gives clients: RFC 8414, then OpenID
  Connect Discovery (inserted, then appended, for an issuer with a path).
- **Startup reads the metadata and the keys** and fails with the reason. A wrong issuer is then an
  error at startup instead of a 401 for every caller.
- **Key refresh.** An unknown key id triggers one download, shared by concurrent requests, and at
  most one per minute after that. Keys older than 15 minutes are downloaded again so a withdrawn
  key stops being trusted; if that download fails the keys held stay in use.
- **401 or 403.** The token is checked first. Scopes are looked at only for a token that is valid,
  so a forged token never learns which scopes are required beyond what the 401 challenge says.
- **Subject and token travel in the request context** (`AsyncLocalStorage`), next to the request
  id. The stderr logger adds `subject`; the per-request MCP server and the logger redact the
  token.
- **Refused requests are not logged,** as with the shared token.
- **Per-operation scopes are deferred;** see the spec.
