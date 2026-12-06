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
instant-mcp validate: warning: GET /health skipped: no operationId
Configuration: /path/to/instant-mcp/examples/petstore/instant-mcp.yaml
API: Petstore 1.0.0
Upstream: http://127.0.0.1:4010/v1

Tools (2):
  listPets     read   GET /pets
  showPetById  read   GET /pets/{petId}

Not exposed (1):
  deletePet: write operation; set allowWrite: true to expose it
```

### 2. Read the output

| Part            | What to check                                                                                                                                                                                                              |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Configuration` | It is the file you meant to check.                                                                                                                                                                                         |
| `Upstream`      | Every request goes to this address and nowhere else. Check the host, and that it is the environment you intend (test or production). `INSTANT_MCP_BASE_URL`, if set, has already been applied.                             |
| `Tools`         | The complete list the agent will see. `read` is GET, HEAD, or OPTIONS. `write` is anything else, and appears only for an entry with `allowWrite: true`. Anything you did not expect here should come out of the allowlist. |
| `Not exposed`   | Operations that are in the allowlist but are not served. Today the one reason is a write without `allowWrite: true`. Remove the entry, or opt in on purpose: [Allow a write operation safely](allow-a-write.md).           |
| `warning:`      | Printed to stderr; they do not fail the check. They name parts of the description that were skipped, such as an operation with no `operationId`. A skipped operation cannot be allowlisted.                                |

If anything is invalid, `validate` prints the problems to stderr instead and exits with status 1.
That makes it usable in a script or in CI:

```sh
npx instant-mcp validate --config instant-mcp.yaml && echo "configuration is valid"
```

The messages are explained in [Fix common errors](fix-common-errors.md).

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
