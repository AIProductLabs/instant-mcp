# Call an API that you sign in to with a password

**Goal:** have Instant MCP sign in through the API's own login call, send the token or session cookie
it gives with every call, sign in again when the session ends, and log out when the server stops.

**First look for an API key.** Many of these APIs, Metabase and Proxmox VE among them, can also give
you a key or token. Use that with [Add an API key or token](add-credentials.md): it can be limited
and revoked, there is no session to keep, and no account to lock. This page is for an API that has
nothing else, often an older or self-hosted one.

For an OAuth token endpoint see
[Call an API that issues short-lived tokens](use-oauth-client-credentials.md), and for a sign-in page
in the browser [Call the API as one account that signs in](sign-in-as-one-account.md).

## Steps

### 1. Make an account for the agent

Every caller acts as the account that signs in. Do not use your own: make one with the least rights
the tools need, where the API has accounts.

### 2. Describe the login

Find the login in the API's documentation: its address, what it takes, and where the token is in its
answer.

**A token in JSON.** Pi-hole takes a password and gives a session id, which goes in a header:

```yaml
version: 1
api:
  baseUrl: https://pihole.example.com
operations:
  getSummary:
    description: Queries and blocked queries of the last day.
    request: { method: GET, path: /api/stats/summary }
credentials:
  type: login
  request:
    path: /api/auth
    body:
      json: { password: "{password}" }
  secrets:
    password: { env: PIHOLE_PASSWORD }
  tokens:
    - from: { json: session.sid }
      to: { header: X-FTL-SID }
  expiresIn: session.validity
  logout: { method: DELETE, path: /api/auth }
```

**A session cookie.** qBittorrent takes a form and sets a cookie, whose name ends with the port of its
web interface. It answers `403`, not `401`, when there is no session:

```yaml
credentials:
  type: login
  request:
    path: /api/v2/auth/login
    body:
      form: { username: admin, password: "{password}" }
  secrets:
    password: { env: QBITTORRENT_PASSWORD }
  tokens:
    - from: { cookie: QBT_SID_8080 }
  refusedStatus: [401, 403]
  logout: { path: /api/v2/auth/logout }
```

- **`"{password}"`**, in quotes, is where the value named `password` under `secrets` goes. Never write
  the password itself in the file. In place of `env`, `keychain` names an entry of the
  [operating system's keychain](keep-a-token-in-the-keychain.md).
- **`tokens`** says where each token is and where calls carry it. Without `to` a cookie is sent back as
  the same cookie, and anything else as `Authorization: Bearer`.
- **`expiresIn`** or `lifetimeSeconds` says how long the session lives, if you know it. The server then
  signs in again before the end, and a write does not meet an ended session.
- **`logout`** ends the session. Write it if the API has such a call: a desktop client starts a server
  each time it opens, and an API that allows only a few sessions soon refuses the next login.
- An API on your own network needs `http.allowPrivateNetwork: true`: see
  [Use an API on your own network](private-network.md).

Every field is in [A login call of the API's own](../configuration.md#a-login-call-of-the-apis-own).

### 3. Check the login, once

```sh
PIHOLE_PASSWORD=... npx instant-mcp validate --config instant-mcp.yaml --check-credentials
```

```text
Credentials: the login gave every token. It was one sign-in, and the logout answered 204
```

**This counts as a login attempt.** If it is refused, correct the password before you run it again or
start the server: some APIs lock the account, or block your address, after a few wrong ones.

### 4. Pass the variables from your client

As for any credential, through the client's `env`; see
[Add an API key or token](add-credentials.md#2-pass-the-variable-from-your-client).

## What the server does

- **It signs in when a tool is first called**, not when it starts. Calls that arrive together share one
  login, and the token is kept in memory only.
- **When the session ended**, it signs in again and sends a read once more. **A write is not sent
  again**: the agent gets the API's answer, and the next call has the new session.
- **A refused login is not repeated** until the value changes or the server restarts. Until then every
  call fails at once, and nothing is sent to the API.
- **When it stops** it sends the logout, for 5 seconds at most. A process that is killed cannot.
- **It shows neither the password nor a token** in a log line, an error or a tool result.

## If it does not work

| What you see | What to do |
| --- | --- |
| `the API refused the login (401)` | Check the username and password, then restart the server. qBittorrent also answers so when the port in the address is not the one of its web interface, as behind a container's port mapping. |
| `the login answered 200 without ...` | `from` does not match the answer, or the API answers a wrong password with a success. |
| `the API accepts no login for now (429)` | Too many logins or open sessions. Wait, and add `logout`. |
| Calls answer `403` after some time, until a restart | The API says so when there is no session. Add `403` to `refusedStatus`. |
| `the logout answered 404, so the session may not have ended` | Check the `method` and `path` of `logout`. |

More are in [Fix common errors](fix-common-errors.md#other-codes).

## What was tried

On 2026-12-30, with the `validate` and `serve` commands over stdio, against servers in containers:
the login, ten calls at once, a session that was ended from outside, a wrong password, and the logout.

| Server | Token | Result |
| --- | --- | --- |
| Pi-hole FTL 6.9.1 | Session id in a header | As described here |
| qBittorrent 5.3.2 | Cookie | As described here |
| Metabase 0.66.4.1 | Session id in a header | As described here. It has API keys: use one. |
| `vcsim`, the simulator of vCenter, not vCenter itself | HTTP Basic for a session id in a header | As described here |

## Limits

- Not for a login that needs a second factor, a hidden value of a login page, or answers with a
  redirect. See [the specification](../../specs/315-login-call/spec.md#out-of-scope).
- A session is not kept between restarts, and each running server signs in for itself.

## Related

- [Add an API key or token](add-credentials.md)
- [Describe an API that has no description](describe-an-api-by-hand.md)
- [Fix common errors](fix-common-errors.md)
