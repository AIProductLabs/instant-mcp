# Allow a write operation safely

**Goal:** let the agent call one operation that changes something, and try it first where it can do
no harm.

A write is any operation whose method is not GET, HEAD, OPTIONS, or QUERY. Listing a write in the
allowlist is not enough: it stays hidden until its entry also sets `allowWrite: true`. The opt-in
is per operation, so allowing one write allows no other.

The examples use the [pet store setup](README.md#before-you-start).

## Steps

### 1. Opt in for that one operation

In `instant-mcp/examples/petstore/instant-mcp.yaml`, `deletePet` is listed without the opt-in.
Change its entry:

```yaml
operations:
  listPets:
  showPetById: {}
  deletePet:
    allowWrite: true
```

### 2. See what the agent will see

```sh
PETSTORE_TOKEN=example-token npx instant-mcp validate --config instant-mcp/examples/petstore/instant-mcp.yaml
```

```text
Tools (3):                                  bytes  approx. tokens
  deletePet    write  DELETE /pets/{petId}    350              88
  listPets     read   GET /pets               397             100
  showPetById  read   GET /pets/{petId}       390              98
                                     total   1137             286
```

`deletePet` has moved from "Not exposed" to "Tools", marked `write`. The agent receives it as a
tool like the others, with the description and arguments from the API description, plus hints taken
from the HTTP method:

```json
"annotations": {
  "readOnlyHint": false,
  "destructiveHint": true,
  "idempotentHint": true,
  "openWorldHint": true
}
```

`destructiveHint` is true for PUT, PATCH, and DELETE, and false for POST. Many clients use these
hints to ask you before a write runs. They are hints only: whether your client asks is the client's
setting, not something the configuration controls. Assume that an agent with the tool can call it
at any time, with any arguments the schema accepts.

When people sign in with OAuth, everyone who signs in can call the tool. To limit that to some of
them, see [A separate scope for write tools](sign-in-with-oauth.md#a-separate-scope-for-write-tools).

### 3. Test it without side effects

Instant MCP has no dry-run mode: a call to a write tool sends the request. To try one safely, send
it somewhere that is not production.

- **A test environment of the API.** Keep the configuration as it is and replace the base URL for
  one run with the `INSTANT_MCP_BASE_URL` environment variable:

  ```sh
  INSTANT_MCP_BASE_URL=https://staging.example.com/v1 MY_API_TOKEN=... npx instant-mcp validate --config instant-mcp.yaml
  ```

  The `Upstream:` line shows the address in use. Set the same variable for the `serve` run you
  test with, and use a credential for the test environment.

- **A stand-in on your own machine.** The pet store mock answers every request it does not know,
  including `DELETE`, with 404 and changes nothing, so it is safe to call. For your own API, a
  mock server generated from its description does the same job. A stand-in on your machine needs
  `http.allowPrivateNetwork: true`, which cannot be set from the environment; put it in a copy of
  the configuration that you use only for testing. See
  [Use an API on your own network](private-network.md).

Then call the tool by hand, as in
[Check a configuration](check-a-configuration.md#3-run-a-tool-call-by-hand):

```sh
npx @modelcontextprotocol/inspector --cli -e PETSTORE_TOKEN=example-token \
  --method tools/call --tool-name deletePet --tool-arg petId=1 \
  -- npx instant-mcp serve -c instant-mcp/examples/petstore/instant-mcp.yaml
```

Arguments are checked against the operation's schema before anything is sent. A call with a missing
or wrong argument is refused with `Error (invalid-arguments)` and makes no request.

## Check it worked

The server's log line shows the request that was made: the method, and the path with the argument
filled in.

```text
{"event":"tool-call","operationId":"deletePet","durationMs":22,"method":"DELETE","path":"/v1/pets/1","status":404,"outcome":"http-error","responseBytes":21,"truncated":false}
```

Against the mock the status is 404, because the mock has no delete. Against a real test
environment, expect the API's success status, and check there that the change happened.

To confirm the opt-in is what allows it, remove `allowWrite: true` and run the same call. The tool
is gone from the list, so the Inspector stops with `Tool 'deletePet' not found on server.` A client
that sends the call anyway is refused by the server before any request:

```text
MCP error -32602: unknown tool "deletePet"
```

When you are done, point the client at the production configuration and check `Upstream:` once
more with `validate`.

## Related

- [How the allowlist becomes tools](../configuration.md#how-the-allowlist-becomes-tools)
- [Safety notes](../getting-started.md#safety-notes)
