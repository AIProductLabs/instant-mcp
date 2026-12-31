# Read the logs

**Goal:** find the server's log and tell from it what the agent called and what happened.

`serve` uses stdout for the MCP protocol, so everything else goes to stderr: warnings from loading
the description, one start line, and then one JSON line per tool call. With `--transport http`
the log is the same, on the stderr of the process you started. Requests refused with `401`
because they lack the token ([Require a token over HTTP](require-a-token.md)) never reach a tool
and are not logged, except those from a caller `server.auth.allow` does not admit; the token itself is never written to the log.

```text
instant-mcp serve: serving 3 tool(s) over stdio
{"event":"tool-call","operationId":"alerts_active_area","durationMs":237,"method":"GET","path":"/alerts/active/area/KS","status":200,"outcome":"ok","responseBytes":219,"truncated":false}
```

## Steps

### 1. Find where your client puts server logs

The client starts the server, so the client decides where stderr goes. These are the usual places;
they change between client versions, so check the client's documentation if you do not find them.

| Client         | Where to look                                                                                                                                         |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Desktop | A file per server: `~/Library/Logs/Claude/mcp-server-<name>.log` on macOS, `%APPDATA%\Claude\logs\mcp-server-<name>.log` on Windows.                  |
| Claude Code    | Start it with `claude --debug`. `/mcp` shows whether each server is connected.                                                                        |
| Cursor         | The Output panel (View, Output), with the MCP entry selected in its drop-down.                                                                        |
| VS Code        | Run "MCP: List Servers" from the Command Palette, pick the server, then "Show Output".                                                                |

`<name>` is the name you gave the server in the client's configuration.

### 2. Or write the log to a file yourself

`--log-file <path>` on `serve` also appends the tool-call lines to a file, on every operating
system: add `"--log-file", "/path/to/instant-mcp-calls.log"` to the `args` of the client's entry.
The file has those lines only, each exactly as on stderr, and is rotated by size. See
[See which tools are used](see-which-tools-are-used.md), which also shows how to count the lines
with `instant-mcp stats`.

To keep everything on stderr, including the start line and warnings, on macOS and Linux, have the
client start a shell that appends stderr to a file of your choice:

```json
{
  "mcpServers": {
    "weather": {
      "command": "sh",
      "args": [
        "-c",
        "npx -y instant-mcp serve --config /path/to/instant-mcp.yaml 2>>/path/to/instant-mcp.log"
      ]
    }
  }
}
```

Then follow it with `tail -f /path/to/instant-mcp.log`.

### 3. Read a line

| Field           | Meaning                                                                                                             |
| --------------- | ------------------------------------------------------------------------------------------------------------------- |
| `event`         | Always `tool-call`.                                                                                                 |
| `operationId`   | The operation that was called.                                                                                      |
| `tool`          | Present instead of `operationId` when no operation ran: the name that was asked for, when it is not one of the server's tools, or `search_operations` or `describe_operation` in [search mode](serve-a-large-api.md). Present next to `operationId` on a write tool refused for a missing [write scope](sign-in-with-oauth.md#a-separate-scope-for-write-tools). |
| `method`        | The operation's HTTP method. Absent, with `path` and `status`, for a tool of an [MCP server](../configuration.md#an-mcp-server-as-the-upstream). |
| `path`          | The request path, with path arguments filled in and without the query string. Absent if no request was sent.        |
| `status`        | The HTTP status of the response. Absent if there was no response.                                                   |
| `outcome`       | `ok`, `http-error`, `tool-error`, `rejected`, or `failed`. See below.                                               |
| `errorCode`     | With `rejected` and `failed`: the same code the agent sees in `Error (<code>)`.                                     |
| `durationMs`    | Time for the whole call, in milliseconds.                                                                           |
| `responseBytes` | Size of the response body that was read.                                                                            |
| `truncated`     | `true` when the body was longer than `http.maxResponseBytes` and was cut off, or a stream was left before its end.                                       |
| `returnedBytes` | Only when the operation has a [`response` section](shape-a-response.md) that applied to this result: the size of the body the agent was given. `responseBytes` is the size before. |
| `checks`        | Only for an operation with [`wait`](wait-for-work.md): how many requests the call made. The other fields are those of the last answer, and `durationMs` is the whole call. |
| `requestId`     | Over HTTP only: the id of the HTTP request, also sent to the client in the `X-Request-Id` response header.          |
| `subject`       | With OAuth only: the `sub` claim of the caller's access token, which says who called. Nothing else of the token is logged. |

| `outcome`    | What happened                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------- |
| `ok`         | The API answered with a 2xx status.                                                                             |
| `http-error` | The API answered with another status. The agent received it as a tool error.                                    |
| `tool-error` | With an MCP server as the upstream: the tool ran and marked its result as an error. The agent received its text as a tool error. |
| `rejected`   | The call was refused before any request: an unknown tool (`unknown-tool`), bad arguments (`invalid-arguments`), a call above [`http.maxCallsPerMinute`](../configuration.md#a-limit-of-calls-per-minute) (`call-limit`, also when only the repeat of a call after a `401` was refused), or with OAuth a write tool called without a write scope (`insufficient-scope`). With OAuth also a request, tool call or not, from a caller [`allow`](sign-in-with-oauth.md#say-who-may-call-in-the-configuration) does not admit (`caller-not-allowed`); that line names no tool, no operation and no subject, and `stats` does not count it. |
| `failed`     | A request could not be made or completed: `timeout`, `network`, `blocked-destination`, and similar. With a GraphQL endpoint also `graphql-error`: it answered with `errors`. With a SOAP service also `soap-fault`: it answered with a fault. With [`wait`](wait-for-work.md) also `work-failed`: the API answered, and said that the work failed. |

Each `errorCode` is explained in [Fix common errors](fix-common-errors.md#tool-errors).

Examples:

```text
{"event":"tool-call","operationId":"showPetById","durationMs":9,"method":"GET","path":"/v1/pets/9","status":404,"outcome":"http-error","responseBytes":23,"truncated":false}
{"event":"tool-call","operationId":"alerts_active_area","method":"GET","outcome":"rejected","errorCode":"invalid-arguments","durationMs":0}
{"event":"tool-call","tool":"alerts_query","outcome":"rejected","errorCode":"unknown-tool","durationMs":0}
{"event":"tool-call","operationId":"listPets","durationMs":1024,"method":"GET","path":"/v1/pets","outcome":"failed","errorCode":"timeout"}
```

In search mode a call through `call_operation` is logged as the operation it ran, like a call to
the operation's own tool. A search and a description each log one line, without the query:

```text
{"event":"tool-call","tool":"search_operations","outcome":"ok","durationMs":1}
```

### What is never logged

Credentials, request headers, query strings, argument values other than those in the path, request
bodies, and response bodies. The log shows that a call happened and how it ended, not the data that
was exchanged. Path arguments do appear, because they are part of `path`.

## Check it worked

With the [weather setup](README.md#before-you-start), make one call by hand and keep only stderr:

```sh
(
  echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"by-hand","version":"0"}}}'
  echo '{"jsonrpc":"2.0","method":"notifications/initialized"}'
  echo '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"alerts_active_area","arguments":{"area":"KS"}}}'
  sleep 5
) | npx instant-mcp serve --config instant-mcp.yaml >/dev/null
```

It prints the start line and one `tool-call` line with `"outcome":"ok"`. In your client, ask the
agent something that uses a tool, then look for the same line in the place from step 1.

If the log has the start line but no `tool-call` line, the agent did not call a tool. If the log
is empty or missing, the client did not start the server; a startup error would be the first thing
in it.

## Related

- [Getting started, step 4](../getting-started.md#4-run-the-server)
- [Fix common errors](fix-common-errors.md)
- [See which tools are used](see-which-tools-are-used.md)
