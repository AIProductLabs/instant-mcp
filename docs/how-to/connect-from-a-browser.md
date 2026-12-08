# Connect a client that runs in a browser

**Goal:** let an MCP client that runs inside a web page, such as the MCP Inspector connecting
directly or a web playground, call `instant-mcp serve --transport http`.

A page on one origin (say `https://inspector.example.com`) that calls a server on another is
subject to the browser's cross-origin rules (CORS). The browser first sends a preflight,
`OPTIONS /mcp`, without the token, and it shows the page a response only if the response names
the page's origin. By default the server answers no preflight and names no origin, so the page
gets a network error. `server.cors.allowedOrigins` lists the pages that may connect.

You do not need this for clients that connect from their own servers (Claude on the web,
ChatGPT), for desktop clients, or for scripts. Only a browser enforces these rules.

**Needs:** a server that already runs over HTTP with a token:
[Require a token over HTTP](require-a-token.md) or
[Let people sign in with OAuth](sign-in-with-oauth.md).

## Steps

### 1. Find the page's origin

The origin is the scheme, the host, and the port of the page that runs the client, as the address
bar shows it, without a path. In the page's developer console, `location.origin` prints it:

```text
https://inspector.example.com
```

A client you run on your own machine has an origin such as `http://localhost:6274`.

### 2. List it in the configuration

```yaml
server:
  transport: http
  auth:
    type: bearer
    env: INSTANT_MCP_SERVER_TOKEN
  cors:
    allowedOrigins:
      - https://inspector.example.com
```

Write each origin exactly as the browser sends it: lower case, the port only when it is not the
default (`https://app.example.com`, not `https://app.example.com:443`), and no trailing slash.
`validate` rejects anything else, because it would never match. There is no wildcard: `*` and
`https://*.example.com` are rejected.

**List only pages you trust with the token.** While it is connected, the page and every script it
loads hold the token and can call every tool the configuration exposes.

### 3. Restart `serve`

```text
instant-mcp serve: serving 3 tool(s) over http at http://127.0.0.1:3000/mcp
instant-mcp serve: for the steps to add it to a client, run: instant-mcp connect --config /path/to/instant-mcp.yaml --url http://127.0.0.1:3000/mcp
instant-mcp serve: callers of /mcp must send a bearer token (1 accepted)
instant-mcp serve: browser pages on https://inspector.example.com may call /mcp
```

Then connect from the page with the server's URL and the token, as its documentation describes.

## Check that it worked

Ask as the browser does. The preflight needs no token:

```sh
curl -i -X OPTIONS https://mcp.example.com/mcp \
  -H "Origin: https://inspector.example.com" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: authorization,content-type"
```

```text
HTTP/1.1 204 No Content
vary: Origin
access-control-allow-origin: https://inspector.example.com
access-control-allow-methods: POST
access-control-allow-headers: authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id
access-control-max-age: 600
```

A request without the token is still refused, and the page can read why:

```sh
curl -i https://mcp.example.com/mcp \
  -H "Origin: https://inspector.example.com" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

```text
HTTP/1.1 401 Unauthorized
vary: Origin
access-control-allow-origin: https://inspector.example.com
access-control-expose-headers: WWW-Authenticate, x-request-id
www-authenticate: Bearer
```

With `-H "Authorization: Bearer $INSTANT_MCP_SERVER_TOKEN"` added, the same request returns the
tool list, with the same two `access-control-` headers.

## If the page still cannot connect

The browser's console names the reason. `curl` shows what the server answered.

| What you see                                                        | What it means                                                                                                                                                                                                                             |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The preflight is answered `401`, with no `access-control-` header   | The `Origin` the browser sent is not in the list. Compare it character by character with `location.origin`: `http` and `https`, a port, and a subdomain each make a different origin.                                                     |
| `403` with `Origin header is not allowed`                           | The same, on a server that listens on a loopback address: there an origin that is neither local nor listed is refused outright.                                                                                                           |
| `403` with `Host header is not allowed`                             | The server listens on a loopback address and was reached by another name. `server.cors` does not change that check. Reach it as `localhost` or `127.0.0.1`, or listen on another address with `server.auth`.                              |
| The console says a request header is not allowed                    | The client sends a header outside the list in `access-control-allow-headers` above. The list is fixed; please [report](https://github.com/AIProductLabs/instant-mcp/issues) the header and the client.                                    |
| The preflight is `204` and the request after it is `401`            | CORS works; the token is missing or wrong. See [Require a token over HTTP](require-a-token.md#check-that-it-worked).                                                                                                                      |
| A change to the list seems to have no effect | A browser keeps the answer to a preflight for up to 10 minutes. After changing the list, restart `serve` and reload the page. |

## On your own machine, without a token

Without `server.auth` the server only listens on a loopback address, and it refuses every request
whose `Origin` is not local, which is what protects it from the web pages you visit. Listing an
origin makes an exception for that page: it can then call every tool with no token. `serve` says
so when it starts:

```text
instant-mcp serve: no server.auth: any script on those pages can call every tool on this machine without a token
```

A client served from `http://localhost:<port>` passes that check without an entry, because its
origin is local. It still needs one: its port differs from the server's, so the browser treats it
as another origin and wants the CORS headers.

## Related

- [Clients in a browser page (CORS)](../configuration.md#clients-in-a-browser-page-cors): every
  header and rule
- [Require a token over HTTP](require-a-token.md)
- [Let people sign in with OAuth](sign-in-with-oauth.md)
