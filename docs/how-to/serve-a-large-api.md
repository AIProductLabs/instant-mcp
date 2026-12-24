# Serve a large API through three tools

**Goal:** let an agent reach a few hundred read operations without sending it a few hundred tool
definitions.

By default every allowlisted operation is a tool, and a client sends every tool's definition to the
model before the agent does anything. `tools.mode: search` serves the same allowlist through three
tools: one searches the operations, one describes an operation, one calls it.

Search mode is in releases since 0.5.0. The example uses the
[weather setup](README.md#before-you-start).

## When to use it

`validate` prints the figures to decide on. At the end of its output:

```text
Tool list by mode (tools.mode):
  direct  71 tool(s)  73216 bytes  approx. 18335 tokens  (in use)
  search   3 tool(s)   1993 bytes  approx.   499 tokens
```

That is every read operation of the weather API: about 18300 tokens in every conversation as tools,
about 500 through the three tools.

| Your allowlist | Use |
| --- | --- |
| A handful of operations, or a tool list of a few thousand tokens | `direct`, the default. The agent sees each tool and calls it in one step. |
| Dozens to hundreds of read operations, or more tools than your client accepts | `search`. |
| Large, and the client [loads tool definitions on demand](../clients.md#clients-that-load-tools-on-demand) | Either. The client already keeps most definitions out of the context; `search` still helps where the client caps the number of tools. |

The three tools cost about 500 tokens themselves, so for three small operations search mode is the
larger list, and the agent needs a search before its first call.

### Two APIs, measured

| API | Every operation as a tool | Only the ones for one task |
| --- | --- | --- |
| GitHub REST API | 1,307 tools, about 569,000 tokens | 4 tools, about 3,500 tokens |
| US National Weather Service | 71 tools, about 18,300 tokens | 3 tools, about 1,000 tokens |

Measured with Instant MCP 0.11.0. The four GitHub operations read a repository and list, read and
create issues. This is GitHub's published API description turned into tools one for one, not
GitHub's own MCP server.

Tokens are bytes divided by 4, as in `validate`. A real tokenizer gives a different figure, and a
client that loads tools on demand does not send the whole list.

To measure it yourself, in a clone of this repository (it downloads GitHub's description, 14.7 MB,
and needs no key):

```sh
npm ci --ignore-scripts
npm run measure:tokens
```

For your own API, use `validate`, as above.

## Steps

### 1. Allowlist the operations

Search mode changes how the allowlist is presented, not what is in it. Every operation the agent
may reach is still listed under `operations`: see [Choose which operations to expose](choose-operations.md).

### 2. Turn it on

Add to `instant-mcp.yaml`:

```yaml
tools:
  mode: search
```

### 3. Keep the operations used all the time as tools

An agent that calls one operation in most conversations should not have to search for it. Name it
under `direct`, and it stays a tool of its own beside the three:

```yaml
tools:
  mode: search
  direct: [point]
```

Each name must be listed under `operations`.

### 4. Check what the agent will see

```sh
npx instant-mcp validate --config instant-mcp.yaml
```

With `alerts_active_zone` and `zone_forecast` added to the weather setup's three operations:

```text
Tools (4):                                                                           bytes  approx. tokens
  search_operations   read   searches the operations reached through call_operation    803             201
  describe_operation  read   describes one of them                                     522             131
  call_operation      read   calls one of them                                         667             167
  point               read   GET /points/{latitude},{longitude}                        509             128
                                                                              total   2501             627

Reached through call_operation (4):
  alerts_active_area  GET /alerts/active/area/{area}
  alerts_active_zone  GET /alerts/active/zone/{zoneId}
  gridpoint_forecast  GET /gridpoints/{wfo}/{x},{y}/forecast
  zone_forecast       GET /zones/{type}/{zoneId}/forecast

Tool list by mode (tools.mode):
  direct  5 tool(s)  5905 bytes  approx. 1479 tokens
  search  4 tool(s)  2501 bytes  approx.  627 tokens  (in use)
```

`Tools` is what the client lists. `Reached through call_operation` is everything the three tools
can find and call, and nothing else can be: review it as you would review the tool list.

## What the agent does

It searches, reads the arguments of the operation it picked, and calls it:

```text
search_operations   {"query": "active alerts for a state"}
```

```json
{"total":2,"operations":[{"id":"alerts_active_area","summary":"Returns active alerts for the given area (state or marine area)","method":"GET","path":"/alerts/active/area/{area}"},{"id":"alerts_active_zone","summary":"Returns active alerts for the given NWS public zone or county","method":"GET","path":"/alerts/active/zone/{zoneId}"}]}
```

```text
describe_operation  {"operation": "alerts_active_area"}
call_operation      {"operation": "alerts_active_area", "arguments": {"area": "KS"}}
```

`describe_operation` returns the description and the JSON Schema of the arguments, which is what
the operation's own tool would have carried. `call_operation` returns what the operation's own tool
would have returned: the same checks run, and the same request is sent.

The search matches the words of the query against each operation's name, summary, tags, path, and
description. It is plain text matching in the server: no model, no index to build, and the same
query always gives the same list. A query in the API's own words works best (`alerts`, not
`warnings`, for this API).

## Writes

An operation with `allowWrite: true` that is a write is a tool of its own in search mode too, and
`call_operation` refuses it. A client that asks before each tool it has not used still asks about
every write by name. See [Allow a write operation safely](allow-a-write.md).

## What you give up

- **Per-operation approval of reads.** The client shows and approves `call_operation`, not each
  read. Allowing it once allows every read in the allowlist. The allowlist is the control; keep it
  to what the agent should reach.
- **One step.** The agent searches before the first call of an operation.
- **The exact name in the client's log.** The client records a call to `call_operation`. The
  server's own log names the operation: see [Read the logs](read-the-logs.md).

## Check it worked

List the tools by hand:

```sh
(
  printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"check","version":"0"}}}'
  printf '%s\n' '{"jsonrpc":"2.0","method":"notifications/initialized"}'
  printf '%s\n' '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search_operations","arguments":{"query":"forecast"}}}'
  sleep 2
) | npx instant-mcp serve --config instant-mcp.yaml
```

The start line on stderr says how many operations are behind the three tools, and the answer to
the search lists the forecast operations first:

```text
instant-mcp serve: serving 4 tool(s) over stdio (search mode: 4 operation(s) through call_operation)
```

## Related

- [Search mode](../configuration.md#search-mode) in the configuration reference: the tools'
  arguments and every rule.
- [Check a configuration](check-a-configuration.md): the size columns and how they are measured.
