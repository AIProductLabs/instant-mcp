# Add an API from inside the chat

**Goal:** ask the agent to connect an API, approve what it proposes, and use the new tools in the
same session, without writing a configuration or restarting the client.

`serve --manage` gives the server four tools of its own. With them an agent can find an API's
description, search its operations and propose a set of read operations to expose. A proposal
changes nothing: you approve it, and only then is the configuration written and its tools served.

Manager mode is in releases after 0.5.0. It is off unless you start the server with `--manage`,
and it works with a server your client starts on your own machine (stdio). For Claude on the web
and ChatGPT, see [What it does not do](#what-it-does-not-do).

## What the agent can and cannot do

| The agent can                                                      | The agent cannot                                                                                         |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| Load an API description from an `https` URL                        | Apply anything without your approval                                                                     |
| Search its operations                                              | Propose a write operation. `allowWrite` stays [an edit you make by hand](allow-a-write.md)               |
| Propose read operations (GET, HEAD, OPTIONS, QUERY) and see the exact file | Pass a token. It can only name an environment variable that is already set where the server runs         |
| Apply a proposal you approved                                      | Choose the host calls go to, or allow private addresses. The host is in what you approve                 |

## Steps

### 1. Add the server to your client with `--manage`

Choose the file an approved configuration is written to. It need not exist. For Claude Code:

```sh
claude mcp add apis -- npx -y instant-mcp serve --manage --config /home/you/apis/instant-mcp.yaml
```

For another client, use the stdio entry [`connect`](../clients.md) prints and add `--manage` after
`serve`. Start a new session. The server lists four tools: `find_api`, `search_api_operations`,
`propose_tools` and `apply_proposal`.

If the API needs a token, set it in an environment variable of the server before you start
(`claude mcp add --env WEATHER_TOKEN=... apis -- ...`). The agent is told the variable's name,
never its value: see [Add an API key or token](add-credentials.md).

### 2. Ask

```text
Connect the weather API at https://api.weather.gov. I want active alerts for a state,
and the forecast office for a location.
```

The agent calls `find_api` with the URL, `search_api_operations` to find the operations, and
`propose_tools` with the ones it picked:

```text
find_api               {"url": "https://api.weather.gov"}
search_api_operations  {"api": "api_1", "query": "active alerts area", "limit": 3}
propose_tools          {"api": "api_1", "operations": ["alerts_active_area", "point"]}
```

### 3. Read what is proposed, and approve it or not

How you are asked depends on your client.

**A client with a dialog (MCP elicitation).** When the agent calls `apply_proposal`, your client
shows the proposal and a box, "Apply this change". Tick it and accept to approve. Declining, or
accepting without the box, ends the proposal.

**A client without one.** The proposal and a one-time code are printed on the server's stderr,
which your client keeps as the server's log:

```text
instant-mcp serve: proposal p_a2d2f25c waits for a person's approval:
instant-mcp serve:   API:              weather.gov API 3.15.0
instant-mcp serve:   Description:      https://api.weather.gov/openapi.json
instant-mcp serve:                     sha256 0e2f7a9579e26062da8011de3a93d431beb57acfa611b986963ea522660d06d8
instant-mcp serve:   Calls go to:      https://api.weather.gov
instant-mcp serve:   Read operations to expose (2):
instant-mcp serve:     GET /alerts/active/area/{area}  (alerts_active_area)
instant-mcp serve:     GET /points/{latitude},{longitude}  (point)
instant-mcp serve:   Write operations: none. A proposal cannot enable one
instant-mcp serve:   Credential:       none. The API declares one that these operations do not require
instant-mcp serve:   Private network:  not allowed
instant-mcp serve:   Configuration:    /home/you/apis/instant-mcp.yaml (new)
instant-mcp serve:   Approval code:    GQUE-EC2A  (one use, valid 10 minutes)
instant-mcp serve:   Give the code to the agent only if you approve exactly this change.
```

To approve, type the code into the chat. The agent calls `apply_proposal` with it. To refuse, do
not give it: the proposal expires after ten minutes, and three wrong codes discard it.

Either way, check these lines before you approve:

- **Calls go to** is the host the new tools will call. It comes from the API description, so make
  sure it is the API you meant. If the server was started with `INSTANT_MCP_BASE_URL`, that
  address is used instead, and the line says so.
- **Read operations to expose** is everything the agent will be able to call.
- **Credential** names the variable whose value is sent to that host.
- **Configuration** says whether a file is replaced, and **No longer exposed** lists the
  operations that would stop being tools.

### 4. Use the new tools

The server writes the configuration and the description, loads them, and tells the client that
its tool list changed. In a client that acts on that notification the tools are there at once:

```text
alerts_active_area  {"area": "KS"}
```

If they do not appear, your client does not reload the list mid-session: reconnect the server or
start a new session. The tools are served from the file from then on, with or without `--manage`.

## What is written

- **The configuration**, at the path `--config` names. It is the file
  [`init`](start-from-an-api-url.md) writes for the same operations: every read operation of the
  API on its own line, the chosen ones selected, and the description pinned by its SHA-256. Edit
  it by hand like any other.
  When the path ends in `.json` the file is JSON: the same values, without the comments.
- **The description**, next to it.
- **`<config>.previous`**, when a proposal replaced a configuration: the file as it was.

A proposal replaces the whole configuration; it does not add to it. The agent is told to list
every operation that should stay, and the approval lists what would go. Edits you made by hand
(a write you allowed, a [shaped response](shape-a-response.md)) are not carried over: take them
from `<config>.previous`. A server has one API; proposing another one replaces the first.

## An API on your own machine or network

The agent cannot allow private addresses. You can, when you start the server:

```sh
claude mcp add apis -- npx -y instant-mcp serve --manage --config /home/you/apis/instant-mcp.yaml --allow-private-network
```

`find_api` then accepts `http://localhost:8080`, the approval says `Private network:  allowed`, and
the written file has `http.allowPrivateNetwork: true`. See
[Use an API on your own network](private-network.md) for what that opens.

## How far to trust the approval

- **Prefer a client with a dialog.** Your answer goes from the client to the server and does not
  pass through the agent, and no code exists.
- **The code is only as private as the server's log.** An agent that can read files on your
  machine can read the file your client keeps the server's stderr in. If your agent has that
  access and your client has no dialog, do not rely on the code: run without `--manage` and use
  [`init`](start-from-an-api-url.md).
- **The description is written by the API's owner, not by you.** Titles and summaries are cleaned
  and cut before the agent sees them, and the agent is told they are data. What you approve is
  the host and the list of operations, which you can check yourself.

## What it does not do

- **Claude on the web and ChatGPT.** They cannot start a server on your machine, and `--manage` is
  refused over HTTP: the HTTP transport has no connected client to ask or to notify. Adding APIs
  in chat to one hosted server is not built.
- **Write operations, response shaping, search mode, OAuth.** Edit the file.
- **Local description files.** `find_api` takes a URL.

## Check it worked

- Before the approval: the configuration file does not exist (or is unchanged), and the client
  lists the four manager tools and what it listed before.
- After: `npx instant-mcp validate --config /home/you/apis/instant-mcp.yaml` exits with status 0
  and lists the operations you approved.
- The server's log has `proposal p_...: approved and applied; wrote ...; now serving 2 API tool(s)`.
- Without `--manage`, the client lists none of the four tools.

## Related

- [Clients](../clients.md#clients-and-manager-mode): which clients have a dialog and reload tools
- [Fix common errors](fix-common-errors.md#manager-mode)
- [Choose which operations to expose](choose-operations.md)
- [Run from an API URL](run-from-an-api-url.md): no file and no agent involved
