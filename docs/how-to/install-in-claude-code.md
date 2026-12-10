# Install the Claude Code plugin

**Goal:** add an API to Claude Code with two commands, without writing a configuration file or
an entry in a JSON file.

This repository is a Claude Code plugin marketplace with one plugin, `instant-mcp`. The plugin
registers one MCP server: it starts the published package with `npx` and gives it what you enter
as the plugin's options, so it exposes read operations only (GET, HEAD, OPTIONS). It is
[`serve` configured from the environment](configure-from-environment.md) over stdio.

**Setup:** Claude Code, and Node.js 22.12 or later for `npx`. The example is the public US
National Weather Service API, which needs no key.

> What has been checked by hand, and with which version of Claude Code, is recorded in
> [Clients](../clients.md#the-claude-code-plugin). If a step below does not match what you see,
> please [open an issue](https://github.com/AIProductLabs/instant-mcp/issues).

## Steps

### 1. Add the marketplace

```sh
claude plugin marketplace add AIProductLabs/instant-mcp
```

Claude Code clones this repository and reads `.claude-plugin/marketplace.json` from it.

### 2. Install the plugin

```sh
claude plugin install instant-mcp@instant-mcp \
  --config api_url=https://api.weather.gov \
  --config operations=point,gridpoint_forecast,alerts_active_area
```

The first `instant-mcp` is the plugin and the second is the marketplace. Each `--config` sets one
of the plugin's options:

| Option       | What to enter                                                                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api_url`    | The address of the API, or of its OpenAPI description. Required.                                                                                                        |
| `operations` | The operations to offer as tools: operationIds separated by commas. Leave it out to offer every read operation the API has, up to 20.                                    |
| `api_token`  | The API's key or bearer token, if it needs one. Leave it out for an API that needs none.                                                                               |

Inside a session, the same two steps are `/plugin marketplace add AIProductLabs/instant-mcp` and
`/plugin install instant-mcp@instant-mcp`. Claude Code then asks for the API URL in a dialog, and
`/plugin configure instant-mcp@instant-mcp` shows all three options.

### 3. Start a session

Start a new Claude Code session, or run `/reload-plugins` in the one you have, and ask something
the API can answer, such as "Are there any active weather alerts for Kansas?".

## Check it worked

```sh
claude mcp list
```

```text
plugin:instant-mcp:instant-mcp: npx -y instant-mcp@0.6.0 serve - ✔ Connected
```

In a session, `/mcp` lists the server with its tools, which are named after the API's operations
(`point`, `gridpoint_forecast`, `alerts_active_area`).

## Where the token is kept

`api_token` is declared as a sensitive option. Claude Code does not write a sensitive option to
`settings.json`, where it keeps `api_url` and `operations`; it keeps it in its own credential
store, the one that holds your Claude Code sign-in. On macOS that is the Keychain. On Linux, where
this was checked, it is the file `.credentials.json` in Claude Code's configuration directory,
readable by your user only (mode 600). The token is in no file of this repository or of your
project, and it is given to the server in its environment, never on its command line.

Prefer to type the token in the dialog (`/plugin configure instant-mcp@instant-mcp`) or to pipe
it, so that it is not in your shell history:

```sh
claude plugin configure instant-mcp@instant-mcp --values-stdin < values.json
```

where `values.json` is `{"api_token": "..."}`. To keep the token in the operating system's
keychain on every platform, use a configuration file with
[`credentials.keychain`](keep-a-token-in-the-keychain.md) instead of the plugin.

## Change or remove it

- **Another API or other operations:** `/plugin configure instant-mcp@instant-mcp` in a session,
  or `claude plugin configure` as above, then restart Claude Code.
- **A new version:** the plugin's version is the version of Instant MCP it starts. Run
  `claude plugin marketplace update instant-mcp` and `claude plugin update instant-mcp@instant-mcp`
  after a release.
- **Remove:** `claude plugin uninstall instant-mcp@instant-mcp`, which also deletes the stored
  options and token, and `claude plugin marketplace remove instant-mcp`.

## If it does not connect

The server says why on its error output, in messages that start with `instant-mcp`;
[Fix common errors](fix-common-errors.md#serve-from-the-environment) explains them. Run the
command `claude mcp list` prints, with the variables set, to read them:

```sh
INSTANT_MCP_API=https://api.weather.gov \
INSTANT_MCP_OPERATIONS=point,gridpoint_forecast,alerts_active_area \
npx -y instant-mcp@0.6.0 serve
```

- **`the API has 69 read operations, more than the limit of 20`**: the message lists the
  operations. Set the `operations` option to the ones you want.
- **`INSTANT_MCP_TOKEN is not set`**: the API needs a credential. Set the `api_token` option.
- **The API's description cannot be found**: give the URL of the description itself (often
  `/openapi.json`) as `api_url`.
- **Nothing starts:** `npx` needs Node.js 22.12 or later on your `PATH`.

## When you need more

The plugin is one server for one API, with three options. It sets every other variable `serve`
reads to empty, so nothing in your shell's environment changes what it exposes. For a write
operation, a tag filter, a base URL of your own, an API on your own network, or several APIs at
once, create a configuration file ([Start from an API URL](start-from-an-api-url.md)) and add it
with [`instant-mcp install claude-code`](connect-a-client.md).

## What is checked

A test (`test/claude-code-plugin.test.ts`) checks on every pull request that the marketplace file
and the plugin's manifest parse, that the plugin's version and the package version it starts are
the version in `package.json`, and that the server entry, filled in the way Claude Code fills it
in, starts the server: with the URL alone, with operations and a token, with the token left
empty, and with unrelated variables in the environment. No test drives Claude Code itself.
