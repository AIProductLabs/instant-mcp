# Runtime configuration (version 1)

Instant MCP reads one configuration file in YAML (`.yaml`, `.yml`) or JSON (`.json`). The file is validated in full before anything runs. Validation reports every problem at once, each with the path to the field (for example `api.baseUrl` or `operations["pets.create"].allowWrite`). Error messages name fields and rules only. They never repeat configuration values, so a secret pasted in the wrong place does not end up in the output or in logs.

## Example

```yaml
version: 1

api:
  # Local OpenAPI document. A relative path is resolved from this file's directory.
  openapi: ./petstore.yaml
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
```

## Fields

| Field                      | Required | Rules                                                                                                                                                                                                                       |
| -------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                  | yes      | Must be `1`.                                                                                                                                                                                                                |
| `api.openapi`              | yes      | Path to a local OpenAPI document. URLs are rejected. Relative paths resolve from the directory of the configuration file.                                                                                                   |
| `api.baseUrl`              | yes      | Absolute `http` or `https` URL: scheme, host, optional port, optional base path. No user info, query, or fragment. A trailing slash is removed.                                                                              |
| `api.maxDocumentBytes`     | no       | Largest OpenAPI document to load, in bytes. Integer from 1 to 67108864 (64 MiB). Default 5242880 (5 MiB). Raise it for large descriptions such as GitHub's or Stripe's. The `--max-document-bytes` option of `serve` and `validate` overrides it. |
| `operations`               | yes      | Mapping of operationId to options; at least one entry. An empty entry (`listPets:`) or `{}` means read access only.                                                                                                         |
| `operations.<id>.allowWrite` | no     | `true` lets the operation use non-safe methods. Default `false`.                                                                                                                                                            |
| `credentials.type`         | no       | `bearer` (sends `Authorization: Bearer <value>`) or `header` (sends the value in `credentials.header`).                                                                                                                     |
| `credentials.env`          | with `credentials` | Name of the environment variable holding the secret. The variable must be set and non-empty when the configuration loads. Its value is read again when a request is made and never stored in the loaded configuration. |
| `credentials.header`       | with `type: header` | Header name, for example `X-API-Key`. Headers the HTTP client manages (`Host`, `Content-Length`, `Connection`, `Cookie`, and similar) are rejected.                                                       |
| `http.timeoutMs`           | no       | Integer from 1 to 300000. Default 30000.                                                                                                                                                                                    |
| `http.maxResponseBytes`    | no       | Integer from 1 to 104857600 (100 MiB). Default 5242880 (5 MiB).                                                                                                                                                             |
| `http.allowPrivateNetwork` | no       | Default `false`. Set `true` only for a legitimate private API. It allows upstream addresses that are private, loopback, or link-local.                                                                                      |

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

The operation allowlist, `allowWrite`, credentials, and `allowPrivateNetwork` cannot be overridden from the environment. They change what an agent can reach, so they have to be set in the reviewed configuration file.

## How upstream requests are made

- Every request goes to `api.baseUrl` plus the operation's path template. Tool arguments fill in path, query, and header parameters and the JSON body; they cannot change the scheme, host, port, or base path. Path values containing `/`, `\`, or `..` are rejected.
- `http.timeoutMs` covers the whole exchange, including reading the body. A body longer than `http.maxResponseBytes` is cut off and the tool result says so.
- Before connecting, the runtime resolves the host name and refuses private, loopback, link-local, cloud-metadata, and other reserved addresses unless `http.allowPrivateNetwork` is `true`. This is checked for every connection, including after a redirect.
- Redirects are followed (at most 5) only when they stay on the same origin and under the base path. Any other redirect is refused.
- Requests are never retried.
- Non-2xx responses are returned to the agent as tool errors. Credentials, request headers, and bodies are not logged.
