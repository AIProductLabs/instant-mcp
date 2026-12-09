# Resource-server requirements of MCP authorization 2026-07-28

**Checked**: 2026-12-08, against the pages as published that day.

**What was checked**: inbound OAuth (`server.auth.type: oauth`), which is
`src/transport/oauth.ts`, the part of `src/transport/http.ts` that calls it, and the `server.auth`
section of `src/config/schema.ts`.

**Pages read**, all under `https://modelcontextprotocol.io/specification/2026-07-28/`:

| Short name | Page |
| --- | --- |
| AUTH | `basic/authorization` |
| DISC | `basic/authorization/authorization-server-discovery` |
| REG | `basic/authorization/client-registration` |
| SEC | `basic/authorization/security-considerations` |
| BCP | `basic/security_best_practices` |
| HTTP | `basic/transports/streamable-http` |
| LIFE | `basic/lifecycle` |
| LOG | `changelog` |

Every sentence with MUST, MUST NOT, SHOULD or SHOULD NOT whose subject is an MCP server, a
protected resource, or "implementations" is listed, quoted as written. Requirements on clients and
on authorization servers are listed in the last table, because Instant MCP is neither.

**Status**: `Met`, `Not met` (with what was done), or `N/A` (with the reason).

## Summary

| | Count |
| --- | --- |
| Met before this change | 29 |
| Not met, fixed in this change | 2 (R-17, R-26) |
| Not applicable | 9 |
| Outside the authorization pages, recorded for a decision | 2 (T-1, P-1) |

## Protected resource metadata and discovery

| Id | Source | Requirement | Status | Where |
| --- | --- | --- | --- | --- |
| R-01 | AUTH, Overview 4 | "MCP servers **MUST** implement OAuth 2.0 Protected Resource Metadata (RFC9728)." | Met | `OAuthTokenAuth.metadata`; served by `http.ts` without a token. `test/transport/oauth.test.ts` "protected resource metadata", `test/cli-oauth.test.ts`. |
| R-02 | DISC, Authorization Server Location | "The Protected Resource Metadata document returned by the MCP server **MUST** include the `authorization_servers` field containing at least one authorization server." | Met | Always `[issuer]`; `issuer` is required by the configuration. |
| R-03 | DISC, Discovery Requirements | "MCP servers **MUST** implement one of the following discovery mechanisms": `resource_metadata` in `WWW-Authenticate` on 401, or the well-known URI at the path of the MCP endpoint or at the root. | Met | Both mechanisms, and both well-known locations. The 401 names the path form. |
| R-04 | AUTH, Authorization Server Discovery | "Implementations **MUST** follow the normative discovery requirements defined in Authorization Server Discovery." | Met | R-02 and R-03 are the requirements on a server. |
| R-05 | AUTH, Scope Selection Strategy | "MCP servers **SHOULD** include a `scope` parameter in the `WWW-Authenticate` header as defined in RFC 6750 Section 3 to indicate the scopes required for accessing the resource." | Met | `scope="..."` on every challenge when `requiredScopes` is not empty. With no required scope there is nothing to name. |
| R-06 | AUTH, Scope Selection Strategy | "Servers **SHOULD** strive for consistency in how they construct scope sets". | Met | One fixed set: `requiredScopes`, in the 401, the 403 and `scopes_supported`. Since [091-write-scope](../../091-write-scope/spec.md): with `writeScopes` there is a second fixed set for a call to a write tool, `requiredScopes` and then `writeScopes`, and `scopes_supported` lists that. |

## Token validation

| Id | Source | Requirement | Status | Where |
| --- | --- | --- | --- | --- |
| R-07 | AUTH, Token Handling | "MCP servers, acting in their role as an OAuth 2.1 resource server, **MUST** validate access tokens as described in OAuth 2.1 Section 5.2." | Met | Signature against the issuer's keys, `iss`, `exp` (required), `nbf`, `aud`, on every request, before the body is read. |
| R-08 | AUTH, Token Handling | "MCP servers **MUST** validate that access tokens were issued specifically for them as the intended audience, according to RFC 8707 Section 2." | Met | `aud` must contain `server.auth.audience`. |
| R-09 | AUTH, Token Handling | "If validation fails, servers **MUST** respond according to OAuth 2.1 Section 5.3 error handling requirements. Invalid or expired tokens **MUST** receive an HTTP 401 response." | Met | 401 with `error="invalid_token"`. |
| R-10 | AUTH, Token Handling | "MCP servers **MUST** only accept tokens that are valid for use with their own resources." | Met | R-08. |
| R-11 | AUTH, Token Handling | "MCP servers **MUST NOT** accept or transit any other tokens." | Met | The access token is never sent upstream; the upstream call uses `credentials`. `test/cli-oauth.test.ts`. |
| R-12 | AUTH, Token Requirements | "Access token handling when making requests to MCP servers **MUST** conform to the requirements defined in OAuth 2.1 Section 5", and "Access tokens **MUST NOT** be included in the URI query string". | Met | Only the `Authorization` header is read; a token in the query string is ignored, and `bearer_methods_supported` is `["header"]`. |
| R-13 | SEC, Token Audience Binding | "MCP servers **MUST** validate that tokens presented to them were specifically issued for their use". | Met | R-08. |
| R-14 | SEC, Access Token Privilege Restriction | "MCP servers **MUST** validate access tokens before processing the request, ensuring the access token is issued specifically for the MCP server, and take all necessary steps to ensure no data is returned to unauthorized parties." | Met | The check is the first thing done on `/mcp`. A refusal carries fixed text only. |
| R-15 | SEC, Access Token Privilege Restriction | "A MCP server **MUST** follow the guidelines in OAuth 2.1 - Section 5.2 to validate inbound tokens." | Met | R-07. |
| R-16 | SEC, Access Token Privilege Restriction | "MCP servers **MUST** only accept tokens specifically intended for themselves and **MUST** reject tokens that do not include them in the audience claim or otherwise verify that they are the intended recipient of the token." | Met | R-08. A token without `aud` is refused. |
| R-18 | SEC, Access Token Privilege Restriction | "The MCP server **MUST NOT** pass through the token it received from the MCP client." | Met | R-11. |
| R-19 | BCP, Token Passthrough | "MCP servers **MUST NOT** accept any tokens that were not explicitly issued for the MCP server." | Met | R-08. |

## Scopes and errors

| Id | Source | Requirement | Status | Where |
| --- | --- | --- | --- | --- |
| R-17 | AUTH, Refresh Tokens | "**MCP Servers** (Protected Resources) **SHOULD NOT** include `offline_access` in `WWW-Authenticate` scope or Protected Resource Metadata `scopes_supported`, as refresh tokens are not a resource requirement." | **Not met, fixed** | `requiredScopes` is what the challenge and the metadata name, and it accepted `offline_access`. The configuration now refuses it there, with the reason. `test/config-server.test.ts`. |
| R-20 | AUTH, Error Handling | "Servers **MUST** return appropriate HTTP status codes for authorization errors": 401 "Authorization required or token invalid", 403 "Invalid scopes or insufficient permissions", 400 "Malformed authorization request". | Met for 401 and 403. 400: N/A | In OAuth an authorization request is the request to the authorization server, which Instant MCP is not. An `Authorization` header that is not a bearer token is answered 401, not 400, on purpose: a 401 carries the challenge that lets a client start sign-in, and a 400 would leave a client that sent an empty or damaged header with nothing to act on. A body that is not JSON is 400, after the token check. |
| R-21 | AUTH, Runtime Insufficient Scope Errors | "the server **SHOULD** respond with" 403 and a `WWW-Authenticate` header with `error="insufficient_scope"`, `scope`, `resource_metadata`, and optionally `error_description`. | Met | All four. `test/transport/oauth.test.ts`. |
| R-22 | AUTH, Runtime Insufficient Scope Errors | "servers **SHOULD** include the scopes needed to satisfy the current operation in the `scope` parameter". | Met | The whole of `requiredScopes`. For a write tool with `writeScopes` ([091-write-scope](../../091-write-scope/spec.md)): `requiredScopes` and `writeScopes`, which is what that call needs. `test/cli-oauth-write-scope.test.ts`. |
| R-23 | AUTH, Runtime Insufficient Scope Errors | "servers **SHOULD** include all scopes required for the current operation in a single challenge." | Met | Every required scope is in every challenge, so one round trip is enough. The 401 and the 403 name the same set. |
| R-24 | AUTH, Runtime Insufficient Scope Errors | "Servers **SHOULD** be consistent in their scope inclusion strategy". | Met | R-06. |
| R-25 | AUTH, Runtime Insufficient Scope Errors | "Servers **SHOULD** consider the user experience impact when determining which scopes to include in the response". | Met | One set for every operation: a client is asked once. With `writeScopes`, at most twice: at sign-in, and at the first write. |
| R-26 | AUTH, Step-Up Authorization Flow | "Servers **MUST** account for scope hierarchies, where a broader scope implies narrower ones, when deciding whether a token is sufficient for an operation." | **Not met, fixed** | Scopes were compared by name only, so a token with a broader scope of the provider was refused with 403 and the client was sent to sign in again for a scope it already implied. Instant MCP defines no scopes of its own and cannot know a provider's hierarchy, so the operator states it: `server.auth.impliedScopes`. The challenge still names `requiredScopes` only, as BCP says ("this does not affect the scopes they emit in a challenge"). `test/transport/oauth.test.ts`. |

## Security considerations

| Id | Source | Requirement | Status | Where |
| --- | --- | --- | --- | --- |
| R-27 | AUTH, Security Considerations | "Implementations of this specification **MUST** follow the normative security requirements in Security Considerations". | Met | The rows from SEC in this file. |
| R-28 | SEC, Token Theft | "Clients and servers **MUST** implement secure token storage and follow OAuth best practices, as outlined in OAuth 2.1, Section 7.1." | Met | No token is stored: it is held for the length of one request, never logged, and replaced with `[REDACTED]` if it appears in that request's log line or result. Only `sub` is logged. |
| R-29 | SEC, Communication Security | "Implementations **MUST** follow OAuth 2.1 Section 1.5 "Communication Security"." | Met, with the operator's part | The issuer's metadata and keys are fetched over https only. `audience` or `resource` must be an https URL. Instant MCP does not terminate TLS; the guide requires a proxy or host that does. `allowPrivateNetwork` lifts both rules for a local provider and is off by default. |
| R-30 | BCP, State Handle Hijacking | "MCP servers that implement authorization **MUST** verify all inbound requests." | Met | Every request to `/mcp` is checked; nothing is remembered between requests. |
| R-31 | BCP, Server-Side Request Forgery | The mitigations "apply equally" to whoever fetches OAuth URLs: https, no private or reserved addresses, the same check on redirect targets. Written for clients and authorization servers. | Met | Instant MCP fetches two documents from the issuer. They go through the address guard used for upstream requests, the check is on the address connected to, redirects are not followed, and size and time are limited. |

## Not applicable to Instant MCP

| Id | Source | Requirement | Reason |
| --- | --- | --- | --- |
| N-01 | AUTH, Protocol Requirements | "Implementations using an STDIO transport **SHOULD NOT** follow this specification". | Followed: over stdio `server.auth` is not read. Listed here because it is not about the resource server. |
| N-02 | BCP, State Handle Hijacking | "MCP servers **MUST NOT** treat possession of a state handle as authentication." and the two SHOULDs on how handles are made and bound. | Instant MCP mints no handles and keeps no state between requests. |
| N-03 | SEC, Confused Deputy; BCP, Confused Deputy | "MCP proxy servers using static client IDs **MUST** obtain user consent for each dynamically registered client", and the consent, cookie, redirect and `state` rules for proxy servers. | Instant MCP is not an OAuth proxy: it has no client id at a third-party authorization server and takes no part in the authorization flow. |
| N-04 | AUTH, Overview 1 and 5; SEC, Open Redirection, Client ID Metadata Document Security | Requirements on authorization servers. | Instant MCP issues no tokens. They are the identity provider's. |
| N-05 | AUTH, Authorization Response Validation | `iss` in authorization responses (RFC 9207): the authorization server SHOULD send it, the client MUST check it. New in this revision. | Between the client and the identity provider. Nothing the resource server sends or checks is involved; the `iss` it checks is the token's claim (R-07). |
| N-06 | REG, Client ID Metadata Documents; Dynamic Client Registration; Pre-registration | CIMD is recommended, DCR is deprecated, and the order clients try them in. New in this revision. | Registration is between the client and the identity provider. The resource server advertises nothing about it: support is read from the authorization server's own metadata (`client_id_metadata_document_supported`, `registration_endpoint`). The guide was rewritten for it. |
| N-07 | REG, Authorization Server Binding; DISC, Authorization Server Location | Clients key their credentials by the issuer and register again when the authorization server named in the metadata changes. New in this revision. | A rule for clients. Its consequence for an operator, that changing `issuer` makes every client sign in and register again, is now in the guide. |
| N-08 | AUTH, Resource Parameter Implementation | Clients send `resource` (RFC 8707) with the canonical URI of the server. | A rule for clients. The server's side of it is that the metadata's `resource` is the URL clients are given, which the guide states. |
| N-09 | BCP, Local MCP Server Compromise | Server developers "**SHOULD** implement measures to prevent unauthorized usage from malicious processes". | Not about OAuth. Met by other means: stdio is the default, and HTTP without `server.auth` binds to loopback only. |

## Outside the authorization pages

These were found while reading and are not changed here. Each needs a decision of its own.

| Id | Source | Requirement | State |
| --- | --- | --- | --- |
| T-1 | HTTP, Security & Endpoint | "Servers **MUST** validate the `Origin` header on all incoming connections to prevent DNS rebinding attacks." "If the `Origin` header is present and invalid, servers **MUST** respond with HTTP 403 Forbidden." | Unchanged from 2025-11-25. On a loopback address `Host` and `Origin` are both checked and an unknown one is 403. On another address, which is only possible with `server.auth`, `Origin` is not checked: the server is reached by names it cannot know, and a page on another site has no token. A browser page from an origin that is not in `server.cors.allowedOrigins` gets no CORS headers, so it cannot read the answer, but it is answered 401, not 403. |
| P-1 | LIFE, Protocol Version Negotiation; LOG, Major changes 1 to 3 | Revision 2026-07-28 removes the `initialize` handshake and sessions; every request names its revision, and "Servers **MUST** implement `server/discover`". | `@modelcontextprotocol/sdk` 1.32.2, the newest release of that package on 2026-12-08, speaks 2025-11-25 and earlier. A request that names 2026-07-28 is answered 400 with the revisions that are supported, after the token check, so sign-in works the same for such a client. Clients that also speak an earlier revision connect as before. The revision is implemented by a different package line (`@modelcontextprotocol/server` 2.x), and moving to it changes the transport and the server, not only a version number. See [plan.md](../plan.md). |
