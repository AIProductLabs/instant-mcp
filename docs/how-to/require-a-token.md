# Require a token over HTTP

**Goal:** let an MCP client on another machine connect to `instant-mcp serve --transport http`,
and refuse everyone who does not hold a secret token.

Without this, the HTTP transport accepts every caller and therefore only listens on `127.0.0.1`.
The server holds the credential for your API; anyone who can reach it can use that credential
through the tools. With `server.auth`, every request to `/mcp` must carry
`Authorization: Bearer <token>`, and the server may listen on any address.

**A shared token identifies the deployment, not a person.** Everyone who holds it can call every
tool the configuration exposes, and the log does not say who called. Use it for your own clients
and for a server with one operator. If different people need different access, run one server per
group with its own token and its own upstream credential. To have each person sign in, see
[Let people sign in with OAuth](sign-in-with-oauth.md).

## Steps

### 1. Make a token

```sh
npx instant-mcp token
```

```text
rA5cgArBeESc5Y-RCWMqyPhf0-iDeB4J3EpWWY9At3s
```

Each run prints a new random token and saves nothing. (The one above is an example; do not use
it.) You can use a token from another generator, as long as it is at least 32 characters of
visible ASCII without spaces.

### 2. Name the variable in the configuration

```yaml
server:
  transport: http
  host: 0.0.0.0 # every interface; use a specific address to listen on one
  port: 3000
  auth:
    type: bearer
    env: INSTANT_MCP_SERVER_TOKEN
```

`env` is the name of an environment variable; choose any name. The token itself never goes in the
file. Then start the server with the variable set:

```sh
export INSTANT_MCP_SERVER_TOKEN=<the token from step 1>
npx instant-mcp serve --config instant-mcp.yaml
```

```text
instant-mcp serve: serving 3 tool(s) over http at http://0.0.0.0:3000/mcp
instant-mcp serve: for the steps to add it to a client, run: instant-mcp connect --config /path/to/instant-mcp.yaml --url http://127.0.0.1:3000/mcp
instant-mcp serve: callers of /mcp must send a bearer token (1 accepted)
```

In production, set the variable the way your host sets secrets (a container secret, a systemd
`EnvironmentFile`, the platform's secret store) rather than in a shell. To run the server from the
container image, see [Run with Docker](run-with-docker.md).

**Put HTTPS in front of it.** Instant MCP does not terminate TLS. Over plain HTTP the token can be
read by anyone on the network path. Run the server behind a reverse proxy or a host that provides
HTTPS, and give clients the `https://` URL.

### 3. Give the token to the client

The examples use `https://mcp.example.com/mcp` for the server's URL. Keep the token in an
environment variable or the client's secret prompt rather than in a file you commit.

**Claude Code**

```sh
claude mcp add --transport http weather https://mcp.example.com/mcp \
  --header "Authorization: Bearer $INSTANT_MCP_SERVER_TOKEN"
```

Or in a project's `.mcp.json`, which expands environment variables:

```json
{
  "mcpServers": {
    "weather": {
      "type": "http",
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer ${INSTANT_MCP_SERVER_TOKEN}" }
    }
  }
}
```

**Cursor** (`.cursor/mcp.json` or `~/.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "weather": {
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer ${env:INSTANT_MCP_SERVER_TOKEN}" }
    }
  }
}
```

**VS Code** (`.vscode/mcp.json`). VS Code asks for the token once and stores it:

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "weather-token",
      "description": "Token for the MCP server weather",
      "password": true
    }
  ],
  "servers": {
    "weather": {
      "type": "http",
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer ${input:weather-token}" }
    }
  }
}
```

**A script**

```sh
curl -s https://mcp.example.com/mcp \
  -H "Authorization: Bearer $INSTANT_MCP_SERVER_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

With the MCP TypeScript SDK, pass the header to the transport:

```js
new StreamableHTTPClientTransport(new URL("https://mcp.example.com/mcp"), {
  requestInit: { headers: { Authorization: `Bearer ${process.env.INSTANT_MCP_SERVER_TOKEN}` } },
});
```

A client that can only sign in with OAuth, and cannot send a header you choose, cannot use a
shared token. For those, see [Let people sign in with OAuth](sign-in-with-oauth.md).

## Check that it worked

Without the token the server answers `401` and runs nothing:

```sh
curl -i -X POST https://mcp.example.com/mcp
```

```text
HTTP/1.1 401 Unauthorized
www-authenticate: Bearer
```

The token only counts in the `Authorization` header. A token in the URL
(`/mcp?token=...`) is ignored and gets `401` too, so it does not end up in proxy logs or browser
history. `GET /healthz` needs no token and answers only
`{"status":"ok","version":"...","tools":N}`, so a load balancer can probe it.

With the token, the `curl` command in step 3 returns the tool list.

## Rotate the token

`env` may list several variables. A caller is accepted with the value of any of them, and a listed
variable that is unset is skipped, so you can change the token without a moment when clients are
refused:

```yaml
server:
  auth:
    type: bearer
    env: [INSTANT_MCP_SERVER_TOKEN, INSTANT_MCP_SERVER_TOKEN_NEXT]
```

1. Put a new token in `INSTANT_MCP_SERVER_TOKEN_NEXT` and restart the server. Both tokens work.
2. Change the clients to the new token.
3. Unset `INSTANT_MCP_SERVER_TOKEN` (or move the new token into it) and restart. The old token
   stops working.

Rotate whenever someone who knew the token should no longer have access.

## If it does not start

| Message                                                                  | What to do                                                                     |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `the token in environment variable <NAME> is shorter than 32 characters` | Use the output of `instant-mcp token`. The message never prints the value.     |
| `server.auth: environment variable <NAME> is not set`                    | Set the variable in the environment of the server process, not of the client.  |
| `refusing to listen on <host>: without inbound authentication ...`       | The configuration that was loaded has no `server.auth`. Check `--config`.      |

## Related

- [Inbound authentication](../configuration.md#inbound-authentication) in the configuration
  reference
- [Move from a shared token](sign-in-with-oauth.md#move-from-a-shared-token) to sign-in, with both
  accepted meanwhile
- [Add an API key or token](add-credentials.md): the credential Instant MCP sends to your API,
  which is separate and is never the token above
- [Read the logs](read-the-logs.md)
