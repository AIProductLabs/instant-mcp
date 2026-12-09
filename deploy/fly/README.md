# Deploy to Fly.io

Instant MCP on [Fly.io](https://fly.io), from the published image, configured with environment
variables and secrets only. The result is a public HTTPS URL that answers `/healthz`, and a `/mcp`
that only callers with a token can use. The example is the public US National Weather Service API.

[`docs/deploy.md`](../../docs/deploy.md) explains what every deployment needs, on any host. This
page is the sequence for Fly.io.

| | |
| --- | --- |
| Instant MCP version | 0.5.0 (`ghcr.io/aiproductlabs/instant-mcp:0.5.0`) |
| Last verified on Fly.io | **Not yet.** No one has run these steps against a Fly.io account ([#37](https://github.com/AIProductLabs/instant-mcp/issues/37)). The Fly.io settings and commands were checked against Fly.io's documentation on 2026-12-08. |
| Last verified without Fly.io | 2026-12-08: the image, with the variables of [`fly.toml`](fly.toml), run with Docker. `/healthz` answered, `/mcp` answered `401` without the token, and `alerts_active_area` returned a result from the weather API. |
| Rough monthly cost at idle | About $0.06 from Fly.io's published prices on 2026-12-08: a stopped Machine is billed for its root file system only ($0.15 per GB a month; the image is about 0.4 GB). Running all month, a `shared-cpu-1x` Machine with 256 MB is $2.19. Not measured on an invoice. |

If a step does not do what this page says, please
[open an issue](https://github.com/AIProductLabs/instant-mcp/issues/new) with the output.

## Before you start

- A Fly.io account, and [`flyctl`](https://fly.io/docs/flyctl/install/) signed in (`fly auth login`).
- This directory's `fly.toml`. Clone the repository, or download the one file into an empty
  directory:

  ```sh
  curl -fsSLO https://raw.githubusercontent.com/AIProductLabs/instant-mcp/main/deploy/fly/fly.toml
  ```

Run the commands below from the directory that holds `fly.toml`.

## Steps

### 1. Create the app

The app's name is part of its URL, `https://<name>.fly.dev`, and must be unused on Fly.io.

```sh
export APP=<a name of your own>
fly apps create "$APP"
```

`fly.toml` has no `app` line, so every command names the app with `--app`.

### 2. Set the secrets

Make the token that MCP clients will send, and keep it in your shell for the later steps:

```sh
export INSTANT_MCP_SERVER_TOKEN="$(openssl rand -hex 32)"
fly secrets set --app "$APP" INSTANT_MCP_SERVER_TOKEN="$INSTANT_MCP_SERVER_TOKEN"
```

`npx instant-mcp token` makes one too. Any value of at least 32 visible ASCII characters without
spaces is accepted. The app has no Machine yet, so Fly.io keeps the secret for the first deploy.

The weather API needs no credential. For an API that does, set it the same way. It is what Instant
MCP sends to the API, and it is never what clients send:

```sh
fly secrets set --app "$APP" INSTANT_MCP_TOKEN=<the API's key or token>
```

### 3. Set the API variables

The `[env]` section of [`fly.toml`](fly.toml) says which API is served and which operations an
agent may call. As committed, it serves three read operations of the weather API. For your own
API, change these lines:

```toml
[env]
  INSTANT_MCP_API = "https://api.weather.gov"
  INSTANT_MCP_OPERATIONS = "point,gridpoint_forecast,alerts_active_area"
```

`INSTANT_MCP_API` is the API's base URL or the URL of its OpenAPI document. If you already have a
read-only `instant-mcp.yaml`, `npx instant-mcp env --config instant-mcp.yaml` prints the lines to
use. All variables are in
[Configure a hosted server from environment variables](../../docs/how-to/configure-from-environment.md).
Only read operations can be exposed this way.

Optionally add the URL clients will use, so that the log prints it:

```toml
  INSTANT_MCP_PUBLIC_URL = "https://<name>.fly.dev/mcp"
```

Do not put a secret in `fly.toml`. Anyone who can change `[env]` or the secrets of the app decides
what agents can call: give that access to the people you would let edit a configuration file.

### 4. Deploy

```sh
fly deploy --app "$APP" --ha=false
```

`--ha=false` creates one Machine. Without it Fly.io creates two; both stop when idle, and both
work, since the server keeps nothing between requests. The first deploy gives the app a shared
IPv4 address and an IPv6 address, at no charge. Decline a dedicated IPv4 address if `flyctl`
offers one; it is billed and not needed.

### 5. Pin the API description

The description is downloaded at every start. Until it is pinned, a start serves whatever the API
publishes that day, within the operations you named. Read its hash from the log:

```sh
fly logs --app "$APP" --no-tail
```

```text
instant-mcp serve: the description is not pinned: it is downloaded at every start. Set INSTANT_MCP_API_SHA256=ae478b69cdac6449e3b834dca636300f830dde552ac6abc180b1d5e82e2f1d35 to stop startup when it changes
```

Remove the `#` from the `INSTANT_MCP_API_SHA256` line in `fly.toml`, put the hash from your own
log there, and deploy again with the command of step 4. The log then says
`the description matches INSTANT_MCP_API_SHA256`.

From then on, when the API publishes a new description the Machine does not start, and the log
shows the expected and the actual hash. Review the change, set the new hash, and deploy.

### 6. Check it

`/healthz` needs no token:

```sh
curl -s "https://$APP.fly.dev/healthz"
```

```text
{"status":"ok","version":"0.5.0","tools":3}
```

The first request after an idle period waits while the Machine starts and downloads the
description.

`/mcp` refuses a caller without the token. This prints `401`:

```sh
curl -s -o /dev/null -w '%{http_code}\n' -X POST "https://$APP.fly.dev/mcp" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

With the token, a tool call reaches the weather API:

```sh
curl -s -X POST "https://$APP.fly.dev/mcp" \
  -H "Authorization: Bearer $INSTANT_MCP_SERVER_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"alerts_active_area","arguments":{"area":"KS"}}}'
```

```text
{"result":{"content":[{"type":"text","text":"HTTP 200 OK\nContent-Type: application/geo+json\n\n{ ... \"title\": \"Current watches, warnings, and advisories for Kansas\", ... }"}]},"jsonrpc":"2.0","id":1}
```

### 7. Connect a client

The server's URL is `https://<name>.fly.dev/mcp`. With Claude Code:

```sh
claude mcp add --transport http weather "https://$APP.fly.dev/mcp" \
  --header "Authorization: Bearer $INSTANT_MCP_SERVER_TOKEN"
```

For the other clients, `npx instant-mcp connect --url "https://$APP.fly.dev/mcp" --auth bearer`
prints the steps, and they are in
[Require a token over HTTP](../../docs/how-to/require-a-token.md#3-give-the-token-to-the-client).

## Sign in with OAuth instead

A shared token identifies the deployment, not a person, and some clients (Claude on the web,
ChatGPT) cannot send one. For those, have people sign in with your identity provider. Set it up
with [Let people sign in with OAuth](../../docs/how-to/sign-in-with-oauth.md), then replace the
token with two variables in `[env]`. Neither is a secret:

```toml
  INSTANT_MCP_OAUTH_ISSUER = "https://<your identity provider>/"
  INSTANT_MCP_OAUTH_AUDIENCE = "https://<name>.fly.dev/mcp"
```

The audience is the server's public URL with `/mcp`: the same URL you give to clients, and the one
to register with the identity provider. If you later put the app on a domain of your own, that URL
is the audience. Then remove the token and deploy, because the server refuses to start with both:

```sh
fly secrets unset --app "$APP" INSTANT_MCP_SERVER_TOKEN --stage
fly deploy --app "$APP"
```

Required scopes, and a provider that does not put the URL in the token's `aud`, need a
configuration file, which these variables cannot express.

## Read the logs

```sh
fly logs --app "$APP"
```

The start lines say what is served and how callers authenticate. After that there is one JSON line
per tool call; [Read the logs](../../docs/how-to/read-the-logs.md) explains the fields. Tokens and
credentials are never logged. A request refused with `401` is not logged.

## Change, update, remove

- **Rotate the token:** `fly secrets set --app "$APP" INSTANT_MCP_SERVER_TOKEN=<new token>`
  restarts the Machine with the new value. Then change the clients. The old token stops working at
  once: accepting two tokens during a change needs a configuration file.
- **A newer Instant MCP:** change the version in the `image` line of `fly.toml` to another
  [release](https://github.com/AIProductLabs/instant-mcp/releases), and deploy.
- **Remove everything:** `fly apps destroy "$APP"`.

## If it does not work

`fly logs --app "$APP" --no-tail` shows why a Machine did not start.

| What you see | What to do |
| --- | --- |
| `refusing to listen on 0.0.0.0: without inbound authentication ...` | No secret is set. Do step 2, then deploy again. |
| `the API description does not match INSTANT_MCP_API_SHA256` | The API published a new description, or the hash was copied wrongly. See step 5. |
| `set INSTANT_MCP_SERVER_TOKEN for a shared token, or INSTANT_MCP_OAUTH_ISSUER and INSTANT_MCP_OAUTH_AUDIENCE for OAuth, not both` | Remove the one you do not use. |
| The health check fails while the log says `serving ... tool(s)` | `internal_port` and `PORT` in `fly.toml` must be the same number. |
| `fly apps create` says the name is taken | App names are shared by all of Fly.io. Choose another. |

Other messages are in
[Fix common errors](../../docs/how-to/fix-common-errors.md#serve-from-the-environment).
