# Run from an API URL with no configuration file

**Goal:** add an API to an MCP client with one entry: the API's URL and, if it needs one, a token.
No `instant-mcp.yaml`.

`serve --api` is [`init`](start-from-an-api-url.md) into a cache, then `serve`. It exposes read
operations only, over stdio. When you want a write operation, an HTTP listener, or a file you can
review and commit, move to a configuration file (step 5).

## Steps

### 1. Add the entry to your client

An API that needs no token:

```json
{
  "mcpServers": {
    "weather": {
      "command": "npx",
      "args": [
        "-y", "instant-mcp", "serve", "--api", "https://api.weather.gov",
        "--operations", "point,gridpoint_forecast,alerts_active_area"
      ]
    }
  }
}
```

An API that needs a token:

```json
{
  "mcpServers": {
    "example": {
      "command": "npx",
      "args": ["-y", "instant-mcp", "serve", "--api", "https://api.example.com"],
      "env": { "INSTANT_MCP_TOKEN": "..." }
    }
  }
}
```

`--api` takes what `init` takes: an API base URL, the URL of an OpenAPI document, or a local
OpenAPI file (a file also needs `--base-url` unless it has an absolute `servers` entry).

### 2. Know what the first start does

1. **Finds and downloads the description,** with the rules of
   [`init`](start-from-an-api-url.md) and
   [`fetch`](../configuration.md#how-a-description-is-downloaded): https only, no credentials sent,
   private addresses refused, a size limit.
2. **Pins it.** The document and its SHA-256 are saved in a per-user cache directory, one entry per
   URL. Later starts read that copy and make **no network request at startup**, so the tools do not
   change because the API's description changed. `--refresh` downloads it again and uses the new
   copy. A cached document that no longer has its recorded hash stops startup.
3. **Builds the configuration** from the pinned description and the arguments in the entry, with
   the code `init` uses. The result is also saved in the cache entry as `instant-mcp.yaml`, for
   you to look at; the server runs from the arguments, not from that file.

The cache is `$XDG_CACHE_HOME/instant-mcp` or `~/.cache/instant-mcp` on Linux,
`~/Library/Caches/instant-mcp` on macOS, and `%LOCALAPPDATA%\instant-mcp\Cache` on Windows. Set
`INSTANT_MCP_CACHE_DIR` to use another directory. It holds descriptions and generated
configurations, never a token value. Deleting it is safe: the next start downloads again.

### 3. Choose the operations, if the API is large

Only read operations (GET, HEAD, OPTIONS, QUERY) are exposed. If the API has at most 20 of them
(`--max-operations`), all are. If it has more, the server does not start and prints how to narrow
it. It does not pick a subset for you:

```text
instant-mcp serve: the API has 71 read operations, more than the limit of 20 (--max-operations), and serve --api does not pick a subset for you.

Read operations (71):
  alerts_query                     GET /alerts
  alerts_active                    GET /alerts/active
  ...

Narrow it in the arguments:
  --operations <id>,<id>,<id>
  --tag <name>              (may be repeated)
or create a configuration file you can edit:
  instant-mcp init https://api.weather.gov
```

When the description has tags, the message lists the tags with their operation counts instead of
the operationIds. A write operation named in `--operations` is an error.

### 4. Give it the token, if the API needs one

When the description declares a bearer token (or OAuth, which is sent as a bearer token) or an API
key, the value is read from `INSTANT_MCP_TOKEN`, or from the variable `--token-env`
names. Put it in the entry's `env`. It is read when a request is made and is never written to the
cache or the log.

When it declares HTTP Basic, that value is the password, and the username is read from
`INSTANT_MCP_USERNAME`, or from the variable `--username-env` names. Put both in `env`.

When the only way it declares is an API key in the query, the key is sent in the URL, where the API
and any proxy in between may log it. The server's log says so. With a header on offer too, the
header is used.

- If the operations you expose **require** the credential and the variable is not set, the server
  does not start and names the variable.
- The credential is sent the way the operations you expose take it. If the document's default is
  a bearer token but the operation you selected asks for an `X-API-Key` header, the value goes in
  that header. If the operations need different credentials, the server does not start, because
  one entry sends one credential: select operations that share one.
- If the description offers a credential without requiring it (the weather API accepts an API key
  but asks only for a `User-Agent`), the server starts without one and says so. Set the variable to
  send one.
- If the description declares no such scheme, `INSTANT_MCP_TOKEN` is not sent, and the log says so.
  `--token-env <NAME>` sends the variable as a bearer token anyway.
- If the description names a server on a **different origin** from the URL you gave and a
  credential would be sent there, the server does not start. Check the address and pass it as
  `--base-url <url>` to accept it.

### 5. Move to a file when you outgrow this

```sh
npx instant-mcp serve --api https://api.example.com --print-config > instant-mcp.yaml
```

`--print-config` writes the generated configuration to stdout and exits. It also saves a copy of
the description in the current directory (`openapi.json` or `openapi.yaml`), and the printed
configuration refers to that copy by its absolute path, with its URL and hash in `api.source`. The
file and its description are yours: `instant-mcp refresh --config instant-mcp.yaml --write` updates
your copy and never touches the cache. A file of that name that is a different document is not
replaced; run the command in another directory.

It needs no token and sends nothing to the API, so it also works where a start is refused for a
server on another origin (the notes on stderr say where calls and the credential would go). Review
the file, then point the client at it with `serve --config /absolute/path/instant-mcp.yaml`.
[`init`](start-from-an-api-url.md) with the same URL does the same in one step and adds the
operations it did not select as comments.

## An API on your own machine

Plain `http` and private or loopback addresses need `--allow-private-network`, for the download
and for the calls. With the [pet store setup](README.md#before-you-start) running:

```sh
INSTANT_MCP_TOKEN=example-token npx instant-mcp serve \
  --api http://127.0.0.1:4010/v1 --allow-private-network
```

## Check it worked

The server logs to stderr (in a client, the server's log):

```text
instant-mcp serve: API description: http://127.0.0.1:4010/v1/openapi.yaml (SHA-256 b41dd31a...; downloaded now and cached in /home/you/.cache/instant-mcp/8165...)
instant-mcp serve: serving 5 tool(s) over stdio
```

The tools are `listPets`, `showPetById`, `petOptions`, `petExists` and `get_health` (an id made for
an operation that has none); `deletePet` and the other
writes are not tools. Stop the pet store and start the server again: it starts, and the first line
ends with `from the cache in ...; --refresh downloads it again`.

## What stays the same, and what differs

- The [safety rules](../getting-started.md#safety-notes) are the ones a configuration file gets:
  the allowlist, origin pinning, the private-network guard, argument validation and redaction.
- With a configuration file, nothing that decides exposure can come from the command line or the
  environment. Here there is no file, so it comes from the arguments in the client entry, which
  you wrote: `--operations`, `--tag`, `--max-operations`, `--base-url`, `--token-env` and
  `--allow-private-network`. These flags are refused together with `--config`, and `--api` is
  refused together with `--config`.
- Writes cannot be enabled in this mode. `allowWrite: true` exists only in a configuration file.
- It serves over stdio only. `--transport http` needs a configuration file.

## Versions

`serve --api` is not in `instant-mcp` 0.3.0; it is in the release after it. The commands and
output on this page are from a build of the change that added it.

## Related

- [Start from an API URL](start-from-an-api-url.md): the same steps, written to a file.
- [Choose which operations to expose](choose-operations.md)
- [Fix common errors](fix-common-errors.md)
