# Let people sign in with OAuth

> **Preview.** The protocol behaviour is tested, and on 2026-12-08 Claude Desktop signed in through
> an Auth0 tenant and called a tool. Claude on the web, Claude Code, ChatGPT and a second identity
> provider have not been checked yet; that is tracked in
> [#88](https://github.com/AIProductLabs/instant-mcp/issues/88).

**Goal:** let a hosted chat client (Claude on the web, ChatGPT) connect to
`instant-mcp serve --transport http` by URL and have each person sign in, instead of pasting a
shared token.

Hosted clients add an MCP server by its URL and expect OAuth. Many give no way to send a header
you choose, so [a shared token](require-a-token.md) does not work for them.

## How it fits together

Instant MCP is the **resource server**. It checks the access token on every request and issues
none. Sign-in, consent, client registration and token issuance belong to an **authorization
server** you already have or can get: an identity provider that supports OAuth 2.1. No password,
user list or signing key is kept by Instant MCP.

```text
client ──(1) POST /mcp, no token──────────────▶ Instant MCP
       ◀─(2) 401 + where the metadata is───────
client ──(3) GET /.well-known/oauth-protected-resource/mcp ▶ Instant MCP
       ◀─(4) "sign in at https://auth.example.com/"────────
client ──(5) register, sign in, get a token────▶ your identity provider
client ──(6) POST /mcp, Authorization: Bearer ─▶ Instant MCP ──▶ your API
                                                 checks the token   (upstream credential)
```

The access token stops at Instant MCP. The call to your API still uses the credential in
`credentials`, one per deployment, exactly as without OAuth. Every signed-in person gets the same
tools.

To have the API called with each person's own account instead (their GitHub or Google token),
see [Let each person call the API as themselves](call-the-api-as-each-person.md).

**Unless you say who may call the server, anyone your identity provider will give a token for
this audience can call every tool.** Instant MCP checks that a token is genuine, has not expired,
and was issued for this server. It checks who the person is only with `server.auth.allow`. Who can
get a token is decided at the identity provider, and the provider's defaults often let anyone in: see
[Decide who can sign in](#3-decide-who-can-sign-in) before the server can be reached from the
internet.

## What you need

- An identity provider that issues **JWT access tokens** and publishes its signing keys.
- A way for the client to **register** with that provider: Client ID Metadata Documents where
  the provider has them. See [Client registration](#client-registration); this is the step that
  most often fails.
- An **HTTPS URL** for the server. Instant MCP does not terminate TLS; run it behind a reverse
  proxy or a host that does. This guide uses `https://mcp.example.com/mcp`, which is a
  placeholder: `example.com` is reserved for documentation. Have your own URL before you start,
  because the identity provider is told this URL and some (Auth0) cannot change it afterwards.

## Steps

### 1. Configure Instant MCP

```yaml
server:
  transport: http
  host: 0.0.0.0
  port: 3000
  auth:
    type: oauth
    issuer: https://auth.example.com/ # the authorization server
    audience: https://mcp.example.com/mcp # this server's public URL
    requiredScopes: [mcp:tools] # optional
```

| Field            | What to put there                                                                                                                                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `issuer`         | The provider's issuer identifier, **character for character** as its tokens carry it in `iss`, including a trailing slash if it has one.                                                                             |
| `audience`       | The value a token must carry in `aud`. With most providers this is the server's public URL, the one you give to clients.                                                                                            |
| `resource`       | Only when `audience` is not the server's public URL (some providers put an application id in `aud`). Then `resource` is the public URL and `audience` is what the provider puts in `aud`. Default: `audience`.      |
| `requiredScopes` | Scopes every token must carry. Leave it out to accept any token for this audience. A scope does not limit who can sign in: the provider grants it to whoever it lets in, unless you set the provider up otherwise. Do not list `offline_access`; it is refused, see [Scopes](#scopes). |
| `writeScopes`    | Scopes a token must carry as well to call a write tool. Leave it out and everyone who signs in can call every tool. See [A separate scope for write tools](#a-separate-scope-for-write-tools). |
| `impliedScopes`  | Only when your provider has a broader scope that includes one you require. See [Scopes](#scopes).                                                                                                                 |

| `tokens`         | Shared tokens accepted as well, for callers that cannot sign in. See [Let a script in with a shared token](#let-a-script-in-with-a-shared-token). |

Nothing here is a secret, and no environment variable is needed for it, except the ones `tokens`
names.

Keep `host: 0.0.0.0` (or another address that is not loopback) even when the proxy runs on the
same machine. A server that listens on `127.0.0.1` only answers requests addressed to `localhost`
or `127.0.0.1`, and refuses the ones the proxy forwards under the public name with
`403 Host header is not allowed`.

### 2. Start the server

```sh
npx instant-mcp serve --config instant-mcp.yaml
```

```text
instant-mcp serve: serving 3 tool(s) over http at http://0.0.0.0:3000/mcp
instant-mcp serve: for the steps to add it to a client, run: instant-mcp connect --config /path/to/instant-mcp.yaml --url https://mcp.example.com/mcp
instant-mcp serve: callers of /mcp must send an access token from https://auth.example.com/
```

At startup the server reads the provider's metadata and downloads its signing keys. If it
cannot, it exits with the reason; see [If it does not start](#if-it-does-not-start).

Without `requiredScopes` and `allow` there is one more line, as a reminder of what is accepted:

```text
instant-mcp serve: no requiredScopes: every token https://auth.example.com/ issues for https://mcp.example.com/mcp is accepted; restrict who can sign in at the identity provider
```

### 3. Decide who can sign in

Do this before the next step, while the server cannot yet be reached from the internet.

Two settings are commonly on at the same time:

- **Self sign-up** at the identity provider: a username and password connection where anyone can
  create an account, or a social login.
- **Clients that register themselves** (Client ID Metadata Documents, or Dynamic Client
  Registration), which hosted clients need and this guide tells you to turn on.

With both on, any person on the internet can add your server's URL to a client, create an
account, and call every tool with your upstream credential. A new Auth0 tenant is in this state.
`requiredScopes` does not close it, because the provider grants the scope to whoever signs in.

Close it at the provider, in one of these ways, or [in this server's configuration](#say-who-may-call-in-the-configuration):

| Way                                  | What it means                                                                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Turn off sign-up                     | Only accounts you create can sign in. Do it on every connection the clients can use, and leave out social logins that cannot be limited. |
| Limit sign-in to a group             | The provider refuses everyone who is not a member of an organization, a group, or a list of assigned users, on every sign-in for this API. A setting the client can skip, such as an organization it may leave out of the request, does not count. |
| Refuse the token by rule             | A rule or hook that runs at sign-in denies the token for this audience unless the person is on your list.                             |

The [Auth0 example](#worked-example-auth0) has the steps for Auth0. Afterwards,
[check it with an account that should not get in](#check-who-is-refused).

#### Say who may call in the configuration

When the provider serves a whole company, or cannot refuse a person for one audience, name the
callers with `allow`. It is compared with the claims of each access token:

```yaml
server:
  auth:
    type: oauth
    issuer: https://auth.example.com/
    audience: https://mcp.example.com/mcp
    allow:
      claims:
        org_id: org_123 # everyone in this organization
```

| Setting | Who is admitted |
| --- | --- |
| `claims: { org_id: org_123 }` | Tokens whose `org_id` is exactly that. |
| `claims: { groups: weather-team }` | Tokens whose `groups` is that text, or a list that has it as a member. |
| `claims: { org_id: org_123, groups: weather-team }` | Tokens that satisfy both. |
| `subjects: ["auth0\|6650f1c2a9"]` | Tokens with one of these `sub` claims. Write a number in quotes. |

- **The claim must be in the access token.** Many providers put `groups` or an email address only
  in the ID token until you add them to the access token. Choose claims that the provider sets and
  people cannot edit in their own profile.
- **Anyone else gets `403`,** with no request to sign in again, and the log has a line with
  `"errorCode":"caller-not-allowed"` that does not say who it was. Look for the sign-in in the
  provider's log to find the person.
- **Restart the server after you change `allow`.** Removing a subject shuts them out from then on.
  A change to a person's groups at the provider counts once their token is renewed.

### 4. Route the public URL to it

Your proxy must pass these paths to the server unchanged:

| Path                                          | Purpose                                             |
| --------------------------------------------- | --------------------------------------------------- |
| `/mcp`                                        | MCP                                                 |
| `/.well-known/oauth-protected-resource/mcp`   | Tells clients where to sign in. Needs no token.     |
| `/.well-known/oauth-protected-resource`       | The same document, for clients that ask at the root |
| `/healthz`                                    | Health check. Needs no token.                       |

### 5. Add the server in the client

Give the client the URL `https://mcp.example.com/mcp`. It discovers the rest, sends you to your
identity provider to sign in, and connects.

## Worked example: Auth0

Auth0 has a free plan and supports both Client ID Metadata Documents and Dynamic Client
Registration, which are what Claude and ChatGPT use.

> Steps 1 to 6, 8 and 9 were followed on 2026-12-08 on a new free tenant, with Dynamic Client
> Registration and Claude Desktop: sign-in completed and a tool call returned a result. Not yet
> run: CIMD registration, the three ways to restrict sign-in in step 7 together with
> [the check that a stranger is refused](#check-who-is-refused), Claude on the web, and ChatGPT.
> Those parts still follow Auth0's documentation as of December 2026 and are tracked in
> [#88](https://github.com/AIProductLabs/instant-mcp/issues/88).

1. **Create the API.** In the Auth0 dashboard, under Applications → APIs, create an API. Set
   **Identifier** to the server's public URL, `https://mcp.example.com/mcp`. It cannot be changed
   later. Keep the JWT profile `Auth0` and the signing algorithm RS256. The form also asks for an
   **Access Policy for Applications**; the tenant this was checked on had **Within user-delegated
   access** set to **All apps allowed** and **Within client access** set to **No apps allowed**
   (no client here uses machine-to-machine tokens). This policy can be changed later, and it is
   not enough by itself: see step 3.
2. **Add the scope.** On the API's Permissions tab, add `mcp:tools` (skip this if you leave
   `requiredScopes` out).
3. **Let registered clients ask for it.** In the API's settings, under **Default Permissions for
   Third-Party Applications**, set **User-Delegated Access** to **Authorized** and select the
   scope. Clients that register themselves are third-party applications, and Auth0 gives a
   third-party application no access to an API without a grant, even when the access policy says
   **All apps allowed**. Without this step the sign-in page never appears, and the tenant's log
   (Monitoring → Logs) has a failed entry:

   ```text
   Client "tpc_…" is not authorized to access resource server "https://mcp.example.com/mcp".
   ```

   Granting the permission to that one application on the API's Application Access tab does not
   fix it: Claude registered a new application, with a new `tpc_…` id, on every attempt to
   connect. The default applies to each new one.
4. **Make the `resource` parameter set the audience.** In Settings → Advanced, under Settings,
   check that **Resource Parameter Compatibility Profile** is on (it was on in the new tenant).
   MCP clients ask for a token with `resource=https://mcp.example.com/mcp`; with this setting
   Auth0 issues a JWT whose `aud` contains that URL. Without it Auth0 issues an opaque token that
   only works for its own `/userinfo`, and Instant MCP refuses it. Auth0's documentation pairs
   this switch with **Include Issuer in Authorization Responses**: with it Auth0 names itself in
   its answer to the client, which clients check since revision 2026-07-28 of the MCP
   specification. Turn it on as well; that switch has not been checked with Instant MCP.
5. **Turn on client registration.** In the same list there are two ways, and you can turn on
   both:

   - **Dynamic Client Registration (DCR)**. This is the method that was checked. The MCP
     specification deprecated it in revision 2026-07-28, and Auth0 recommends CIMD instead for
     production.
   - **Client ID Metadata Document (CIMD) Registration** and, beneath it, **Dynamic CIMD
     Registration**, which was marked Early Access and comes with trial terms to accept. This is
     the method the specification now recommends, and a client that can use it does so before
     DCR. It has not been checked with Instant MCP. Auth0's documentation says CIMD clients are
     third-party applications in strict mode, and that their sign-in fails while the tenant has
     active Rules; move those to Actions first.

   Until CIMD has been checked here, DCR is the way known to work. Once your clients connect
   through CIMD, turn DCR off: it is an endpoint anyone can register a client at.

   To see what the tenant now offers, read its metadata:

   ```sh
   curl -s https://YOUR_TENANT.us.auth0.com/.well-known/oauth-authorization-server
   ```

   With DCR on it has a `registration_endpoint`; with CIMD on it has
   `"client_id_metadata_document_supported": true`.
6. **Let those clients use a connection.** Under Authentication, open the connection people
   sign in with (for example the username and password database), and in its settings choose
   **Promote Connection to Domain Level**. Third-party applications can only use domain-level
   connections.
7. **Decide who can sign in.** A new tenant lets anyone create an account, and with step 5 any
   client can register (with CIMD as much as with DCR), so at this point anyone can get a token for your API. Do one of these
   before the server is reachable:

   - **Turn off sign-ups.** Under Authentication → Database, open the connection you promoted
     in step 6 and turn on **Disable Sign Ups**. Create the accounts yourself under User
     Management → Users. Promote no other connection to the domain level: a social connection
     gives an account to anyone who signs in with it.
   - **Deny the token in an Action.** Create an Action on the post-login trigger, add it to the
     login flow, and deploy it:

     ```js
     const AUDIENCE = "https://mcp.example.com/mcp";
     const ALLOWED = ["alice@example.com", "bob@example.com"];

     exports.onExecutePostLogin = async (event, api) => {
       if (event.resource_server?.identifier !== AUDIENCE) return;
       const email = event.user.email?.toLowerCase();
       if (!event.user.email_verified || !email || !ALLOWED.includes(email)) {
         api.access.deny("You do not have access to this server.");
       }
     };
     ```

     The address must be verified, or someone can sign up with another person's address.

   - **Limit sign-in to an organization, and enforce it in an Action.** Allowing third-party
     application access on an Auth0 Organization is not a restriction by itself. It permits
     sign-in within that organization; a client that registered itself can leave the
     `organization` parameter out and sign in through the domain-level connection instead.
     Auth0's documentation says you cannot rely on third-party applications to send it. So
     deny every token for this audience that was not issued in your organization, with the
     Action above and this test in place of the list of addresses:

     ```js
     const ORGANIZATION = "org_YOUR_ORGANIZATION_ID";

     exports.onExecutePostLogin = async (event, api) => {
       if (event.resource_server?.identifier !== AUDIENCE) return;
       if (event.organization?.id !== ORGANIZATION) {
         api.access.deny("You do not have access to this server.");
       }
     };
     ```

     A sign-in without an organization has no `event.organization` and is denied.

   Whichever you choose, [check that a stranger is refused](#check-who-is-refused). That check
   is what tells you the setting works for clients that registered themselves, and it has not
   been recorded for this guide. The names of the switch and of the Action's properties are
   Auth0's; the `Disable Sign Ups` label and whether Actions run for third-party applications
   could not be confirmed from Auth0's documentation when this was written.

8. **Configure Instant MCP.** The issuer is your tenant's domain with a trailing slash. The
   domain is the tenant's name, shown at the top of the dashboard, followed by the region and
   `auth0.com`, for example `dev-abc123.us.auth0.com`:

   ```yaml
   server:
     transport: http
     host: 0.0.0.0
     auth:
       type: oauth
       issuer: https://YOUR_TENANT.us.auth0.com/
       audience: https://mcp.example.com/mcp
       requiredScopes: [mcp:tools]
   ```

9. **Connect.** In Claude, add a custom connector with the URL `https://mcp.example.com/mcp`. In
   ChatGPT, add the same URL as a connector (developer mode). Each sends you to Auth0 to sign in.
   Claude Desktop opens the sign-in page in your browser and returns through `claude.ai`.

## Client registration

Before a client can send anyone to sign in, the identity provider has to know that client. This
happens between the client and the provider; Instant MCP takes no part in it and says nothing
about it in its own metadata. Clients read what the provider supports from the provider's
metadata (`<issuer>/.well-known/oauth-authorization-server` or `openid-configuration`). When no
way is available, the client reports an error such as "does not support dynamic client
registration".

The MCP specification names three ways. Since revision 2026-07-28 it recommends the first and
deprecates the third:

| Way to register                      | What it means                                                                                                                              | In the specification                                                  | The provider says it supports it with        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- | -------------------------------------------- |
| Client ID Metadata Documents (CIMD)  | The client's id is an https URL. The provider fetches a small document from it that names the client and its redirect URLs. Nothing is stored per installation. | Recommended.                                                          | `"client_id_metadata_document_supported": true` |
| A client you create by hand          | You create the application at the provider and enter its client id, and secret if it has one, in the MCP client.                            | Supported. A client uses it first when it has one for the server.     | Nothing; it always works.                    |
| Dynamic Client Registration (DCR)    | The client creates a new client record through an open API of the provider, usually one per installation.                                   | Deprecated in 2026-07-28. Kept for providers without CIMD.            | `registration_endpoint`                      |

A client that supports all three tries them in this order: a client id it was given for this
server, then CIMD if the provider advertises it, then DCR if the provider has a registration
endpoint, then it asks the person for a client id.

What this means for you:

- **Turn on CIMD if your provider has it.** At most providers it is off until an administrator
  turns it on; the table below says where.
- **Leave DCR off unless a client you need cannot use CIMD.** DCR is an endpoint anyone can write
  to, and it leaves one client record per installation at the provider. It will stay in the
  specification for at least twelve months after 2026-07-28, so nothing stops working today.
- **Check what the provider advertises** after you change a setting:

  ```sh
  curl -s https://auth.example.com/.well-known/oauth-authorization-server \
    | jq '{client_id_metadata_document_supported, registration_endpoint, token_endpoint_auth_methods_supported, authorization_response_iss_parameter_supported}'
  ```

  If that path answers 404, use `<issuer>/.well-known/openid-configuration`. Claude uses CIMD only
  when `token_endpoint_auth_methods_supported` also contains `"none"`.
  `authorization_response_iss_parameter_supported: true` means the provider names itself in its
  answer to the client, which clients check since 2026-07-28; turn it on where the provider
  offers it.
- **Changing `issuer` makes every client register and sign in again.** Clients keep what they
  registered under the issuer they registered it with, and must not reuse it with another.

### What the clients use

From each client's own documentation, read on 2026-12-08. Only Claude Desktop has been connected
to Instant MCP through a real identity provider; see
[#88](https://github.com/AIProductLabs/instant-mcp/issues/88).

| Client                              | Registration                                                                                                                                                              | Redirect URL to allow                                                                                                                              | Source                                                                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude (web, desktop, mobile)       | A client id you enter, else CIMD when the provider advertises it and `none` as a token endpoint authentication method, else DCR. It reads only the first authorization server in the metadata; Instant MCP names one. | `https://claude.ai/api/mcp/auth_callback`                                                                                                           | [Authentication for connectors](https://claude.com/docs/connectors/building/authentication)                                                                   |
| Claude Code                         | Its own CIMD, DCR, or a client id you pass with `--client-id`.                                                                                                             | A loopback address with a port that changes: allow `http://localhost/callback` and `http://127.0.0.1/callback` with any port, or fix the port with `--callback-port`. | [Connect Claude Code to tools via MCP](https://code.claude.com/docs/en/mcp)                                                                                    |
| ChatGPT                             | CIMD first when the provider advertises it; DCR; or a predefined client.                                                                                                   | Shown on the server's management page in ChatGPT; copy it from there. It is `https://chatgpt.com/connector_platform_oauth_redirect` or one specific to the connection. | [Authentication](https://developers.openai.com/plugins/build/auth.md)                                                                                         |
| VS Code                             | A client id set in `mcp.json`, else a registration it saved, else CIMD when the provider advertises it, else DCR.                                                          | `http://127.0.0.1:33418/` and `https://vscode.dev/redirect`                                                                                         | [Integrate MCP servers with Copilot](https://code.visualstudio.com/api/extension-guides/ai/mcp)                                                                |

Seen on 2026-12-08 with Claude Desktop and an Auth0 tenant that offered DCR only: Claude
registered through DCR under the name `Claude`, used the redirect URL in the table, and asked
for `scope=mcp:tools offline_access` with `resource` set to the server's URL and PKCE (`S256`).
It registered again on each attempt to connect, which is the one record per installation that
CIMD avoids. The other rows, and Claude with CIMD, are from the documentation only.

### What the providers offer

From each provider's own documentation, read on 2026-12-08. "Admin must" is what an administrator
has to do before a client can register that way. Only Auth0 with DCR has been tested with
Instant MCP (2026-12-08). Products change quickly here: follow the source before you rely on a
row.

| Provider           | CIMD                                   | Admin must, for CIMD                                                                                                   | DCR                                  | Admin must, for DCR                                                                             | Source                                                                                                                                                                                                                                               |
| ------------------ | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth0              | Yes. Self-registration is Early Access. | Turn on **Client ID Metadata Document (CIMD) Registration**, then **Dynamic CIMD Registration** beneath it, under Settings → Advanced. | Yes. Auth0 recommends CIMD instead.  | Turn on **Dynamic Client Registration**; it is off by default. Checked on 2026-12-08.          | [CIMD](https://auth0.com/docs/get-started/auth0-overview/create-applications/cimd-overview), [DCR](https://auth0.com/ai/docs/mcp/guides/registering-your-mcp-client-application/dynamic-client-registration)                                          |
| Amazon Cognito     | Yes, since 2026-11-19. Public clients. | Create a CIMD policy for the user pool (MCP Auth). Essentials or Plus plan.                                              | Yes, since 2026-11-19.               | Turn it on, and **Enable open registration**; it is off by default.                             | [CIMD](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-client-id-metadata.html), [DCR](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-dynamic-client-registration.html)                  |
| Clerk              | Yes. Public clients.                   | Turn on **Publish CIMD support** under OAuth applications → Settings; it is off by default.                              | Yes. Clerk says to prefer CIMD.      | Turn on **Publish DCR support**.                                                                | [CIMD](https://clerk.com/docs/guides/configure/auth-strategies/oauth/client-id-metadata-documents)                                                                                                                                                  |
| Descope            | Yes.                                   | Add an approved domain, then turn it on under Project Settings → OIDC → Client Registration.                             | Yes, "primarily for backwards compatibility". | The **Enable DCR** switch in the same place. Descope's pages disagree on whether it starts on.  | [Registration methods](https://docs.descope.com/agentic-identity-hub/mcp-servers/registration-methods), [settings](https://docs.descope.com/agentic-identity-hub/mcp-servers/settings)                                                              |
| Google             | Not documented.                        | Create an OAuth client by hand in the Google Cloud console.                                                              | Not documented.                      |                                                                                                 | [Google's note on its own MCP servers](https://docs.cloud.google.com/mcp/set-up-authentication-mcp-servers); Google's metadata advertises neither.                                                                                                  |
| Keycloak           | Experimental.                          | Start with `--features=cimd`, then add a client profile and a client policy for it.                                      | Yes.                                 | Add the hosts that may register to the anonymous client registration policy; none is trusted by default. | [MCP](https://www.keycloak.org/securing-apps/mcp-authz-server), [client registration](https://www.keycloak.org/securing-apps/client-registration)                                                                                                    |
| Microsoft Entra ID | Public preview. See the note below.    | None to turn on; the tenant's consent policy decides who may add a client.                                               | No.                                  |                                                                                                 | [CIMD](https://learn.microsoft.com/en-us/entra/agent-id/client-id-metadata-documents), [MCP](https://learn.microsoft.com/en-us/entra/agent-id/secure-mcp-server-with-entra-id)                                                                      |
| Okta               | Yes, one client at a time.             | Register each client's CIMD URL on an OIDC application. Okta's pages give different release stages.                      | An API exists; not documented as open to clients. |                                                                                                 | [CIMD](https://developer.okta.com/docs/guides/app-cimd-registration/main/), [release notes](https://developer.okta.com/docs/release-notes/2026-okta-identity-engine/)                                                                               |
| Ory                | Yes, on paid plans; not in open-source Hydra. | Set **Client ID metadata documents** to Allowlist or Open; it is off by default. Then give CIMD clients an audience and scopes. | Yes. Ory says to prefer CIMD.        | Set `oidc.dynamic_client_registration.enabled`.                                                 | [OAuth2 clients](https://www.ory.com/docs/hydra/guides/oauth2-clients)                                                                                                                                                                              |
| Scalekit           | Yes.                                   | Choose it when you add the MCP server in the dashboard.                                                                  | Yes.                                 | Choose it in the same place.                                                                    | [Quickstart](https://docs.scalekit.com/authenticate/mcp/quickstart/)                                                                                                                                                                                |
| Stytch             | Beta.                                  | Turn it on under Connected Apps.                                                                                         | Yes. Stytch recommends CIMD.         | Turn it on under Connected Apps.                                                                | [Client types](https://stytch.com/docs/connected-apps/oauth-learn-more/client-types), [FAQ](https://stytch.com/docs/connected-apps/resources/faq)                                                                                                   |
| WorkOS AuthKit     | Yes.                                   | Turn it on under Connect → Configuration; it is off by default.                                                          | Yes, "for backwards compatibility".  | Turn it on in the same place.                                                                   | [MCP](https://workos.com/docs/authkit/mcp)                                                                                                                                                                                                          |
| ZITADEL            | No, in released versions.              |                                                                                                                          | Yes.                                 | Turn on `dynamicClientRegistration` in the instance's security settings, with unauthenticated registration allowed; it is off by default. | [DCR](https://zitadel.com/docs/guides/integrate/dynamic-client-registration)                                                                                                                                                                        |

What a token's `aud` holds also differs by provider, and decides `audience` and `resource`; see
[Settings other providers need](#settings-other-providers-need). From the same sources:

- **`aud` is the server's URL** when the client sends `resource`: Auth0 (with the Resource
  Parameter Compatibility Profile on), Amazon Cognito (with managed login), WorkOS AuthKit (add
  the URL as a resource indicator), Scalekit, Descope, and Keycloak with the experimental
  `--features=resource-indicators`. Without that feature Keycloak needs an audience mapper.
- **`aud` is something else**: Microsoft Entra ID (the application's client id) and ZITADEL (its
  client and project ids). Set `audience` to that value and `resource` to the URL.
- **Not documented**: Clerk, Okta, Ory and Stytch. Decode a token and look.

**Microsoft Entra ID and CIMD.** Entra's CIMD preview asks the server's metadata to name the
authorization server as `https://login.microsoftonline.com/<tenant>/oauth21/2026-08`, while its
tokens carry `https://login.microsoftonline.com/<tenant>/v2.0` in `iss`. Instant MCP has one
`issuer` for both, so it cannot be set up for that preview. Use a client you create by hand, with
the `v2.0` issuer, as in [point 3 below](#settings-other-providers-need). Entra also names scopes
with the application's URI in front when a client asks for them and without it in the token's
`scp`; with `requiredScopes` the name clients are told to ask for is the short one, which Entra
may refuse. This has not been tried.

## Settings other providers need

Whatever the provider, a token is accepted only when all of this holds. Decode one of your
tokens (it is three base64url parts separated by dots) and compare:

1. **It is a JWT signed with a public-key algorithm** (RS256, PS256, ES256, EdDSA and their
   variants). Opaque tokens and tokens signed with a shared secret (HS256) are refused.
2. **`iss` equals `issuer` exactly.** The provider's metadata must be at
   `<issuer>/.well-known/openid-configuration` or
   `/.well-known/oauth-authorization-server`, and must name the same issuer and a `jwks_uri`.
3. **`aud` contains `audience`.** A token issued for another service is refused even though the
   provider signed it. If your provider does not put the server's URL in `aud`, set `audience` to
   what it does put there and `resource` to the URL:

   ```yaml
   auth:
     type: oauth
     issuer: https://login.microsoftonline.com/TENANT_ID/v2.0
     audience: api://instant-mcp
     resource: https://mcp.example.com/mcp
   ```

4. **It has not expired** (`exp`; 30 seconds of clock difference are allowed).
5. **It carries every scope in `requiredScopes`**, in `scope` (separated by spaces) or `scp`,
   or a scope that [implies it](#scopes).

An identity provider on your own network, or one that only speaks plain http during
development, needs `allowPrivateNetwork: true` under `server.auth`. Without it the provider must
be reached over https at a public address.

## Scopes

`requiredScopes` are names you choose at the identity provider. Instant MCP gives them no
meaning: a token either carries each one or is refused with `403`.

- **Every challenge names all of them.** The `401` for a request without a token and the `403`
  for a token that lacks a scope both carry `scope="..."` with the whole list, so a client asks
  for everything in one sign-in.
- **A broader scope.** Some providers have scopes that include others: an `mcp:admin` that covers
  `mcp:tools`. The provider may then put only `mcp:admin` in the token. Instant MCP cannot know
  that from the names, so say it:

  ```yaml
  auth:
    type: oauth
    issuer: https://auth.example.com/
    audience: https://mcp.example.com/mcp
    requiredScopes: [mcp:tools]
    impliedScopes:
      mcp:admin: [mcp:tools] # a token with mcp:admin is accepted
  ```

  It works over several steps (`a` implies `b`, `b` implies `c`), and only downwards: a token
  with `mcp:tools` does not satisfy a requirement for `mcp:admin`. Clients are still told to ask
  for `mcp:tools`. Without `impliedScopes`, scopes are compared by name.
- **`offline_access` is not a requirement.** A client adds that scope by itself when it wants a
  refresh token and the provider offers one; Claude Desktop was seen doing so. It is not needed to
  call this server, and the MCP specification says a server should not ask for it, so
  `requiredScopes` and `writeScopes` refuse it. Whether
  people stay signed in is a setting of the provider (refresh tokens for the API or the client).

### A separate scope for write tools

Without more configuration, everyone who signs in can call every tool, including the ones with
`allowWrite: true`. To let everyone read and only some people write, name a scope for writes:

```yaml
auth:
  type: oauth
  issuer: https://auth.example.com/
  audience: https://mcp.example.com/mcp
  requiredScopes: [mcp:tools]
  writeScopes: [mcp:write]
```

At the identity provider, define `mcp:write` on the API and grant it only to the people who may
change things. How that is done depends on the provider; it is usually a role or a group that
carries the scope. A scope the provider gives to everyone who asks separates nobody, so check it
with an account that must not have it.

- **A token without `mcp:write` still works.** It lists every tool, write tools included, and
  calls the read tools. The list is the same for everyone, so a client can show a write tool and
  ask for the scope when the person first uses it.
- **A call to a write tool without the scope is answered `403`,** with the scopes to ask for:

  ```text
  HTTP/1.1 403 Forbidden
  www-authenticate: Bearer error="insufficient_scope", error_description="the token does not carry a scope required for write operations", scope="mcp:tools mcp:write", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"
  ```

  Nothing is sent to your API. A client that supports step-up authorization sends the person
  through sign-in again for the listed scopes and repeats the call. A client that does not shows
  an error; the person then has no way to get the scope from that client. This has not been tried
  with Claude or ChatGPT.
- **The log says who was refused and which tool:**

  ```json
  {"event":"tool-call","tool":"deletePet","operationId":"deletePet","method":"DELETE","outcome":"rejected","errorCode":"insufficient-scope","durationMs":0,"requestId":"...","subject":"auth0|6650f1c2a9"}
  ```

- **The first sign-in asks for `requiredScopes` only.** The `401` names those, so people who never
  write are never asked for the write scope. `scopes_supported` in the metadata lists both. If
  `requiredScopes` is empty, the `401` names no scope, and a client then asks for everything in
  `scopes_supported`, the write scope included; the provider still decides who gets it.
- **`impliedScopes` applies:** with `mcp:admin: [mcp:tools, mcp:write]`, a token that carries
  `mcp:admin` can write.
- **It needs OAuth.** A shared token (`type: bearer`) carries no scopes, and `writeScopes` is
  refused there. Over stdio there is no token at all.

### Let a script in with a shared token

A script, a scheduled job or a health check cannot open a sign-in page. Name a variable that holds
a token for it, beside the identity provider:

```yaml
auth:
  type: oauth
  issuer: https://auth.example.com/
  audience: https://mcp.example.com/mcp
  tokens:
    env: [CI_TOKEN]
```

Make the token with `npx instant-mcp token`, set `CI_TOKEN` to it in the server's environment, and
restart. The script sends it as `Authorization: Bearer <token>`:

```sh
curl -s -X POST https://mcp.example.com/mcp \
  -H "Authorization: Bearer $CI_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

The answer is the tool list. At startup, `serve` says how many shared tokens it accepts:

```text
instant-mcp serve: callers of /mcp must send an access token from https://auth.example.com/; 1 shared token is accepted too, and may call every tool
```

- **Writes.** With [`writeScopes`](#a-separate-scope-for-write-tools), a shared token cannot call a
  write tool. Add `allowWrite: true` under `tokens` to let it.
- **It does not need the identity provider.** If the provider cannot be reached when the server
  starts, the server starts with a warning and accepts the shared token. People are refused until
  the provider answers again; no restart is needed.
- **The log cannot say who used it.** Its calls have no `subject`.

Every rule is in
[Shared tokens beside sign-in](../configuration.md#shared-tokens-beside-sign-in).

### Move from a shared token

A server that has `type: bearer` can go over to sign-in without cutting off its clients at once:

1. Change `server.auth` to `type: oauth`, and put the variable you had in `env` under `tokens.env`.
   Restart. The clients that send the token go on working. If you set `writeScopes` and those
   clients call write tools, set `tokens.allowWrite: true` too.
2. Move the clients to sign-in one by one. A call without `subject` in the
   [log](read-the-logs.md) came from a client that still sends the token.
3. Remove `tokens` and restart. The token stops working.

## Check that it worked

Without a token the server answers `401` and says where the metadata is:

```sh
curl -i -X POST https://mcp.example.com/mcp
```

```text
HTTP/1.1 401 Unauthorized
www-authenticate: Bearer scope="mcp:tools", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"
```

The metadata names your provider:

```sh
curl -s https://mcp.example.com/.well-known/oauth-protected-resource/mcp
```

```json
{
  "resource": "https://mcp.example.com/mcp",
  "authorization_servers": ["https://auth.example.com/"],
  "bearer_methods_supported": ["header"],
  "scopes_supported": ["mcp:tools"]
}
```

A refused token gets a reason in the same header:

| Status | `error`              | `error_description`                                 | Usual cause                                                                       |
| ------ | -------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------- |
| 401    | `invalid_token`      | `the token has expired`                             | The client must refresh or sign in again.                                         |
| 401    | `invalid_token`      | `the token is from another issuer`                  | `issuer` differs from the token's `iss`.                                          |
| 401    | `invalid_token`      | `the token was not issued for this server`          | `aud` does not contain `audience`. See point 3 above.                             |
| 401    | `invalid_token`      | `the token's signing algorithm is not accepted`     | The provider signs with a shared secret (HS256). Switch the API to RS256.         |
| 401    | `invalid_token`      | `the token was not signed with a key of the issuer` | The key is not in the provider's key set.                                         |
| 401    | `invalid_token`      | `the token's signature is not valid`                | The token was changed, or signed with a different key that has the same key id.   |
| 401    | `invalid_token`      | `the token is not valid`                            | Not a JWT (an opaque token), or no `exp`.                                         |
| 401    | `invalid_token`      | `the identity provider's keys are not loaded yet`   | The provider could not be reached since the server started. Only with [`tokens`](#let-a-script-in-with-a-shared-token). The server's stderr has the reason. |
| 403    | `insufficient_scope` | `a shared token may not call write operations`      | `writeScopes` is set and the caller sent a shared token. Set `tokens.allowWrite: true` to allow it. |
| 403    | none, and no `WWW-Authenticate` header |                                   | The token is genuine and [`allow`](#say-who-may-call-in-the-configuration) does not admit the caller. |
| 403    | `insufficient_scope` | `the token does not carry a required scope`         | The provider did not grant a scope in `requiredScopes`, or it granted a broader one that is not in [`impliedScopes`](#scopes). |
| 403    | `insufficient_scope` | `the token does not carry a scope required for write operations` | The call names a write tool and the token lacks a scope in [`writeScopes`](#a-separate-scope-for-write-tools). Read tools work with the same token. |

### Check who is refused

Sign in from a client with an account that should **not** have access: one you create yourself
through the provider's sign-up page, with an address that is not on your list. The provider must
refuse, either by offering no way to sign up or by ending the sign-in with an error, or, with
`allow`, this server must answer `403`. The client must not connect. If it connects and lists the tools, anyone can; go back to
[Decide who can sign in](#3-decide-who-can-sign-in) before you leave the server reachable.

Run this again after you change connections or sign-in rules at the provider.

Each tool call is logged with the token's subject, so the log says who called:

```json
{"event":"tool-call","operationId":"point","durationMs":212,"method":"GET","path":"/points/39.7456,-97.0892","status":200,"outcome":"ok","responseBytes":3105,"truncated":false,"requestId":"…","subject":"auth0|6650f0…"}
```

## If it does not start

| Message                                                                                         | What to do                                                                                              |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `cannot read the authorization server's metadata: <url>: answered HTTP 404`                     | `issuer` is not the provider's issuer identifier. Find it in the provider's OpenID configuration.       |
| `<url> names the issuer "<value>"; server.auth.issuer must be that value exactly`               | Copy the value from the message, including a trailing slash.                                            |
| `<url>: the address is private, loopback, link-local, or reserved`                              | The provider is on your own network. Set `server.auth.allowPrivateNetwork: true` if that is intended.   |
| `must use https; plain http is accepted only with allowPrivateNetwork: true`                    | Use the provider's https URL, or set `allowPrivateNetwork: true` for a local one.                       |

## What is not included

- **An authorization server.** Instant MCP does not sign people in or issue tokens.
- **Per-user upstream credentials.** Your API sees one credential for the whole deployment, not
  the person who signed in.
- **Per-user tool lists.** Everyone who signs in is shown every tool in the configuration.
  [`writeScopes`](#a-separate-scope-for-write-tools) limits who can call the write tools; there is
  no scope per operation.
- **Opaque tokens** (token introspection).

## Related

- [OAuth](../configuration.md#oauth) in the configuration reference, which states the revision
  of the MCP authorization specification this was checked against
- [Require a token over HTTP](require-a-token.md): the simpler choice for clients that can send a
  header
- [Read the logs](read-the-logs.md)
