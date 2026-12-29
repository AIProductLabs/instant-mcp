# Clients

Running the server is half of the setup. The other half is adding it to an MCP client, and each
client does that differently: a command, an entry in a JSON file, a settings screen, a link. This
page shows how to get the exact steps for your client, and records which clients have been checked
against which transport and authentication.

`connect` is in releases after 0.4.0.

## Print the steps for a client

```sh
npx instant-mcp connect --config instant-mcp.yaml
```

`connect` reads the configuration and prints, for each client, what to do: the command to run, the
entry and the file it goes in, or the settings screen and the values to enter. For Cursor and VS
Code it also prints an install link. It changes nothing, and it never reads or prints a token.

| You have                                             | Run                                                                    |
| ---------------------------------------------------- | ---------------------------------------------------------------------- |
| A configuration that serves over stdio (the default) | `instant-mcp connect --config instant-mcp.yaml`                        |
| A configuration with `server.transport: http`        | The same. The steps give the client the server's URL                   |
| A server that is already running somewhere           | `instant-mcp connect --url https://mcp.example.com/mcp --auth bearer` |
| One client only                                      | Add `--client claude-code`                                             |

The clients are `claude-code`, `claude-desktop`, `claude-web`, `chatgpt`, `cursor` and `vscode`.

For Claude Code, the output is a command to paste:

```sh
npx instant-mcp connect --config instant-mcp.yaml --client claude-code --name weather
```

```text
"weather" over stdio: the client starts npx -y instant-mcp@0.3.0 serve --config /home/you/weather/instant-mcp.yaml

Claude Code (claude-code)
  Run:

    claude mcp add weather -- npx -y instant-mcp@0.3.0 serve --config /home/you/weather/instant-mcp.yaml

  Start a new Claude Code session to load the server.
```

`--name` is the name the client lists the server under. Without it, the name comes from the API's
title.

### A server on another machine

Over HTTP, a client needs the server's URL as the client reaches it, which is not the address the
server listens on when a proxy or a host is in front of it. `connect` takes it from the first of
these that is set:

1. `--url`
2. the environment variable `INSTANT_MCP_PUBLIC_URL`
3. `server.auth.resource` (or `audience`), when `server.auth.type` is `oauth`
4. the address in the configuration, `http://127.0.0.1:<port>/mcp`. Only this machine reaches it,
   and the output says so.

A URL with no path gets `/mcp`, the path the server answers on.

The steps say which authentication the client will use. With `--config` that comes from
`server.auth`. With `--url` alone, say it with `--auth none`, `--auth bearer` or `--auth oauth`
(default `none`); `connect` does not contact the server to find out.

```sh
npx instant-mcp connect --config instant-mcp.yaml --url https://mcp.example.com/mcp --client claude-code
```

```text
"weather-gov-api" over http at https://mcp.example.com/mcp (from --url)
Authentication: a bearer token. A client sends "Authorization: Bearer <token>" with a token the server accepts. The server reads the tokens it accepts from INSTANT_MCP_SERVER_TOKEN.

Claude Code (claude-code)
  With the token in INSTANT_MCP_SERVER_TOKEN in this shell, run:

    claude mcp add --transport http weather-gov-api https://mcp.example.com/mcp --header "Authorization: Bearer $INSTANT_MCP_SERVER_TOKEN"

  Start a new Claude Code session to load the server.
```

The token is never in the output. The command reads it from an environment variable of your shell
(on Windows, where shells differ, it has `<token>` for you to replace), the Cursor entry refers to
`${env:NAME}`, and the VS Code entry makes VS Code ask for it.

When `serve` starts over HTTP it prints the URL it listens on, the public URL if
`INSTANT_MCP_PUBLIC_URL` is set, and the `connect` command for the server as it runs. The command
carries the address in `--url`: the public URL, or for OAuth `server.auth.resource`, or else the
address it listens on as this machine reaches it (so a `--port`, a `PORT` variable or a port of 0
is in it). The authentication comes from the configuration:

```text
instant-mcp serve: serving 3 tool(s) over http at http://0.0.0.0:3000/mcp
instant-mcp serve: clients reach it at https://mcp.example.com/mcp (INSTANT_MCP_PUBLIC_URL)
instant-mcp serve: for the steps to add it to a client, run: instant-mcp connect --config /srv/weather/instant-mcp.yaml --url https://mcp.example.com/mcp
```

### What a client cannot do

`connect` says so instead of printing steps that would not work. With `--client`, it exits with
status 1.

- **Claude on the web and ChatGPT** run on their vendor's servers. They cannot start a process on
  your machine, so they need the HTTP transport, at an `https` URL on the public internet. A
  `localhost` address does not work for them, nor does a private or link-local IP address
  (`10.0.0.1`, `192.168.1.10`, `fd00::1`). `connect` does not resolve names, so it cannot tell
  when a name leads to such an address.
- **Claude on the web, ChatGPT, and Claude Desktop's connectors** offer OAuth or no authentication.
  They have no field for a bearer token. Use [`server.auth.type: oauth`](how-to/sign-in-with-oauth.md)
  for them.
- **Claude Desktop** starts servers listed in `claude_desktop_config.json` over stdio. A server at a
  URL is added as a connector in its settings, and is called from Anthropic's servers, under the
  same two limits.

### `install` and `connect`

[`install`](how-to/connect-a-client.md) writes the stdio entry into the client's configuration for
you. `connect` prints the steps and leaves the writing to you, and also covers servers reached by
URL. Both read the same description of each client (one file per client in
[`src/clients/`](../src/clients)), so the entry `connect` prints is the entry `install` writes.

## Which clients have been checked

A cell says what was checked and when. Nothing is assumed: a combination nobody has tried is
**Unverified**, even where there is no reason to expect a problem.

| Mark                  | Meaning                                                                                                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Verified `date`       | A person followed the steps `connect` prints, with the versions named in the notes below the table, and the client connected. The note says how far the check went.      |
| Stale `date`          | Verified on that date, and not checked again before a later minor release.                                                                                              |
| Unverified            | Nobody has recorded a check. The steps `connect` prints come from the client's documentation.                                                                           |
| Not supported         | The client has no way to do this. `connect` says so.                                                                                                                    |

| Client                               | stdio                   | HTTP, no authentication | HTTP, bearer token      | HTTP, OAuth   |
| ------------------------------------ | ----------------------- | ----------------------- | ----------------------- | ------------- |
| Claude Code (`claude-code`)          | Verified 2026-12-07 [1] | Verified 2026-12-07 [2] | Verified 2026-12-07 [2] | Unverified    |
| Claude Desktop (`claude-desktop`)    | Unverified              | Unverified              | Not supported [3]       | Verified 2026-12-08 [4] |
| Claude on the web (`claude-web`)     | Not supported           | Unverified              | Not supported [3]       | Unverified    |
| ChatGPT (`chatgpt`)                  | Not supported           | Unverified              | Not supported [3]       | Unverified    |
| Cursor (`cursor`)                    | Unverified              | Unverified              | Unverified              | Unverified    |
| VS Code (`vscode`)                   | Unverified              | Unverified              | Unverified              | Unverified    |

Notes:

1. Claude Code 2.1.339 on Linux, with instant-mcp 0.3.0 from npm and `examples/nws`. The command
   printed by `connect --client claude-code` was pasted unchanged; `claude mcp list` then reported
   the server as connected, which means Claude Code started the process and completed `initialize`
   with it. No tool was called from a Claude Code session.
2. Claude Code 2.1.339 on Linux, with instant-mcp built from `main` after 0.3.0, serving
   `examples/nws` on a loopback address, once without `server.auth` and once with
   `server.auth.type: bearer`. The commands printed by `connect --client claude-code` were pasted
   unchanged, the bearer one with the token in the environment variable it names; `claude mcp list`
   reported both servers as connected. No tool was called from a Claude Code session.
3. From the client's settings screen as its documentation describes it: a URL, and OAuth or
   nothing. Not confirmed by hand.
4. Claude Desktop on macOS (version not recorded), with instant-mcp 0.5.0 from npm serving the
   three operations of `examples/nws` behind an HTTPS proxy, and an Auth0 free tenant set up as in
   [Let people sign in with OAuth](how-to/sign-in-with-oauth.md#worked-example-auth0) with Dynamic
   Client Registration. The URL was added as a custom connector; Claude registered through DCR,
   sign-in completed in the browser, and a call to the `point` tool returned a result, logged by
   the server with the token's subject. The first attempts were refused by Auth0 until the API
   had default permissions for third-party applications, which the guide now says. The steps
   were given by hand, not read from `connect`.

### The Claude Desktop extension

Claude Desktop can also install Instant MCP from a file, `instant-mcp.mcpb`, which is attached to
each release after 0.4.0: see
[Install the Claude Desktop extension](how-to/install-in-claude-desktop.md). The extension runs
`serve --api` over stdio, so it belongs to the stdio cell of the Claude Desktop row, and it is a
second way in that has to be checked on its own.

| Way in                                  | Status     |
| --------------------------------------- | ---------- |
| `instant-mcp.mcpb` opened in Claude Desktop | Verified 2026-12-09 [7] |

7. Claude Desktop (version and operating system not recorded), with `instant-mcp.mcpb` downloaded
   from the 0.7.0 release. The file was opened in Claude Desktop, the form filled in with
   `https://api.weather.gov` and no token, and a question about active weather alerts for Kansas
   was answered through the `alerts_active_area` tool with the weather service's data. This also
   shows that the Node.js Claude Desktop used was recent enough, and that a token left empty in the
   form is accepted.

To record a check, follow [Re-verify before a minor release](#re-verify-before-a-minor-release)
with the guide's steps in place of `connect`, and note the Claude Desktop version and the
operating system.

### The Claude Code plugin

Claude Code can also install Instant MCP as a plugin from this repository: see
[Install the Claude Code plugin](how-to/install-in-claude-code.md). The plugin runs `serve` over
stdio with its options in the environment, so it belongs to the stdio cell of the Claude Code
row, and it is a second way in that has to be checked on its own.

| Way in                                                      | Status                  |
| ----------------------------------------------------------- | ----------------------- |
| Marketplace added and plugin installed with `claude plugin` | Verified 2026-12-09 [5] |
| A tool called from a Claude Code session                    | Verified 2026-12-09 [8] |
| The options dialog of `/plugin install` inside a session    | Unverified              |
| The name the server is listed under, with `server_name` set | Verified 2026-12-09 [6] |

5. Claude Code 2.1.341 on Linux with Node.js 22.23.5, in an empty configuration directory
   (`CLAUDE_CONFIG_DIR`), so with no other plugin, server or setting. The marketplace was added
   from GitHub at the branch of the pull request that added the plugin
   (`claude plugin marketplace add 'AIProductLabs/instant-mcp#fv/167-work'`; the command without
   the branch reads `main`, which did not have the files yet), and the plugin was installed with
   `--config api_url=https://api.weather.gov --config operations=point,gridpoint_forecast,alerts_active_area`.
   `claude plugin list` showed version 0.6.0, and `claude mcp list` reported
   `plugin:instant-mcp:instant-mcp: npx -y instant-mcp@0.6.0 serve` as connected, which means
   Claude Code started instant-mcp 0.6.0 from npm and completed `initialize` with it, with the
   token option left empty. A token set with `claude plugin configure --values-stdin` was found
   in `.credentials.json` (mode 600) and in no other file, and `claude plugin uninstall` removed
   it. No tool was called from a Claude Code session: the empty configuration directory has no
   sign-in. Outside Claude Code, the same command with the same variables was started with the
   client of the official MCP SDK, which listed the three tools and called `alerts_active_area`
   for `KS` (HTTP 200 from the weather API).

6. Claude Code 2.1.341 on Linux, in an empty configuration directory, for
   [#173](https://github.com/AIProductLabs/instant-mcp/issues/173). The marketplace was added
   from a checkout of the pull request's branch and the plugin installed with
   `--config server_name=weather`: `claude plugin validate` passed for both files, and
   `claude mcp list` still reported `plugin:instant-mcp:instant-mcp`. A server built from that
   branch, started with `INSTANT_MCP_NAME=weather` from an entry added as
   `claude mcp add some-entry`, answered `initialize` as `weather` and was listed as
   `some-entry`: Claude Code lists the entry's name, not the server's own. A second
   `claude plugin install --scope project` with other options succeeded, replaced the options of
   the first in `pluginConfigs`, and left one server. `instant-mcp install claude-code --name
   weather` was listed as `weather`. `/mcp` inside a session was not looked at.

8. Claude Code (version and operating system not recorded), with the plugin installed from this
   repository's marketplace for the weather API. In a signed-in Claude Code session, a question
   was answered through one of the plugin's tools with the weather service's data.

Two things only a check in a signed-in session can show: that the model can call a tool, and what
the dialog of `/plugin install` asks for. Record the Claude Code version and the date here.

OAuth support in Instant MCP is a preview: one client, Claude Desktop, has been connected through
a real identity provider, and the rest of that column is unverified
([#88](https://github.com/AIProductLabs/instant-mcp/issues/88)). An attempt with ChatGPT on
2026-12-08 stopped before sign-in, because the place to add or use a connector could not be found
from the steps `connect` prints; nothing was learned about its OAuth behaviour.

Other clients (Grok, and any client that speaks MCP over stdio or Streamable HTTP) are not listed
because nobody has recorded a check. They are added to the table, and to `connect`, when someone
has verified them.

## Clients that load tools on demand

By default Instant MCP lists one tool per allowlisted operation, and what that costs depends on the
client. Most clients send every tool definition to the model in every conversation. Some keep the
definitions back and let the model look up the ones it needs, and some cap the number of tools.
[`tools.mode: search`](configuration.md#search-mode) makes the server do the keeping back: three
tools, whatever the size of the allowlist. It helps most where the client does neither.

Recorded on 2026-12-07 from each client's own documentation, not checked by hand with Instant MCP.
The behaviour depends on the client's version and settings, so check yours before relying on a row.

| Client            | What its documentation says about many tools                                                                                                                              | Search mode                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Claude Code       | Has tool search: MCP tool definitions can be withheld from the request and loaded when the model searches for them (the `ENABLE_TOOL_SEARCH` setting).                     | Seldom needed while tool search is on                    |
| Claude Desktop, Claude on the web | Tool access per conversation can be set to load connectors' tools on demand, which the documentation suggests with many connectors.                       | Useful when tools are loaded up front                    |
| VS Code           | A chat request can have at most 128 tools. Above a threshold, tools can be grouped into virtual tools that the agent expands (`github.copilot.chat.virtualTools.threshold`). | Useful for an allowlist near or above the limit          |
| Cursor            | Has limited the number of tools (40 in earlier versions) and describes loading only the tools a task needs in the editor.                                                  | Useful for a large allowlist; check your version's limit |
| ChatGPT           | Nothing found.                                                                                                                                                             | Unknown                                                  |

Whatever the client does, compare the two figures `validate` prints under `Tool list by mode` for
your allowlist: see [Serve a large API through three tools](how-to/serve-a-large-api.md). A client
that loads tools on demand makes direct mode cheaper than the figure says; it does not make search
mode dearer.

To correct a row, open an issue with the client's version and where its documentation says so.

## Clients and files

With [`response.files`](how-to/return-a-file.md) a result can hold an image, audio or an embedded
resource. Whether the model sees it is up to the client.

| Client                            | Image                   | Audio      | Embedded resource (a PDF) |
| --------------------------------- | ----------------------- | ---------- | ------------------------- |
| Claude Code (`claude-code`)       | Verified 2026-12-28 [9] | Unverified | Unverified                |
| Claude Desktop (`claude-desktop`) | Unverified              | Unverified | Unverified                |
| Claude on the web (`claude-web`)  | Unverified              | Unverified | Unverified                |
| ChatGPT (`chatgpt`)               | Unverified              | Unverified | Unverified                |
| Cursor (`cursor`)                 | Unverified              | Unverified | Unverified                |
| VS Code (`vscode`)                | Unverified              | Unverified | Unverified                |

9. Claude Code 2.1.358 on Linux, in print mode (`claude -p`), with instant-mcp built from the branch
   that added files, over stdio. The tool answered with a PNG of nine squares in random colours, and
   the model named all nine in order. Whether a session draws the picture on the screen was not
   looked at.

## Clients and manager mode

[`serve --manage`](how-to/add-an-api-from-chat.md) uses two parts of the protocol that not every
client has. Neither is required: the columns say what happens without it.

| What the client does | With it | Without it |
| --- | --- | --- |
| Acts on `notifications/tools/list_changed` during a session | The tools of an approved proposal appear at once | Reconnect the server or start a new session; the tools are served from the file |
| Supports elicitation (form mode) | The person approves in the client's dialog; no code exists | The person reads a one-time code on the server's stderr and gives it to the agent |

Nobody has checked a client by hand with manager mode, so every cell is Unverified. The server's
side is tested with the client from the official MCP SDK (`test/manage.test.ts`): it receives the
notification, and it is asked through elicitation when it declares the capability.

| Client                            | Reloads tools on `list_changed` | Elicitation |
| --------------------------------- | ------------------------------- | ----------- |
| Claude Code (`claude-code`)       | Unverified                      | Unverified  |
| Claude Desktop (`claude-desktop`) | Unverified                      | Unverified  |
| Cursor (`cursor`)                 | Unverified                      | Unverified  |
| VS Code (`vscode`)                | Unverified                      | Unverified  |
| Claude on the web, ChatGPT        | Not supported: manager mode is stdio only | Not supported |

To check a client: start the server with `--manage`, have the agent propose an operation, and
note whether a dialog appears on `apply_proposal` or the answer asks for a code, and whether the
new tool can be called without reconnecting. Record the client's version and the date here.

### What is tested automatically

Hosted chat clients cannot be driven by a test. What can be automated is the server's side of the
conversation: [`test/e2e/conformance.test.ts`](../test/e2e/conformance.test.ts) starts the built
`instant-mcp serve` as a process and drives it with the client from the official MCP SDK
(`@modelcontextprotocol/sdk`), in four modes.

| Mode                        | What the test checks                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| stdio                       | `initialize`, `ping`, `tools/list`, a tool call, a call with invalid arguments, a call to an unlisted tool      |
| HTTP, no authentication     | The same, and that a caller that sends nothing is accepted                                                      |
| HTTP, bearer token          | The same, and that a caller with no token or a wrong one gets `401` with a `WWW-Authenticate: Bearer` challenge |
| HTTP, OAuth                 | The same as bearer, with a signed access token, and that the challenge names the protected resource metadata    |

It also checks that the four modes list the same tools and return the same result for the same
call. The OAuth mode uses an authorization server that the test starts; it signs tokens but does
not take a person through a sign-in page. The test runs with `npm test` and in CI on every pull
request.

A passing conformance test says the server follows the protocol as the SDK client speaks it. It
does not say a particular client works: clients differ in which protocol version they ask for, how
they register with an identity provider, and what their settings screens accept. That is what the
table above is for.

### Re-verify before a minor release

Before a minor release (X.Y.0), for each cell of the table:

1. Run `instant-mcp connect` for the client and the combination, and follow the steps it prints
   with the current version of the client.
2. If the client connects and lists the tools, write `Verified` with today's date, and update the
   note with the client's version, the operating system, the instant-mcp version, and how far the
   check went (connected, listed tools, called a tool).
3. If you cannot check it, change `Verified` to `Stale` and keep the old date.
4. If it does not work, open an issue, write `Unverified`, and link the issue in a note. If the
   steps `connect` prints are wrong, fix the client's file in `src/clients/`.

A test (`test/connect.test.ts`) fails if a client `connect` knows has no row, or if a cell is
neither `Verified` or `Stale` with a date, `Unverified`, nor `Not supported`.

To report a check of a client that is not listed, or a result that differs, open an issue with the
client's name and version, the operating system, and the `connect` output you followed.
