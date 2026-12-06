# Getting started

This guide takes you from a clean checkout to an agent calling a real API through Instant MCP.
The worked example uses the public US National Weather Service (NWS) API, which needs no account
or key. An [offline example](#offline-example-pet-store) that runs entirely on your machine follows
it.

Instant MCP reads a configuration file and an OpenAPI document, then serves the operations you
allowlist as MCP tools over stdio. The full configuration reference is in
[configuration.md](configuration.md).

## 1. Install and build

You need Node.js 22.12 or later and git. The commands are the same on macOS, Linux, and Windows.

```sh
git clone https://github.com/AIProductLabs/instant-mcp.git
cd instant-mcp
npm ci
npm run build
node dist/cli/main.js --help
```

The CLI is `dist/cli/main.js`. Instant MCP is not published to npm yet, so the examples below run
it with `node`. If you want an `instant-mcp` command on your `PATH`, run `npm link` in the checkout.

## 2. The minimum configuration

A configuration needs four things: the version, a local OpenAPI document, the base URL that every
request goes to, and an allowlist of operationIds. This is
[`examples/nws/instant-mcp.yaml`](../examples/nws/instant-mcp.yaml):

```yaml
version: 1

api:
  openapi: ./openapi.json # relative to this file
  baseUrl: https://api.weather.gov

operations:
  point: # GET /points/{latitude},{longitude}
  gridpoint_forecast: # GET /gridpoints/{wfo}/{x},{y}/forecast
  alerts_active_area: # GET /alerts/active/area/{area}
```

- `api.openapi` must be a local file. Instant MCP does not download descriptions. The NWS
  description is committed next to the configuration as
  [`examples/nws/openapi.json`](../examples/nws/openapi.json) (see its
  [README](../examples/nws/README.md) for where it came from and how to refresh it).
- The NWS description has 69 operations. Only the three listed under `operations` become tools.
- NWS needs no key, so there is no `credentials` section. NWS asks callers for an identifying
  `User-Agent`; Instant MCP sends `instant-mcp/<version>` on every request.

An API that needs a key adds a `credentials` section that names an **environment variable**. The
key itself never goes in the file:

```yaml
credentials:
  type: bearer # sends "Authorization: Bearer <value>"
  env: MY_API_TOKEN
```

For an API key in a custom header, use `type: header` and `header: X-API-Key`.

## 3. Check the configuration

```sh
node dist/cli/main.js validate --config examples/nws/instant-mcp.yaml
```

```text
Configuration: /path/to/instant-mcp/examples/nws/instant-mcp.yaml
API: weather.gov API 3.12.2
Upstream: https://api.weather.gov

Tools (3):
  alerts_active_area  read   GET /alerts/active/area/{area}
  gridpoint_forecast  read   GET /gridpoints/{wfo}/{x},{y}/forecast
  point               read   GET /points/{latitude},{longitude}
```

`validate` loads everything `serve` would load and prints the tools an agent will see. If an
allowlisted operation is a write without `allowWrite: true`, it is listed under "Not exposed".
Any error (an unknown field, a missing file, an operationId that is not in the description, a
credential variable that is not set) is printed to stderr and the exit code is 1.

## 4. Run the server

```sh
node dist/cli/main.js serve --config examples/nws/instant-mcp.yaml
```

`serve` speaks MCP on stdin and stdout, so you normally do not run it yourself: your MCP client
starts it. stdout carries only protocol messages. Logs go to stderr: a start line, then one JSON
line per tool call (operation, method, path, status, duration). Logs never contain credentials,
request headers, or bodies. The server exits when the client closes the connection.

## 5. Connect an MCP client

Any MCP client that can start a local stdio server works. The client needs a command, its
arguments, and any environment variables. Use **absolute paths**: clients start the server from a
working directory you do not control. (Paths inside the configuration file are resolved from the
file's own directory, so they can stay relative.)

Most clients, including Claude Desktop and Cursor, use this JSON shape (Claude Desktop reads it from
`claude_desktop_config.json`; check your client's documentation for the file location):

```json
{
  "mcpServers": {
    "weather": {
      "command": "node",
      "args": [
        "/path/to/instant-mcp/dist/cli/main.js",
        "serve",
        "--config",
        "/path/to/instant-mcp/examples/nws/instant-mcp.yaml"
      ]
    }
  }
}
```

On Windows, write paths with forward slashes (`C:/Users/you/instant-mcp/dist/cli/main.js`) or
escape the backslashes (`C:\\Users\\you\\...`). If the client cannot find `node`, put the full path
to the Node.js executable in `command`.

For an API with credentials, pass the variable the configuration names through `env`. Most clients
do not forward your whole shell environment to the servers they start:

```json
"env": { "MY_API_TOKEN": "..." }
```

With Claude Code, the same server is one command:

```sh
claude mcp add weather -- node /path/to/instant-mcp/dist/cli/main.js serve --config /path/to/instant-mcp/examples/nws/instant-mcp.yaml
```

(Add `-e MY_API_TOKEN=...` before `--` for an API with credentials.)

## 6. Ask the agent

Restart or reload the client so it starts the server, then ask:

> What's the forecast for 39.7456, -97.0892, and are there any active weather alerts in that state?

The agent can only see three tools: `point`, `gridpoint_forecast`, and `alerts_active_area`. The
other 66 NWS operations are not listed, and a call to any of them by name is rejected before a
request is made. A typical run:

1. `point` with `{ "latitude": 39.7456, "longitude": -97.0892 }`. The result is the NWS GeoJSON
   for that location, including `gridId` (`TOP`), `gridX` (`32`), `gridY` (`81`), and the state
   (`KS`) under `relativeLocation`.
2. `gridpoint_forecast` with `{ "wfo": "TOP", "x": 32, "y": 81 }`. The result is the forecast
   periods for that grid square.
3. `alerts_active_area` with `{ "area": "KS" }`. The result is a GeoJSON `FeatureCollection`; an
   empty `features` list means there are no active alerts.

Each tool result is text: the HTTP status line, the `Content-Type` (NWS answers with
`application/geo+json`), and the response body. A non-2xx response is returned as a tool error, so
the agent can see what went wrong. Your client's server log shows the one-line JSON record for each
call.

## Offline example: pet store

[`examples/petstore/`](../examples/petstore/) runs without network access. A small mock API on your
machine serves a pet store, and the configuration exposes two read operations with a bearer token
taken from the environment. The automated test `test/examples.test.ts` runs this same setup.

In one terminal, start the mock API (it listens on `127.0.0.1:4010`):

```sh
PETSTORE_TOKEN=example-token node examples/petstore/mock-api.mjs
```

On Windows PowerShell, set the variable first: `$env:PETSTORE_TOKEN = "example-token"`.

Check the configuration, with the same variable set:

```sh
PETSTORE_TOKEN=example-token node dist/cli/main.js validate --config examples/petstore/instant-mcp.yaml
```

It lists `listPets` and `showPetById`. (It also warns that `GET /health` is skipped because it
has no operationId; operations without one cannot be allowlisted.) `deletePet` is allowlisted but is a write without
`allowWrite: true`, so it is shown under "Not exposed" and the agent never sees it. Then add the
server to your client as in step 5, passing the token through `env`:

```json
{
  "mcpServers": {
    "petstore": {
      "command": "node",
      "args": [
        "/path/to/instant-mcp/dist/cli/main.js",
        "serve",
        "--config",
        "/path/to/instant-mcp/examples/petstore/instant-mcp.yaml"
      ],
      "env": { "PETSTORE_TOKEN": "example-token" }
    }
  }
}
```

Ask the agent "Which pets are in the store, and what is pet 2's tag?".

The mock API listens on loopback, which Instant MCP refuses by default. The example sets
`http.allowPrivateNetwork: true` for that reason only; see the safety notes below.

## Safety notes

- **Allowlist.** An operation becomes a tool only if its operationId is listed under
  `operations`. Everything else in the OpenAPI document stays invisible, and calling an unlisted
  name is rejected without an upstream request. An allowlisted operationId that is not in the
  description stops startup.
- **Writes are off unless `allowWrite: true`.** Any method other than GET, HEAD, or OPTIONS is
  left out unless its entry opts in. The check runs again on every call. Tool annotations such as
  `readOnlyHint` are hints for the client, not the enforcement.
- **Origin pinning.** Every request goes to `api.baseUrl` plus the operation's path. Tool arguments
  cannot change the scheme, host, port, or base path; there is no URL argument, and path values
  containing `/`, `\`, or `..` are rejected. Redirects are followed only on the same origin and
  under the base path.
- **`allowPrivateNetwork`.** By default the runtime refuses to connect to private, loopback,
  link-local, and cloud-metadata addresses, checked on every connection. Set
  `http.allowPrivateNetwork: true` only for an API you intend to reach on a private network or on
  your own machine.
- **Secrets through the environment only.** `credentials.env` names a variable; an inline secret
  in the file is an error. The value is read when a request is made, is redacted from tool results
  if the upstream echoes it, and is never logged. The allowlist, `allowWrite`, credentials, and
  `allowPrivateNetwork` cannot be overridden from the environment, so they always come from the
  file you reviewed.

## Next steps

- [configuration.md](configuration.md): every field, environment-variable overrides, and how
  requests are made.
- [architecture.md](architecture.md) and [roadmap.md](roadmap.md): where the project is going.
