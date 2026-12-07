# Docker example

Instant MCP from its container image, beside the pet store mock API of
[`../petstore`](../petstore/README.md). Nothing leaves your machine.

The guide is [Run with Docker](../../docs/how-to/run-with-docker.md). The same setup is exercised
by `scripts/docker-smoke.mjs`, which CI runs when the image changes.

| File               | What it is                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------ |
| `compose.yaml`     | Two services: `instant-mcp` (the image) and `petstore` (the mock API, in a Node.js image)  |
| `instant-mcp.yaml` | The configuration: two read operations, a token for the API, and a token for MCP clients   |

## With Docker Compose

From a clone of the repository:

```sh
export INSTANT_MCP_SERVER_TOKEN="$(docker run --rm ghcr.io/aiproductlabs/instant-mcp token)"
docker compose -f examples/docker/compose.yaml up --detach --wait
```

`--wait` returns when both containers are healthy. The server is then at
`http://127.0.0.1:3000/mcp`, on your machine only, and the pet store has no published port: it can
be reached only through the two tools.

```sh
curl -s http://127.0.0.1:3000/mcp \
  -H "Authorization: Bearer $INSTANT_MCP_SERVER_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"listPets","arguments":{}}}'
```

```text
{"result":{"content":[{"type":"text","text":"HTTP 200 OK\nContent-Type: application/json\n\n[{\"id\":1,\"name\":\"Rex\",\"tag\":\"dog\"},{\"id\":2,\"name\":\"Tom\",\"tag\":\"cat\"},{\"id\":3,\"name\":\"Nibbles\",\"tag\":null}]"}]},"jsonrpc":"2.0","id":1}
```

To connect Claude Code:

```sh
claude mcp add --transport http petstore http://127.0.0.1:3000/mcp \
  --header "Authorization: Bearer $INSTANT_MCP_SERVER_TOKEN"
```

Stop and remove both containers with:

```sh
docker compose -f examples/docker/compose.yaml down
```

Two tokens are in play and they are never mixed. `INSTANT_MCP_SERVER_TOKEN` is what MCP clients
send to Instant MCP. `PETSTORE_TOKEN` (default `example-token`) is what Instant MCP sends to the
pet store. Compose refuses to start without `INSTANT_MCP_SERVER_TOKEN`.

| Variable            | Changes                                                             |
| ------------------- | ------------------------------------------------------------------- |
| `INSTANT_MCP_IMAGE` | The image, for example a pinned version or one you built yourself   |
| `INSTANT_MCP_PORT`  | The port on your machine (default 3000)                             |
| `PETSTORE_TOKEN`    | The pet store's token, in both services                             |

## With `docker run`

One container, for an API that is reachable from it. From a directory that holds your
`instant-mcp.yaml` (with `server.auth`) and the OpenAPI document it names:

```sh
docker run -d --name instant-mcp \
  -p 127.0.0.1:3000:3000 \
  -v "$PWD:/config:ro" \
  -e INSTANT_MCP_SERVER_TOKEN \
  ghcr.io/aiproductlabs/instant-mcp
```

Add `-e <NAME>` for the variable that holds your API's credential.
[Run with Docker](../../docs/how-to/run-with-docker.md) walks through it, including the stdio form
for local clients.
