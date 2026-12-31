# <picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/AIProductLabs/instant-mcp/main/assets/brand/vector/instant-mcp-wordmark-dark.svg"><img alt="Instant MCP" src="https://raw.githubusercontent.com/AIProductLabs/instant-mcp/main/assets/brand/vector/instant-mcp-wordmark-light.svg" width="340"></picture>

[![npm version](https://img.shields.io/npm/v/instant-mcp)](https://www.npmjs.com/package/instant-mcp)
[![CI](https://github.com/AIProductLabs/instant-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/AIProductLabs/instant-mcp/actions/workflows/ci.yml)

Instant MCP turns an OpenAPI API into an MCP server that gives AI assistants only the operations you
choose. You give it the API's OpenAPI description and a configuration file that lists the operations
the agent may use; it serves those operations as [MCP](https://modelcontextprotocol.io) tools. There
is no server to write.

![A terminal recording, about 40 seconds long: the three-operation configuration for the National Weather Service API, "validate" listing three tools, "install" adding the server to Claude Code, and Claude Code answering a forecast question with those tools.](docs/demo/nws.gif)

<details>
<summary>The recording as text</summary>

```text
$ curl -sO https://api.weather.gov/openapi.json

$ cat instant-mcp.yaml
version: 1

api:
  openapi: ./openapi.json
  baseUrl: https://api.weather.gov

operations:
  point: # GET /points/{latitude},{longitude}
  gridpoint_forecast: # GET /gridpoints/{wfo}/{x},{y}/forecast
  alerts_active_area: # GET /alerts/active/area/{area}

$ npx instant-mcp validate --config instant-mcp.yaml
Configuration: /tmp/instant-mcp-demo/weather/instant-mcp.yaml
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

$ npx instant-mcp install claude-code --config instant-mcp.yaml --name weather
Added "weather" to Claude Code with:

  claude mcp add weather -- npx -y instant-mcp@0.6.0 serve --config /tmp/instant-mcp-demo/weather/instant-mcp.yaml

Start a new Claude Code session to load the server.

$ claude -p "What is the forecast for tonight at 39.7456,-97.0892, and are any weather alerts active in Kansas? Answer in a few lines and say which weather tools you used." --allowedTools mcp__weather
**Tonight near Linn, KS (39.7456, -97.0892):** A 50% chance of light rain before 11pm, then partly cloudy with a low around 33°F. Northwest wind 15 to 20 mph, gusting as high as 30 mph.

**Kansas alerts:** None active — the NWS feed returned no current watches, warnings, or advisories for the state (updated 9:04pm CST).

**Tools used:** `mcp__weather__point` to resolve the coordinates to the NWS Topeka grid (TOP 32,81), `mcp__weather__gridpoint_forecast` for the forecast, and `mcp__weather__alerts_active_area` for the Kansas alerts.
```

</details>

The recording shows the [quick start](#quick-start) below, run with the package from npm against
the live API. It is made by a script: see [`docs/demo/`](docs/demo/README.md).

## Why it's needed

Agents need to call real APIs, and the two common ways to let them both cost something.

| Approach                            | What it looks like                                | Cost                                                                                  |
| ----------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Build an MCP server per API         | A hand-written server for each API                | One codebase per API to build, secure, test and keep in step with the API             |
| Let the agent call the API directly | Give the agent credentials and docs               | No filtering: the agent can call everything the credentials allow                     |
| **Instant MCP**                     | One runtime, an API description and a configuration | One codebase for many APIs; the configuration decides what the agent can see and call |

## Install

**Claude Desktop, without a terminal.** Download
[`instant-mcp.mcpb`](https://github.com/AIProductLabs/instant-mcp/releases/latest/download/instant-mcp.mcpb)
from the latest release and open it with Claude Desktop. Claude Desktop asks for the API's URL
and, if the API needs one, its token, then offers the API's read operations as tools. The steps
are in [Install the Claude Desktop extension](docs/how-to/install-in-claude-desktop.md). The file
is attached to each release since 0.5.0.

**Claude Code, as a plugin.** Two commands add this repository as a plugin marketplace and
install the plugin, which registers the server for the API you name:

```sh
claude plugin marketplace add AIProductLabs/instant-mcp
claude plugin install instant-mcp@instant-mcp \
  --config api_url=https://api.weather.gov \
  --config operations=point,gridpoint_forecast,alerts_active_area
```

Inside a session the same two are `/plugin marketplace add AIProductLabs/instant-mcp` and
`/plugin install instant-mcp@instant-mcp`, which asks for the API's URL. The weather API has more
read operations than the 20 that are offered without a choice, so the example names three. The
options, and how to give a token, are in
[Install the Claude Code plugin](docs/how-to/install-in-claude-code.md).

**From an MCP directory.** Instant MCP is listed in the official
[MCP Registry](https://registry.modelcontextprotocol.io) as `io.github.AIProductLabs/instant-mcp`
([current listing](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.AIProductLabs%2Finstant-mcp/versions/latest)).
Clients and directories that read the registry offer it from there, and each release updates the
listing.

**Everything else.** Instant MCP runs with `npx`, as the quick start below shows, or from the
[container image](docs/how-to/run-with-docker.md). `instant-mcp install` adds it to
[Claude Desktop, Claude Code, Cursor, or VS Code](docs/how-to/connect-a-client.md).

## Quick start

Instant MCP is on npm as [`instant-mcp`](https://www.npmjs.com/package/instant-mcp). With Node.js
22.12 or later there is nothing to build:

```sh
npx instant-mcp --help
```

### Which version this page describes

This page and the guides it links to follow the `main` branch, so they can describe a command that
is not in the version on npm yet. `npx instant-mcp --version` prints the version you have, and the
[changelog](CHANGELOG.md) says which version added each command.

<!-- x-release-please-start-version -->

The documentation as it was for version 0.24.0 is in
[`docs/` at that version's tag][released-docs].

[released-docs]: https://github.com/AIProductLabs/instant-mcp/tree/v0.24.0/docs

<!-- x-release-please-end -->

This example exposes three operations of the public US National Weather Service API, which needs no
account or key. In an empty directory, download the API's description:

```sh
curl -o openapi.json https://api.weather.gov/openapi.json
```

Save this next to it as `instant-mcp.yaml`:

```yaml
version: 1

api:
  openapi: ./openapi.json
  baseUrl: https://api.weather.gov

operations:
  point: # GET /points/{latitude},{longitude}
  gridpoint_forecast: # GET /gridpoints/{wfo}/{x},{y}/forecast
  alerts_active_area: # GET /alerts/active/area/{area}
```

Check it. `validate` prints the tools an agent will see: these three, out of the 71 operations in
the description.

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

Then add the server to your MCP client, with the absolute path to the file:

```json
{
  "mcpServers": {
    "weather": {
      "command": "npx",
      "args": ["-y", "instant-mcp", "serve", "--config", "/path/to/instant-mcp.yaml"]
    }
  }
}
```

Ask the agent for the forecast at 39.7456, -97.0892. [Getting started](docs/getting-started.md)
walks through the same example in detail, covers APIs that need a key, and has an offline example
that runs entirely on your machine. Once it runs, the [how-to guides](docs/how-to/README.md) cover
single tasks: choosing operations, adding a key, allowing a write, fixing errors, and reading the
logs.

For a common API, `npx instant-mcp init <name>` writes a ready-made configuration with operations a
person already chose (`npx instant-mcp presets` lists them: `github` and `nws` so far): see
[Start from a preset](docs/how-to/start-from-a-preset.md). For your own API,
`npx instant-mcp init <api-url>` writes the configuration for you: see
[Start from an API URL](docs/how-to/start-from-an-api-url.md). To skip the file, a client entry can
be `serve --api <api-url>` alone, which exposes read operations only: see
[Run from an API URL](docs/how-to/run-from-an-api-url.md). To have the agent set up an API from
inside the chat, with nothing applied until you approve it, start the server with `serve --manage`:
see [Add an API from inside the chat](docs/how-to/add-an-api-from-chat.md). To serve a client that connects by
URL instead of starting the server itself, run `serve --transport http`: see
[Serving over HTTP](docs/configuration.md#serving-over-http). On a host that configures a service
with environment variables and mounts no file, set `INSTANT_MCP_API` and run `serve` alone: see
[Configure a hosted server from environment variables](docs/how-to/configure-from-environment.md).

## Large APIs and large results

Two settings, both in releases since 0.5.0, keep a large API from filling an agent's context.

**Search mode.** By default every allowlisted operation is a tool, and a client sends every tool's
definition to the model before the agent does anything. When the allowlist is too large for one
tool per operation, a few hundred operations or more tools than your client accepts,
`tools.mode: search` serves the same allowlist through three tools: one searches the operations,
one describes an operation, and one calls it. The allowlist is still the boundary. The client then
approves one `call_operation` tool instead of each read operation, and for a handful of operations
the default is smaller and one step shorter. `validate` prints the size of the tool list in each
mode. See [Serve a large API through three tools](docs/how-to/serve-a-large-api.md) and
[Search mode](docs/configuration.md#search-mode) in the configuration reference.

**Response shaping.** A result can cost more context than the whole tool list. A `response` section
on an operation lists the fields of its JSON results to keep (`select`) or to leave out (`omit`),
and can cut the result to a size (`maxBytes`). Errors and responses that are not JSON are returned
as the API sent them. See [Return only the fields an agent needs](docs/how-to/shape-a-response.md)
and [Response shaping](docs/configuration.md#response-shaping) in the configuration reference.

## What keeps it safe

- **Allowlist.** Only the operations listed in the configuration become tools. The rest of the API
  is invisible to the agent, and a call to an unlisted operation is rejected.
- **Writes are off by default.** Anything other than GET, HEAD, OPTIONS or QUERY is left out unless its
  entry sets `allowWrite: true`.
- **Requests are pinned to one origin.** Every request goes to the configured `baseUrl`. Tool
  arguments cannot change the host, port or base path.
- **Private networks are refused.** Private, loopback, link-local and cloud-metadata addresses are
  blocked unless the configuration allows them.
- **Secrets are never in the configuration.** It names an environment variable, or an entry in
  your operating system's keychain. A secret written in the file is an error, and the value is
  never logged.

The details are in the [safety notes](docs/getting-started.md#safety-notes).

## What works today and what is planned

Until 1.0 the configuration schema may still change, in a minor version and with notice: see
[what may change between versions](docs/compatibility.md).

| Feature                                                                  | Status                                                                  |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `validate`: check a configuration and list the tools it exposes          | Available                                                               |
| `serve`: MCP server over stdio                                           | Available                                                               |
| OpenAPI 3.0, 3.1 and 3.2 descriptions, from a local JSON or YAML file    | Available                                                               |
| Swagger 2.0 (OpenAPI 2.0) descriptions                                   | Available since 0.4.0; see [Swagger 2.0 descriptions](docs/configuration.md#swagger-20-descriptions) |
| Form bodies (`application/x-www-form-urlencoded`) and `+json` bodies      | Available after 0.14.1; see [Request bodies](docs/configuration.md#request-bodies) |
| HTTP calls described by hand in the configuration, for an API that publishes no description | Available after 0.14.1; see [Describe an API that has no description](docs/how-to/describe-an-api-by-hand.md). XML bodies: after 0.15.0. One text or binary body: after 0.17.0 |
| File uploads (`multipart/form-data`)                                     | Available after 0.14.1; see [Upload a file](docs/how-to/upload-a-file.md) |
| A body that is one text or one file (`text/csv`, `application/octet-stream`, `image/*`) | Available after 0.17.0; see [One text or binary body](docs/configuration.md#one-text-or-binary-body) |
| Images, PDFs and other files in an answer, for the operations you choose | Available after 0.17.0; see [Return an image or a file](docs/how-to/return-a-file.md) |
| Response headers you choose, such as `Link`, so an agent can read the next page | Available after 0.17.0; see [Let the agent read the next page](docs/how-to/follow-pages.md) |
| An answer that arrives as a stream (server-sent events, lines of JSON), read up to a limit | Available after 0.18.0; see [Read an answer that arrives as a stream](docs/how-to/read-a-stream.md) |
| One call that waits until an export, a report or another job is done | Available after 0.22.0; see [Wait for work that finishes later](docs/how-to/wait-for-work.md) |
| The answer of a call that starts such work names the next call, with its arguments | Available after 0.23.0; see [Name the next call](docs/how-to/wait-for-work.md#4-name-the-next-call) |
| Google Discovery documents, for Google APIs that publish no OpenAPI description | Available after 0.10.0; see [Google Discovery documents](docs/configuration.md#google-discovery-documents) |
| `import postman`: write an OpenAPI file from a Postman collection, to review | Available after 0.14.1; see [Import a Postman collection](docs/how-to/import-a-postman-collection.md). `--json` on it: available after 0.19.0 |
| `import curl`: write an OpenAPI file from one curl command, to review    | Available after 0.19.0; see [Import a curl command](docs/how-to/import-a-curl-command.md) |
| `import insomnia`: write an OpenAPI file from an Insomnia export, to review | Available after 0.19.0; see [Import an Insomnia export](docs/how-to/import-an-insomnia-export.md) |
| `import bruno`: write an OpenAPI file from a Bruno collection, to review | Available after 0.19.0; see [Import a Bruno collection](docs/how-to/import-a-bruno-collection.md) |
| `import har`: write an OpenAPI file from the calls to one API in a recorded browser session, to review | Available after 0.19.0; see [Import a HAR file](docs/how-to/import-a-har-file.md) |
| Bearer, header and username-and-password (HTTP Basic) credentials        | Available                                                               |
| HTTP Digest credentials, for devices and older services                  | Available after 0.21.0; see [HTTP Digest](docs/configuration.md#http-digest) |
| Signed requests for AWS (Signature Version 4): SQS, S3, IoT Core, private APIs behind API Gateway | Available after 0.24.0, and not yet run against AWS with a real key; see [Call an AWS service](docs/how-to/call-an-aws-service.md) |
| Sign-in through an API's own login call, for a token or a session cookie | Available after 0.21.0; see [Call an API that you sign in to with a password](docs/how-to/sign-in-with-a-login-call.md) |
| A WS-Security username token, for a SOAP service that takes the password inside the envelope | Available after 0.21.0; see [A WS-Security username token](docs/configuration.md#a-ws-security-username-token) |
| The SOAP headers a service defines itself, with fixed values and with secrets | Available after 0.21.0; see [SOAP headers of a service's own](docs/configuration.md#soap-headers-of-a-services-own) |
| An API key in the query, for APIs that accept it nowhere else            | Available after 0.14.1; see [A key in the query](docs/configuration.md#a-key-in-the-query) |
| Cookie parameters, every OpenAPI parameter style, and an API key in a cookie | Available after 0.17.0; see [Parameters](docs/configuration.md#parameters) |
| `fetch` and `refresh`: download a description and pin it by hash         | Available                                                               |
| `init`: create a configuration from an API URL                           | Available                                                               |
| Presets: `init github`, `init nws` and `presets`, ready-made configurations for common APIs | Available after 0.6.0; see [Start from a preset](docs/how-to/start-from-a-preset.md) |
| `operations`, `init --dry-run`, and `--json` on `init`, `validate`, `fetch` and `refresh`: list an API's operations and drive Instant MCP from a script | Available after 0.5.0; see [JSON output for scripts and tools](docs/json-output.md) |
| Library entry: `import { loadApiDescription, buildCatalog, createHttpHandler } from "instant-mcp"` to check a configuration, list tools, or run the server inside another Node.js program | Available after 0.5.0; see [Use Instant MCP from another program](docs/library.md) |
| `install` and `uninstall`: add the server to Claude Desktop, Claude Code, Cursor, or VS Code | Available since 0.4.0 |
| Claude Code plugin: add this repository as a plugin marketplace and install `instant-mcp`, which asks for the API URL | Available; the plugin starts the version on npm. See [Install the Claude Code plugin](docs/how-to/install-in-claude-code.md) |
| `connect`: print the steps to add a server to each client; [client compatibility table](docs/clients.md) | Available since 0.5.0 |
| `api.mcp`, `init --mcp`, `operations --mcp`: an MCP server that already exists as the upstream, in place of an API, with its tool definitions pinned | Available since 0.8.0. Run by hand against five public MCP servers on 2026-12-11, none with a credential or a write; see [Use an MCP server as the upstream](docs/how-to/use-an-mcp-server.md) |
| `serve --api`: run from an API URL with no configuration file            | Available                                                               |
| `serve` from environment variables alone, and `env` to print them for a configuration | Available since 0.5.0; see [Configure a hosted server from environment variables](docs/how-to/configure-from-environment.md) |
| `serve --log-file` and `stats`: a report of which exposed tools an agent uses, from the server's own log | Available after 0.5.0; see [See which tools are used](docs/how-to/see-which-tools-are-used.md) |
| `credentials.keychain` and `secret`: read the API token from the macOS Keychain, Windows Credential Manager or the Secret Service, so that it is in no file | Available after 0.5.0; see [Keep an API token in the keychain](docs/how-to/keep-a-token-in-the-keychain.md) |
| `store`: an encrypted local file for secrets obtained while the server runs, and the `store` command | Available after 0.5.0; used by per-person sign-in and by one account's sign-in. See [Keep secrets between restarts](docs/how-to/keep-secrets-between-restarts.md) |
| `serve --transport http`: Streamable HTTP on loopback, `/healthz`        | Available                                                               |
| `server.auth`: bearer token for the HTTP transport, `token` command      | Available                                                               |
| `tools.mode: search`: serve a large allowlist through three tools | Available since 0.5.0; see [Serve a large API through three tools](docs/how-to/serve-a-large-api.md) |
| `response`: return only the fields of a result that an agent needs | Available since 0.5.0; see [Return only the fields an agent needs](docs/how-to/shape-a-response.md) |
| `server.auth.type: oauth`: people sign in through your identity provider | Preview: verified with Claude Desktop and Auth0 only ([#88](https://github.com/AIProductLabs/instant-mcp/issues/88)) |
| `credentials.type: oauth2-client-credentials`: get and renew a short-lived token for the upstream API | Available after 0.5.0; see [Call an API that issues short-lived tokens](docs/how-to/use-oauth-client-credentials.md) |
| A private key in place of a secret: a signed token (JWT) sent directly (`signed-jwt`), the OAuth JWT bearer grant (`oauth2-jwt-bearer`), and `private_key_jwt` for client credentials | Available after 0.21.0, not yet run with a real account; see [Call an API that wants a token signed with a private key](docs/how-to/sign-in-with-a-private-key.md) |
| `credentials.type: oauth2-refresh-token`: one account's sign-in for the upstream API, from a refresh token you give, or made with `instant-mcp auth login` (after 0.21.0), and renewed | Available since 0.21.0, not yet run against a real provider; see [Call the API as one account that signs in](docs/how-to/sign-in-as-one-account.md) |
| [Claude Desktop extension](docs/how-to/install-in-claude-desktop.md) (`instant-mcp.mcpb`): install from a file, with a form | Attached to each release since 0.5.0; installed by hand in Claude Desktop and a tool called, with 0.7.0 |
| Container image `ghcr.io/aiproductlabs/instant-mcp` (amd64 and arm64)    | Published with each release since 0.4.0; see [Run with Docker](docs/how-to/run-with-docker.md) |
| Deploy recipe for Fly.io: a `fly.toml` for the published image, and what every deployment needs | In the repository, in [`deploy/fly/`](deploy/fly/README.md) and [Deploy to a host](docs/deploy.md); not yet run against a Fly.io account |
| AWS Lambda function behind a function URL or an API Gateway HTTP API: the `instant-mcp/lambda` entry and an AWS SAM template | Entry available since 0.7.0; the template is in the repository, in [`deploy/lambda/`](deploy/lambda/README.md). Run in Lambda's runtime image, not yet deployed to an AWS account |

## Links

- Documentation: [getting started](docs/getting-started.md),
  [how-to guides](docs/how-to/README.md), [configuration reference](docs/configuration.md),
  [library](docs/library.md), [architecture](docs/architecture.md),
  [roadmap](docs/roadmap.md)
- [Changelog](CHANGELOG.md), and [what may change between versions](docs/compatibility.md)
- [Support](SUPPORT.md): where to ask a question or report a bug
- [Contributing](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md)
- [Security policy](SECURITY.md)
- License: [Apache License 2.0](LICENSE)

## MCP registries and directories

- [Official MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.AIProductLabs%2Finstant-mcp/versions/latest)
- [Glama](https://glama.ai/mcp/servers/AIProductLabs/instant-mcp)
- [MCPServers.org](https://mcpservers.org/servers/aiproductlabs/instant-mcp)
