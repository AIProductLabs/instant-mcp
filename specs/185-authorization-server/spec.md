# Feature Specification: The built-in authorization server

**Feature Branch**: `fv/185-work` (issue AIProductLabs/instant-mcp#185)

**Created**: 2026-12-10

**Status**: Implemented, as a preview. `instant-mcp serve` serves per-person sign-in. It is tested
against the offline provider, a scripted browser and a scripted client; real providers, real
browsers and real MCP clients are #186, and the mode stays a preview until then.

**Input**: "Part of the build of #136 (each person calls the upstream API as themselves, option 3:
a built-in authorization server). Step 5. Blocked by #182, #183, #184. Adopt `oidc-provider`
(exact pinned version) for the client-facing protocol; its Client ID Metadata Document support is
marked experimental, so start by settling the untested inference under 'Build or adopt'. Consent
page shown at every sign-in (no remembered consent). No Dynamic Client Registration. One test per
defense that fails when the defense is removed."

Earlier work: [136-per-person-upstream](../136-per-person-upstream/spec.md) specifies the mode and
its defenses, D-01 to D-20; its plan names this step and the question it starts with.
[182-per-person-config](../182-per-person-config/spec.md) is the configuration,
[183-per-person-store](../183-per-person-store/spec.md) the store, and
[184-upstream-client](../184-upstream-client/spec.md) the client of the API's provider and the
credential that sends each person's token. This change is the server that puts them to use.

## Words used here

As in spec 136. The **library** is `oidc-provider`. A **sign-in** is one person at one client,
from an approved consent form to the end of its last refresh token. A **pending** value is one
that lives for one authorization request: the consent record, the state of the upstream sign-in,
the library's interaction, the code.

## The question this change starts with

Spec 136's plan recommends adopting `oidc-provider` on one untested inference: that a sign-in at
another provider fits the library's interaction, with the state for that provider made only after
the person approved the consent form (D-01, D-08).

**It fits.** Settled first, with an experiment against the library before anything was built on
it, and held since by the tests of D-01, D-02 and D-08:

- The library answers a valid authorization request by sending the browser to an address of ours
  (`interactions.url`). That address is the consent page. Nothing about the upstream provider
  exists at that point.
- The approved form makes the state, its record and its cookie, and sends the browser to the
  provider. The callback finds the library's interaction by the id the state's record holds,
  writes the result (`login` and `consent`) and sends the browser to the library's resume path,
  which issues the code.
- A policy with one check, "asked at every sign-in", is satisfied only by a result the callback
  wrote. The library's session store is one that keeps nothing, so no earlier sign-in of the same
  browser counts.

What had to be worked around, each held by a test:

| The library | Here |
| --- | --- |
| Sets its resume cookie on the resume path, which the `__Host-` prefix forbids | The cookie's path is rewritten to `/` (D-06) |
| Sets `Secure` cookies only when it sees https | Every request is handed to it with the host and scheme of `publicUrl`, whatever a proxy wrote |
| Refuses a request that is granted no scope | One scope, `mcp`, is put on every authorization request and granted with the resource |
| Keeps every record through one adapter, by an id it chooses | Refresh tokens and grants are read from the store of #183: a refresh token's value starts with the id of its sign-in, and a grant is made from the sign-in's record |
| Fixes its signing keys when it is set up | It is set up again when the keys in the store change, which a command beside the server does |
| Downloads a metadata document with its own `fetch` | The `fetch` is replaced by one on `NodeHttpClient`, with the address guard always on, that hands on only the members this mode read |

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A person signs in and calls the API as themselves (Priority: P1)

**Independent Test**: `test/cli-sign-in.test.ts`: `instant-mcp serve` from a configuration file,
a scripted browser and client, the MCP SDK's client for the tool call.

**Acceptance Scenarios**:

1. **Given** a configuration in the mode, **When** `serve` starts, **Then** it says that callers
   sign in at the provider through this server, names the store and says one instance, and with
   `allow.anyone` says that everyone the provider signs in is admitted.
2. **Given** two people who signed in, **When** each calls a tool, **Then** the API answers each
   as themselves, and no token a client holds reached the provider or the API (D-09).
3. **Given** a person whose upstream token the API refuses, **Then** it is renewed at the provider
   and the call is answered.
4. **Given** a restart, **Then** every sign-in still works, and a refresh token spent before the
   restart still ends its sign-in when it comes back (D-13).

### User Story 2 - The person sees who is asking before anything is sent upstream (Priority: P1)

**Independent Test**: `test/auth-server/defenses.test.ts`, D-01 to D-06.

**Acceptance Scenarios**:

1. **Given** any valid authorization request, **Then** the answer is the consent page, also for a
   browser that approved the same client a moment ago (D-01, D-02).
2. **Given** the page, **Then** it shows the redirect host first, the full redirect URI, the
   client's name as text, the provider and its scopes, and a warning for a loopback address (D-03).
3. **Given** a form posted without the page's cookie, without its token, or a second time,
   **Then** it is refused and nobody is sent to the provider (D-04).

### User Story 3 - A client is known by its metadata document or by the configuration (Priority: P1)

**Independent Test**: `test/auth-server/defenses.test.ts`, D-07, D-11, D-12;
`test/auth-server/parts.test.ts`, "a client's metadata document".

**Acceptance Scenarios**:

1. **Given** a client id that is an https URL, **Then** its document is downloaded once, over
   https, from a public address, at most 5 KB, without following a redirect, and must name that
   URL as `client_id`, with a `client_name` and 1 to 16 redirect URIs.
2. **Given** `clients.metadataDocumentHosts`, **Then** no other host is asked.
3. **Given** a redirect URI that is not the client's, compared as text, **Then** the answer is an
   error page and no redirect. The port of a loopback redirect URI is not compared.
4. **Given** the metadata, **Then** it names no registration endpoint.

### User Story 4 - The operator decides who is in, and who is out (Priority: P1)

**Independent Test**: `test/auth-server/defenses.test.ts`, D-17 and D-18;
`test/cli-sign-in.test.ts`, the `auth` commands run as separate processes.

**Acceptance Scenarios**:

1. **Given** a person `allow` does not admit, **Then** they get a page and no code, nothing about
   them is stored, their upstream tokens are revoked where the provider can, and stderr names
   their subject.
2. **Given** `instant-mcp auth remove` run beside the server, **Then** the person's next request
   to `/mcp` and their next refresh are refused.
3. **Given** `instant-mcp auth rotate-key` run beside the server, **Then** the next token is
   signed with the new key, and with `--now` every token of the old key is refused.

### User Story 5 - Nothing changes for a configuration without the mode (Priority: P1)

**Independent Test**: the whole existing suite, unchanged but for the four assertions about the
message "cannot be served by this version"; `test/auth-cli.test.ts`, "the code of per-person
sign-in".

**Acceptance Scenarios**:

1. **Given** any other configuration, **Then** neither the code of the mode nor `oidc-provider` is
   loaded (FR-012 of spec 136).
2. **Given** the library's HTTP handler or the Lambda entry, **Then** a configuration in the mode
   is refused, with a message that says `instant-mcp serve` serves it.

## Requirements *(mandatory)*

- **FR-001**: `instant-mcp serve` MUST serve `server.auth.type: upstream`: the protected resource
  metadata, the authorization server metadata, `/oauth/authorize`, the consent page,
  `/oauth/callback`, `/oauth/token` and `/oauth/jwks`, on the listener of `/mcp`.
- **FR-002**: Defenses D-01 to D-18 of spec 136 MUST hold in the server, each with a test written
  as the attack, seen to fail with the defense taken out ([checklist.md](checklist.md)). D-19 and
  D-20 are held by #183 and #184; this change adds a test of each through the server.
- **FR-003**: `oidc-provider` MUST be pinned to an exact version, and loaded only when a server of
  the mode starts.
- **FR-004**: There MUST be no Dynamic Client Registration, and no remembered consent.
- **FR-005**: A page MUST repeat nothing a request carried except, on the consent page, the
  client's name, id and redirect URI, escaped. An operator's line MUST hold no token, no secret
  and no error description from the provider.
- **FR-006**: Every path of the authorization server MUST pass the transport's Host check on a
  loopback listener, as `/mcp` does.
- **FR-007**: `validate` MUST no longer warn that the mode is not served (`auth-mode-not-served`
  is gone from its output).

## What differs from spec 136

- **A refresh token is `<sign-in id>.<256 random bits>`**, not 256 random bits alone. The id is
  not a secret (it is the `sid` of every access token). It lets a token be found in the store by
  what the client presents, with nothing kept in memory, which is what makes D-13 hold across a
  restart. Only the digest of the whole value is stored, as specified.
- **One scope, `mcp`**, is in the metadata and in every token. Spec 136 names none. The library
  issues no token without a scope; the scope decides nothing.
- **A redirect URI with a scheme of its own is not accepted**, for a metadata document as for
  `clients.registered`: https, or http on a loopback address. Spec 136 does not say; the
  configuration loader of #182 already had this rule.
- **Over a `publicUrl` on plain http** (only with `allowPrivateNetwork`), cookies are set without
  the `__Host-` prefix and without `Secure`: a browser refuses both without https. D-06 is about a
  deployment, which is https.
- **`validate` warned that the mode is not served** (#182). The warning and its code are removed.

## Limits, stated

- **One instance.** Pending values are in memory: a sign-in in progress when the server stops is
  started again by the client. Signed-in people are in the store. Nothing detects a second
  instance (spec 136, "State, and several instances").
- **At most 5,000 pending values of a kind.** When that many are waiting, the oldest is dropped:
  a flood of authorization requests can end other people's sign-ins in progress, and cannot grow
  memory without bound. There is no rate limit of its own.
- **No CORS on the token endpoint.** A client that is a web page cannot use it.
- **The library's own behavior is trusted for** the comparison of the PKCE verifier, the exact
  comparison of redirect URIs, and `iss` in the authorization response. The tests assert each, so
  an upgrade that changes one fails in CI; the pinned version is the other half.
- **Not verified with a real browser, provider or client.** The cookie attributes are asserted on
  what the server sends, and a scripted browser that refuses what a browser refuses. #186.
- **The library's handlers and Lambda do not serve the mode.**

## Out of scope

The guide, real providers and real clients (#186). Remembered consent. Dynamic Client
Registration. Several instances. Token revocation and introspection endpoints for clients.
