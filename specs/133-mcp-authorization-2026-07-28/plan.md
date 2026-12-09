# Implementation Plan: Inbound OAuth checked against MCP authorization 2026-07-28

**Branch**: `fv/133-work` | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

## Summary

Read the 2026-07-28 authorization pages, the security considerations and the best practices, and
record every requirement on a resource server in
[checklists/resource-server.md](checklists/resource-server.md). Two were not met; fix both. Rewrite
the guide's registration section for Client ID Metadata Documents. State the revision in one
place.

## What changed in the specification, for a resource server

| Change in 2026-07-28 | Effect here |
| --- | --- |
| Dynamic Client Registration deprecated; Client ID Metadata Documents recommended | None in code: registration is between the client and the identity provider. The guide is rewritten. |
| `iss` in authorization responses (RFC 9207) | None: the client checks it. |
| Client credentials bound to the issuing authorization server | None in code. The guide says that changing `issuer` makes clients register again. |
| "Servers SHOULD include all scopes required for the current operation in a single challenge" | Already so: every challenge names all of `requiredScopes`. |
| "Servers MUST account for scope hierarchies" | Not met. `impliedScopes` added. |
| "SHOULD NOT include `offline_access`" in a challenge or in `scopes_supported` | Not met when an operator required that scope. Refused in the configuration. |
| Sessions and the `initialize` handshake removed | Not an authorization change. See "The SDK". |

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. The catalog and policy are unchanged. |
| II. Fixed, validated upstream destinations | Compliant. Nothing new is fetched. |
| III. Secrets out of config, logs, output | Compliant. A scope name is not a secret. |
| IV. Small internal interfaces | Compliant. One optional field on `OAuthTokenAuthOptions`. |
| V. Portable core on the official SDK | Compliant. The SDK is unchanged. |
| VI. Safety boundaries are tested | Compliant. The hierarchy has tests for both directions, a ring, and scope names that are object members. |

No deviations.

## Design decisions

- **The operator states the hierarchy.** The specification says a server must account for scope
  hierarchies. Instant MCP defines no scopes: `requiredScopes` holds names the operator chose at
  the identity provider, and which of the provider's scopes includes which is known only there.
  Guessing from the names (a prefix, a `:` or a `.`) would grant access the provider did not.
  So the configuration says it: `impliedScopes` maps a broader scope to the scopes it implies.
  Without it nothing is implied, which is the behavior until now.
- **A map, read into a `Map`.** A scope comes from a token and is used as a key. Looked up in a
  plain object, `constructor` or `__proto__` would find a member of the object. A test holds this.
- **The expansion visits each scope once**, so a hierarchy that refers to itself ends.
- **Challenges are unchanged.** The specification's best practices say hierarchy "does not affect
  the scopes they emit in a challenge". Naming the broader scopes would also ask clients for more
  than they need.
- **`offline_access` is refused, not filtered.** Leaving it out of the challenge while still
  requiring it would send a client round a loop: it is never told to ask for the scope that the
  check wants. Nobody needs it as a requirement: it asks for a refresh token, and clients add it
  themselves when the provider offers it.
- **A malformed `Authorization` header stays a 401.** See R-20 in the checklist.
- **The revision is stated in `docs/configuration.md` only.** The guide links there. A test fails
  when another page under `docs/` names an authorization revision, or when the page and the
  checklist disagree, so a later check changes one line of documentation and adds one checklist.

## The SDK

`@modelcontextprotocol/sdk` is at 1.32.2, the newest release of that package (2026-10-23). Its
`SUPPORTED_PROTOCOL_VERSIONS` ends at `2025-11-25`. Revision 2026-07-28 is implemented by
`@modelcontextprotocol/server` and `@modelcontextprotocol/core` 2.5.0, a different package line
with a different API.

Revision 2026-07-28 is not a larger version number on the same protocol. It removes the
`initialize` handshake and sessions, adds `server/discover`, requires `Mcp-Method` and `Mcp-Name`
headers and `resultType`, `ttlMs` and `cacheScope` on results, and replaces the GET stream. Moving
`src/transport` and the runtime to the 2.x packages, and deciding whether to keep serving clients
of earlier revisions, is a piece of work with its own tests and its own risks. It is not done here.

Inbound OAuth does not depend on it. The token is checked in `src/transport/http.ts` before the
request reaches the SDK, and the 401, the 403 and the metadata are the same for a request of any
revision. `test/e2e/conformance.test.ts` now holds that, and records what a 2026-07-28 request is
answered once it carries a valid token: 400, naming the supported revisions. That test fails when
an SDK update starts to speak the revision, which is the moment to look again.
