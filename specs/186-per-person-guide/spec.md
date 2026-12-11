# Feature Specification: The guide for per-person sign-in

**Feature Branch**: `fv/186-work` (issue AIProductLabs/instant-mcp#186)

**Created**: 2026-12-11

**Status**: Partly done. The guide is written and its two configurations were run against
GitHub's and Google's real endpoints as far as that goes without an account at either. No person
has signed in at a real provider and no real MCP client has been connected: both need accounts, a
public https address and a browser, which the session that wrote this did not have. The mode
stays a preview, and #186 stays open for that part.

**Input**: "Part of the build of #136 (each person calls the upstream API as themselves, option 3:
a built-in authorization server). Step 6. Blocked by #185." The title: "Guide for per-person
sign-in, with GitHub and Google run for real and real clients".

Earlier work: [136-per-person-upstream](../136-per-person-upstream/spec.md) specifies the mode,
its two examples and FR-013 ("A how-to guide with the two worked examples MUST ship with the
mode, marked as a preview until real clients have been run"), and says under "Testing": "Until a
pair has been run, the guide says it has not."
[185-authorization-server](../185-authorization-server/spec.md) is the server the guide
describes.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - An operator sets the mode up from one page (Priority: P1)

**Independent Test**: follow `docs/how-to/call-the-api-as-each-person.md` from the top with the
GitHub example; `validate` accepts the file and `serve` prints the lines the page shows.

**Acceptance Scenarios**:

1. **Given** the page, **Then** it says what the mode is for and how it differs from `oauth`,
   what is needed, and the steps in order: register at the provider, configure, decide who may
   sign in, set the two secrets, start, route the paths, add a client, check who is refused.
2. **Given** either worked example, **Then** the whole configuration on the page matches the
   JSON schema and loads (`test/config-json-schema.test.ts`, which reads every whole
   configuration in `docs/how-to`).
3. **Given** the Google example, **Then** it works without a description from Google: the page
   carries a small OpenAPI description of the one operation it uses.

### User Story 2 - A reader can tell what was run from what was read (Priority: P1)

**Independent Test**: read the page's first paragraph, the note above each example, the client
table and "What has been run".

**Acceptance Scenarios**:

1. **Given** any statement about a provider's console, **Then** the page says it is from that
   provider's documentation, with the date it was read and a link.
2. **Given** any client and provider pair, **Then** its cell holds a date or "Not run". Today
   every cell says "Not run".
3. **Given** "What has been run", **Then** each row names what was done, with what, when, and
   what happened, and the list under it names what was not.

### User Story 3 - An operator can look after a deployment (Priority: P2)

**Acceptance Scenarios**:

1. **Given** the page, **Then** it says how to list and remove people, what removal does and
   does not do at each provider, why one instance, and what to do when the store may have been
   copied, in the order spec 136 gives.
2. **Given** a sign-in that fails, **Then** the page lists the stderr lines seen with GitHub and
   Google and their causes.

## Requirements *(mandatory)*

- **FR-001**: `docs/how-to/call-the-api-as-each-person.md` MUST exist, be marked as a preview,
  and be linked from `docs/how-to/README.md`, `docs/configuration.md`, `docs/roadmap.md` and
  `docs/how-to/sign-in-with-oauth.md`.
- **FR-002**: It MUST hold a whole configuration for GitHub and one for Google, each covered by
  the test of documented configurations.
- **FR-003**: It MUST NOT say or imply that a person signed in at a real provider, or that a
  real client connected, until one has. Every output shown MUST be one that was seen.
- **FR-004**: It MUST say that Dynamic Client Registration is not offered, how a client becomes
  known, and what the consent page shows.
- **FR-005**: No code changes.

## What was run on 2026-12-11

With the built CLI of this branch, a listener on `127.0.0.1`, `publicUrl:
https://mcp.example.com/mcp`, one client in `clients.registered`, and a client id and secret that
neither provider knows. A script played the MCP client and the browser against the server, and
sent the server's requests on to the real providers.

| Step | GitHub | Google |
| --- | --- | --- |
| `validate`, `serve` | 3 tools from the real `api.github.com.json` | 1 tool from the description on the page |
| The server's metadata | `client_id_metadata_document_supported: true`, `token_endpoint_auth_methods_supported: ["none"]`, no registration endpoint | The same |
| Discovery | None (endpoints written out) | `https://accounts.google.com/.well-known/openid-configuration` read by the server; it lists `client_secret_post` and `client_secret_basic`, and `authorization_response_iss_parameter_supported: true` |
| After Allow, the browser is sent to | `https://github.com/login/oauth/authorize` with `response_type`, `client_id`, `redirect_uri`, `state`, `code_challenge`, `code_challenge_method=S256`, and no `scope` | `https://accounts.google.com/o/oauth2/v2/auth` with the same and `access_type=offline`, `prompt=consent`, `scope`, `nonce` |
| The provider's answer to that address | `302` to its sign-in page | `302` to its error page, `invalid_client` |
| Callback with a made-up code | Token endpoint asked, the secret in the body: `404`, `{"error":"Not Found"}`. Page `502`, stderr `a sign-in failed: GitHub's token endpoint refused the request` | Without `iss`: refused before the token endpoint, stderr `the answer to the sign-in does not name Google as its issuer`. With `iss`: token endpoint asked with Basic, `401 invalid_client`, stderr `a sign-in failed: Google's token endpoint refused the request (invalid_client)` |
| The store afterwards | No person | No person |

Also seen: `https://api.github.com/user` without a token answers `401`;
`https://www.googleapis.com/calendar/v3/calendars/primary/events` without one answers `403`.

## Findings

- **Google requires `iss` in the callback.** Its discovery document says it sends one, so the
  server refuses a callback without it (RFC 9207), as written in #184. The guide names a proxy
  that drops the query as a cause.
- **GitHub answers `404` for a client it does not know**, not an OAuth error with HTTP 200. The
  operator's line then carries no error code, because `Not Found` is not a plain code word.
- **GitHub's documentation now names a scope for a GitHub App, `offline_access`**, and says that
  from 2027-01-05 newly registered apps only issue expiring tokens. The example sends no scope,
  as spec 136 has it. Whether `offline_access` is needed is for the real run; the guide says what
  to do if no refresh token arrives.
- **Google publishes no OpenAPI description of Calendar.** Spec 136's example names
  `./calendar.json` and `calendar.events.list` without saying where they come from. The guide
  carries a description of one operation, `listEvents`.
- **A provider's `access_denied` is passed to the client and writes no line on stderr.**

## Left for #186

- A person signs in at GitHub (a GitHub App) and at Google (a web application client): the code
  exchange, the identity, `allow` admitting and refusing, a tool call answered as that person, a
  renewal on each side, `auth remove` with revocation at Google.
- A real browser, for the cookies.
- Claude on the web, Claude Desktop, Claude Code, ChatGPT and VS Code, each with both providers,
  and the host each serves its metadata document from.
- Then: the dates in the guide's tables, and the preview marks removed from the guide,
  `docs/configuration.md` and `docs/roadmap.md`.

## Out of scope

Changes to the mode. A preset for either provider. Other providers.
