# Getting started

This guide takes you from a machine with Node.js to an agent calling a real API through Instant MCP.
The worked example uses the public US National Weather Service (NWS) API, which needs no account
or key. An [offline example](#offline-example-pet-store) that runs entirely on your machine follows
it.

Instant MCP reads a configuration file and an OpenAPI document, then serves the operations you
allowlist as MCP tools, over stdio or over HTTP on your own machine. The full configuration reference is in
[configuration.md](configuration.md).

## 1. Install

You need Node.js 22.12 or later. Instant MCP is published to npm as
[`instant-mcp`](https://www.npmjs.com/package/instant-mcp), so there is nothing to build: `npx`
downloads it on first use. The commands are the same on macOS, Linux, and Windows.

```sh
npx instant-mcp --version
npx instant-mcp --help
```

If `instant-mcp` answers `unknown command` to a command from this guide, the guide is ahead of the
version you have: it follows the `main` branch, and a new command reaches npm at the next release.
The README links to
[the documentation of the released version](../README.md#which-version-this-page-describes).

The examples below use `npx instant-mcp`. To put an `instant-mcp` command on your `PATH` instead,
run `npm install -g instant-mcp` and leave out `npx`.

The example configurations used in this guide are in the repository, not in the npm package. Fetch
them with git (or download the repository as a ZIP from GitHub):

```sh
git clone --depth 1 https://github.com/AIProductLabs/instant-mcp.git
```

Run the commands in this guide from the directory that contains the `instant-mcp` clone, not from
inside it. Inside the checkout, `npx instant-mcp` resolves to the unbuilt local project instead of
the published package. (To run from source, see [Build from source](#build-from-source).)

## 2. The minimum configuration

For your own API you do not have to write this file by hand: `npx instant-mcp init <url>` finds the
OpenAPI document, saves it, and writes a configuration with read operations only. See
[Start from an API URL](how-to/start-from-an-api-url.md). This guide walks through a finished file
so you know what each part does.

A configuration needs four things: the version, a local OpenAPI document, the base URL that every
request goes to, and an allowlist of operationIds. This is
[`examples/nws/instant-mcp.yaml`](../examples/nws/instant-mcp.yaml):

```yaml
version: 1

api:
  openapi: ./openapi.json # relative to this file
  source: # where the file came from, and the hash it must have
    url: https://api.weather.gov/openapi.json
    sha256: ae478b69cdac6449e3b834dca636300f830dde552ac6abc180b1d5e82e2f1d35
  baseUrl: https://api.weather.gov

operations:
  point: # GET /points/{latitude},{longitude}
  gridpoint_forecast: # GET /gridpoints/{wfo}/{x},{y}/forecast
  alerts_active_area: # GET /alerts/active/area/{area}
```

- `api.openapi` must be a local file. `serve` and `validate` never download a description. The
  NWS description is committed next to the configuration as
  [`examples/nws/openapi.json`](../examples/nws/openapi.json).
- `api.source` is optional. It records the URL the file was downloaded from and its SHA-256. With
  the hash set, `validate` and `serve` stop if the local file no longer matches it. To get a
  description for your own API, run `npx instant-mcp fetch <url>`, which saves the file and prints
  the hash; `npx instant-mcp refresh --config <file>` downloads it again later and shows what
  changed. See
  [Downloading and pinning a description](configuration.md#downloading-and-pinning-a-description).
- The NWS description has 69 operations. Only the three listed under `operations` become tools.
- NWS needs no key, so there is no `credentials` section. NWS asks callers for an identifying
  `User-Agent`; Instant MCP sends `instant-mcp/<version>` on every request.

An API that needs a key adds a `credentials` section that names an **environment variable** (or,
on your own machine, [an entry in the keychain](how-to/keep-a-token-in-the-keychain.md)). The
key itself never goes in the file:

```yaml
credentials:
  type: bearer # sends "Authorization: Bearer <value>"
  env: MY_API_TOKEN
```

For an API key in a custom header, use `type: header` and `header: X-API-Key`.

For a complete example of an API that needs a key, see
[`examples/github/`](../examples/github/README.md): GitHub's REST API with a read-only token,
exposing four of its 1,288 operations.

## 3. Check the configuration

```sh
npx instant-mcp validate --config instant-mcp/examples/nws/instant-mcp.yaml
```

```text
Configuration: /path/to/instant-mcp/examples/nws/instant-mcp.yaml
API: weather.gov API 3.12.2
Description format: OpenAPI 3.1
Upstream: https://api.weather.gov

Tools (3):                                                           bytes  approx. tokens
  alerts_active_area  read   GET /alerts/active/area/{area}           1829             458
  gridpoint_forecast  read   GET /gridpoints/{wfo}/{x},{y}/forecast   1835             459
  point               read   GET /points/{latitude},{longitude}        509             128
                                                              total   4173            1045

Tool list by mode (tools.mode):
  direct  3 tool(s)  4173 bytes  approx. 1045 tokens  (in use)
  search  3 tool(s)  1992 bytes  approx.  499 tokens
```

`validate` loads everything `serve` would load and prints the tools an agent will see, with the
room each one takes in the agent's context
([how it is measured](how-to/check-a-configuration.md#what-the-tool-list-costs-the-agent)). If an
allowlisted operation is a write without `allowWrite: true`, it is listed under "Not exposed".
Any error (an unknown field, a missing file, an operationId that is not in the description, a
credential variable that is not set) is printed to stderr and the exit code is 1.

## 4. Run the server

```sh
npx instant-mcp serve --config instant-mcp/examples/nws/instant-mcp.yaml
```

`serve` speaks MCP on stdin and stdout, so you normally do not run it yourself: your MCP client
starts it. stdout carries only protocol messages. Logs go to stderr: any warnings from
loading the configuration (the pet store example prints `warning: GET /health skipped: no
operationId`), then a start line, then one JSON line per tool call (operation, method, path, status,
duration). Logs never contain credentials, request headers, or bodies. The server exits when the client closes the connection.

For a client that connects by URL instead, see [Connect over HTTP](#connect-over-http).

## 5. Connect an MCP client

Any MCP client that can start a local stdio server works. The client needs a command, its
arguments, and any environment variables. Use an **absolute path** for the configuration: clients
start the server from a working directory you do not control. (Paths inside the configuration file are resolved from the
file's own directory, so they can stay relative.)

In releases after 0.3.0, `instant-mcp install` writes the entry for you, for Claude Desktop, Claude
Code, Cursor, and VS Code: see [Add the server to an MCP client](how-to/connect-a-client.md). The
rest of this step does the same by hand. `instant-mcp connect --config <path>` prints the exact
entry or command for each client; [Clients](clients.md) lists which clients have been checked.

Most clients, including Claude Desktop and Cursor, use this JSON shape (Claude Desktop reads it from
`claude_desktop_config.json`; check your client's documentation for the file location):

```json
{
  "mcpServers": {
    "weather": {
      "command": "npx",
      "args": [
        "-y",
        "instant-mcp",
        "serve",
        "--config",
        "/path/to/instant-mcp/examples/nws/instant-mcp.yaml"
      ]
    }
  }
}
```

`-y` lets `npx` download the package without asking, which a client cannot answer. `npx` runs the
latest release; to stay on a version you have reviewed, write `instant-mcp@0.3.0` in place of
`instant-mcp`.

On Windows, write paths with forward slashes (`C:/Users/you/instant-mcp/examples/nws/instant-mcp.yaml`)
or escape the backslashes (`C:\\Users\\you\\...`). If the client cannot find `npx`, put the full path
to it in `command` (on Windows, `npx.cmd`).

For an API with credentials, pass the variable the configuration names through `env`. Most clients
do not forward your whole shell environment to the servers they start:

```json
"env": { "MY_API_TOKEN": "..." }
```

With Claude Code, the same server is one command:

```sh
claude mcp add weather -- npx -y instant-mcp serve --config /path/to/instant-mcp/examples/nws/instant-mcp.yaml
```

(Add `-e MY_API_TOKEN=...` before `--` for an API with credentials.)

### Connect over HTTP

Some clients add a server by URL instead of starting a process. For those, run the server yourself
with the Streamable HTTP transport:

```sh
npx instant-mcp serve --config instant-mcp/examples/nws/instant-mcp.yaml --transport http
```

```text
instant-mcp serve: serving 3 tool(s) over http at http://127.0.0.1:3000/mcp
instant-mcp serve: for the steps to add it to a client, run: instant-mcp connect --config /path/to/instant-mcp.yaml --url http://127.0.0.1:3000/mcp
```

Then give the client that URL. With Claude Code:

```sh
claude mcp add --transport http weather http://127.0.0.1:3000/mcp
```

`--port` (or the `PORT` environment variable) changes the port. `GET /healthz` answers `200` while
the server is up. Stop the server with Ctrl+C; calls in progress are allowed to finish.

By default the HTTP transport accepts every caller, so it listens on `127.0.0.1` only and refuses
any other address: it is for clients on the same machine. To reach it from another machine, make
callers present a token first: see [Require a token over HTTP](how-to/require-a-token.md). The
tools and the safety rules are the same as over stdio. See
[Serving over HTTP](configuration.md#serving-over-http).

## 6. Ask the agent

Restart or reload the client so it starts the server, then ask:

> What's the forecast for 39.7456, -97.0892, and are there any active weather alerts in that state?

The agent can only see three tools: `point`, `gridpoint_forecast`, and `alerts_active_area`. The
other 66 NWS operations are not listed, and a call to any of them by name is rejected before a
request is made. The client receives an MCP error (`-32602`, `unknown tool "<name>"`), not a tool
result with `isError`. A typical run:

1. `point` with `{ "latitude": 39.7456, "longitude": -97.0892 }`. The result is the NWS GeoJSON
   for that location, including `gridId` (`TOP`), `gridX` (`32`), `gridY` (`81`), and the state
   (`KS`) under `relativeLocation`.
2. `gridpoint_forecast` with `{ "wfo": "TOP", "x": 32, "y": 81 }`. The result is the forecast
   periods for that grid square.
3. `alerts_active_area` with `{ "area": "KS" }`. The result is a GeoJSON `FeatureCollection`; an
   empty `features` list means there are no active alerts.

Each tool result is text: the HTTP status line, the `Content-Type` (NWS answers with
`application/geo+json`), and the response body. A non-2xx response is returned as a tool error, so
the agent can see what went wrong. Arguments that do not match the operation's schema are also
rejected as a tool error, one that starts `Error (invalid-arguments)`: it is produced locally, and
the upstream API was not called. Your client's server log shows the one-line JSON record for each
call.

## Offline example: pet store

[`examples/petstore/`](../examples/petstore/) runs without network access. A small mock API on your
machine serves a pet store, and the configuration exposes two read operations with a bearer token
taken from the environment. The automated test `test/examples.test.ts` runs this same setup.

In one terminal, start the mock API (it listens on `127.0.0.1:4010`):

```sh
PETSTORE_TOKEN=example-token node instant-mcp/examples/petstore/mock-api.mjs
```

On Windows PowerShell, set the variable first: `$env:PETSTORE_TOKEN = "example-token"`.

Check the configuration, with the same variable set:

```sh
PETSTORE_TOKEN=example-token npx instant-mcp validate --config instant-mcp/examples/petstore/instant-mcp.yaml
```

It lists `listPets` and `showPetById`. (It also warns that `GET /health` is skipped because it
has no operationId; operations without one cannot be allowlisted.) `deletePet` is allowlisted but is a write without
`allowWrite: true`, so it is shown under "Not exposed" and the agent never sees it. Then add the
server to your client as in step 5, passing the token through `env`:

```json
{
  "mcpServers": {
    "petstore": {
      "command": "npx",
      "args": [
        "-y",
        "instant-mcp",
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
- **The one exception: `serve --api`.** It runs with no configuration file, so what an agent can
  reach comes from the arguments of the client entry, which you wrote: `--operations`, `--tag`,
  `--max-operations`, `--base-url`, `--token-env`, and `--allow-private-network`. It exposes read
  operations only; a write needs a configuration file with `allowWrite: true`. The description is
  downloaded once and pinned by its hash in a per-user cache, and the token is read from
  `INSTANT_MCP_TOKEN` and never written there. Origin pinning, the private-network guard, and
  redaction behave as with a file. These flags are refused together with `--config`. See
  [Run from an API URL](how-to/run-from-an-api-url.md).
- **The same exception on a host: `serve` from the environment.** With neither `--config` nor
  `--api`, `serve` reads `INSTANT_MCP_API`, `INSTANT_MCP_OPERATIONS`, `INSTANT_MCP_TAGS` and the
  transport and inbound-authentication variables. With no file, the environment is the
  configuration: whoever controls the service's environment controls what is exposed. It exposes
  read operations only, and no variable enables a write. The description is downloaded at every
  start; `INSTANT_MCP_API_SHA256` pins it, and a description with another hash stops startup.
  When a configuration file is given these variables are not read, and `INSTANT_MCP_API` together
  with `--config` is an error, so they cannot change a file's allowlist, `allowWrite`,
  credentials, or `allowPrivateNetwork`. See
  [Configure a hosted server from environment variables](how-to/configure-from-environment.md).

- **HTTP is loopback only unless callers present a token.** Without `server.auth`,
  `serve --transport http` refuses to listen on anything but a loopback address, and it rejects
  requests whose `Host` or `Origin` header names another site. With `server.auth`, every request
  to `/mcp` must carry the token in an `Authorization: Bearer` header. The token is shared: it
  identifies the deployment, not a person. With `server.auth.type: oauth`, each person signs in
  through your identity provider instead. Anyone the provider will give a token can then call
  every tool, so restrict who can sign in there; see
  [Let people sign in with OAuth](how-to/sign-in-with-oauth.md).

## Build from source

Contributors, and anyone who wants to run an unreleased commit, can build the CLI from a checkout.
This needs git as well as Node.js 22.12 or later.

```sh
git clone https://github.com/AIProductLabs/instant-mcp.git
cd instant-mcp
npm ci
npm run build
node dist/cli/main.js --help
```

The built CLI is `dist/cli/main.js`. Wherever this guide says `npx instant-mcp`, use
`node /path/to/instant-mcp/dist/cli/main.js`; in a client configuration, set `"command": "node"`
and make that path the first argument. `npm link` in the checkout puts the built `instant-mcp` on
your `PATH`.

## Next steps

- [GitHub REST API example](../examples/github/README.md): a large API that needs a token, with
  four read operations exposed.
- [Run with Docker](how-to/run-with-docker.md): the same server from a container image, over
  HTTP or stdio, with no Node.js on the machine.
- [How-to guides](how-to/README.md): one task each, such as choosing operations, adding an API key,
  allowing a write, checking a configuration, fixing errors, and reading the logs.
- [configuration.md](configuration.md): every field, environment-variable overrides, and how
  requests are made.
- [architecture.md](architecture.md) and [roadmap.md](roadmap.md): where the project is going.
