# See which tools are used

**Goal:** find out, from the server's own log, which allowlisted operations an agent calls, which
it never calls, which fail, and what it asked for that is not there.

An allowlist is chosen once and tends to stay. The server already writes one line per tool call;
`instant-mcp stats` counts those lines against the configuration. It reads two local files and
prints a report. It changes nothing, and nothing leaves the machine.

This guide uses the [weather setup](README.md#before-you-start).

## Steps

### 1. Have the server keep its log in a file

`serve` writes the log to stderr, and most clients keep a server's stderr somewhere awkward or not
at all ([Read the logs](read-the-logs.md)). `--log-file` also appends the tool-call lines to a
file you choose. Add it where the client starts the server:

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
        "/path/to/instant-mcp.yaml",
        "--log-file",
        "/path/to/instant-mcp-calls.log"
      ]
    }
  }
}
```

Give an absolute path: a relative one is taken from the directory the client starts the server in.
The server says where it writes when it starts:

```text
instant-mcp serve: tool calls are also logged to /path/to/instant-mcp-calls.log (moved to /path/to/instant-mcp-calls.log.1 at 10485760 bytes)
```

- **The file has the tool-call lines and nothing else**, each exactly as it is on stderr. The
  start line and warnings stay on stderr only.
- **It is created readable by its owner only**, and a later start appends to it.
- **It does not grow without limit.** A line that would take the file past 10 MiB moves the file
  to `<path>.1` first, replacing the previous `.1`, and starts a new one. So at most two files
  exist, together about twice the limit. `--log-max-bytes <n>` sets another limit, from 1024 bytes
  to 1 GiB.
- **Several servers can write to one file**, for example two clients started from the same
  entry. They rotate it one at a time; a `<path>.lock` file exists for the moment one of them
  does.
- **If the file cannot be created**, the server does not start and says why. If a write fails
  later (a full disk), the server says so once on stderr and keeps serving.

### 2. Let the agent work

Use the client as usual for a while. A report on a handful of calls says little about what the
agent needs.

### 3. Print the report

```sh
npx instant-mcp stats --config instant-mcp.yaml --log /path/to/instant-mcp-calls.log
```

```text
Configuration: /path/to/instant-mcp.yaml (3 allowlisted operation(s))
Log: /path/to/instant-mcp-calls.log (7 line(s), 7 tool call(s))

Operation           Calls  OK  HTTP error  Invalid arguments  Timeout  Other error  Median ms  Median bytes
alerts_active_area      3   2           0                  1        0            0        237          2170
gridpoint_forecast      2   2           0                  0        0            0        400         13206

Unused (1, no call in this log): point
Asked for and not exposed (calls): alerts_query (2)

Suggestions (nothing was changed):
  - 1 operation(s) were never called: point. If the agent does not need them, removing them from operations makes the tool list smaller.
  - gridpoint_forecast gives the agent about 12.9 KB per call (median). A response section can keep only the fields the agent needs: see docs/how-to/shape-a-response.md.
```

| Column              | Meaning                                                                                                  |
| ------------------- | -------------------------------------------------------------------------------------------------------- |
| `Calls`             | Lines for the operation: every call, however it ended.                                                   |
| `OK`                | The API answered with a 2xx status.                                                                      |
| `HTTP error`        | The API answered with another status.                                                                    |
| `Invalid arguments` | The call was refused before any request, because of its arguments.                                       |
| `Timeout`           | No answer within `http.timeoutMs`.                                                                       |
| `Call limit`        | Only when there is one: the call was above [`http.maxCallsPerMinute`](../configuration.md#a-limit-of-calls-per-minute) and was not sent. |
| `Other error`       | Every other failure. A line under the table names the codes, such as `network`.                          |
| `Median ms`         | Median `durationMs` of the calls.                                                                        |
| `Median bytes`      | Median `responseBytes`: the size of what the API sent, before a [`response` section](shape-a-response.md). |

The lines after the table:

- **Unused**: allowlisted operations with no call in this log.
- **Asked for and not exposed**: names the agent called that are not tools of the server, with
  the number of times. They show what it looked for and did not find. Nothing is added for them:
  adding an operation is a change you make in the configuration.
- **In the log and not in this configuration**: operations that were called and are not in the
  file you gave, because the log is older than the allowlist or belongs to another configuration.
- **Search mode**: with [`tools.mode: search`](serve-a-large-api.md), how often the agent searched
  and asked for a description. A call through `call_operation` is counted under its operation.

The medians are exact for an operation with up to 4096 calls. Past that they are within 1% of the
true median, so that a log of any length can be read in a fixed amount of memory.

`--json` prints the same report as JSON, with the counts by error code and the median size after a
`response` section (`medianReturnedBytes`).

### 4. Read more than one file

Name each file with its own `--log`, oldest first. To include the rotated file:

```sh
npx instant-mcp stats --config instant-mcp.yaml \
  --log /path/to/instant-mcp-calls.log.1 --log /path/to/instant-mcp-calls.log
```

A file with other lines in it is fine: a saved stderr, or a client's own log file that puts a time
before each line. Lines that are not tool calls are skipped.

### 5. Decide what to change

The suggestions are advice. `stats` never edits the configuration, and nothing is ever added to or
removed from the allowlist automatically.

- To remove an operation the agent does not use, delete it from `operations`
  ([Choose which operations to expose](choose-operations.md)).
- To make a large result smaller, add a `response` section
  ([Return only the fields an agent needs](shape-a-response.md)).
- For an operation whose calls all fail, read its lines in the log
  ([Read the logs](read-the-logs.md)) and [Fix common errors](fix-common-errors.md#tool-errors).

Then run `validate` and restart the server.

## What the report reads, and what it does not

- **Two kinds of local file**: the configuration and the logs. It does not load the OpenAPI
  document, does not read a credential (the variable `credentials.env` names may be unset), and
  makes no network request. So it works on a log copied from another machine, next to a copy of
  the configuration.
- **The log holds what the server logs today**: operation ids, methods, paths, statuses, sizes and
  durations. No arguments other than those in the path, no headers, no bodies, no credentials.
- **Paths can contain identifiers.** `/customers/4411/invoices` says which customer was looked up.
  Treat the log file as you treat other records of what was accessed, and think before you send it
  to someone.
- **A log line has no time.** The report covers the whole of the files you give it. For a period,
  start with an empty file, or give the files of that period.

## Check it worked

After one tool call through the client, the file has one line:

```sh
tail -n 1 /path/to/instant-mcp-calls.log
```

```text
{"event":"tool-call","operationId":"alerts_active_area","durationMs":237,"method":"GET","path":"/alerts/active/area/KS","status":200,"outcome":"ok","responseBytes":219,"truncated":false}
```

and `stats` reports `1 tool call(s)` with that operation in the table.

## Related

- [Read the logs](read-the-logs.md)
- [Choose which operations to expose](choose-operations.md)
- [Return only the fields an agent needs](shape-a-response.md)
- [`instant-mcp stats`](../configuration.md#instant-mcp-stats---config-path---log-file) in the
  configuration reference

The report in this guide was printed by a build of this repository after `instant-mcp` 0.5.0, from
a log written by hand with the lines shown in [Read the logs](read-the-logs.md).
