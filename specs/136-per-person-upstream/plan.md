# Implementation Plan: Each person calls the upstream API as themselves

**Branch**: `fv/136-work` | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

## Summary

Issue #136 asks for a comparison of three options, a specification, a throwaway prototype and a
recommendation. This plan holds the comparison, what the prototype showed, the build-or-adopt
question, and how the recommended option would be built. Nothing in `src/` changes with it.

**Recommendation: option 3, a built-in authorization server, as a new mode beside the two that
exist.** Adopt `oidc-provider` for the client-facing OAuth protocol. Write the parts that are
specific to a proxy: the consent page, the upstream sign-in, the store, and the per-person
credential provider.

## The three options

| | 1. Token exchange | 2. Account linking | 3. Built-in authorization server |
| --- | --- | --- | --- |
| Instant MCP is | Resource server, as today | Resource server, plus an OAuth client of two providers | Authorization server, resource server, and an OAuth client of one provider |
| The person signs in | Once, at the identity provider | Twice: at the identity provider, then once at the API's provider to link | Once, at the API's provider |
| The operator configures | One provider that does both jobs | Two providers | One provider |
| Works with GitHub, Google and others that take only pre-registered clients | No. They offer no token exchange for a person's token. | Yes, for the API. Clients still register at the identity provider, which must support it. | Yes |
| Solves the registration problem | No | Only by having a second provider that allows registration | Yes |
| Stored on disk | Nothing | Upstream tokens per person, link sessions | Upstream tokens per person, a signing key, refresh token digests |
| Instant MCP issues tokens | No | No | Yes |
| Confused-deputy defenses needed | No | Its own: the link must be bound to the signed-in person, or an attacker links their upstream account to someone else's identity | All of the MCP guidance for proxy servers |
| New attack surface | Small | Medium | Largest |
| Size | Small: one credential type | Large: most of option 3's storage and upstream code, plus a web session | Large |

### Option 1, token exchange

The caller's token is exchanged at the identity provider for a token for the API (RFC 8693, or
Microsoft Entra's on-behalf-of flow). It is stateless and small, and it fits behind
`CredentialProvider` as one more type.

It applies only where one provider signs people in and also protects the API, and supports the
exchange. From the vendors' documentation on 2026-12-08: Microsoft Entra ID (on-behalf-of: the
middle tier must be a confidential client and the audience of the incoming token), Keycloak
(standard token exchange, on by default since 26.2), Auth0 (Custom Token Exchange, announced as
early access; its Token Vault is closer to option 2 run by Auth0), and Okta with the
Enterprise-Managed Authorization extension. GitHub's metadata lists no such grant. Google's
exchange (Workforce Identity Federation) yields Google Cloud tokens for a pool principal, not a
person's token for Workspace APIs.

So it helps an organization whose API is its own and sits behind its own identity provider. That is
a real case, but not the one the issue describes, and it does nothing about registration.

Two things it needs that are decisions of their own:

- `CredentialProvider` is given the subject and never the token (spec 134, FR-003). An exchange
  needs the token.
- The constitution says "An MCP access token MUST NOT be forwarded upstream as an API credential."
  An exchange sends the token to the identity provider that issued it, not to the API, which the
  MCP specification allows. The constitution's sentence would need to say so.

**Verdict**: not now. Worth its own issue when someone needs it.

### Option 2, account linking

Sign-in stays at an external identity provider, as in `oauth` mode. A page served by Instant MCP
lets each person connect their upstream account once.

It needs everything option 3 needs on the upstream side (the OAuth client, the encrypted store,
refresh, removal). On top of that:

- the link page must know who is linking, so Instant MCP becomes an OAuth client of the identity
  provider too, with a browser session;
- a person who has not linked must be told where to go, from inside a tool call. MCP has a way to
  send a URL to the person; what clients do with it varies;
- the link between an identity and an upstream account is new state with its own attack: an
  attacker who gets a victim to finish the attacker's link, or the reverse.

It is the right shape for one case: an organization that wants its own single sign-on to decide who
gets in, for an API that belongs to someone else. Option 3's `allow` covers part of that case.

**Verdict**: not now. If it is wanted later it reuses the store, the upstream client and the
credential provider of option 3.

### Option 3, built-in authorization server

One provider, one sign-in, and both problems solved. The person's identity is their account at the
API's provider, so what they may do is decided where the data is.

The cost is real. Instant MCP holds a signing key and people's tokens, serves HTML, and takes on a
class of bug that has a record. Advisories against other MCP OAuth proxies, read on 2026-12-08:

| Advisory | What went wrong |
| --- | --- |
| FastMCP GHSA-c2jp-c369-7pvx (2025-10) | Confused deputy through one static client in front of a provider without registration. |
| FastMCP CVE-2026-27124 (2026-03) | The callback did not check that the browser finishing the flow had given consent. GitHub skips its own consent page for a client it has already approved. |
| FastMCP CVE-2025-69196 | `resource` ignored; tokens usable at other servers. |
| FastMCP GHSA-78c8-3jhx-5mg7 (2026-11) | A code redeemed twice when two requests raced. |
| FastMCP GHSA-2qh8-g8rv-3mx5 (2026-10) | The metadata document cache and client store grew without bound. |
| Cloudflare workers-oauth-provider CVE-2025-4143 | `redirect_uri` checked at the token endpoint only, not at authorization. |
| Cloudflare workers-oauth-provider CVE-2025-4144 | PKCE could be downgraded. |

Each of these is a row in the spec's defense tables (D-01, D-08, D-14, D-10, D-12, D-07, D-10).
The first two are the attacks the prototype ran.

**Verdict**: recommended, with the protocol parts adopted and the defenses tested one by one.

## Prototype

A throwaway prototype was written and run. It is not in this change: commit `04c0c98` on this
branch adds it and the next commit removes it, so it can be read from the pull request and is not
merged. Two scripts, about 1,000 lines together, all on loopback.

### `prototype.mjs`: the whole path, written by hand

- A fake upstream provider and API: one pre-registered client with a secret, PKCE, opaque tokens,
  a refresh token that rotates, and a person who is already signed in and has already consented
  there.
- An authorization server of about 280 lines: metadata, a consent page, state, the callback, codes,
  JWT access tokens, rotating refresh tokens.
- The real runtime and HTTP transport from `dist/`, with `OAuthTokenAuth` unchanged as the resource
  server and a `CredentialProvider` that reads an encrypted file.
- The MCP SDK's own client, and a scripted browser with a cookie jar.

What it showed (29 checks, all passing, on each of several runs):

| Assumption | Result |
| --- | --- |
| A real client implementation finds an authorization server on the same origin as `/mcp` and signs in with a Client ID Metadata Document and no registration. | Yes. The SDK client sent its document URL as `client_id` and never asked to register. |
| The resource-server check from `oauth` mode works unchanged on tokens Instant MCP issues. | Yes. `OAuthTokenAuth` took the issuer's documents from an in-process `httpClient`, so the server does not have to fetch from itself before it listens. |
| `CredentialProvider` (spec 134) is enough to give each person their own upstream token. | Yes for `resolve` and `secrets`. Two people calling one tool reached the API as themselves, and the tokens were redacted. One gap in `invalidate`; see the first finding. |
| The client never holds an upstream token and the upstream never sees an Instant MCP token. | Yes; both asserted. |
| The SDK client refreshes an expired Instant MCP token by itself. | Yes, with rotation. |
| The consent page stops the confused-deputy attack. | Yes. A victim who is signed in upstream follows the attacker's link and gets a page. **With the consent step switched off, the attacker received a code and called `/mcp` as the victim.** |
| The state cookie stops the consent bypass. | Yes. The attacker approves in their own browser and hands the upstream link to the victim; the callback refuses. **With the cookie check switched off, the attacker received a code and called `/mcp` as the victim.** |
| Requests that must not redirect do not. | A redirect URI that differs by one path segment, another client's redirect URI, an unknown client, no PKCE, a consent form from another browser, a form posted twice, a code redeemed with a wrong verifier and then again: all refused. |
| An encrypted file gives nothing away without the key. | The file held no token, subject or login; another key read nothing. |
| Someone not on the list is refused and nothing is stored. | Yes. |

### Findings that change the design

1. **`invalidate` must be told which credential was refused.** Three calls at once met an expired
   upstream token. All three were answered, but the upstream token was refreshed twice: a call
   whose `401` arrived after another call's refresh had finished asked for a refresh again,
   because `invalidate(context)` does not say which token was refused. With a provider that ends
   the old access token on refresh (GitHub), the second refresh ends the token the first callers
   were just given. The prototype stopped it with a clock, which is a guess. The fix is to pass the
   refused `AppliedCredential` to `invalidate`, so that the provider can see that the stored token
   is already a newer one and answer true without refreshing. It is one optional field on an
   internal interface; `bearer` and `header` ignore it.
2. **Refresh before expiry.** A write is never sent twice (spec 134), so a write that meets an
   expired upstream token returns the `401` to the agent. The provider has to renew ahead of
   `expires_in`, and keep the `401` path for providers that state no expiry.
3. **Removal has to be checked at `/mcp`.** Deleting a person's stored tokens made their next call
   return `credential-unavailable`, but the request itself was still accepted until their access
   token expired. Because the authorization server and the resource server are one process, the
   check can ask whether the subject still has a grant, on every request. The spec requires it
   (D-18). The prototype removed the person inside the server's own process. A command is another
   process, which the prototype did not try: see "Design decisions" for how the server sees it.
4. **The HTTP transport needs one way to hand a path to a handler.** The prototype put a small
   router in front of `HttpTransportAdapter`, which answers 404 for everything but its own paths.
   The product needs the adapter to route `/.well-known/oauth-authorization-server` and `/oauth/*`
   to this mode when it is configured, before authentication, like the metadata document today.
5. **A dead answer kills a consent page.** The prototype discards a pending consent on the first
   form that names it, valid or not. That is the safe order. The identifier is 192 random bits, so
   nobody else can name it.

### `adopt-oidc-provider.mjs`: the protocol parts from a library

`oidc-provider` 9.16.1 on plain `node:http`, with about 40 lines of configuration, its Client ID
Metadata Document feature on, and JWT access tokens for the `/mcp` audience.

- The SDK client signed in with its metadata document and PKCE, and got a refresh token.
- The access token was `{"alg":"ES256","typ":"at+jwt"}` with `iss`, `aud` (the `/mcp` URL), `sub`,
  `client_id`, `scope`, `exp`, `jti`. `OAuthTokenAuth`, unchanged, accepted it and returned the
  subject.
- It served RFC 8414 metadata with `client_id_metadata_document_supported`, `S256` and the `iss`
  response parameter.

Three things had to be found out:

- A metadata document states no ID token algorithm, and the library's default is RS256. With only
  an ES256 key every such client was refused (`id_token_signed_response_alg must be 'ES256'`)
  until `clientDefaults` said otherwise. A real client's document is unlikely to state one.
- A scope listed in the library's `scopes` must also be granted as an OpenID scope, or the
  interaction repeats without end.
- By default the metadata lists five client authentication methods. It has to be cut to `none`:
  Claude presents a second, confidential document when it sees `private_key_jwt`.

### What the prototype did not test

- **The two halves together.** The consent page and the upstream sign-in were run with the
  hand-written server. The library was run with a fixed person in place of the upstream sign-in.
  That the upstream sign-in fits inside the library's interaction, with the state created only
  after consent, is an inference from the library's design, not a result.
- **A real browser.** Cookies were handled by a script, over plain http. The `__Host-` prefix,
  `Secure` and `SameSite=Lax` were sent but nothing enforced them.
- **A real provider and a real client.** No GitHub, no Google, no Claude, no ChatGPT.
- **Fetching a metadata document over the network.** The documents came from memory. The address
  guard that would be used exists and is tested (`NodeHttpClient`), but not on this path.
- **Restart, a damaged store, two instances, key rotation, a refused upstream refresh.**
- **A command run beside the server**, and **a refresh token replayed after a restart**. The
  prototype kept refresh tokens in memory and forgot a token once it was used, so it could not
  tell a replay from an unknown token. The spec requires both to work and names the tests.

## Build or adopt

| | Adopt `oidc-provider` | Write it | MCP SDK helpers |
| --- | --- | --- | --- |
| What it is | An OAuth 2 and OpenID Connect server library. MIT. OpenID certified. By the author of `jose`, which this project already depends on. 9.16.1, released 2026-12-07. | The prototype's 280 lines, grown to cover the specification. | `mcpAuthRouter` and `ProxyOAuthServerProvider` in `@modelcontextprotocol/sdk` 1.x. |
| Fits `node:http` | Yes: `provider.callback()` is a request handler. Run in the prototype. | Yes | No: needs express. |
| Metadata documents | Built in, marked experimental (draft 03), off until acknowledged, may change in a minor release. Bounded cache, size limit, a hook for which hosts may be fetched, and the fetch function can be replaced. | To write, with the address guard this project has. | Client side only. |
| PKCE, exact redirect URIs, one-time codes, refresh rotation with reuse detection, `resource`, `iss`, JWT access tokens | All there, and they are the places the advisories above are about. | To write and to keep right. | Partly. `ProxyOAuthServerProvider` redirects straight to the upstream provider with no consent step. |
| Maintained | Yes | By this project | No. In SDK 2.x the helpers are a frozen copy, deprecated on npm: "Use ... a dedicated OAuth server in production." |
| Cost | 34 packages and 3.0 MB installed, including `koa`. Its own vocabulary (interactions, grants, adapters). Session and interaction cookies of its own to check against D-06. | No dependency. Every protocol bug is ours. | - |

**Recommendation: adopt `oidc-provider`, pinned to an exact version, loaded only in this mode.**
The protocol parts are where independent projects have shipped the same bugs, and a certified
library by a maintainer this project already relies on is the smaller risk. The parts written here
are the ones no library has: the consent page, the upstream sign-in and its state, the store, the
`allow` check, and the credential provider.

Conditions on that recommendation:

- The experimental metadata document feature is held by this project's own tests (D-12), so that
  an upgrade that changes it fails in CI.
- Its fetch is replaced by one built on `NodeHttpClient`, so that the address guard is the tested
  one.
- Its cookies are checked against D-06 in a real browser before the mode leaves preview.
- If the upstream sign-in does not fit its interaction with the state made only after consent
  (the untested inference above), fall back to writing the server. The first implementation issue
  settles this before anything else is built on it.

**The upstream side is written here**, on the existing `HttpClient` and `jose`: one authorization
URL, two form posts, an optional ID token check. A client library (`oauth4webapi`) was considered.
It would bring its own HTTP, around the address guard, for a part that is small.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Compliant. The allowlist and the write rule are untouched. Signing in grants no operation. |
| II. Fixed, validated upstream destinations | Compliant, with new destinations. The provider's endpoints are fixed in validated configuration and go through the address guard. A client's metadata document URL is not fixed by the operator: it is https only, public addresses only, no redirects, bounded, and can be limited to listed hosts. That is a new kind of outbound request and D-12 holds it. |
| III. Secrets out of config, logs, output | Compliant, and it needs an addition. Tokens are now stored. The principle speaks of configuration, logs and output, not of a store. Proposed amendment (minor): "Credentials that are stored MUST be encrypted at rest with a key that is not kept with them." Made in version 1.1.0 of the constitution ([specs/187-stored-credentials-amendment](../187-stored-credentials-amendment/spec.md)). Inbound and upstream authentication stay separate; no token crosses. |
| IV. Small internal interfaces with simple defaults | Compliant. One new boundary, the store, with a file implementation. `CredentialProvider` gains one optional field. No public extension point. The default remains no authorization server. |
| V. Portable core on the official MCP SDK | **Deviation, stated.** "HTTP handling SHOULD be stateless where practical so replicas can scale horizontally." This mode keeps state and runs as one instance. It is opt-in, the other modes stay stateless, and a per-person token cannot be had without keeping it somewhere. The execution core is not touched. |
| VI. Safety boundaries are tested | Compliant. Twenty defenses, one test each, each seen to fail without its defense. |

## Design decisions

- **A new `server.auth.type`, not a flag on `oauth`.** In `oauth` mode Instant MCP issues nothing
  and stores nothing, and its guide says so. That stays true for everyone who uses it.
- **A new `credentials.type`, `person`.** The inbound and the upstream sides remain two sections.
  `credentialProviderFor` gets one more case, as spec 134 intended.
- **The issuer is the origin of `publicUrl`.** Endpoints are under `/oauth/`, metadata at
  `/.well-known/oauth-authorization-server`. Claude's documentation allows the resource and
  the authorization server behind one domain.
- **The subject is the provider's stable id, alone.** One provider per deployment, so no prefix.
  If a second provider is ever allowed, subjects need one, and that is a migration of the store:
  the store format carries a version for it.
- **Consent every time.** Nothing to remember, nothing to bind to a person who is not yet known,
  and no cookie that says "this browser approved that client". The person meets the page once per
  client until their refresh token ends.
- **Access is checked at `/mcp` against the store** on every request (finding 3). The server
  answers from a copy in memory, and that copy is not kept current by the server alone: the
  `auth` commands are other processes. So the store has a change counter that every writer
  raises, the server compares it on every request to `/mcp` and to the token endpoint (one
  `stat`), and reads the store again when it has moved. An admin endpoint on the server was
  considered instead; it would be a second way in that needs its own authentication, and the
  commands would not work with the server stopped.
- **Every write holds the store's lock**, by a command or by the server, and the server checks
  under the lock that a person's record is still there before it writes renewed tokens to it. A
  removal cannot be undone by a renewal that was in flight.
- **Reuse detection is state, and it is on disk.** One record per sign-in holds the digest of the
  current refresh token and the digests of spent ones, each kept for the refresh token lifetime
  after it was spent. Access tokens name their sign-in (`sid`), so ending a sign-in ends them at
  their next request too. With `oidc-provider` this is its adapter: it keeps a consumed refresh
  token until it expires and ends tokens by grant, and it requires `consume` to be atomic, which
  the lock gives. The adapter is written on the file store, not on the library's in-memory one.
- **Only what can be lost without breaking a promise is in memory**: requests in progress, codes,
  the document cache. Each is refused when unknown, so a restart only turns a detected replay
  into an unknown one.
- **`allow` is required.** The safe default for "who may sign in" is nobody.
- **Loopback redirect URIs ignore the port**, as OAuth 2.1 says, because Claude Code listens on a
  port that changes. Everything else is an exact string.
- **The store is a directory of small encrypted files**, one per person, written by rename. No
  database. The format has a version.
- **Commands**: `instant-mcp auth list`, `auth remove <subject>`, `auth rotate-key` (and
  `--now`). They read the same configuration and key as `serve`, write through the lock and the
  counter, and need no running server.

## Proposed layout

Nothing below exists yet.

- `src/config/schema.ts`: `server.auth.type: upstream`, `credentials.type: person`, and the
  startup checks that tie them together.
- `src/auth-server/`: `provider.ts` (the library, configured), `consent.ts` (the page),
  `upstream.ts` (the OAuth client), `store.ts` (the interface and the file store), `allow.ts`,
  `credential.ts` (the `CredentialProvider`).
- `src/transport/http.ts`: a route for the mode's paths, before authentication.
- `src/executor/types.ts`, `executor.ts`: the refused credential passed to `invalidate`.
- `src/cli/auth.ts`.
- `test/helpers/upstream-provider.ts`, `test/auth-server/`, `test/e2e/per-person.test.ts`.
- `docs/how-to/call-the-api-as-each-person.md`, `docs/configuration.md`,
  `docs/how-to/fix-common-errors.md`, `docs/architecture.md`.

## Follow-up issues

To be opened when the decision is recorded in #136. Each is one pull request with its own spec
directory.

1. **`invalidate` is told which credential was refused**, and a provider may renew before expiry.
   Small, in `src/executor`, useful to #41 as well. No dependency on the rest.
2. **Configuration for the mode**: schema, JSON schema, startup checks, `instant-mcp env` refusal.
   No runtime.
3. **The encrypted store**, with its lock and change counter, and `instant-mcp auth list`,
   `remove`, `rotate-key`, tested against a running server.
4. **The upstream OAuth client and the `person` credential provider**, against the offline test
   provider. Blocked by 1, 2, 3.
5. **The authorization server**: the library, the consent page, the callback, the routes, D-01 to
   D-20. It starts by settling the untested inference under "Build or adopt". Blocked by 2, 3, 4.
6. **The guide**, with GitHub and Google run for real, and real clients. Blocked by 5.
7. **Constitution amendment** for stored credentials (principle III). With 3.

Not opened unless asked for: token exchange as a credential type; account linking.
