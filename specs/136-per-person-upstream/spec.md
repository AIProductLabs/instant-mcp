# Feature Specification: Each person calls the upstream API as themselves

**Feature Branch**: `fv/136-work` (issue AIProductLabs/instant-mcp#136)

**Created**: 2026-12-08

**Status**: Proposed. Nothing here is implemented. This document and [plan.md](plan.md) are the
deliverable of #136: a specification and a recommendation, for a decision. No runtime code changes
with them.

**Input**: "Today a deployment holds one upstream credential, and the API sees that credential
whoever signed in. For many APIs that is wrong: what a person may read depends on who they are, the
API's own audit log should name them, and no shared account with broad access should exist. A
second problem appears with the same APIs. MCP clients expect to register themselves with an
authorization server. Several widely used providers accept only clients that an administrator
registered in advance."

Earlier work: [034-inbound-oauth](../034-inbound-oauth/spec.md),
[133-mcp-authorization-2026-07-28](../133-mcp-authorization-2026-07-28/spec.md),
[134-credential-provider](../134-credential-provider/spec.md).

## Recommendation

**Build option 3, a built-in authorization server, as a new and separate mode.** Take the
client-facing OAuth protocol from a reviewed library and write only the parts that are specific to
this product. Do not build option 1 or option 2 now. The reasons, the comparison and the evidence
from the prototype are in [plan.md](plan.md). The rest of this document specifies option 3.

| Option | Verdict | Main reason |
| --- | --- | --- |
| 1. Token exchange | Not now. A later credential type. | Works only when sign-in and the API share one identity provider that supports it. It does nothing for the providers named in the issue (GitHub, Google), and it leaves the registration problem where it is. |
| 2. Account linking | Not now. Reuses half of option 3 if it is wanted later. | Two providers to configure and two sign-ins for each person, the same stored tokens as option 3, and a new binding (identity provider subject to upstream account) that has its own attack. |
| 3. Built-in authorization server | **Recommended.** | One provider, one sign-in, and it solves both problems. The cost is that Instant MCP issues tokens and keeps state. The specification below is mostly about paying that cost safely. |

## Words used here

- **Upstream provider**: the authorization server of the API, such as GitHub or Google. Instant
  MCP is one pre-registered OAuth client of it.
- **Upstream token**: an access or refresh token the upstream provider issued for one person.
- **Instant MCP token**: an access or refresh token Instant MCP issued to an MCP client.
- **Person**: someone who signs in. Identified by the upstream provider's stable id for the
  account, called the **subject**.
- **Store**: the directory where this mode keeps its data.

## Roles, and why this is not token passthrough

In this mode Instant MCP has three roles, in one process:

| Role | Towards | What it does |
| --- | --- | --- |
| Authorization server | MCP clients | Accepts a client, shows the consent page, issues Instant MCP tokens for its own audience. |
| Resource server | MCP clients | Checks an Instant MCP token on every request to `/mcp`, as `server.auth.type: oauth` does today. |
| OAuth client | The upstream provider | Sends the person to sign in, receives the upstream tokens, stores them, and uses them to call the API. |

```text
MCP client ──(1) authorize ─────────────▶ Instant MCP ──(3) authorize ──▶ upstream provider
           ◀─(2) consent page ──────────              ◀─(4) code ───────  (the person signs in)
           ◀─(6) code ──────────────────              ──(5) code ⇄ upstream tokens (stored)
MCP client ──(7) code ⇄ Instant MCP token ▶ Instant MCP
MCP client ──(8) POST /mcp, Instant MCP token ▶ Instant MCP ──(9) API call, that person's upstream token ▶ API
```

The MCP specification (revision 2026-07-28) calls this an "MCP proxy server": "An MCP server that
connects MCP clients to third-party APIs, offering MCP features while delegating operations and
acting as a single OAuth client to the third-party API server." It forbids token passthrough: "MCP
servers **MUST NOT** accept any tokens that were not explicitly issued for the MCP server", and
"The MCP server **MUST NOT** pass through the token it received from the MCP client."

This mode keeps both rules because there are two separate sets of tokens and neither crosses:

- **The client never receives an upstream token.** Upstream tokens exist in the store and in the
  `Authorization` header of upstream requests. They are in no response to a client, no redirect,
  no error text and no log line, and they are redacted from tool results as credentials are
  today.
- **The upstream never receives an Instant MCP token.** The only things sent to the upstream
  provider are its own authorization code, its own refresh token and the client secret. The API
  receives the person's upstream token and nothing else.
- **`/mcp` accepts only Instant MCP tokens**: a JWT signed by this deployment's key, with this
  deployment's issuer and audience. An upstream token presented to `/mcp` is refused.

The constitution already says it: "MCP client authentication MUST stay separate from upstream API
authentication. An MCP access token MUST NOT be forwarded upstream as an API credential."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Each person's calls reach the API as that person (Priority: P1)

Two people add the same server URL to their clients. Each signs in once, at the upstream provider.
Both call the same tool. The API receives two different credentials, returns to each what that
person may see, and its audit log names each of them.

**Independent Test**: the offline test provider and the scripted client (see "Testing").

**Acceptance Scenarios**:

1. **Given** two people who have signed in, **When** each calls the same tool, **Then** the
   upstream requests carry each person's own upstream token.
2. **Given** a person's upstream access token has expired, **When** they call a tool, **Then** it
   is renewed with their upstream refresh token and the call is answered, for a read and for a
   write.
3. **Given** the upstream provider refuses the refresh, **Then** the person's stored tokens are
   deleted, the call returns `credential-unavailable`, and the client's next refresh is refused
   so that it sends the person to sign in again.
4. **Given** any tool result or log line, **Then** it contains no upstream token and no Instant
   MCP token.

### User Story 2 - A client that registers itself can connect to a provider that does not allow it (Priority: P1)

The upstream provider accepts only the one client the operator registered by hand. An MCP client
that identifies itself with a Client ID Metadata Document connects by URL, with nothing entered by
hand in the client.

**Acceptance Scenarios**:

1. **Given** the server's URL, **When** the MCP SDK's client connects, **Then** it finds the
   authorization server from the protected resource metadata, uses its metadata document as
   `client_id`, and completes sign-in with PKCE.
2. **Given** a client the operator listed under `clients.registered`, **Then** it connects with
   that client id and its listed redirect URIs.
3. **Given** the authorization server's metadata, **Then** it has no `registration_endpoint`.

### User Story 3 - The person sees who is asking before anything is sent upstream (Priority: P1)

**Acceptance Scenarios**:

1. **Given** any authorization request, **When** it is valid, **Then** the answer is the consent
   page, and no request has gone to the upstream provider.
2. **Given** a person who is already signed in at the upstream provider and has already approved
   Instant MCP's client there, **When** they follow a link an attacker made for the attacker's
   client, **Then** they see the consent page naming that client and where it will be sent, and
   nothing is sent to the attacker unless they approve.
3. **Given** an attacker who approves the consent page in their own browser and gives the
   resulting upstream link to someone else, **When** that person follows it, **Then** the callback
   refuses, because the state does not belong to their browser.

### User Story 4 - The operator decides who may sign in (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a configuration without `allow`, **Then** it is refused at startup.
2. **Given** `allow.subjects` or `allow.claims`, **When** someone else completes the upstream
   sign-in, **Then** they get an error page, nothing is stored, and no code is issued.
3. **Given** a person the operator removes, **Then** their next request to `/mcp` is refused,
   whatever the lifetime left on their access token, and their stored tokens are gone.

### User Story 5 - Nothing changes for existing configurations (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a configuration with `server.auth.type: bearer` or `oauth`, or with none, **Then** it
   starts the same server, creates no store, and loads none of the new code.

### User Story 6 - A stolen store is not a stolen set of accounts (Priority: P2)

**Acceptance Scenarios**:

1. **Given** a copy of the store without the key, **Then** it yields no upstream token, no Instant
   MCP token, no signing key and no subject.
2. **Given** a record moved under another person's id, or changed, **Then** it does not decrypt.

## Confused-deputy defenses

Every protection the MCP security guidance requires of a proxy server, with what this mode does.
Sources: `basic/security_best_practices` (BCP) and `basic/authorization/security-considerations`
(SEC) of revision 2026-07-28, read on 2026-12-08. "MUST" lines are quoted as written. Each row is
one defense with one test (see "Testing").

| Id | Requirement | What Instant MCP does |
| --- | --- | --- |
| D-01 | SEC: "MCP proxy servers using static client IDs **MUST** obtain user consent for each [dynamically registered client] before forwarding to third-party authorization servers". BCP: "Check this registry **before** initiating the third-party authorization flow". | Every valid authorization request is answered with the consent page. The redirect to the upstream provider is sent only in answer to an approved consent form. |
| D-02 | BCP: "Maintain a registry of approved `client_id` values per user"; "Store consent decisions securely (server-side database, or server specific cookies)". | The first version remembers no consent. An approval is valid for the one authorization request it was given for and is kept server-side until the callback. The registry is therefore the set of pending approvals. This is stricter than the text and is an interpretation; see "Decisions for the reviewer". |
| D-03 | BCP, consent page: "Clearly identify the requesting MCP client by name"; "Display the specific third-party API scopes being requested"; "Show the registered `redirect_uri` where tokens will be sent". SEC: "**MUST** clearly display the redirect URI hostname during authorization"; "**SHOULD** display additional warnings for `localhost`-only redirect URIs". | See "The consent page". |
| D-04 | BCP: "Implement CSRF protection (e.g., state parameter, CSRF tokens)". | The form carries a token that is tied to a cookie set with the page. A form posted without that cookie, from another browser, or a second time is refused. |
| D-05 | BCP: "Prevent iframing via `frame-ancestors` CSP directive or `X-Frame-Options: DENY`". | Both headers, on every page this mode serves. |
| D-06 | BCP, cookies: "Use `__Host-` prefix for cookie names"; "Set `Secure`, `HttpOnly`, and `SameSite=Lax` attributes"; "Be cryptographically signed or use server-side sessions"; "Bind to the specific `client_id`". | Every cookie this mode sets has the `__Host-` prefix, `Path=/`, `Secure`, `HttpOnly`, `SameSite=Lax` and a lifetime of ten minutes. A cookie holds a random value that names a server-side record; the record holds the client id and the redirect URI. |
| D-07 | BCP: "Validate that the `redirect_uri` in authorization requests exactly matches the registered URI"; "Use exact string matching (not pattern matching or wildcards)". SEC: "Authorization servers **MUST** validate exact redirect URIs against pre-registered values". | The redirect URI is compared as a string with the client's list, at the authorization endpoint before anything else happens, and again at the token endpoint. One exception, from OAuth 2.1: the port of a loopback redirect URI is not compared. Until the client and the redirect URI are both valid, no response redirects anywhere: the answer is an error page. |
| D-08 | BCP, state: "Generate a cryptographically secure random `state` value for each authorization request"; "Store the `state` value server-side ... **only after** consent has been explicitly approved"; "Set the `state` tracking cookie/session **immediately before** redirecting to the third-party identity provider"; "Validate at the callback endpoint that the `state` query parameter exactly matches the stored value in the callback request's cookies"; "Reject any callback requests where the `state` parameter is missing or does not match"; "Ensure `state` values are single-use (delete after validation) and have a short expiration time (e.g., 10 minutes)". | The state for the upstream request is 256 random bits. It is created, stored and put in its cookie by the handler of the approved consent form, in the response that redirects to the upstream provider, and nowhere else. The callback deletes the record first, then requires the query value, the record and the cookie to agree, within ten minutes. |
| D-09 | SEC: "MCP servers **MUST NOT** pass through the token it received from the MCP client." BCP: "MCP servers **MUST NOT** accept any tokens that were not explicitly issued for the MCP server." | See "Roles". |

Further defenses that the guidance places on authorization servers, which Instant MCP now is:

| Id | Requirement | What Instant MCP does |
| --- | --- | --- |
| D-10 | PKCE. Clients "**MUST** use the `S256` code challenge method"; metadata must include `code_challenge_methods_supported`. | `S256` is required on every authorization request; `plain` and a missing challenge are refused. A code works once, also when two requests redeem it at the same moment, and only for the client and redirect URI it was issued to. |
| D-11 | SEC: "Authorization servers **MUST** take precautions to prevent redirecting user agents to untrusted URI's". | As D-07. Error responses go to the redirect URI only after it has been validated for that client. |
| D-12 | Client ID Metadata Documents: "**MUST** validate that the fetched document's `client_id` matches the URL exactly"; "**MUST** validate redirect URIs presented in an authorization request against those in the metadata document"; "**MUST** validate the document structure is valid JSON and contains required fields"; "**SHOULD** consider Server-Side Request Forgery (SSRF) risks". | See "Registration". |
| D-13 | SEC: "For public clients, authorization servers **MUST** rotate refresh tokens". | Every refresh returns a new refresh token. A refresh token that is used twice ends the sign-in it came from: its refresh tokens and its access tokens. Spent tokens are remembered in the store, so this is also true after a restart, and when the thief used the token first. |
| D-14 | Audience. Clients send `resource`; tokens are bound to it. | A `resource` other than this server's URL is refused. Every access token carries this server's URL in `aud`. |
| D-15 | AUTH: "MCP authorization servers **SHOULD** include the `iss` parameter in authorization responses, including error responses". | Sent on every authorization response, and advertised. |
| D-16 | BCP: "MCP servers that implement authorization **MUST** verify all inbound requests. MCP servers **MUST NOT** treat possession of a state handle as authentication." | Unchanged: every request to `/mcp` is checked. The consent, state and code values authorize one step of one flow and nothing else. |

Not in the guidance, and needed here:

| Id | Defense |
| --- | --- |
| D-17 | A person who is not allowed to sign in gets no code, and nothing about them is stored. |
| D-18 | A removed person's next request is refused, without waiting for their access token to expire, also when they were removed by a command while the server was running. A renewal in flight does not bring them back. |
| D-19 | A stored record decrypts only under its own id and only with the key. |
| D-20 | The upstream provider's answer is checked: PKCE is used towards it where it supports PKCE, its `iss` response parameter is compared when it sends one, and an ID token is verified against the provider's keys, issuer, audience and nonce. |

## The consent page

One page, served by Instant MCP, with no script and nothing loaded from elsewhere.

It shows:

- the client's name, from its metadata document or its entry in `clients.registered`, with a line
  saying that a client chooses its own name;
- the host the person will be sent back to, as the most prominent item, and the full redirect URI;
- a warning when the redirect URI is a loopback address: any program on that computer can receive
  the answer;
- the upstream provider's name and the scopes Instant MCP will ask it for, as configured;
- the name of the API (`info.title` of the description) and this server's URL;
- two buttons, Allow and Deny. Deny returns `access_denied` to the client.

Every value from a client is escaped. Headers: `Content-Security-Policy: default-src 'none';
frame-ancestors 'none'; form-action 'self'`, `X-Frame-Options: DENY`, `Cache-Control: no-store`,
`Referrer-Policy: no-referrer`.

## Registration

- **Client ID Metadata Documents** are the way a client registers. The metadata advertises
  `client_id_metadata_document_supported: true` and `token_endpoint_auth_methods_supported:
  ["none"]`; Claude uses a metadata document only when both are there.
  - The document is fetched over https only, through the same address guard as upstream requests:
    no private, loopback, link-local or metadata address, checked on the address connected to; no
    redirects; at most 5 KB; a five-second limit.
  - `client_id` in the document must equal the URL exactly. `client_name` and `redirect_uris` are
    required. A document that asks for a client secret method is refused.
  - Documents are cached as their HTTP headers allow, for at least 30 seconds and at most a day,
    in a cache of fixed size.
  - `clients.metadataDocumentHosts`, optional: when set, only documents from those hosts are
    accepted.
- **Pre-registered clients**: `clients.registered`, a list of client ids with their exact redirect
  URIs, for a client that cannot use a metadata document. The person or an administrator enters
  the client id in the MCP client. All clients are public: there are no client secrets.
- **Dynamic Client Registration is not offered.** The MCP specification deprecated it in
  2026-07-28. It is an endpoint anyone can write to, it needs a client store that grows without
  bound, and it is the registration method the confused-deputy attack is described with. Claude,
  Claude Code, ChatGPT and VS Code all document support for metadata documents. If verification
  with real clients finds one that needs it, that is a separate decision.

## Tokens Instant MCP issues

| | |
| --- | --- |
| Access token | A JWT (`typ: at+jwt`), signed with ES256. Claims: `iss` (this server's origin), `aud` (this server's URL, exactly as `publicUrl`), `sub` (the subject), `sid` (the sign-in the token came from), `client_id`, `exp`, `iat`, `jti`. |
| Access token lifetime | 15 minutes by default; `tokens.accessTokenMinutes`, 5 to 60. |
| Refresh token | 256 random bits. Only its SHA-256 digest is stored. Issued with every access token. |
| Rotation | Each use returns a new refresh token and ends the old one. The digest of the ended one is kept, marked as spent, with the sign-in it belongs to. A spent token that is presented again ends that sign-in: its current refresh token stops working, and so do its access tokens, at their next request. This holds across a restart, because spent digests are in the store. |
| How long a spent digest is kept | For `tokens.refreshTokenDays` after it was spent, or until its sign-in ends, whichever is first. A sign-in that is not used for that long has ended anyway, so every replay that could still do harm is seen. The number of digests kept for one sign-in is therefore bounded by that time, not by how long the sign-in lives. |
| Refresh token lifetime | 30 days without use by default; `tokens.refreshTokenDays`. It also ends when the person is removed or the upstream provider refuses to renew their upstream token. |
| Audience | An authorization or token request whose `resource` is not `publicUrl` is refused with `invalid_target`. |
| Signing key | One ES256 key pair, made at first start, kept in the store encrypted. The public key is at `/oauth/jwks`. |
| Key rotation | `instant-mcp auth rotate-key` writes a new key to the store and records, with the old one, the time one access-token lifetime ahead at which it is withdrawn. A running server picks both up at its next request (see "Commands and a running server"): it signs with the new key and publishes the old public key until that time. `auth rotate-key --now` withdraws the old key at once, which ends every access token in use; that is the form to use after a theft. Rotation on a schedule is not in the first version. |
| Checking | `/mcp` verifies the signature, `iss`, `aud` and `exp` as `oauth` mode does, with the keys read in the process and not over the network. It then requires that the subject still has a stored grant and that the sign-in named in `sid` has not ended. |

## Stored upstream tokens

**What is kept, per person**: the upstream access token, the upstream refresh token when the
provider gave one, the expiry, the scopes granted, the subject, and the claims that `allow` was
checked against.

**Also kept**:

- the signing keys, each with the time it is withdrawn, when it has one;
- one record per sign-in (one person, one client, one approval): its id, the subject, the client
  id, when it ends, the digest of its current Instant MCP refresh token, and the digests of its
  spent ones with the time each was spent. Ending a sign-in deletes the record, after which every
  token of it is unknown and refused;
- a change counter, described under "Commands and a running server".

**Held in memory only**: authorization requests in progress, consent and state records,
authorization codes, and the metadata document cache. They are lost at restart. That ends
sign-ins that were in progress and weakens no promise made here: each of these values is refused
when it is not found, so a restart can only turn a replay that would have been detected and
refused into one that is unknown and refused. Nothing that must be remembered to keep a promise
(a spent refresh token, an ended sign-in, a removed person, a withdrawn key) is held in memory
only.

**Encryption**: each record is encrypted with AES-256-GCM under a key derived from the value of
the environment variable named by `store.keyEnv`. A record's file name is a keyed hash of the
subject, and that name is authenticated with the record, so a record cannot be moved to another
person. The variable must hold at least 32 characters, as an inbound bearer token must; startup refuses
a shorter one, and `instant-mcp token` makes a suitable value (32 random bytes). Files are created with mode `0600` in a directory with
mode `0700`.

**Refresh**: an upstream access token is renewed before it expires, when the provider states an
expiry, and after a `401` from the API otherwise. One renewal runs at a time for one person;
calls that arrive meanwhile wait for it. This matters because providers end the old tokens on
refresh (GitHub: "that refresh token and the old user access token will no longer work").

**Revocation and removing a person**: `instant-mcp auth remove <subject>` deletes the person's
upstream tokens and their sign-in records. Their next request to `/mcp` is refused even with an
unexpired access token, also when the command is run while the server is running; the next
section says how. When `provider.revocationEndpoint` is set (RFC 7009), the upstream
tokens are revoked there first. `instant-mcp auth list` prints the subjects that have signed in.
Removing a person does not stop them signing in again: take them off `allow`, or remove their
access at the upstream provider, for that.

**Commands and a running server**: `instant-mcp auth remove` and `auth rotate-key` are separate
processes from `serve`. Sharing the configuration and the key does not make the server see what
they did, so the store carries the means:

- **A change counter**, one small file in the store. Every write to the store, by a command or by
  the server, replaces it with a higher number, by rename.
- **The server reads the counter on every request to `/mcp` and to the token endpoint**, before
  it checks the grant, the sign-in or the key. That is one `stat` of one file. When the counter
  is not the one it last saw, it reads the store again before it answers. What the server holds
  in memory is a copy of the store that is never trusted past a change of the counter.
- **A lock file.** Every write is made while holding it, by a command and by the server alike.
  Under the lock the writer reads the counter, makes its change, and raises the counter.
- **The server never puts back what a command removed.** A renewal of a person's upstream token
  that was in flight when they were removed finishes by taking the lock and finding the record
  gone. It then discards the new tokens, revoking them where `provider.revocationEndpoint` is
  set, and the call returns `credential-unavailable`.
- The commands work the same with no server running. `auth list` only reads; it takes no lock,
  and sees whole records because records are written by rename.

So FR-009 means: a request that arrives after `auth remove` has returned is refused. A request
that was already past the check when the command ran is not interrupted; its upstream call may
complete.

**What an attacker gains from a copy of the store**:

| The attacker has | They can |
| --- | --- |
| The store, without the key | See how many people have signed in, and when files changed. No token, no signing key, no subject. Refresh token digests are of 256-bit random values and cannot be reversed. |
| The store and the key, without the upstream client secret | Two different things. **Directly at the API**: use each person's upstream access token until it expires (GitHub: 8 hours; Google: the time it states in `expires_in`). They cannot renew them there: both providers require the client secret to refresh. **Through this server, for as long as it stays reachable and unchanged**: the copy holds the signing key, the subjects and the sign-in ids, so they can sign an access token for any person with a stored grant and call every allowlisted tool as that person. The server accepts it, and renews that person's upstream token with its own client secret when it expires. This has no time limit of its own. It ends when the signing key is withdrawn (`auth rotate-key --now`), or for one person when they are removed or their grant is revoked upstream. What they can reach this way is what the allowlist exposes, including any write the operator allowed, not the whole API. |
| The store, the key and the client secret | Act as every person who signed in, directly at the API and for everything the grant covers, until each grant is revoked upstream. |

So the key and the client secret are kept apart from the store: both come from the environment,
never from the store or the configuration file. Keeping the client secret from an attacker limits
them to the allowlist; it does not limit them in time.

After a suspected theft, in this order:

1. Stop the server, or run `instant-mcp auth rotate-key --now`. Until one of these is done the
   attacker can call tools through the server.
2. Revoke the grants at the upstream provider.
3. Change the client secret and the store key, and delete the store. Everyone signs in again.

## Who may sign in

Being able to sign in at GitHub or Google says nothing about being welcome here. `allow` is
required, and has three forms that can be combined (a person must satisfy each form present):

- `allow.subjects`: the upstream provider's stable ids. Never a login name or an email address:
  those can change hands.
- `allow.claims`: values that the person's identity must carry, compared exactly, such as
  `hd: example.com` and `email_verified: true` from a Google ID token.
- `allow.anyone: true`: anyone the upstream provider signs in. It must be written out. It is less
  open than it sounds, and less than `oauth` mode is today: a stranger who signs in gets what the
  API gives *their* account, not what a shared credential can reach. The startup output says that
  this is the setting.

The identity comes from an ID token, verified, when the provider is an OpenID provider, or from
one configured endpoint called with the person's new upstream token (GitHub: `GET /user`). The
subject is one claim of it, named in the configuration (`sub`, `id`), taken as a string.

Group or organization membership that needs a further API call is not in the first version.

## Composition with what exists

- **The `operations` allowlist decides which operations exist. The person's own permissions
  decide what they return.** Every signed-in person is listed the same tools. A person whose
  account may not perform an operation gets the API's own `403`, as a tool error, as today.
- **Writes are off by default**, per operation, as today. Signing in changes nothing about that.
- **Upstream scopes** are one list in the configuration, the same for everyone, and are what the
  consent page shows. The guide says to ask for read scopes when no write is allowed.
- **Response shaping** applies to each result after the call, as today.
- **Search mode** searches the same catalog for everyone.
- **The retry rule of #134 stands**: after a `401`, a read is sent once more and a write is not.
  Renewing before expiry is what keeps a write from meeting an expired token.
- **Logs** carry the subject, as `oauth` mode does. Upstream tokens are redacted per call through
  `CredentialProvider.secrets`.
- **Result caching** does not exist yet. When it does, the subject is the credential identity the
  constitution requires in the cache key.
- **stdio** has no inbound authentication and therefore no person. `credentials.type: person` is
  refused at startup over stdio.

## Configuration

One provider per deployment. The inbound side and the upstream side stay two sections, as they
are today, and each names the other, so that half a configuration is refused at startup.

Field names are a proposal; the implementing change settles them with the JSON schema.

GitHub, through a GitHub App (no OpenID Connect; tokens that expire and rotate):

```yaml
version: 1
api:
  openapi: ./api.github.com.json
  baseUrl: https://api.github.com
operations:
  repos/list-for-authenticated-user: # GET /user/repos: differs by person
  issues/list: # GET /issues: the issues assigned to the person
credentials:
  type: person # the signed-in person's upstream token, as Authorization: Bearer
server:
  transport: http
  host: 0.0.0.0
  auth:
    type: upstream
    publicUrl: https://mcp.example.com/mcp
    provider:
      name: GitHub
      authorizationEndpoint: https://github.com/login/oauth/authorize
      tokenEndpoint: https://github.com/login/oauth/access_token
      clientId: Iv23liEXAMPLE
      clientSecretEnv: GITHUB_CLIENT_SECRET
      scopes: [] # a GitHub App's permissions are set on the app, not asked for
      identity:
        endpoint: https://api.github.com/user
        subject: id
    allow:
      subjects: ["583231", "1024025"]
    store:
      path: /var/lib/instant-mcp
      keyEnv: INSTANT_MCP_STORE_KEY
```

At GitHub the operator registers a GitHub App with the callback URL
`https://mcp.example.com/oauth/callback`, leaves "Expire user authorization tokens" on, and gives
it the permissions the allowlisted operations need.

Google (OpenID Connect; a refresh token only when asked for):

```yaml
version: 1
api:
  openapi: ./calendar.json
  baseUrl: https://www.googleapis.com/calendar/v3
operations:
  calendar.events.list:
credentials:
  type: person
server:
  transport: http
  host: 0.0.0.0
  auth:
    type: upstream
    publicUrl: https://mcp.example.com/mcp
    provider:
      name: Google
      issuer: https://accounts.google.com # endpoints and keys come from its discovery document
      clientId: 1234567890-example.apps.googleusercontent.com
      clientSecretEnv: GOOGLE_CLIENT_SECRET
      scopes:
        [openid, email, "https://www.googleapis.com/auth/calendar.events.readonly"]
      authorizationParams:
        access_type: offline # without it Google gives no refresh token
        prompt: consent
      identity:
        idToken: true
        subject: sub
      revocationEndpoint: https://oauth2.googleapis.com/revoke
    allow:
      claims:
        hd: example.com
        email_verified: true
    store:
      path: /var/lib/instant-mcp
      keyEnv: INSTANT_MCP_STORE_KEY
```

At Google the operator creates an OAuth client of type "Web application" with the redirect URI
`https://mcp.example.com/oauth/callback`, and publishes the consent screen: a project left in
"Testing" gets refresh tokens that stop after seven days.

Both examples are written from the providers' documentation as read on 2026-12-08. Neither has
been run. The implementing change runs each and records it, as the Auth0 example was.

The differences between the two are why they were chosen, and each needs a field:

| | GitHub | Google |
| --- | --- | --- |
| Endpoints | Written out | From the issuer's discovery document |
| Identity | An API call (`identity.endpoint`) | A verified ID token |
| Refresh token | Always, with expiring tokens on | Only with `access_type=offline` (`authorizationParams`) |
| Refresh | Rotates; ends the old access token | Does not rotate |
| Revocation | Its own API, not RFC 7009: by hand in the first version | RFC 7009 |
| Limiting sign-in | A list of ids | A claim (`hd`) |

Paths the operator's proxy must pass to the server, besides those `oauth` mode needs:
`/.well-known/oauth-authorization-server` and everything under `/oauth/`.

## State, and several instances

This mode keeps data on disk. `bearer` and `oauth` modes keep none, and that does not change.

- **The first version is for one instance.** The store is a directory on a volume that outlives
  the container. Requests in progress are in memory.
- **Two instances on one store do not work**: a sign-in that starts on one and returns to the
  other fails, and two instances could refresh one person's rotating upstream token at the same
  moment, which ends the grant. Nothing detects a second instance. The guide says so, and the
  startup output names the store path and says one instance.
- **Restart** keeps everyone signed in. A sign-in that was in progress has to be started again.
  Spent refresh tokens, ended sign-ins and withdrawn keys are still known afterwards.
- **A command beside the server is not a second instance.** `auth remove` and `auth rotate-key`
  write through the store's lock and change counter, and the server sees them at its next request.
- **Backups** of the store are as sensitive as the store.
- A store that several instances can share is a later piece of work behind the same internal
  interface. It is not designed here.

## Compatibility

- `server.auth.type: bearer` and `oauth`, and `credentials.type: bearer` and `header`, are
  unchanged in configuration, behavior, messages and startup checks.
- The configuration `version` stays 1. `upstream` and `person` are new values of two existing
  fields; a configuration that does not use them is read as before.
- The new mode's library is loaded only when the mode is configured. The package gains
  dependencies; a server on stdio or in another mode does not load them.
- `instant-mcp env` refuses a configuration in this mode, as it refuses `requiredScopes`: no
  variable can state it.
- Protected resource metadata is served as today, naming this server's own origin as the
  authorization server.

## Testing

- **An offline test provider** in `test/helpers`: one pre-registered client, PKCE, a person who is
  already signed in and has already consented (the condition the attack needs), and switches for
  the ways providers differ: an ID token or an identity endpoint, a rotating or a fixed refresh
  token, a refresh that ends the old access token, an error reported with HTTP 200.
- **A scripted client**: the MCP SDK's own client, so that discovery, the metadata document, PKCE
  and refresh are a real client's, and a scripted browser with a cookie jar for the pages.
- **One test per defense, D-01 to D-20.** Each is written as the attack: it asserts that the
  attacker does not get the code, the token or the redirect. The change that implements a defense
  records, in a checklist in this directory, that the test was seen to fail with the defense taken
  out, and the date. The prototype did this for D-01 and D-08; see plan.md.
- **End to end**: sign-in, a tool call, expiry and refresh on both sides, removal, restart.
- **Across processes and restarts**, because a test inside one process cannot show these: a
  person removed by the command, run as a child process against a running server, is refused at
  their next request (D-18); a key rotated the same way is used and the old one withdrawn; a
  renewal held open across a removal leaves no record; and a spent refresh token replayed after
  the server was restarted ends the sign-in, in both orders of thief and client (D-13).
- **Real clients**: Claude (web and desktop), Claude Code, ChatGPT and VS Code, each against
  GitHub and Google, recorded in the guide with the date, as #88 does for `oauth` mode. Until a
  pair has been run, the guide says it has not.
- **Coverage**: the new directory is added to the safety-critical floors in `vitest.config.ts`.

## Requirements *(mandatory)*

- **FR-001**: A new `server.auth.type`, `upstream`, MUST make Instant MCP the authorization server
  for its own `/mcp`, with one configured upstream provider.
- **FR-002**: A new `credentials.type`, `person`, MUST supply, per upstream request, the stored
  upstream token of the subject the request is for, through `CredentialProvider`. Each of the two
  types MUST be refused at startup without the other.
- **FR-003**: No upstream token MAY appear in any response to a client, log line or error. No
  Instant MCP token MAY be sent to the upstream provider or the API.
- **FR-004**: Defenses D-01 to D-20 MUST hold, each with a test that asserts the refusal.
- **FR-005**: Client ID Metadata Documents and `clients.registered` MUST be the only ways a client
  becomes known. There MUST be no registration endpoint.
- **FR-006**: Access tokens, refresh tokens and the signing key MUST be as in "Tokens Instant MCP
  issues".
- **FR-007**: Everything stored MUST be encrypted as in "Stored upstream tokens", with the key
  from the environment. Startup MUST fail without the key, with a short key, or when the store
  cannot be decrypted with it.
- **FR-008**: `allow` MUST be present. A person it does not admit MUST get no code and leave
  nothing stored.
- **FR-009**: Removing a person MUST take effect on the first request that arrives after the
  command has returned, whether or not a server was running when it ran. The server MUST NOT
  answer a request to `/mcp` or to the token endpoint from a copy of the store older than the
  store's change counter, and MUST NOT write back a record that was removed.
- **FR-014**: Whatever must be remembered to keep a promise in this document (spent refresh token
  digests with their sign-in, ended sign-ins, removed people, withdrawn keys) MUST be in the
  store and MUST NOT be held in memory only.
- **FR-010**: One renewal of a person's upstream token MUST run at a time, and a call MUST NOT
  cause a renewal of a token that has already been renewed.
- **FR-011**: The allowlist, the write rule, response shaping and search mode MUST behave as
  without this mode.
- **FR-012**: A configuration that does not use the new types MUST start the same server as
  before, with no store and none of the new code loaded.
- **FR-013**: A how-to guide with the two worked examples MUST ship with the mode, marked as a
  preview until real clients have been run.

## Decisions for the reviewer

1. **Option 3, or none.** The recommendation is option 3.
2. **Adopt `oidc-provider`** for the client-facing protocol, with its Client ID Metadata Document
   support, which that library marks experimental. The alternative is to write those parts; see
   plan.md, "Build or adopt".
3. **No remembered consent in the first version** (D-02). The page is shown at every sign-in. A
   client's refresh token means this is rare.
4. **No Dynamic Client Registration.**
5. **`allow` is required**, and `anyone: true` must be written out.
6. **One instance.**

## Smallest first version

One provider. Authorization code with PKCE on both sides. Metadata documents and pre-registered
clients. The consent page at every sign-in. Identity from an ID token or one endpoint. `allow` by
subject, claim, or anyone. An encrypted directory, one instance. JWT access tokens and rotating
refresh tokens with reuse detection that survives a restart. `instant-mcp auth list`, `remove`
and `rotate-key`, which a running server obeys at its next request. The guide with GitHub and
Google.

## What waits

- Token exchange (option 1) as a credential type, and account linking (option 2).
- More than one upstream provider in a deployment.
- Remembered consent. Dynamic Client Registration. Clients that authenticate with a key.
- A store shared by several instances.
- Revocation at providers without RFC 7009 (GitHub). Membership checks that need an API call.
- Signing key rotation on a schedule.
- Tools or scopes that differ by person. A separate scope for writes.
- A page where a person sees and ends their own sign-ins.
- Protocol revision 2026-07-28 on the transport, which is its own piece of work (see
  [133](../133-mcp-authorization-2026-07-28/spec.md)).
