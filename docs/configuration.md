# Runtime configuration (version 1)

Instant MCP reads one configuration file in YAML (`.yaml`, `.yml`) or JSON (`.json`). The file is validated in full before anything runs. Validation reports every problem at once, each with the path to the field (for example `api.baseUrl` or `operations["pets.create"].allowWrite`). Error messages name fields and rules only. They never repeat configuration values, so a secret pasted in the wrong place does not end up in the output or in logs.

## Example

```yaml
version: 1

api:
  # Local OpenAPI document. A relative path is resolved from this file's directory.
  openapi: ./petstore.yaml
  # Optional. Where the document was downloaded from, and the hash it must have.
  source:
    url: https://api.example.com/openapi.yaml
    sha256: 3f1c0d9a5b7e2c4f6a8b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f
  # The only upstream destination. http or https, optional port and base path.
  baseUrl: https://api.example.com/v1

# Allowlist keyed by operationId. Operations not listed here are never exposed.
operations:
  listPets: # read access only (allowWrite defaults to false)
  getPet: {}
  createPet:
    allowWrite: true # explicit opt-in for a non-safe operation

# Optional. A reference to the secret, never the secret itself.
credentials:
  type: bearer # sends "Authorization: Bearer <value>"
  env: PETSTORE_TOKEN

# Optional. Defaults shown.
http:
  timeoutMs: 30000
  maxResponseBytes: 5242880
  allowPrivateNetwork: false

# Optional. Defaults shown. host and port are used by the http transport only.
server:
  transport: stdio # or http
  host: 127.0.0.1
  port: 3000
```

## Fields

| Field                      | Required | Rules                                                                                                                                                                                                                       |
| -------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                  | yes      | Must be `1`.                                                                                                                                                                                                                |
| `api.openapi`              | yes      | Path to a local OpenAPI document. URLs are rejected. Relative paths resolve from the directory of the configuration file.                                                                                                   |
| `api.baseUrl`              | yes      | Absolute `http` or `https` URL: scheme, host, optional port, optional base path. No user info, query, or fragment. A trailing slash is removed.                                                                              |
| `api.maxDocumentBytes`     | no       | Largest OpenAPI document to load, in bytes. Integer from 1 to 67108864 (64 MiB). Default 5242880 (5 MiB). Raise it for large descriptions such as GitHub's or Stripe's. The `--max-document-bytes` option of `serve` and `validate` overrides it. |
| `api.source.url`           | with `api.source` | The `http` or `https` URL the document was downloaded from. No user info or fragment. Only `instant-mcp refresh` contacts it; `serve` and `validate` never do. |
| `api.source.sha256`        | no       | SHA-256 of the local document, as 64 hexadecimal characters. When set, `serve` and `validate` hash the file at `api.openapi` and stop if it differs. See [Downloading and pinning a description](#downloading-and-pinning-a-description). |
| `operations`               | yes      | Mapping of operationId to options; at least one entry. An empty entry (`listPets:`) or `{}` means read access only.                                                                                                         |
| `operations.<id>.allowWrite` | no     | `true` lets the operation use non-safe methods. Default `false`.                                                                                                                                                            |
| `credentials.type`         | no       | `bearer` (sends `Authorization: Bearer <value>`) or `header` (sends the value in `credentials.header`).                                                                                                                     |
| `credentials.env`          | with `credentials` | Name of the environment variable holding the secret. The variable must be set and non-empty when the configuration loads. Its value is read again when a request is made and never stored in the loaded configuration. |
| `credentials.header`       | with `type: header` | Header name, for example `X-API-Key`. Headers the HTTP client manages (`Host`, `Content-Length`, `Connection`, `Cookie`, and similar) are rejected.                                                       |
| `http.timeoutMs`           | no       | Integer from 1 to 300000. Default 30000.                                                                                                                                                                                    |
| `http.maxResponseBytes`    | no       | Integer from 1 to 104857600 (100 MiB). Default 5242880 (5 MiB).                                                                                                                                                             |
| `http.allowPrivateNetwork` | no       | Default `false`. Set `true` only for a legitimate private API. It allows upstream addresses that are private, loopback, or link-local.                                                                                      |
| `server.transport`         | no       | `stdio` (default) or `http`. The `--transport` option of `serve` overrides it. See [Serving over HTTP](#serving-over-http).                                                                                                  |
| `server.host`              | no       | Address the HTTP transport listens on. Default `127.0.0.1`. Must be a loopback address (`127.0.0.1`, `::1`, or `localhost`); anything else stops `serve`. The `--host` option overrides it.                                 |
| `server.port`              | no       | Port the HTTP transport listens on. Integer from 0 to 65535; `0` picks a free port. Default `3000`. The `PORT` environment variable overrides it, and the `--port` option overrides both.                                    |

Fields not listed above are rejected. Because of that, a secret placed inline (for example `credentials.value` or `token`) causes an error instead of being ignored.

### How the allowlist becomes tools

- Each allowlisted operationId must exist in the OpenAPI document. An operationId that is missing (or that was skipped while loading the document) stops startup with an error that names it.
- An allowlisted operation becomes one MCP tool named after its operationId. Allowlist entries use the operationId exactly as the document writes it. The tool name is the operationId with every character outside `A-Z a-z 0-9 _ - .` replaced by `_`, cut to 128 characters: `repos/list-for-org` becomes the tool `repos_list-for-org`. If two allowlisted operationIds give the same tool name, startup fails with an error naming both; allowlist only one of them. Its arguments are the operation's path, query, and header parameters, plus `body` for a JSON request body. When two parameters in different locations share a name, both are renamed `<in>.<name>` (for example `path.id` and `query.id`). There is never an argument for the upstream URL or host.
- Write operations (any method other than GET, HEAD, or OPTIONS) are left out unless their entry sets `allowWrite: true`. The same check runs again on every call, so a write cannot be invoked by naming it directly.
- Tool annotations such as `readOnlyHint` and `destructiveHint` come from the HTTP method. They are hints for clients and do not grant or deny anything.

## Environment-variable overrides

These variables replace the matching value in the file. The result is then validated the same way as the file. Empty variables are ignored.

| Variable                              | Overrides               |
| ------------------------------------- | ----------------------- |
| `INSTANT_MCP_BASE_URL`                | `api.baseUrl`           |
| `INSTANT_MCP_HTTP_TIMEOUT_MS`         | `http.timeoutMs`        |
| `INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES` | `http.maxResponseBytes` |

The operation allowlist, `allowWrite`, credentials, `allowPrivateNetwork`, `api.openapi`, and `api.source` cannot be overridden from the environment. They change what an agent can reach, so they have to be set in the reviewed configuration file.

## How upstream requests are made

- Every request goes to `api.baseUrl` plus the operation's path template. Tool arguments fill in path, query, and header parameters and the JSON body; they cannot change the scheme, host, port, or base path. Path values containing `/`, `\`, or `..` are rejected.
- `http.timeoutMs` covers the whole exchange, including reading the body. A body longer than `http.maxResponseBytes` is cut off and the tool result says so.
- Before connecting, the runtime resolves the host name and refuses private, loopback, link-local, cloud-metadata, and other reserved addresses unless `http.allowPrivateNetwork` is `true`. This is checked for every connection, including after a redirect.
- Redirects are followed (at most 5) only when they stay on the same origin and under the base path. Any other redirect is refused.
- Requests are never retried.
- Non-2xx responses are returned to the agent as tool errors. Credentials, request headers, and bodies are not logged.

## Serving over HTTP

`serve` speaks MCP over stdio by default: the client starts the process. With `--transport http` (or `server.transport: http`) it listens for [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http) instead, for clients that add a server by URL. The tools, the allowlist, and the way upstream requests are made are the same over both transports.

```sh
instant-mcp serve --config instant-mcp.yaml --transport http
# instant-mcp serve: serving 3 tool(s) over http at http://127.0.0.1:3000/mcp
```

| Setting   | Command line  | Environment | File               | Default     |
| --------- | ------------- | ----------- | ------------------ | ----------- |
| Transport | `--transport` |             | `server.transport` | `stdio`     |
| Host      | `--host`      |             | `server.host`      | `127.0.0.1` |
| Port      | `--port`      | `PORT`      | `server.port`      | `3000`      |

The command line wins over the environment, which wins over the file. `--host` and `--port` are errors when the transport is stdio; `PORT` is ignored there.

### Endpoints

| Request        | Answer                                                                                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /mcp`    | MCP. Each request is answered with one JSON response.                                                                                                                   |
| `GET /healthz` | `200` with `{"status":"ok","version":"...","tools":N}`. It is answered from memory and never contacts the upstream API, so it stays `200` when the API is unreachable. |
| Anything else  | `404`. `GET` and `DELETE` on `/mcp` are `405`.                                                                                                                          |

The server is stateless. It keeps no session between requests and opens no server-to-client stream, so any request can be answered by any instance, and an instance can be stopped between requests. The legacy HTTP+SSE transport is not supported.

### Loopback only

**The HTTP transport has no inbound authentication yet, so it only listens on a loopback address.** The process holds the upstream credential; anyone who can reach the port can call the tools with it. `serve` therefore refuses any other address, including `0.0.0.0`, and exits 1:

```text
instant-mcp serve: refusing to listen on 0.0.0.0: without inbound authentication the HTTP transport only binds to a loopback address (127.0.0.1, ::1 or localhost), because anyone who can reach the port could use the upstream credential. There is no option to turn this off.
```

There is no option that turns this off. Inbound authentication is tracked in [#33](https://github.com/AIProductLabs/instant-mcp/issues/33) and [#34](https://github.com/AIProductLabs/instant-mcp/issues/34); until then the HTTP transport is for clients on the same machine. The server does not terminate TLS. When it can be exposed, put it behind a reverse proxy or a host that provides HTTPS.

### Request checks and limits

- **`Host` and `Origin`.** A web page on another site can make a browser send requests to `127.0.0.1` (DNS rebinding). Every request, including `/healthz`, must carry a `Host` header naming `localhost`, `127.0.0.1`, `[::1]`, or the address the server listens on, with any port. If an `Origin` header is present it must name one of those hosts too. Anything else is answered `403`.
- **Body size.** A request body larger than 4 MiB is answered `413`.
- **Time.** A request that has no response after `http.timeoutMs` plus 5 seconds is answered `504`. The time is counted from the arrival of the request, so it includes the time its body takes to arrive. A tool call that is running at that point is cancelled, and so is one whose client disconnects. A client that takes more than 30 seconds to send its request is disconnected.

### Logs

Logs go to stderr, as over stdio: one JSON line per tool call, with the same fields plus `requestId`. The same id is returned to the client in the `X-Request-Id` response header. Request headers and bodies are never logged. See [Read the logs](how-to/read-the-logs.md).

### Shutdown

On `SIGTERM` or `SIGINT` the server stops accepting connections and lets requests in flight finish. Requests still running after 10 seconds are closed and their upstream requests are cancelled, so nothing keeps the process running. The process then exits 0.

## Downloading and pinning a description

`api.openapi` is always a local file. `serve` and `validate` never use the network to load a description, so the operations an agent can call are decided by a file you have reviewed, and that file cannot change underneath you. Two commands download a description when you ask for it, and `api.source` records what was downloaded.

### `instant-mcp init <url-or-file>`

`init` writes a whole configuration: it downloads the description the way `fetch` does (same checks, same limits), saves it next to the new `instant-mcp.yaml`, and records `api.source.url` and `api.source.sha256`. It selects read operations only and never writes a credential value. See [Start from an API URL](how-to/start-from-an-api-url.md).

### `instant-mcp fetch <url>`

```sh
npx instant-mcp fetch https://api.weather.gov/openapi.json --out openapi.json
```

Downloads the document once, checks that it loads (the same loader and limits as `validate`), saves it, and prints its title, version, operation count, and SHA-256, followed by the `source` block to paste under `api`. If the document does not load, nothing is saved.

| Option                       | Meaning                                                                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-o`, `--out <file>`         | Where to save it. Default: the file name in the URL when it ends in `.json`, `.yaml`, or `.yml`; otherwise `openapi.json` or `openapi.yaml`, by content. A `.json` file is read as JSON, anything else as YAML. |
| `--force`                    | Replace the file if it already exists. Without it, an existing file is left alone and the command fails.                                                      |
| `--allow-private-network`    | Allow plain `http`, and private, loopback, and link-local addresses. For a description served on your own machine or network.                                 |
| `--max-document-bytes <n>`   | Largest document to download. Default 5242880 (5 MiB), at most 67108864 (64 MiB).                                                                             |

### The pin

When `api.source.sha256` is set, `validate` and `serve` compute the SHA-256 of the file at `api.openapi` and exit with status 1 if it differs. The message names the expected and the actual hash. The hash is taken over the bytes of the file, so any edit changes it, including reformatting. If you edit the file on purpose, review the change and put the new hash in the configuration.

`api.source.url` without `sha256` records where the file came from but checks nothing.

### `instant-mcp refresh --config <file>`

```sh
npx instant-mcp refresh --config instant-mcp.yaml          # show what changed
npx instant-mcp refresh --config instant-mcp.yaml --write  # save it
```

Downloads `api.source.url` again and compares it with the local file.

- If the document is the same, it says so and writes nothing.
- If it changed, it prints the operationIds that were added, removed, or changed method or path, and lists the allowlisted operations among the removed and changed ones. Other changes (parameters, schemas, descriptions) change the hash but are not listed; compare the files to see them.
- Nothing is written without `--write`. With `--write`, the new document replaces the local file and `api.source.sha256` is set in the configuration file. In a YAML configuration, comments and layout are kept. A JSON configuration is rewritten with two-space indentation.
- If the new document does not load, nothing is written.
- A file that is replaced keeps its permission bits. The same holds for `fetch --force`.
- `refresh` does not change the allowlist. If an allowlisted operation was removed, `validate` fails until you remove or replace the entry.
- `refresh` does not read the upstream credential, so `credentials.env` does not have to be set.

`refresh` takes `--allow-private-network` and `--max-document-bytes` with the same meaning as `fetch`. Without `--max-document-bytes`, the limit is `api.maxDocumentBytes`. The time limit is `http.timeoutMs`; for `fetch` it is 30 seconds.

### How a description is downloaded

- Only `https` URLs are accepted. Plain `http` is accepted only together with `--allow-private-network`.
- The host name is resolved and private, loopback, link-local, cloud-metadata, and other reserved addresses are refused unless `--allow-private-network` is given. The check runs on the address that is connected to, for every connection, including after a redirect. `http.allowPrivateNetwork` in the configuration applies to API calls only; it does not allow a private download address.
- At most 5 redirects are followed. A redirect may go to another host (descriptions are often served from a CDN), but each target must pass the same scheme and address checks.
- The download stops as soon as the body is longer than the size limit, and the command fails.
- No credentials are sent: no `Authorization` header, no cookies, and not the credential named in `credentials`. A description that needs authentication to download has to be downloaded another way and saved as a local file.
- The request is not retried, and proxy environment variables are ignored.
