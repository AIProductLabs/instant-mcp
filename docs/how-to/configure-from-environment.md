# Configure a hosted server from environment variables

**Goal:** run Instant MCP on a host (Fly.io, a container service, a serverless platform) that
configures a service with environment variables and secrets, with no configuration file to mount.

With neither `--config` nor `--api`, `serve` reads its configuration from the environment. It is
[`serve --api`](run-from-an-api-url.md) with its arguments in variables, so it exposes read
operations only. For a write operation, OAuth scopes, CORS, or several inbound tokens, mount a
[configuration file](../configuration.md) instead.

> **Whoever controls the service's environment controls what is exposed.** With a file, the
> allowlist is something you reviewed and committed. Here, the variables are the configuration:
> anyone who can change them on the host can change which operations an agent can call, where
> requests go, and who may connect. Give that access to the people you would let edit the file.

**Setup:** none. The example is the public US National Weather Service API.

For the whole sequence on one host, from an empty account to a public HTTPS URL, see
[Deploy to a host](../deploy.md).

An [AWS Lambda function](../../deploy/lambda/README.md) reads the same variables, with three
differences: `INSTANT_MCP_API` must be a file in the function's package, `INSTANT_MCP_API_SHA256`
and inbound authentication are required, and `INSTANT_MCP_TRANSPORT`, `INSTANT_MCP_HOST` and `PORT`
are not read.

## Steps

### 1. Choose the variables

| Variable                                                  | Meaning                                                                                              |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `INSTANT_MCP_API`                                         | The API base URL, the URL of its OpenAPI document, or a file in the image. What `serve --api` takes. |
| `INSTANT_MCP_OPERATIONS`                                  | The operationIds to expose, separated by commas.                                                     |
| `INSTANT_MCP_TAGS`                                        | The OpenAPI tags to expose, separated by commas.                                                     |
| `INSTANT_MCP_API_SHA256`                                  | The SHA-256 the description must have (step 3).                                                      |
| `INSTANT_MCP_TOKEN`                                       | The API's credential, when its description declares one. A secret.                                   |
| `INSTANT_MCP_USERNAME` | The username, when the description declares HTTP Basic. `INSTANT_MCP_TOKEN` is then the password. |
| `INSTANT_MCP_TRANSPORT`                                   | `http` on a host. Default `stdio`.                                                                   |
| `INSTANT_MCP_HOST`, `PORT`                                | Where HTTP listens. Default `127.0.0.1` and `3000`. Most hosts set `PORT` themselves.                |
| `INSTANT_MCP_SERVER_TOKEN`                                | The token callers of `/mcp` must send. A secret, at least 32 characters.                             |
| `INSTANT_MCP_OAUTH_ISSUER` and `INSTANT_MCP_OAUTH_AUDIENCE` | Instead of a shared token: your identity provider, and the audience its access tokens carry.       |
| `INSTANT_MCP_NAME` | The name the server gives itself to a client. Default `instant-mcp`. |

Only `INSTANT_MCP_API` is required. The [reference](../configuration.md#instant-mcp-serve-from-the-environment)
lists the rest and the rules.

### 2. Start the server

```sh
export INSTANT_MCP_SERVER_TOKEN="$(npx instant-mcp token)"

INSTANT_MCP_API=https://api.weather.gov \
INSTANT_MCP_OPERATIONS=point,gridpoint_forecast,alerts_active_area \
INSTANT_MCP_TRANSPORT=http \
npx instant-mcp serve
```

```text
instant-mcp serve: API description: https://api.weather.gov/openapi.json (SHA-256 0e2f7a9579e26062da8011de3a93d431beb57acfa611b986963ea522660d06d8; downloaded now and saved in /home/you/.cache/instant-mcp/71fe12e79284edb4c44df73697425d62)
instant-mcp serve: the description is not pinned: it is downloaded at every start. Set INSTANT_MCP_API_SHA256=0e2f7a9579e26062da8011de3a93d431beb57acfa611b986963ea522660d06d8 to stop startup when it changes
instant-mcp serve: no credential is sent: the description offers apiKeyAuth (API key in the API-Key header) without requiring it for these operations. Set INSTANT_MCP_TOKEN to send one
instant-mcp serve: serving 3 tool(s) over http at http://127.0.0.1:3000/mcp
instant-mcp serve: for the steps to add it to a client, run: instant-mcp connect --url http://127.0.0.1:3000/mcp --auth bearer
instant-mcp serve: callers of /mcp must send a bearer token (1 accepted)
```

On a host, also set `INSTANT_MCP_HOST=0.0.0.0` so that the platform's proxy reaches the server.
Without `INSTANT_MCP_SERVER_TOKEN` or the two OAuth variables the server refuses to listen on
anything but a loopback address.

With the container image, the command is `serve`:

```sh
docker run --rm -p 127.0.0.1:3000:3000 \
  -e INSTANT_MCP_API=https://api.weather.gov \
  -e INSTANT_MCP_OPERATIONS=point,gridpoint_forecast,alerts_active_area \
  -e INSTANT_MCP_TRANSPORT=http \
  -e INSTANT_MCP_HOST=0.0.0.0 \
  -e INSTANT_MCP_SERVER_TOKEN \
  ghcr.io/aiproductlabs/instant-mcp serve
```

The description is saved under the user's cache directory before it is loaded. If the container's
file system is read-only, point `INSTANT_MCP_CACHE_DIR` at a writable directory such as a `tmpfs`
mount.

### 3. Pin the description

A host's disk may not persist, so the description is downloaded at every start instead of being
kept from the first one. Until you pin it, a start serves whatever the API publishes that day,
within the operationIds you named.

Copy the hash from the log into `INSTANT_MCP_API_SHA256`. From then on, a description with any
other hash stops startup, and the log shows both:

```text
instant-mcp serve: the API description does not match INSTANT_MCP_API_SHA256: expected SHA-256 0000000000000000000000000000000000000000000000000000000000000000, actual 0e2f7a9579e26062da8011de3a93d431beb57acfa611b986963ea522660d06d8. If the API's description changed and you have reviewed it, set INSTANT_MCP_API_SHA256 to the actual hash
```

When the API publishes a new description, review what changed (`instant-mcp fetch <url>` prints
its hash and operation count), then set the variable to the new hash.

### 4. Or: move a local configuration to the host

If you already have a read-only `instant-mcp.yaml`, `env` prints the variables that expose the
same thing:

```sh
npx instant-mcp env --config instant-mcp.yaml
```

```text
INSTANT_MCP_API=https://api.weather.gov/openapi.json
INSTANT_MCP_API_SHA256=0e2f7a9579e26062da8011de3a93d431beb57acfa611b986963ea522660d06d8
INSTANT_MCP_BASE_URL=https://api.weather.gov
INSTANT_MCP_OPERATIONS=alerts_active_area,gridpoint_forecast,point
```

The lines are on stdout, so they can be saved as a file for `docker run --env-file` or passed to
your host's command for setting variables. No secret is read or printed: stderr names the
variables to put the API's credential and the callers' token in. The hash is that of your local
OpenAPI document, so the hosted server stops if it downloads a different one.

`env` refuses a configuration that says something no variable can say, and prints nothing: an
operation with `allowWrite: true` or a `name`, `tools.mode: search`, `tools.names: strict` where it changes a name, `server.cors`, more than one `server.auth` token, OAuth
`requiredScopes`, `writeScopes`, `impliedScopes`, `tokens`, `allow` or `resource`, per-person sign-in (`server.auth.type: upstream`), a `store` section, a credential of type
`oauth2-client-credentials`, `oauth2-jwt-bearer` or `signed-jwt`, or a credential sent another way than the OpenAPI document declares. Keep the file for those.

## Check it worked

```sh
curl -s http://127.0.0.1:3000/healthz

curl -s -X POST http://127.0.0.1:3000/mcp \
  -H "Authorization: Bearer $INSTANT_MCP_SERVER_TOKEN" \
  -H "content-type: application/json" \
  -H "accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

The second answer lists exactly the operations you named: `alerts_active_area`,
`gridpoint_forecast` and `point`. Without the `Authorization` header the answer is `401`.

## What cannot be set this way

- **Write operations.** No variable enables one. `INSTANT_MCP_OPERATIONS` naming a write
  operation stops startup.
- **A configuration file and these variables together.** `serve --config <file>` with
  `INSTANT_MCP_API` set is an error, not a merge, and so is `serve --api`. With `--config`, the
  other variables in the table are not read at all (the log says which are set), so none of them
  can change a file's allowlist, `allowWrite`, credentials, or `allowPrivateNetwork`.
  `INSTANT_MCP_TOKEN` and `INSTANT_MCP_SERVER_TOKEN` are read with a file only when the file
  names them.
- **Secrets from a platform's secret manager at runtime.** The platform injects them as
  variables.

If a message is unclear, see [Fix common errors](fix-common-errors.md#serve-from-the-environment).
