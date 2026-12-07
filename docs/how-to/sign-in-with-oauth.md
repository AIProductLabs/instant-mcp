# Let people sign in with OAuth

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

## What you need

- An identity provider that issues **JWT access tokens** and publishes its signing keys.
- A way for the client to **register** with that provider. See
  [Client registration](#client-registration); this is the step that most often fails.
- An **HTTPS URL** for the server. Instant MCP does not terminate TLS; run it behind a reverse
  proxy or a host that does. This guide uses `https://mcp.example.com/mcp`.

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
| `requiredScopes` | Scopes every token must carry. Leave it out to accept any token for this audience.                                                                                                                                  |

Nothing here is a secret, and no environment variable is needed for it.

### 2. Start the server

```sh
npx instant-mcp serve --config instant-mcp.yaml
```

```text
instant-mcp serve: serving 3 tool(s) over http at http://0.0.0.0:3000/mcp
instant-mcp serve: callers of /mcp must send an access token from https://auth.example.com/
```

At startup the server reads the provider's metadata and downloads its signing keys. If it
cannot, it exits with the reason; see [If it does not start](#if-it-does-not-start).

### 3. Route the public URL to it

Your proxy must pass these paths to the server unchanged:

| Path                                          | Purpose                                             |
| --------------------------------------------- | --------------------------------------------------- |
| `/mcp`                                        | MCP                                                 |
| `/.well-known/oauth-protected-resource/mcp`   | Tells clients where to sign in. Needs no token.     |
| `/.well-known/oauth-protected-resource`       | The same document, for clients that ask at the root |
| `/healthz`                                    | Health check. Needs no token.                       |

### 4. Add the server in the client

Give the client the URL `https://mcp.example.com/mcp`. It discovers the rest, sends you to your
identity provider to sign in, and connects.

## Worked example: Auth0

Auth0 has a free plan and supports the client registration that Claude and ChatGPT use.

> These steps follow Auth0's documentation as of December 2026. They have not yet been run by the
> maintainers against a live tenant with Claude or ChatGPT; that record is tracked in
> [#39](https://github.com/AIProductLabs/instant-mcp/issues/39). The token checks themselves are
> covered by the test suite against a local authorization server.

1. **Create the API.** In the Auth0 dashboard, under APIs, create an API. Set **Identifier** to
   the server's public URL, `https://mcp.example.com/mcp`. It cannot be changed later. Keep the
   signing algorithm RS256.
2. **Add the scope.** On the API's Permissions tab, add `mcp:tools` (skip this if you leave
   `requiredScopes` out).
3. **Let registered clients ask for it.** In the API's settings, under **Default Permissions for
   Third-Party Applications**, set **User-Delegated Access** to **Authorized** and select the
   scope. Clients that register themselves are third-party applications.
4. **Make the `resource` parameter set the audience.** In Settings → Advanced, turn on **Resource
   Parameter Compatibility Profile** (on by default for new tenants). MCP clients ask for a token
   with `resource=https://mcp.example.com/mcp`; with this setting Auth0 issues a JWT whose `aud`
   contains that URL. Without it Auth0 issues an opaque token that only works for its own
   `/userinfo`, and Instant MCP refuses it.
5. **Turn on client registration.** In Settings → Advanced, turn on **Dynamic Client Registration
   (DCR)**, or **Client ID Metadata Document (CIMD) Registration**, which Auth0 recommends for
   production.
6. **Let those clients use a connection.** Under Authentication, open the connection people
   sign in with (for example the username and password database), and in its settings choose
   **Promote Connection to Domain Level**. Third-party applications can only use domain-level
   connections.
7. **Configure Instant MCP.** The issuer is your tenant's domain with a trailing slash:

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

8. **Connect.** In Claude, add a custom connector with the URL `https://mcp.example.com/mcp`. In
   ChatGPT, add the same URL as a connector (developer mode). Each sends you to Auth0 to sign in.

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

What providers offer, from their own documentation as of December 2026. None of these has been
tested with Instant MCP yet:

| Provider          | CIMD                         | DCR | Notes                                                                                                   |
| ----------------- | ---------------------------- | --- | ------------------------------------------------------------------------------------------------------- |
| Auth0             | yes                          | yes | See the worked example.                                                                                 |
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
- **Opaque tokens** (token introspection).

## Related

- [OAuth](../configuration.md#oauth) in the configuration reference
- [Require a token over HTTP](require-a-token.md): the simpler choice for clients that can send a
  header
- [Read the logs](read-the-logs.md)
