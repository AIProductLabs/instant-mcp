# Deploy to a host

How to put Instant MCP on a host, so that MCP clients on other machines reach it at a public HTTPS
URL. The first part is what every deployment needs on a container host. The second is one section
per recipe: files and commands for one host. One recipe is not a container: an
[AWS Lambda function](#aws-lambda), which runs only while a request is being answered.

A recipe is added only after its author has deployed it and tested it. Each one states the date
it was last verified, the Instant MCP version, and a rough monthly cost at idle. Where a recipe
has not yet been run on its host, it says so.

| Host | Recipe | Last verified on the host |
| --- | --- | --- |
| Fly.io | [`deploy/fly/`](../deploy/fly/README.md) | Not yet; see [Fly.io](#flyio) |
| AWS Lambda | [`deploy/lambda/`](../deploy/lambda/README.md) | Not yet; see [AWS Lambda](#aws-lambda) |

## What every deployment needs

The server is the published image, `ghcr.io/aiproductlabs/instant-mcp`, started with the command
`serve` and configured from environment variables. It is stateless: it keeps nothing between
requests, so an instance can be stopped when idle, restarted, or run beside others.

That is the deployment this page describes. With per-person sign-in the server keeps a store: it
needs a configuration file, a directory that persists, and it must run as a single instance. See
[Let each person call the API as themselves](how-to/call-the-api-as-each-person.md).

### 1. HTTPS in front

Instant MCP does not terminate TLS. Over plain HTTP, the token a client sends can be read on the
network path. Use a host that terminates TLS for you, and have it redirect or refuse plain HTTP.

The host's proxy has to reach the server inside the container, so set `INSTANT_MCP_TRANSPORT=http`
and `INSTANT_MCP_HOST=0.0.0.0`. Most hosts set `PORT` themselves; the default is `3000`.

### 2. Inbound authentication

The server holds the credential for your API, so anyone who can call `/mcp` can use it. It
therefore refuses to listen on any address but loopback until callers must authenticate, and the
container exits with the reason. There are two forms; use one:

- **A shared token.** Set `INSTANT_MCP_SERVER_TOKEN` as a secret: at least 32 visible ASCII
  characters without spaces (`npx instant-mcp token` makes one). Clients send it as
  `Authorization: Bearer <token>`. It identifies the deployment, not a person. See
  [Require a token over HTTP](how-to/require-a-token.md).
- **OAuth.** Set `INSTANT_MCP_OAUTH_ISSUER` to your identity provider and
  `INSTANT_MCP_OAUTH_AUDIENCE` to the server's public MCP URL, such as
  `https://mcp.example.com/mcp`: the URL you give to clients. Each person signs in. Clients that
  have no field for a token, such as Claude on the web and ChatGPT, need this form. See
  [Let people sign in with OAuth](how-to/sign-in-with-oauth.md).

`/healthz` needs neither. It answers `{"status":"ok","version":"...","tools":N}` from memory and
never calls your API, so the host can probe it.

### 3. The upstream credential as a secret

If your API needs a key or token, put it in the host's secret store as `INSTANT_MCP_TOKEN`. It is
sent the way the API's description declares. Never write it in a file that is committed, in the
image, or in a plain variable that the host shows in its dashboard.

The two secrets are never mixed: `INSTANT_MCP_SERVER_TOKEN` is what clients send to Instant MCP,
and `INSTANT_MCP_TOKEN` is what Instant MCP sends to the API.

### 4. The API, the operations, and the description hash

`INSTANT_MCP_API` is the API's base URL or the URL of its OpenAPI document.
`INSTANT_MCP_OPERATIONS` (operationIds) or `INSTANT_MCP_TAGS` name what an agent may call. Only
read operations can be exposed from variables; a write operation needs a mounted
[configuration file](how-to/run-with-docker.md).

A host's disk does not persist, so the description is downloaded at every start. **Pin it.** The
start log prints its SHA-256; set `INSTANT_MCP_API_SHA256` to that value. From then on a
description with any other hash stops startup, and what the server exposes changes only when you
change the variable. When the API publishes a new description, review it
(`npx instant-mcp fetch <url>` prints its hash and operation count), then set the new hash.

The variables are the configuration. Anyone who can change them on the host can change which
operations an agent can call, where requests go, and who may connect. Give that access to the
people you would let edit a configuration file.
[Configure a hosted server from environment variables](how-to/configure-from-environment.md) lists
every variable, and `npx instant-mcp env --config instant-mcp.yaml` prints them for a
configuration you already have.

### 5. A released image, by version

Use a version tag, such as `ghcr.io/aiproductlabs/instant-mcp:0.5.0`. A version tag never
changes. With `latest`, a restart can change what runs. [Run with Docker](how-to/run-with-docker.md)
describes the image, its tags, and how to check where it came from.

### 6. Read the logs

Everything the server reports goes to the container's standard error, which every host collects.
At start it says which description was loaded and its hash, how many tools are served, and how
callers authenticate. After that there is one JSON line per tool call, with the operation, the
status and the duration, and with OAuth the `sub` of the caller. Tokens, credentials, request
headers and bodies are never logged. [Read the logs](how-to/read-the-logs.md) explains each field.

When a deployment does not start, the last lines of the log say why, in a sentence. They are
listed in [Fix common errors](how-to/fix-common-errors.md#serve-from-the-environment).

### Check a deployment

Whatever the host, these three requests show that it works. Replace the URL with yours.

```sh
# 200, with the version and the number of tools. No token.
curl -s https://mcp.example.com/healthz

# 401: no token.
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://mcp.example.com/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# The tools you named, and nothing else.
curl -s -X POST https://mcp.example.com/mcp \
  -H "Authorization: Bearer $INSTANT_MCP_SERVER_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Fly.io

[`deploy/fly/`](../deploy/fly/README.md) has a [`fly.toml`](../deploy/fly/fly.toml) and the full
sequence: create the app, set the secrets, set the API variables, deploy, pin the description, and
connect a client.

| | |
| --- | --- |
| Instant MCP version | 0.5.0 |
| Last verified on Fly.io | **Not yet.** The recipe has not been run against a Fly.io account ([#37](https://github.com/AIProductLabs/instant-mcp/issues/37)). Its settings and commands were checked against Fly.io's documentation on 2026-12-08, and the image was run with the recipe's variables under Docker on the same day. |
| Rough monthly cost at idle | About $0.06, from Fly.io's published prices on 2026-12-08; not measured on an invoice. |

What the recipe sets, and why:

- **TLS:** Fly.io terminates it at `https://<name>.fly.dev`; `force_https` redirects plain HTTP.
- **Health check:** `GET /healthz` on the internal port.
- **Scale to zero:** the Machine stops when no request is in progress and starts on the next one.
  The first request after an idle period waits for the start and for the description to download.
- **Secrets:** `fly secrets set` for `INSTANT_MCP_SERVER_TOKEN`, and for `INSTANT_MCP_TOKEN` when
  the API needs a credential.
- **OAuth audience:** `https://<name>.fly.dev/mcp`.

## AWS Lambda

[`deploy/lambda/`](../deploy/lambda/README.md) has an AWS SAM
[`template.yaml`](../deploy/lambda/template.yaml), a one-line function, and the full sequence:
package the description, make the token, build, deploy, check, and connect a client. The function
is the npm package's `instant-mcp/lambda` entry, not the container image.

| | |
| --- | --- |
| Instant MCP version | The releases after 0.6.0 |
| Last verified on AWS | **Not yet.** The recipe has not been run against an AWS account ([#38](https://github.com/AIProductLabs/instant-mcp/issues/38)). Its limits and settings were checked against the AWS documentation on 2026-12-09. On the same day the template was built with `sam build` and the built function was run in Lambda's Node.js 22 image, where it answered `/healthz` and a tool call against the weather API. |
| Rough monthly cost at idle | No compute charge for a function that is not called; not measured on an invoice. |

A function is `serve` configured from the environment, and what this page says about
authentication, the two secrets, the logs and the three checking requests applies to it. What
differs:

- **TLS:** the function URL is HTTPS, at `https://<url-id>.lambda-url.<region>.on.aws`.
- **Inbound authentication is required, not only off loopback.** Without it the function does not
  start: every request is answered `503` and the log says why.
- **The description is packaged with the function and pinned.** `INSTANT_MCP_API` is a file,
  `INSTANT_MCP_API_SHA256` is required, and nothing is downloaded at a start.
- **No listener:** `INSTANT_MCP_TRANSPORT`, `INSTANT_MCP_HOST` and `PORT` are not read.
- **Platform limits:** a response of at most 6 MB, and 30 seconds for a request through API
  Gateway. [The recipe](../deploy/lambda/README.md#limits) says how they meet
  `http.maxResponseBytes` and `http.timeoutMs`.
- **Cold starts:** the first request to a new execution environment waits while the runtime is
  built. [The recipe](../deploy/lambda/README.md#cold-starts) has measurements by memory size.

## Another host

Any host that runs a container image, sets environment variables and secrets, and terminates TLS
can run the same thing. The Fly.io recipe translates directly:

| Setting | Value |
| --- | --- |
| Image | `ghcr.io/aiproductlabs/instant-mcp:<version>` |
| Command (arguments to the image's entry point) | `serve` |
| Variables | `INSTANT_MCP_API`, `INSTANT_MCP_OPERATIONS` or `INSTANT_MCP_TAGS`, `INSTANT_MCP_API_SHA256`, `INSTANT_MCP_TRANSPORT=http`, `INSTANT_MCP_HOST=0.0.0.0` |
| Secrets | `INSTANT_MCP_SERVER_TOKEN`; `INSTANT_MCP_TOKEN` when the API needs one |
| Port | The value of `PORT`; `3000` when the host does not set it |
| Health check | `GET /healthz` over HTTP, expecting `200` |
| Disk | None. If the host makes the file system read-only, point `INSTANT_MCP_CACHE_DIR` at a writable temporary directory |

A second recipe will be added for the host people ask for; Google Cloud Run, Render and Railway
are the candidates. To ask for one, or to contribute one you have deployed,
[open an issue](https://github.com/AIProductLabs/instant-mcp/issues/new).

Not covered: one-click deploy buttons, function platforms other than AWS Lambda (Cloudflare
Workers, Vercel, Azure Functions), and managing the host account, its billing, or a domain of your
own.

## Related

- [Run with Docker](how-to/run-with-docker.md): the image, and a mounted configuration file
- [Configure a hosted server from environment variables](how-to/configure-from-environment.md)
- [Serving over HTTP](configuration.md#serving-over-http) in the configuration reference
