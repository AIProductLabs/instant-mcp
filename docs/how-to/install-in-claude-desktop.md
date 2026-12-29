# Install the Claude Desktop extension

**Goal:** add an API to Claude Desktop by opening one file and filling in a form. No terminal, no
JSON file, and no Node.js to install.

The extension is a file named `instant-mcp.mcpb`. It contains Instant MCP and runs
[`serve --api`](run-from-an-api-url.md) with what you enter in the form, so it exposes read
operations only (GET, HEAD, OPTIONS, QUERY). It is attached to each release after 0.4.0.

> Installing this extension by hand and calling a tool was checked with 0.7.0: see
> [Clients](../clients.md#the-claude-desktop-extension), which records what was checked. What is
> tested automatically is listed under [What is checked](#what-is-checked). If a step below does not match what you see, please
> [open an issue](https://github.com/AIProductLabs/instant-mcp/issues).

## Steps

### 1. Download the file

Download
[`instant-mcp.mcpb`](https://github.com/AIProductLabs/instant-mcp/releases/latest/download/instant-mcp.mcpb)
from the latest release. An earlier version is on that version's page under
[Releases](https://github.com/AIProductLabs/instant-mcp/releases).

### 2. Open it with Claude Desktop

Open the file with Claude Desktop for macOS or Windows. Claude Desktop shows an installation
dialog with the extension's name and the settings below.

### 3. Fill in the form

| Setting               | What to enter                                                                                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API URL               | The address of the API, or of its OpenAPI description. For example `https://api.weather.gov`. Required.                                                                               |
| Operations (optional) | The operations to offer as tools: operationIds separated by commas, for example `point,gridpoint_forecast`. Leave it empty to offer every read operation the API has, up to 20.      |
| API token (optional)  | The API's key or bearer token, if it needs one. Claude Desktop keeps it in your operating system's secure storage. Leave it empty for an API that needs none.                        |
| Server name (optional) | The name the server gives itself to Claude Desktop, for example `weather`: letters, digits, `-` and `_`. Leave it empty for `instant-mcp`. In releases after 0.6.0. Claude Desktop still lists the extension as Instant MCP: see [The server's name](../configuration.md#the-servers-name). |

To try it without an account, enter `https://api.weather.gov` as the API URL and
`point,gridpoint_forecast,alerts_active_area` as the operations.

### 4. Ask Claude to use it

Start a new conversation and ask something the API can answer, such as "Are there any active
weather alerts for Kansas?".

## Check it worked

Claude Desktop lists the extension with its tools, which are named after the API's operations
(`point`, `gridpoint_forecast`, ...), and Claude's answer uses one of them.

## If it does not start

The server says why on its error output, which Claude Desktop records in the extension's log. Its
messages start with `instant-mcp` and say what to change;
[Fix common errors](fix-common-errors.md) explains them.

- **`the API URL setting is empty`**: enter the API URL in the extension's settings.
- **`the API has 71 read operations, more than the limit of 20`**: the message lists the
  operations. Enter the ones you want in the Operations setting.
- **A message that names `INSTANT_MCP_TOKEN`**: the API needs a credential. Enter it in the API
  token setting.
- **`the Server name setting can have letters, digits, - and _ only`**: change the name, or leave
  the setting empty.
- **The API's description cannot be found**: enter the URL of the description itself (often
  `/openapi.json`) as the API URL.
- **The server does not start at all**: Instant MCP needs Node.js 22.12 or later. Claude Desktop
  runs the extension with the Node.js it ships; update Claude Desktop.

The first start downloads the API's description and keeps it: see
[Know what the first start does](run-from-an-api-url.md#2-know-what-the-first-start-does). The
token is passed to the server in its environment and is never written to that cache or to the log.

## When you need more

The form covers what `serve --api` needs most often. For a write operation, a tag filter, a base
URL of your own, a name of its own in Claude Desktop's list of servers, or several APIs with different settings,
create a configuration file
([Start from an API URL](start-from-an-api-url.md)) and add it with
[`instant-mcp install claude-desktop`](connect-a-client.md).

## What is checked

On every pull request and at every release, `scripts/build-extension.mjs`:

1. builds the file and validates its manifest with Anthropic's packaging tool
   ([`mcpb`](https://github.com/modelcontextprotocol/mcpb));
2. unpacks the packed file and starts its server the way the manifest says, with the form values
   in the environment;
3. checks that it lists exactly the operations from the form as tools, with the token left empty,
   and that it stops with a message when the API URL is empty.

A test (`test/extension.test.ts`) covers how each setting becomes an argument, including that an
empty token is left out. No test drives Claude Desktop itself.
