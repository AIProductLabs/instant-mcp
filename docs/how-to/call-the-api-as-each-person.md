# Let each person call the API as themselves

> **Preview.** Nobody has yet signed in through this mode at GitHub or Google, and no MCP client
> that people use has been connected to it. What has been run: the whole sign-in against an
> offline provider with a scripted browser and the MCP SDK's client (in `npm test`), and, on
> 2026-12-11, both configurations on this page against GitHub's and Google's real endpoints as far
> as that goes without an account there. [What has been run](#what-has-been-run) has the details.
> The steps at each provider's console follow its documentation as read on 2026-12-11. The rest is
> tracked in [#186](https://github.com/AIProductLabs/instant-mcp/issues/186). Fields and behavior
> may still change.

**Goal:** people add `https://mcp.example.com/mcp` to Claude, ChatGPT or VS Code, sign in with
their own GitHub or Google account, and every tool call reaches the API with **their** token: they
see their own repositories and their own calendar, and nobody else's.

With [a shared token](require-a-token.md) and with [OAuth sign-in](sign-in-with-oauth.md) the API
sees one credential, whoever asked. Use this mode when the API's answer must depend on the person.
If you are the only one who uses the server, on your own machine, signing in
[as one account](sign-in-as-one-account.md) is much less to set up.

| | `oauth` | `upstream` (this page) |
| --- | --- | --- |
| The API is called with | One credential for the deployment | The token of the person who signed in |
| People sign in at | An identity provider of yours | The API's own provider (GitHub, Google) |
| Who issues the token the MCP client holds | That identity provider | Instant MCP |
| Kept on disk | Nothing | Each person's upstream tokens, encrypted |
| Instances | Any number | One |

## How it fits together

Instant MCP is three things at one address: the MCP server, the **authorization server** that MCP
clients sign in at, and **one OAuth client** of the API's provider, which you register there by
hand.

```text
client ──(1) POST /mcp, no token─────────────▶ Instant MCP
       ◀─(2) 401 + where the metadata is──────
client ──(3) sends the person's browser──────▶ Instant MCP: the consent page
person ──(4) presses Allow───────────────────▶ Instant MCP ──▶ GitHub or Google: sign in
person ◀─(5) back at /oauth/callback────────── Instant MCP keeps the person's upstream token
client ◀─(6) a code, then an access token───── Instant MCP (its own token, 15 minutes)
client ──(7) POST /mcp, Authorization: Bearer ▶ Instant MCP ──▶ the API, with the person's token
```

Two kinds of token exist and never mix. The MCP client holds a token Instant MCP issued; it is
good for this server only. The person's GitHub or Google token stays in the server's encrypted
store and is sent to the API only. No client sees it, and no token of a client is sent to the
provider or the API.

**The allowlist still decides which operations exist, and writes are still off unless you allow
them.** Everybody is listed the same tools. What a call returns is decided by the person's own
account at the API: a person who may not do something gets the API's own `403` as a tool error.

## What you need

- **An OAuth client at the API's provider**, registered by you, with a client secret. The two
  worked examples below say how: [GitHub](#worked-example-github), [Google](#worked-example-google).
- **An HTTPS URL** for the server, known before you start, because the provider is told it.
  Instant MCP does not terminate TLS: run it behind a reverse proxy or a host that does. This
  page uses `https://mcp.example.com/mcp`, a placeholder.
- **A directory that outlives the process**, for the store. In a container, a volume.
- **One instance.** Two servers on one store do not work and nothing detects the second. See
  [One instance](#one-instance).
- **`instant-mcp serve`.** The library's request handlers and the Lambda entry refuse this mode.
- **Outbound https** from the server to the provider, and to the hosts of the MCP clients'
  metadata documents (see [Clients](#clients)).

## Steps

### 1. Register this server at the provider

Create an OAuth client there and give it one redirect URI, the origin of your public URL followed
by `/oauth/callback`:

```text
https://mcp.example.com/oauth/callback
```

Note the client id and the client secret. The id goes in the configuration; the secret never does.

### 2. Write the configuration

The mode has two halves that name each other: `credentials.type: person` and
`server.auth.type: upstream`. Each is refused without the other.

```yaml
credentials:
  type: person # the token of the person who signed in; names no variable
server:
  transport: http
  host: 0.0.0.0
  port: 3000
  auth:
    type: upstream
    publicUrl: https://mcp.example.com/mcp # this server, as clients reach it
    provider: # the OAuth client from step 1
      name: GitHub # shown on the consent page
      # ...endpoints, clientId, clientSecretEnv, scopes, identity: see the examples
    allow: # who may sign in; required
      subjects: ["583231"]
store:
  path: /var/lib/instant-mcp/store.db
  keyEnv: INSTANT_MCP_STORE_KEY
```

The whole file for each provider is in the worked examples. Every field is in the
[configuration reference](../configuration.md#per-person-sign-in).

Ask the provider for **read scopes when you allow no write**. The scopes are one list, the same
for everyone, and the consent page shows them.

### 3. Decide who may sign in

Being able to sign in at GitHub or Google says nothing about being welcome on your server, so
`allow` is required and nobody is admitted by default.

| Write | Who is admitted |
| --- | --- |
| `subjects: ["583231", "1024025"]` | The accounts with these ids at the provider. Ids, never login names or email addresses: those can change hands. |
| `claims: { hd: example.com, email_verified: true }` | Everyone whose identity carries each of these values, compared exactly. |
| Both | A person must satisfy both. |
| `anyone: true` | Everyone the provider signs in. Each still reaches only what the API gives their own account, through the operations you allowlisted. `serve` says at startup that this is the setting. |

You do not need to look ids up first. A person who is not admitted gets a page that says so, and
the server's stderr names their subject:

```text
instant-mcp serve: a sign-in was refused: the account with subject "583231" at GitHub is not admitted by server.auth.allow
```

Put that value in `allow.subjects` and restart, and they can sign in.

**`allow` is checked when a person signs in, and not again.** Taking someone out of `allow` and
restarting keeps them from signing in again. It does not end a sign-in they already have: their
client goes on renewing its tokens. `instant-mcp auth remove <subject>` ends it, and their next
request is refused. To shut someone out, do both: see [Looking after it](#looking-after-it).

### 4. Set the two secrets

```sh
npx instant-mcp store key   # prints a new key for the store, once
```

```sh
export INSTANT_MCP_STORE_KEY='<the key that was printed>'
export GITHUB_CLIENT_SECRET='<the client secret from step 1>'
```

On a host, set them as secrets of the deployment. Keep both apart from the store and its backups:
[what a copy of the store is worth](#if-the-store-may-have-been-copied) depends on which of the
three an attacker has.

### 5. Start the server

```sh
npx instant-mcp validate --config instant-mcp.yaml
npx instant-mcp serve --config instant-mcp.yaml
```

```text
instant-mcp serve: store /var/lib/instant-mcp/store.db: 0 record(s)
instant-mcp serve: serving 3 tool(s) over http at http://0.0.0.0:3000/mcp
instant-mcp serve: for the steps to add it to a client, run: instant-mcp connect --config /path/to/instant-mcp.yaml --url https://mcp.example.com/mcp
instant-mcp serve: callers of /mcp sign in at GitHub through this server, and each calls the API as themselves; their tokens are kept in the store /var/lib/instant-mcp/store.db. Run one instance on a store
```

The provider is not asked anything at startup. A wrong client id or secret shows at the first
sign-in; see [If a sign-in fails](#if-a-sign-in-fails).

### 6. Route the public URL to it

Your proxy must pass these paths to the server unchanged, all under the one origin of `publicUrl`:

| Path | Purpose |
| --- | --- |
| `/mcp` | MCP |
| `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-protected-resource` | Tells a client that this server is its own authorization server. Needs no token. |
| `/.well-known/oauth-authorization-server` | The authorization server's metadata. Needs no token. |
| Everything under `/oauth/` | The consent page, the provider's callback, the token endpoint, the public keys. |
| `/healthz` | Health check. Needs no token. |

The sign-in pages set cookies with the `__Host-` prefix and `Secure`. A browser keeps them only
over https, so a sign-in through a plain `http` address fails at the callback.

### 7. Add the server in a client

```sh
npx instant-mcp connect --config instant-mcp.yaml --url https://mcp.example.com/mcp
```

prints the steps for each client. The person gives the client the URL, and the client opens a
browser on this server's **consent page**. The page is shown at every sign-in; no consent is
remembered. For a client that named itself "Trial Client" it reads:

```text
You will be sent back to
client.example.com
Full address: https://client.example.com/callback

Who is asking
A program that calls itself Trial Client wants to use GitHub v3 REST API as you.
A program chooses its own name. The address above is where your answer goes: allow only if you recognize it.
Its identifier: trial-client

What happens if you allow
This server, https://mcp.example.com/mcp, sends you to GitHub to sign in, and then calls GitHub v3 REST API with your own account when the program asks it to.
It asks GitHub for no scope: what it may do there is set at GitHub.

[Deny] [Allow]
```

Tell the people who will sign in what to look for: **the address at the top is where the answer
goes**. For Claude it is `claude.ai`, for ChatGPT `chatgpt.com`, for VS Code `127.0.0.1` or
`vscode.dev`; see [Clients](#clients). A redirect address on the person's own computer gets an
extra warning on the page.

After Allow the browser goes to the provider, the person signs in and approves there, and comes
back to the same browser. The client then has its tokens and lists the tools.

### 8. Check who is refused

Before you tell anyone the URL, sign in with an account that `allow` should not admit. The page
must say `You may not sign in here`, the client must stay disconnected, and
`instant-mcp auth list --config instant-mcp.yaml` must not list the account.

## Worked example: GitHub

> Not yet followed by a person. The console steps are from GitHub's documentation, read on
> 2026-12-11:
> [Registering a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app),
> [Generating a user access token](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app),
> [Refreshing user access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens).
> The configuration below was loaded and served on that day; see
> [What has been run](#what-has-been-run).

Use a **GitHub App**, not an OAuth app: its user tokens expire after eight hours and are renewed,
and what it may do is set by permissions on the app and not by broad scopes.

1. **Register the app.** In GitHub, open Settings → Developer settings → GitHub Apps → **New
   GitHub App** (for an organization: the organization's Settings → Developer settings).
   - **Callback URL**: `https://mcp.example.com/oauth/callback`.
   - Leave **Expire user authorization tokens** selected.
   - Leave **Request user authorization (OAuth) during installation** and **Enable Device Flow**
     off.
   - Under Webhook, deselect **Active**. Instant MCP receives no webhooks.
   - **Permissions**: only what the allowlisted operations need. For the three operations below:
     repository permissions Metadata (read) and Issues (read).
   - **Where can this GitHub App be installed?** **Only on this account** for your own account or
     organization; **Any account** when people from elsewhere will use it.
2. **Take the client id and make a secret.** On the app's settings page, copy the **Client ID**
   (not the App ID) and generate a client secret. The secret is `GITHUB_CLIENT_SECRET`.
3. **Install the app** on the account or organization whose repositories people should reach.
   GitHub: "a user access token can only access resources that both the user and app can access."
   A person signed in through an app that is installed nowhere they have access sees no
   repositories.

Then, on the machine that will run the server, download the API description (about 14.5 MB):

```sh
npx instant-mcp fetch \
  https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json \
  --out api.github.com.json --max-document-bytes 20971520
```

Write `instant-mcp.yaml` next to it:

```yaml
version: 1
api:
  openapi: ./api.github.com.json
  baseUrl: https://api.github.com
  maxDocumentBytes: 20971520
operations:
  users/get-authenticated: # GET /user: the person who signed in
  repos/list-for-authenticated-user: # GET /user/repos: their repositories
  issues/list: # GET /issues: the issues assigned to them
credentials:
  type: person
server:
  transport: http
  host: 0.0.0.0
  port: 3000
  auth:
    type: upstream
    publicUrl: https://mcp.example.com/mcp
    provider:
      name: GitHub
      authorizationEndpoint: https://github.com/login/oauth/authorize
      tokenEndpoint: https://github.com/login/oauth/access_token
      clientId: Iv23liEXAMPLE
      clientSecretEnv: GITHUB_CLIENT_SECRET
      identity:
        endpoint: https://api.github.com/user
        subject: id
    allow:
      subjects: ["583231"]
store:
  path: /var/lib/instant-mcp/store.db
  keyEnv: INSTANT_MCP_STORE_KEY
```

`users/get-authenticated` is a good first tool: its answer names the account, so each person
sees at once that the call was made as them.

**The ids for `allow.subjects`.** A GitHub account's id is the number in
`https://api.github.com/users/<login>`, under `id`. Write it in quotes. Or let the person try
once and read the id from the server's stderr, as in
[step 3](#3-decide-who-may-sign-in).

Continue with [step 4](#4-set-the-two-secrets) above.

What to know about GitHub:

- **No scopes.** A GitHub App's permissions are set on the app, so `provider.scopes` is left out
  and the consent page says that no scope is asked. GitHub's page on the flow names one scope
  value an app may send, `offline_access`, for a token that expires and comes with a refresh
  token. Whether an app with **Expire user authorization tokens** selected needs it has not been
  run. If people are sent to sign in again every eight hours, the first sign-in stored no refresh
  token: add `scopes: [offline_access]`.
- **Tokens rotate.** GitHub: "Once you use a refresh token, that refresh token and the old user
  access token will no longer work." Instant MCP renews one person's token once at a time for
  that reason, and it is one reason for [one instance](#one-instance). The access token lasts
  eight hours and the refresh token six months; a person who uses nothing for six months signs in
  again.
- **No revocation endpoint.** `instant-mcp auth remove` deletes the person's tokens here; at
  GitHub they work until they expire. To end them there, the person revokes the app under their
  Settings → Applications → Authorized GitHub Apps, or you revoke all user tokens on the app's
  settings page.
- **An OAuth app works too**, with the same two endpoints and scopes such as `read:user`. Its
  tokens carry no expiry, so each is sent until GitHub refuses it, and nothing renews it: the
  person signs in again. GitHub's documentation says that from 2027-01-05 newly registered apps
  of both kinds only issue tokens that expire.

## Worked example: Google

> Not yet followed by a person. The console steps are from Google's documentation, read on
> 2026-12-11:
> [OAuth 2.0 for web server applications](https://developers.google.com/identity/protocols/oauth2/web-server),
> [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect),
> [Manage OAuth clients](https://support.google.com/cloud/answer/15549257),
> [Manage app audience](https://support.google.com/cloud/answer/15549945).
> The configuration below was loaded and served on that day; see
> [What has been run](#what-has-been-run).

This example reads each person's own calendar.

1. **Turn on the API.** In the Google Cloud console, in a project of yours, enable the Google
   Calendar API (APIs & Services → Library).
2. **Choose the audience.** Under Google Auth Platform → Audience:
   - **Internal** admits only members of your Google Cloud organization. It is the simplest way
     to keep strangers out, and it needs no verification by Google.
   - **External** admits any Google account. While its publishing status is **Testing**, only
     the test users you list (at most 100) can sign in, and Google says: "Authorizations by a
     test user will expire seven days from the time of consent." Everyone then signs in again
     every week. Set it to **In production** before real use; an app that asks for scopes beyond
     name, email address and profile, as this one does, may then need Google's verification.
3. **Add the scopes** the app may ask for, under Data Access: `openid`, `email`, and
   `https://www.googleapis.com/auth/calendar.events.readonly`.
4. **Create the client.** Under Google Auth Platform → Clients, choose **Create client**, type
   **Web application**, and add `https://mcp.example.com/oauth/callback` under **Authorized
   redirect URIs**. Copy the client id and the client secret at once: the secret is shown only
   when the client is created. It is `GOOGLE_CLIENT_SECRET`. Google says a change to these
   settings can take from five minutes to a few hours to apply.

**Describe the API.** Google publishes a Discovery document for the Calendar API, and Instant MCP
reads it as it is ([Use a Google API](use-a-google-api.md)). Download it and pin it:

```sh
npx instant-mcp fetch https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest
```

It is saved as `calendar.discovery.json`, and the command prints the `source` lines below with
the hash of the copy you downloaded. Write `instant-mcp.yaml` next to it:

```yaml
version: 1
api:
  openapi: ./calendar.discovery.json
  source:
    url: https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest
    sha256: 41159e3edd1b9ddc143ebe07161b8c3b00de03b6c7e800294db3104757b3b8f1 # yours is the one fetch printed
  baseUrl: https://www.googleapis.com/calendar/v3
operations:
  calendar.events.list: # GET /calendars/{calendarId}/events
credentials:
  type: person
server:
  transport: http
  host: 0.0.0.0
  port: 3000
  auth:
    type: upstream
    publicUrl: https://mcp.example.com/mcp
    provider:
      name: Google
      issuer: https://accounts.google.com # endpoints and keys come from its discovery document
      clientId: 1234567890-example.apps.googleusercontent.com
      clientSecretEnv: GOOGLE_CLIENT_SECRET
      scopes:
        - openid
        - email
        - https://www.googleapis.com/auth/calendar.events.readonly
      authorizationParams:
        access_type: offline # without it Google gives no refresh token
        prompt: consent # without it Google gives one only the first time
      identity:
        idToken: true
        subject: sub
      revocationEndpoint: https://oauth2.googleapis.com/revoke
    allow:
      claims:
        hd: example.com
        email_verified: true
store:
  path: /var/lib/instant-mcp/store.db
  keyEnv: INSTANT_MCP_STORE_KEY
```

Continue with [step 4](#4-set-the-two-secrets) above, with `GOOGLE_CLIENT_SECRET` in place of
`GITHUB_CLIENT_SECRET`.

What to know about Google:

- **`hd` exists only for accounts of an organization.** Google: "Provided only if the user
  belongs to a Google Cloud organization." So `hd: example.com` admits the people of that Google
  Workspace domain and refuses every `gmail.com` account. To admit particular personal accounts,
  use `allow.subjects` with their `sub`, which the refusal line on stderr names. `email` must be
  among the scopes for `email_verified` to be in the ID token.
- **`access_type: offline` and `prompt: consent`.** Without the first, Google issues no refresh
  token and the person signs in again when the access token expires, about an hour later. Without
  the second, Google issues a refresh token only the first time a person approves, so a person
  who was removed and signs in again would get none.
- **The refresh token does not change** when it is used. It ends when the person or you revoke
  it, when it has not been used for six months, and with the seven-day rule above.
- **Removal revokes.** With `revocationEndpoint` set, `instant-mcp auth remove` revokes the
  person's token at Google before it deletes it, which ends that person's grant for this client.
  The command then needs `GOOGLE_CLIENT_SECRET` in its environment as well as the store's key.
- **The secret goes in an `Authorization: Basic` header** to Google's token endpoint. Google's
  discovery document lists both `client_secret_post` and `client_secret_basic`, and Instant MCP
  uses Basic when a discovery document offers it.

The two providers differ in the ways that the fields exist for:

| | GitHub | Google |
| --- | --- | --- |
| Endpoints | Written out | From the issuer's discovery document |
| Who the person is | An API call (`identity.endpoint`) | A verified ID token (`identity.idToken`) |
| Refresh token | With expiring tokens on | Only with `access_type: offline` |
| On renewal | New refresh token; the old tokens end | Same refresh token |
| Revocation by `auth remove` | No endpoint: by hand at GitHub | `revocationEndpoint` |
| Limiting sign-in | Account ids | A claim (`hd`), or account ids |

## Clients

An MCP client must be known to this server before it can send anyone to sign in. There are two
ways, and no third: **Dynamic Client Registration is not offered.**

- **A Client ID Metadata Document.** The client's id is an https URL; the server downloads a
  small document from it that names the client and its redirect URIs. The server's metadata says
  so (`"client_id_metadata_document_supported": true`, and `"none"` as the only token endpoint
  authentication method, which Claude's documentation requires before it uses a document). The
  download is over https from a public address, at most 5 KB, with no redirect followed. To
  accept documents from certain hosts only:

  ```yaml
  server:
    auth:
      clients:
        metadataDocumentHosts: [client.example.com]
  ```

  Which host each client serves its document from has not been observed yet, so the host above
  is a placeholder. The consent page shows the client's identifier, which is that URL: leave the
  list out until you have seen it for the clients you use.
- **A client you register by hand**, for one that has no metadata document. You choose a client
  id, list the client's exact redirect URIs, and enter the id in the MCP client. There is no
  secret:

  ```yaml
  server:
    auth:
      clients:
        registered:
          - clientId: claude-at-example
            name: Claude
            redirectUris: [https://claude.ai/api/mcp/auth_callback]
  ```

A redirect URI is `https`, or `http` on `127.0.0.1`, `[::1]` or `localhost`, where the port is
not compared. One with a scheme of its own (`myapp://`) is not accepted.

What each client's documentation says it does, and whether it has been run here. The redirect
addresses are from
[What the clients use](sign-in-with-oauth.md#what-the-clients-use), read on 2026-12-08.

| Client | Expected to use | The consent page should show | With GitHub | With Google |
| --- | --- | --- | --- | --- |
| Claude on the web | Its metadata document | `claude.ai` | Not run | Not run |
| Claude Desktop | Its metadata document | `claude.ai` | Not run | Not run |
| Claude Code | Its metadata document, or `--client-id` | `localhost` or `127.0.0.1`, with the warning for an address on your own computer | Not run | Not run |
| ChatGPT | Its metadata document | `chatgpt.com` | Not run | Not run |
| VS Code | Its metadata document, or a client id in `mcp.json` | `127.0.0.1` or `vscode.dev` | Not run | Not run |

Until a cell has a date in it, that pair has not been run. A client that offers only Dynamic
Client Registration cannot connect; none of the five says that of itself.

## Looking after it

Each command needs the store's key in its environment, and works while the server runs: the
server sees the change at its next request.

| To | Run |
| --- | --- |
| See who has signed in | `instant-mcp auth list --config instant-mcp.yaml` |
| Remove a person | `instant-mcp auth remove <subject> --config instant-mcp.yaml`. Their next request is refused, whatever time their access token has left. It does not stop them signing in again: take them off `allow` and restart for that. |
| Replace the signing key | `instant-mcp auth rotate-key --config instant-mcp.yaml`. Tokens in use work until they expire. |

`auth list` on a new store prints:

```text
Store /var/lib/instant-mcp/store.db: 0 person(s)
```

What is kept, and how it is encrypted, is in
[What per-person sign-in keeps](../configuration.md#what-per-person-sign-in-keeps).

### A caller that cannot sign in

`server.auth.tokens.env` names variables that hold shared tokens, for example for a health check
that lists the tools. Such a caller has no account at the API, so every call it makes is answered
`Error (credential-unavailable)`. See
[Shared tokens beside sign-in](../configuration.md#shared-tokens-beside-sign-in).

### One instance

Run one server on a store. A sign-in in progress is held in the memory of the instance that
started it, so a second instance behind the same address refuses it. Nothing detects a second
instance. On a host that scales by itself, set the maximum to one.

A restart keeps everyone signed in. A sign-in that was in progress when the server stopped is
started again by the client. The `auth` commands are not a second instance.

If the store cannot be written when a person's token was just renewed (a full disk, for example),
the new token is used from memory, and the server tries every second to store it. A line on stderr
says so. Make the store writable before you stop the server: until then, stopping it can end that
person's sign-in.

### If the store may have been copied

Backups of the store are as sensitive as the store.

| The attacker has | They can |
| --- | --- |
| The store, without its key | See how many people have signed in, and when. No token and no subject. |
| The store and its key | Use each person's upstream access token at the API until it expires, and, **for as long as your server stays reachable and unchanged**, call every allowlisted tool as any person who signed in. |
| The store, its key and the client secret | Act as every person who signed in, directly at the API, until each grant is revoked at the provider. |

In this order:

1. Stop the server, or run `instant-mcp auth rotate-key --now --config instant-mcp.yaml`, which
   ends every access token in use.
2. Revoke the grants at the provider.
3. Change the client secret and the store's key, and delete the store. Everyone signs in again.

## If a sign-in fails

The page a person sees says little on purpose. The reason is on the server's stderr, in a line
that begins `a sign-in failed:` or `a sign-in was refused:`.

| stderr | Cause |
| --- | --- |
| `GitHub's token endpoint refused the request` | The client id or the client secret is not the app's. With a client id GitHub does not know, its token endpoint answered `404` on 2026-12-11. |
| `Google's token endpoint refused the request (invalid_client)` | The same, at Google. |
| `<provider> answered the sign-in with an error (redirect_uri_mismatch)`, or the provider's own error page instead of its sign-in page | The OAuth client at the provider does not list `<origin of publicUrl>/oauth/callback`, character for character. |
| Nothing; the client says the request was denied | The person pressed Deny on the consent page or cancelled at the provider (`access_denied`). The client is told, as the protocol asks, and nothing is stored. |
| `the answer to the sign-in does not name Google as its issuer` | The callback was not the one Google sent: Google adds `iss` to its answer, and a proxy that drops or rewrites the query of `/oauth/callback` removes it. |
| `a sign-in was refused: the account with subject "…" … is not admitted by server.auth.allow` | [Step 3](#3-decide-who-may-sign-in). |

Every other message and page is in
[Fix common errors](fix-common-errors.md#serving-over-http).

## What has been run

| What | With | When | Result |
| --- | --- | --- | --- |
| Sign-in, a tool call as each of two people, renewal, removal, key rotation, a restart; one attack per defense D-01 to D-20 | An offline provider, a scripted browser, the MCP SDK's client | Every `npm test` | Passes |
| `validate` and `serve` with the GitHub configuration on this page (a made-up client id and secret, a listener on `127.0.0.1`) | The real `api.github.com.json` | 2026-12-11 | Three tools; the startup lines in step 5 |
| The consent page, Allow, and the address the browser is sent to | `github.com/login/oauth/authorize` | 2026-12-11 | GitHub answered the request with a redirect to its sign-in page |
| The callback with a made-up code | `github.com/login/oauth/access_token`, the secret in the body | 2026-12-11 | GitHub answered `404`; the person got the page "could not be completed" and stderr the line above. Nothing was stored. |
| `validate` and `serve` with the Google configuration and a hand-written description of one operation (a made-up client id and secret) | `accounts.google.com`'s discovery document, read by the server | 2026-12-11 | One tool; the endpoints were found |
| `validate` with the Google configuration on this page, Google's own Calendar description (a made-up client id and secret) | `calendar.discovery.json` from `fetch` | 2026-12-14 | `Description format: Google Discovery`; one tool, `calendar.events.list` |
| The consent page, Allow, and the address the browser is sent to | `accounts.google.com/o/oauth2/v2/auth` | 2026-12-11 | Google answered with its error page for a client it does not know |
| The callback with a made-up code, without and with `iss` | `oauth2.googleapis.com/token`, the secret in a Basic header | 2026-12-11 | Without `iss`: refused before anything was sent. With it: Google answered `invalid_client`. Nothing was stored. |
| `auth list`, `auth remove`, `auth rotate-key` beside the running server | The store of that trial | 2026-12-11 | As described above |

Not run, and tracked in [#186](https://github.com/AIProductLabs/instant-mcp/issues/186):

- A person signing in at GitHub or at Google with a registered client: the code exchange, the
  identity, `allow`, a tool call answered as that person, a renewal, and revocation at Google.
- A real browser: the cookies are asserted on what the server sends, and by a scripted browser
  that refuses what a browser refuses.
- Every client in [the table above](#clients).

If you run one of these, the result is worth an issue or a pull request against this page: the
date, the client and its version, the provider, and what happened.
