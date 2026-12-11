# Run with Docker

**Goal:** run Instant MCP from the official container image, with no Node.js on the machine: as
an HTTP server that other machines can reach, or over stdio for a client on the same machine.

The image is `ghcr.io/aiproductlabs/instant-mcp`. It contains the same `instant-mcp` package that
is on npm, on the official Node.js LTS slim image, and runs as a user that is not root. It is built
for `linux/amd64` and `linux/arm64`.

> The first image is published with the first release after 0.3.0. Until then, build it yourself:
> see [Build the image yourself](#build-the-image-yourself).

| Tag              | What it is                                                         |
| ---------------- | ------------------------------------------------------------------ |
| `1.2.3`          | One release. It never changes. Use this in production.             |
| `1.2`            | The newest stable `1.2.x` release.                                 |
| `latest`         | The newest stable release.                                         |
| `next`           | The newest pre-release, when there is one. `latest` does not move. |

`docker run <image> <command>` runs any `instant-mcp` command. With no command, the image runs:

```sh
instant-mcp serve --config /config/instant-mcp.yaml --transport http --host 0.0.0.0
```

## Serve over HTTP

Uses the **Weather** setup from [Before you start](README.md#before-you-start): a directory with
`instant-mcp.yaml` and `openapi.json`.

### 1. Require a token

The image listens on every interface of the container, so that a published port works. Instant MCP
only does that when callers must authenticate. Add this to `instant-mcp.yaml`:

```yaml
server:
  auth:
    type: bearer
    env: INSTANT_MCP_SERVER_TOKEN
```

Make a token and keep it in your shell:

```sh
export INSTANT_MCP_SERVER_TOKEN="$(docker run --rm ghcr.io/aiproductlabs/instant-mcp token)"
```

[Require a token over HTTP](require-a-token.md) explains the token, how to rotate it, and how to
give it to a client. To have people sign in instead, see
[Let people sign in with OAuth](sign-in-with-oauth.md); the image works the same way with either.

### 2. Start the container

From the directory that holds `instant-mcp.yaml`:

```sh
docker run -d --name instant-mcp \
  -p 127.0.0.1:3000:3000 \
  -v "$PWD:/config:ro" \
  -e INSTANT_MCP_SERVER_TOKEN \
  ghcr.io/aiproductlabs/instant-mcp
```

- `-v "$PWD:/config:ro"` mounts the directory read-only at `/config`, where the image looks for
  `instant-mcp.yaml`. Paths inside the configuration, such as `./openapi.json`, are read relative
  to it, so the OpenAPI document comes along.
- `-e INSTANT_MCP_SERVER_TOKEN` passes the variable from your shell without writing its value in
  the command. Pass the credential for your API the same way (`-e MY_API_TOKEN`). On a host, use
  its secret store instead.
- `-p 127.0.0.1:3000:3000` publishes the port on your machine only. To accept other machines,
  publish it to a reverse proxy or a host that adds HTTPS: Instant MCP does not terminate TLS, and
  over plain HTTP the token can be read on the network path.

```sh
docker logs instant-mcp
```

```text
instant-mcp serve: serving 3 tool(s) over http at http://0.0.0.0:3000/mcp
instant-mcp serve: for the steps to add it to a client, run: instant-mcp connect --config /config/instant-mcp.yaml --url http://127.0.0.1:3000/mcp
instant-mcp serve: callers of /mcp must send a bearer token (1 accepted)
```

### 3. Connect a client

The URL is `http://127.0.0.1:3000/mcp`. With Claude Code:

```sh
claude mcp add --transport http weather http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer $INSTANT_MCP_SERVER_TOKEN"
```

Other clients are in [Require a token over HTTP](require-a-token.md#3-give-the-token-to-the-client).

## Check that it worked

Docker runs the image's health check, which calls `/healthz` inside the container:

```sh
docker ps --filter name=instant-mcp --format '{{.Names}}  {{.Status}}'
```

```text
instant-mcp  Up 4 seconds (healthy)
```

From your machine, `/healthz` needs no token and `/mcp` does:

```sh
curl -s http://127.0.0.1:3000/healthz
```

```text
{"status":"ok","version":"0.3.0","tools":3}
```

```sh
curl -s http://127.0.0.1:3000/mcp \
  -H "Authorization: Bearer $INSTANT_MCP_SERVER_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

The answer lists the three weather tools. `docker stop instant-mcp` stops the server; calls in
progress are allowed to finish.

## Use it over stdio

A client that starts the server itself, such as Claude Desktop or Claude Code, can start the
container instead of `npx`. No port, token or `server.auth` is involved: the client talks to the
container over its standard input and output.

```sh
docker run -i --rm --no-healthcheck \
  -v "$PWD:/config:ro" \
  ghcr.io/aiproductlabs/instant-mcp serve --config /config/instant-mcp.yaml
```

- `-i` keeps standard input open; without it the server sees the end of input and exits at once.
  Do not add `-t`.
- `--rm` removes the container when the client closes it.
- `--no-healthcheck` because nothing listens on a port in this form.

With Claude Code, from the directory that holds the configuration:

```sh
claude mcp add weather -- docker run -i --rm --no-healthcheck \
  -v "$PWD:/config:ro" \
  ghcr.io/aiproductlabs/instant-mcp serve --config /config/instant-mcp.yaml
```

In a client's JSON configuration, `"command"` is `"docker"` and the rest are `"args"`. Write the
full path of the directory instead of `$PWD`, and add `-e MY_API_TOKEN` for each variable the
configuration names (the client must have it in its own environment, or set it under `"env"`).

If the configuration file says `server.transport: http`, add `--transport stdio` to the end.

## Other commands

Every command works the same way. To check a configuration with the image:

```sh
docker run --rm -v "$PWD:/config:ro" ghcr.io/aiproductlabs/instant-mcp validate --config instant-mcp.yaml
```

A relative `--config` path is read from `/config`. `init`, `fetch --out` and `refresh --write`
write files, so they need the directory mounted without `:ro`, and the container's user (id 1000)
must be allowed to write there.

## Settings

| To change                   | Do this                                                                                                                                                              |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The port                    | Set `PORT` (`-e PORT=8080 -p 127.0.0.1:8080:8080`). Hosts that assign a port set `PORT` themselves. The health check follows `PORT`; it does not follow `server.port` in the file. |
| Where the configuration is  | Mount it at `/config/instant-mcp.yaml`, or give the whole command with another `--config` path.                                                                      |
| The API's address           | `INSTANT_MCP_BASE_URL`, and the other variables in [Environment-variable overrides](../configuration.md#environment-variable-overrides).                                               |
| Secrets                     | Environment variables named by the configuration (`credentials.env`, `server.auth.env`). The values never go in the file or the image.                               |
| No configuration file at all | Give the command `serve` and set `INSTANT_MCP_API` and the other variables in [Configure a hosted server from environment variables](configure-from-environment.md). Read operations only. |

The configuration must be readable by user id 1000, or by everyone. The container can run without
Linux capabilities (`--cap-drop ALL`).

**A read-only file system.** With a configuration file, and without the three settings below,
nothing in the image writes to disk, so the container can run with `--read-only`, as the
[Compose example](../../examples/docker/compose.yaml) does. Three settings write, and each needs
a directory that user id 1000 can write:

| What writes | Mount as writable |
| --- | --- |
| A store (`store.path`), which [per-person sign-in](call-the-api-as-each-person.md) requires | The directory of `store.path`, on a volume, so that it outlives the container: the store, and the `.lock` and `.change` files beside it, are written there. For example `-v instant-mcp-data:/data` with `store.path: /data/store.db`. |
| A description downloaded at start: no configuration file, and `INSTANT_MCP_API` is a URL | The cache directory. Nothing there is needed after a restart, so a `tmpfs` will do: `--tmpfs /tmp -e INSTANT_MCP_CACHE_DIR=/tmp/instant-mcp`. Without it the server does not start, and says `cannot write the cache directory`. |
| `--log-file <path>` | The directory of the file. |

A new named volume belongs to root, and the server then says
`cannot lock the store /data/store.db: permission denied`. Give it to the container's user once:

```sh
docker run --rm --user 0 --entrypoint chown -v instant-mcp-data:/data \
  ghcr.io/aiproductlabs/instant-mcp 1000:1000 /data
```

A directory of your own machine mounted there (`-v "$PWD/data:/data"`) must be writable by user
id 1000 in the same way. A store is used by one container at a time.

**An API on your own machine.** Inside a container, `127.0.0.1` is the container, not your
machine. Use `http://host.docker.internal:<port>` as the base URL (on Linux, also pass
`--add-host host.docker.internal:host-gateway`), or run the API in the same Compose project and
use its service name. Both are private addresses, so the configuration needs
`http.allowPrivateNetwork: true`: see [Use an API on your own network](private-network.md).

## With Docker Compose

[`examples/docker/`](../../examples/docker/README.md) runs the image beside the pet store mock API:
two services, one token for clients, one for the API, and a health check on each.

## Build the image yourself

The [`Dockerfile`](../../Dockerfile) installs a published version from npm; it does not compile
the source. From a clone of the repository:

```sh
docker build --build-arg INSTANT_MCP_VERSION=0.3.0 -t instant-mcp .
```

Then use `instant-mcp` in place of `ghcr.io/aiproductlabs/instant-mcp` in the commands above.
To build from source you have changed, see
[Container image](../../CONTRIBUTING.md#container-image) in the contributing guide.

## Check where an image came from

Each published image carries a build provenance attestation and a software bill of materials
(SBOM). To read them:

```sh
docker buildx imagetools inspect ghcr.io/aiproductlabs/instant-mcp:latest \
  --format '{{ json .Provenance }}'
docker buildx imagetools inspect ghcr.io/aiproductlabs/instant-mcp:latest \
  --format '{{ json .SBOM }}'
```

The label `org.opencontainers.image.version` is the npm version inside, and
`org.opencontainers.image.revision` is the commit of the release.

## If it does not start

`docker logs instant-mcp` shows why. The container exits with a non-zero status.

| Message                                                               | What to do                                                                                                                                  |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `refusing to listen on 0.0.0.0: without inbound authentication ...`   | The configuration has no `server.auth`. Add it (step 1). The image does not serve HTTP to other machines without it.                        |
| `Invalid configuration in /config/instant-mcp.yaml:` `file not found` | Nothing is mounted at `/config`, or the file has another name. Check the `-v` option; the left side must be an absolute path.               |
| `server.auth: environment variable <NAME> is not set`                 | Pass the variable to the container (`-e <NAME>`). A variable set in your shell is not in the container unless you pass it.                  |
| The status stays `(unhealthy)` while the server answers               | The port was changed with `server.port` or `--port`. Set `PORT` instead, so the health check uses the same port. Over stdio, pass `--no-healthcheck`. |
| A tool call fails with a private-address message                      | The API is on your machine or your network: see "An API on your own machine" above.                                                         |

## Related

- [Require a token over HTTP](require-a-token.md) and
  [Let people sign in with OAuth](sign-in-with-oauth.md)
- [Serving over HTTP](../configuration.md#serving-over-http) in the configuration reference
- [Read the logs](read-the-logs.md): the container writes them to its standard error, which
  `docker logs` shows
