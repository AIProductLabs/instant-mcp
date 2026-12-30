# Check a configuration before giving it to an agent

**Goal:** know exactly which tools a configuration exposes, and see one of them work, before any
agent is connected.

The examples use the [pet store setup](README.md#before-you-start), because its configuration
produces every part of the output. The same commands work on any configuration.

## Steps

### 1. Run `validate`

`validate` loads everything `serve` would load, makes no request to the API, and prints the tools.
Set the credential variable the configuration names, as you would for `serve`.

```sh
PETSTORE_TOKEN=example-token npx instant-mcp validate --config instant-mcp/examples/petstore/instant-mcp.yaml
```

```text
Configuration: /path/to/instant-mcp/examples/petstore/instant-mcp.yaml
API: Petstore 1.0.0
Description format: OpenAPI 3.0
Upstream: http://127.0.0.1:4010/v1

Tools (2):                               bytes  approx. tokens
  listPets     read   GET /pets            397             100
  showPetById  read   GET /pets/{petId}    390              98
                                  total    787             198

Not exposed (1):
  deletePet: write operation; set allowWrite: true to expose it

Tool list by mode (tools.mode):
  direct  2 tool(s)   787 bytes  approx. 198 tokens  (in use)
  search  3 tool(s)  1992 bytes  approx. 499 tokens
```

### 2. Read the output

| Part            | What to check                                                                                                                                                                                                              |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Configuration` | It is the file you meant to check.                                                                                                                                                                                         |
| `Upstream`      | Every request goes to this address and nowhere else. Check the host, and that it is the environment you intend (test or production). `INSTANT_MCP_BASE_URL`, if set, has already been applied.                             |
| `Tools`         | The complete list the agent will see. `read` is GET, HEAD, OPTIONS, or QUERY. `write` is anything else, and appears only for an entry with `allowWrite: true`. Anything you did not expect here should come out of the allowlist. |
| `bytes`, `approx. tokens`, `total` | What the tool costs the agent's context. See [What the tool list costs the agent](#what-the-tool-list-costs-the-agent). |
| `Not exposed`   | Operations that are in the allowlist but are not served. Today the one reason is a write without `allowWrite: true`. Remove the entry, or opt in on purpose: [Allow a write operation safely](allow-a-write.md).           |
| `Tool list by mode` | What the tool list costs with `tools.mode: direct` and with `tools.mode: search`, for this allowlist. `(in use)` marks the one the file selects. With `search`, a section `Reached through call_operation` lists the operations behind the three tools. See [Serve a large API through three tools](serve-a-large-api.md). |
| `warning:`      | Printed to stderr; they do not fail the check. They name parts of the description that were skipped, such as an operation with a construct that cannot be sent. A skipped operation cannot be allowlisted.                                |

If anything is invalid, `validate` prints the problems to stderr instead and exits with status 1.
That makes it usable in a script or in CI:

```sh
npx instant-mcp validate --config instant-mcp.yaml && echo "configuration is valid"
```

The messages are explained in [Fix common errors](fix-common-errors.md).

#### What the tool list costs the agent

Most MCP clients send the whole tool list to the model in every conversation, whether or not a tool
is called. A few operations with many parameters can take more room than many small ones, so
`validate` prints the size next to each tool.

| Column           | What it is                                                                                                                                                                                                  |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bytes`          | The size of the tool's entry in the `tools/list` result, exactly as `serve` sends it: name, title, description, argument schema, and annotations, as JSON in UTF-8.                                           |
| `approx. tokens` | `bytes` divided by 4, rounded up. It is an estimate from a fixed ratio, not a count by a tokenizer: the real number depends on the model that reads the list. |
| `total`          | The sum of each column. The `tools` array a client receives is the entries plus one byte for each comma and two for the brackets.                                                                           |

Nothing is downloaded and no tokenizer is installed to work this out.

When the total estimate is above 10000 tokens, `validate` prints a warning on stderr that names the
three largest tools. The exit status stays 0:

```text
instant-mcp validate: warning: the tool list takes about 12480 tokens of the agent's context, more than 10000 (--max-tool-tokens). Largest: searchOrders (4210), listInvoices (3105), getCustomer (1874). Remove operations the agent does not need from the allowlist
```

When the list would be smaller with [`tools.mode: search`](serve-a-large-api.md), a second line
says so:

```text
instant-mcp validate: with tools.mode: search the list would be 3 tool(s), about 499 tokens
```

Take out the operations the agent does not need, starting with the ones named. To use another
limit, pass it: `--max-tool-tokens 4000`. `init` prints the same table, and the same sentence as a
note when the operations it selected are above 10000 tokens.

#### Get the result as JSON

`--json` prints the same content as one JSON object on stdout, for a script:

```sh
PETSTORE_TOKEN=example-token npx instant-mcp validate --json --config instant-mcp/examples/petstore/instant-mcp.yaml
```

```json
{
  "ok": true,
  "command": "validate",
  "configuration": "/path/to/instant-mcp/examples/petstore/instant-mcp.yaml",
  "api": {
    "title": "Petstore",
    "version": "1.0.0",
    "format": "OpenAPI 3.0"
  },
  "upstream": "http://127.0.0.1:4010/v1",
  "tools": [
    {
      "name": "listPets",
      "operationId": "listPets",
      "access": "read",
      "method": "GET",
      "path": "/pets",
      "bytes": 397,
      "approxTokens": 100
    },
    {
      "name": "showPetById",
      "operationId": "showPetById",
      "access": "read",
      "method": "GET",
      "path": "/pets/{petId}",
      "bytes": 390,
      "approxTokens": 98
    }
  ],
  "toolMode": "direct",
  "searchable": [],
  "modes": [
    {
      "mode": "direct",
      "inUse": true,
      "available": true,
      "tools": 2,
      "bytes": 787,
      "approxTokens": 198
    },
    {
      "mode": "search",
      "inUse": false,
      "available": true,
      "tools": 3,
      "bytes": 1992,
      "approxTokens": 499
    }
  ],
  "toolList": {
    "bytes": 787,
    "approxTokens": 198,
    "maxToolTokens": 10000,
    "overLimit": false
  },
  "notExposed": [
    {
      "operationId": "deletePet",
      "reason": "write-not-allowed"
    }
  ],
  "warnings": [],
  "errors": []
}
```

`toolList.overLimit` is `true` when the estimate is above `maxToolTokens`. `modes` has the size of
the list in each mode; with `tools.mode: search`, `searchable` lists the operations behind
`call_operation`, and a search tool's entry in `tools` has no `operationId`, `method`, or `path`. Warnings and errors still
go to stderr as text, and are also in `warnings` and `errors`, each with a `code` that does not
change between releases. If the configuration is invalid, the exit status is 1 and stdout is
`{"ok": false, ...}` with one error per problem. `init`, `operations`, `fetch` and `refresh` print
the same format: see [JSON output for scripts and tools](../json-output.md).

For example, to fail a CI job when the list grows past a budget (with [jq](https://jqlang.org/)):

```sh
npx instant-mcp validate --json --max-tool-tokens 4000 --config instant-mcp.yaml | jq -e '.toolList.overLimit | not'
```

### 3. Run a tool call by hand

`validate` does not contact the API, so it cannot tell you that the base URL, the credential, or
the arguments are right. For that, call a tool yourself. Pick a read.

With the [MCP Inspector](https://github.com/modelcontextprotocol/inspector), which is a separate
tool that `npx` downloads:

```sh
npx @modelcontextprotocol/inspector --cli -e PETSTORE_TOKEN=example-token \
  --method tools/call --tool-name showPetById --tool-arg petId=2 \
  -- npx instant-mcp serve -c instant-mcp/examples/petstore/instant-mcp.yaml
```

Two details: the Inspector passes the server only the variables given with `-e`, not your shell's
environment, and it has a `--config` option of its own, so write `-c` for the server's. To see the tools
as the agent receives them, with descriptions and argument schemas, use `--method tools/list` and
leave out the `--tool-` options.

Without any other tool, you can write the MCP messages to the server yourself (macOS, Linux, WSL,
or Git Bash):

```sh
(
  echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"by-hand","version":"0"}}}'
  echo '{"jsonrpc":"2.0","method":"notifications/initialized"}'
  echo '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"showPetById","arguments":{"petId":"2"}}}'
  sleep 5
) | PETSTORE_TOKEN=example-token npx instant-mcp serve --config instant-mcp/examples/petstore/instant-mcp.yaml
```

The `sleep` keeps the connection open until the answer arrives; the server exits when its input
closes. Replace the third line with `{"jsonrpc":"2.0","id":2,"method":"tools/list"}` to list the
tools.

### 4. Check that a token can be obtained

Only for the OAuth types and `type: login`. With `credentials.type: oauth2-client-credentials` or `oauth2-jwt-bearer`, `validate --check-credentials` asks the
token endpoint for a token, which is the one network request `validate` makes, and exits 1 when
none is given. See
[Call an API that issues short-lived tokens](use-oauth-client-credentials.md#3-check-that-a-token-is-given).

With `credentials.type: oauth2-refresh-token` it renews the sign-in once and keeps the new tokens in
the store, so set the store's key too.

With `credentials.type: login` it signs in once, and logs out again if the configuration has
`logout`. **It counts as a login attempt**, so do not repeat it with a wrong password: see
[Call an API that you sign in to with a password](sign-in-with-a-login-call.md#3-check-the-login-once).

## Check it worked

The call prints the tool result, which is what the agent would receive: the HTTP status line, the
content type, and the body.

```text
HTTP 200 OK
Content-Type: application/json

{"id":2,"name":"Tom","tag":"cat"}
```

(Both commands print it as JSON: this text is the `text` field of the result, with line breaks
written as `\n`.) The server also prints one log line for the call on stderr; see
[Read the logs](read-the-logs.md).

A result that starts with `Error (...)` or with a status that is not 2xx is a tool error. The
agent sees the same text. Look it up in [Fix common errors](fix-common-errors.md#tool-errors).

## Related

- [Getting started, step 3](../getting-started.md#3-check-the-configuration)
- [Environment-variable overrides](../configuration.md#environment-variable-overrides)
