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

**Anyone your identity provider will give a token for this audience can call every tool.**
Instant MCP checks that a token is genuine, has not expired, and was issued for this server. It
does not check who the person is. Who can get a token is decided at the identity provider, and
the provider's defaults often let anyone in: see
[Decide who can sign in](#3-decide-who-can-sign-in) before the server can be reached from the
internet.

## What you need

- An identity provider that issues **JWT access tokens** and publishes its signing keys.
- A way for the client to **register** with that provider. See
  [Client registration](#client-registration); this is the step that most often fails.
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
| `requiredScopes` | Scopes every token must carry. Leave it out to accept any token for this audience. A scope does not limit who can sign in: the provider grants it to whoever it lets in, unless you set the provider up otherwise.   |

Nothing here is a secret, and no environment variable is needed for it.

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

Without `requiredScopes` there is one more line, as a reminder of what is accepted:

```text
instant-mcp serve: no requiredScopes: every token https://auth.example.com/ issues for https://mcp.example.com/mcp is accepted; restrict who can sign in at the identity provider
```

### 3. Decide who can sign in

Do this before the next step, while the server cannot yet be reached from the internet.

Two settings are commonly on at the same time:

- **Self sign-up** at the identity provider: a username and password connection where anyone can
  create an account, or a social login.
- **Clients that register themselves** (Dynamic Client Registration or Client ID Metadata
  Documents), which hosted clients need and this guide tells you to turn on.

With both on, any person on the internet can add your server's URL to a client, create an
account, and call every tool with your upstream credential. A new Auth0 tenant is in this state.
`requiredScopes` does not close it, because the provider grants the scope to whoever signs in.

Close it at the provider, in one of these ways:

| Way                                  | What it means                                                                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Turn off sign-up                     | Only accounts you create can sign in. Do it on every connection the clients can use, and leave out social logins that cannot be limited. |
| Limit sign-in to a group             | The provider refuses everyone who is not a member of an organization, a group, or a list of assigned users, on every sign-in for this API. A setting the client can skip, such as an organization it may leave out of the request, does not count. |
| Refuse the token by rule             | A rule or hook that runs at sign-in denies the token for this audience unless the person is on your list.                             |

The [Auth0 example](#worked-example-auth0) has the steps for Auth0. Afterwards,
[check it with an account that should not get in](#check-who-is-refused).

Instant MCP has no list of allowed people of its own. Access is decided in one place, the
identity provider.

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

Auth0 has a free plan and supports the client registration that Claude and ChatGPT use.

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
   only works for its own `/userinfo`, and Instant MCP refuses it.
5. **Turn on client registration.** In the same list, turn on **Dynamic Client Registration
   (DCR)**. This is the method that was checked. Auth0 recommends CIMD for production; it has two
   switches, **Client ID Metadata Document (CIMD) Registration** and, beneath it, **Dynamic CIMD
   Registration**, which was marked Early Access and comes with trial terms to accept. CIMD has
   not been checked with Instant MCP.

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
   client can register, so at this point anyone can get a token for your API. Do one of these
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
happens between the client and the provider; Instant MCP takes no part in it. When it is missing,
the client reports an error such as "does not support dynamic client registration".

| Way to register                         | What it means                                                                                   |
| --------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Client ID Metadata Documents (CIMD)     | The client identifies itself with a URL the provider fetches. Preferred by the MCP specification. |
| Dynamic Client Registration (DCR)       | The client registers itself through an API of the provider.                                     |
| An OAuth client you create by hand      | You create the application at the provider and type its client id into the MCP client.          |

What the clients use, from their own documentation as of December 2026:

| Client  | Registration                                                                                                                                                             | Redirect URL to allow                                                             |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Claude  | CIMD when the provider's metadata advertises it, otherwise DCR. A client id you created can be entered instead.                                                          | `https://claude.ai/api/mcp/auth_callback`                                         |
| ChatGPT | CIMD (preferred), DCR, or a predefined client.                                                                                                                           | Shown on the connector's page in ChatGPT; copy it from there.                     |

Seen on 2026-12-08 with Claude Desktop and an Auth0 tenant that offered DCR only: Claude
registered through DCR under the name `Claude`, used the redirect URL in the table, and asked
for `scope=mcp:tools offline_access` with `resource` set to the server's URL and PKCE (`S256`).
It registered again on each attempt to connect. ChatGPT's row is still from its documentation.

What providers offer, from their own documentation as of December 2026. Only Auth0 with DCR has
been tested with Instant MCP:

| Provider          | CIMD                         | DCR | Notes                                                                                                   |
| ----------------- | ---------------------------- | --- | ------------------------------------------------------------------------------------------------------- |
| Auth0             | yes (Early Access to register dynamically) | yes | See the worked example. DCR checked on 2026-12-08.                                        |
| Descope           | yes                          | yes |                                                                                                         |
| WorkOS AuthKit    | yes (turn it on)             | yes |                                                                                                         |
| Stytch            | beta                         | yes |                                                                                                         |
| Keycloak          | experimental                 | yes | Add an audience mapper so that `aud` contains the server's URL.                                         |
| Microsoft Entra ID | not documented              | no  | Create the client by hand. `aud` is the application's id, so set `audience` to it and `resource` to the URL. |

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
5. **It carries every scope in `requiredScopes`**, in `scope` (separated by spaces) or `scp`.

An identity provider on your own network, or one that only speaks plain http during
development, needs `allowPrivateNetwork: true` under `server.auth`. Without it the provider must
be reached over https at a public address.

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
| 403    | `insufficient_scope` | `the token does not carry a required scope`         | The provider did not grant a scope in `requiredScopes`.                           |

### Check who is refused

Sign in from a client with an account that should **not** have access: one you create yourself
through the provider's sign-up page, with an address that is not on your list. The provider must
refuse, either by offering no way to sign up or by ending the sign-in with an error, and the
client must not connect. If it connects and lists the tools, anyone can; go back to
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
- **Per-user or per-scope tools.** Everyone who signs in gets every tool in the configuration. A
  separate scope for write operations is planned, not available.
- **A list of allowed people.** Instant MCP accepts every token your identity provider issues for
  this audience. [Restrict sign-in at the provider](#3-decide-who-can-sign-in).
- **Opaque tokens** (token introspection).

## Related

- [OAuth](../configuration.md#oauth) in the configuration reference
- [Require a token over HTTP](require-a-token.md): the simpler choice for clients that can send a
  header
- [Read the logs](read-the-logs.md)
