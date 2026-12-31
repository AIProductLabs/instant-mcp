# JSON output for scripts and tools

A program that drives Instant MCP (a setup script, a CI job, a web page that lets someone pick operations before deploying) should not read the text the commands print for a person: that text changes between releases. These commands take `--json` and then print one JSON document in one format:

| Command      | What the document holds                                                                 |
| ------------ | --------------------------------------------------------------------------------------- |
| `operations` | Every operation of an API, to choose from. Writes nothing.                              |
| `init`       | The files written (or, with `--dry-run`, that would be), what was selected and why not the rest, and the configuration's text. |
| `presets`    | The presets `init` takes by name. |
| `validate`   | The tools a configuration exposes and what they cost.                                   |
| `fetch`      | The saved path, the URL, the SHA-256 and the size.                                      |
| `refresh`    | Whether the document changed, the old and new SHA-256, and the operations added, removed and changed. |
| `import postman`, `import insomnia`, `import bruno`, `import curl`, `import har` | The file written, the hosts, and what of the collection, command or session was left out or is to be checked, each with a code. |

`serve` is not one of them: it already logs one JSON line per tool call (see [Read the logs](how-to/read-the-logs.md)). `stats --json` prints its own report and is described in [See which tools are used](how-to/see-which-tools-are-used.md).

## The format

```json
{
  "ok": true,
  "command": "fetch",
  "path": "/work/openapi.json",
  "url": "https://api.weather.gov/openapi.json",
  "sha256": "0e2f7a9579e26062da8011de3a93d431beb57acfa611b986963ea522660d06d8",
  "bytes": 125225,
  "api": { "title": "weather.gov API", "version": "3.15.0", "format": "OpenAPI 3.1" },
  "operations": 71,
  "warnings": [],
  "errors": []
}
```

| Field      | Meaning                                                                                                   |
| ---------- | --------------------------------------------------------------------------------------------------------- |
| `ok`       | `true` when the command did what it was asked. `false` exactly when `errors` is not empty.                |
| `command`  | The command that ran. Absent only when the arguments named no command.                                    |
| `errors`   | A list of `{ "code", "message" }`. Empty when `ok` is `true`.                                             |
| `warnings` | A list of `{ "code", "message" }`: things that did not stop the command. May be non-empty when `ok` is `true`. |
| the rest   | The command's result, described per command below.                                                        |

The rules a reader can rely on:

- **stdout holds exactly one JSON document, also on failure.** Nothing else is written to stdout. `--help` is the exception: it prints help.
- **Exit statuses are the same as without `--json`:** 0 when the command succeeded, 1 when it failed, 2 when the arguments were wrong. `ok` is `true` exactly when the status is 0.
- **stderr is the same as without `--json`:** the messages a person would read. Every error and warning among them is also in `errors` or `warnings`, so a program does not need stderr.
- **A `code` does not change.** Decide on `code`, show `message`. The wording of a message may change in any release.
- **Fields are only added within a major version.** A field is not removed, renamed, or given another type, and a code keeps its meaning. A reader must ignore fields and codes it does not know. (Instant MCP is before 1.0; this rule holds from the release that introduced the format.)
- **On failure the result fields may be missing.** When `ok` is `false`, read `errors` first. A command that failed part of the way keeps what it had worked out: `init` that selected nothing still reports the file it wrote.
- **No credential value is in any output.** The commands do not read one. A credential appears as the name of an environment variable or of a keychain entry, a type (`bearer`, `header`, `query`, `cookie` or `basic`) and the name of a header, query parameter or cookie, and for an OAuth 2.0 client credentials flow the token endpoint and scopes the description declares.
- **Text from the API description is cleaned** as it is in the text output and in tool metadata: titles, summaries and tags are single lines without control, zero-width, direction-changing or Unicode tag characters, cut to a bounded length. They are still untrusted text: escape them before putting them in a page.

The format is described by a JSON Schema, [`schema/cli-output.v1.schema.json`](../schema/cli-output.v1.schema.json), which is also in the npm package at `node_modules/instant-mcp/schema/cli-output.v1.schema.json`. The tests check the output of every command against it.

## `operations <url-or-file> --json`

Lists every operation so that a person can choose, without writing any file. The argument is what `init` takes (an API base URL, the URL of an OpenAPI document, or a local file) and the description is found, downloaded and checked by the same code: https only, no credentials sent, private addresses refused unless `--allow-private-network`, a size limit (`--max-document-bytes`). `--base-url` says where the API is served when the document does not.

```sh
npx instant-mcp operations https://api.weather.gov --json
```

```json
{
  "ok": true,
  "command": "operations",
  "api": { "title": "weather.gov API", "version": "3.15.0", "format": "OpenAPI 3.1" },
  "document": {
    "url": "https://api.weather.gov/openapi.json",
    "sha256": "0e2f7a9579e26062da8011de3a93d431beb57acfa611b986963ea522660d06d8",
    "bytes": 125225
  },
  "baseUrl": "https://api.weather.gov",
  "baseUrlFrom": "servers",
  "credential": {
    "scheme": "apiKeyAuth",
    "kind": "API key in the API-Key header",
    "type": "header",
    "header": "API-Key",
    "required": false
  },
  "securitySchemes": [
    { "name": "apiKeyAuth", "kind": "API key in the API-Key header", "supported": true }
  ],
  "counts": { "operations": 71, "read": 71, "write": 0 },
  "operations": [
    {
      "operationId": "alerts_query",
      "toolName": "alerts_query",
      "method": "GET",
      "path": "/alerts",
      "tags": [],
      "summary": null,
      "access": "read",
      "exposable": true,
      "bytes": 5068,
      "approxTokens": 1267
    }
  ],
  "warnings": [],
  "errors": []
}
```

(The example shows one of the 71 operations.)

| Field | Meaning |
| ----- | ------- |
| `document` | `url` when the document was downloaded (the URL that answered), `path` when the argument was a file; its SHA-256 and size. |
| `baseUrl`, `baseUrlFrom` | The base URL `init` would use, and where it came from: `--base-url`, `servers` (the document) or `argument` (the URL given). Both `null` when it cannot be worked out, with the warning `base-url-unknown`; `init` then needs `--base-url`. |
| `credential` | How the API takes a credential, as the description declares it: the scheme's name, `type` (`bearer`, `header`, `query`, `cookie` or `basic`), and `header` for a header, `parameter` for a query parameter or `cookie` for a cookie. `required` is `true` when a read operation cannot be called without it, and `null` when the read operations need different credentials. `null` when the description declares no scheme Instant MCP can send. `clientCredentials.tokenUrl` is present when the scheme is OAuth 2.0 with a client credentials flow on an `https` token endpoint: `credentials.type: oauth2-client-credentials` can then obtain the token. `authorizationCode`, with `authorizationUrl` and `tokenUrl`, is present when it has no such flow and has an authorization code flow on `https` endpoints: a person can sign in with `credentials.type: oauth2-refresh-token`. `together` lists the schemes a read operation needs in one request, when there is one that does. |
| `securitySchemes` | Every scheme the description declares, and whether Instant MCP can send it. |
| `operations[].toolName` | The MCP tool name the operation gets: the operationId with every character outside `A-Z a-z 0-9 _ - .` replaced by `_`. |
| `operations[].madeId` | `true` when the description gives the operation no operationId and this one was [made from its method and path](configuration.md#operations-without-an-operationid). Absent otherwise. |
| `operations[].summary` | One line, or `null`. |
| `operations[].access` | `read` (GET, HEAD, OPTIONS, QUERY) or `write` (everything else). `init --operations` and `--tag` select reads only; a write is added to a configuration by hand, with `allowWrite: true`. |
| `operations[].exposable`, `reason` | `false` when no tool can be made from the operation, with the reason. Such an operation cannot be allowlisted. |
| `operations[].toolNameSharedWith` | Present when other operationIds get the same tool name: only one of them can be allowlisted. |
| `operations[].bytes`, `approxTokens` | The size of the tool's entry in the tool list an MCP client receives, and the estimate of the tokens it takes in an agent's context (bytes divided by 4, rounded up): the figures `validate` prints. `null` when `exposable` is `false`. |

Operations the loader skipped (an invalid operationId, a construct that cannot be sent) are not in the list; each is a warning with the loader's code and `operation`, the method and path.

## `init <url-or-file> --json`, and `--dry-run`

`init --dry-run` does everything except write: it finds and checks the description, works out the base URL, the selection and the credential, and builds the configuration. It fails where the real run would fail, as far as that can be seen without writing: a file in the way when `--force` was not given, a directory where a file would go, an output directory that cannot be created or written. (A disk that fills up, or a file that appears between the preview and the real run, is found only by the real run.) With `--json`, the configuration's text is in the output, so a program can show the result before applying it, then run the same command without `--dry-run`.

```sh
npx instant-mcp init https://api.weather.gov --operations point,alerts_active_area --dry-run --json
```

| Field | Meaning |
| ----- | ------- |
| `dryRun` | `true` with `--dry-run`. |
| `api`, `document`, `baseUrl`, `baseUrlFrom` | As for `operations`. `document.path` is where the description is, or would be saved. |
| `credential` | `state` is `written` (the configuration names the variable `env`), `commented` (the section is a comment, because no variable was named), `together` (a list for the `schemes`, which go in one request, is a comment), `incomplete` (an operation needs several credentials and one cannot be sent, so there is no section), `unsupported` (the description asks for `schemes` Instant MCP cannot send) or `none`. `unmet` is there when an operation needs more than is written: its `operation`, the `schemes` it needs and those `missing`. With `type`, and `header` or `parameter` where there is one. `env` is the variable's name, never its value. With `type: basic`, `usernameEnv` names the variable of the username, and `env` or `keychain` that of the password. With `--keychain`, `keychain` is the name of the keychain entry and there is no `env`. A `commented` credential has `clientCredentials` (`tokenUrl` and `scopes`) when the comment proposes `type: oauth2-client-credentials`, and `authorizationCode` (`authorizationUrl`, `tokenUrl` and `scopes`) when it proposes `type: oauth2-refresh-token`, which a person signs in to. |
| `selection` | `explicit` (`--operations` or `--tag`), `all-reads`, `over-limit` (more read operations than `--max-operations`; none selected) or `no-reads`. |
| `selected` | The operations in the allowlist: `operationId`, `toolName`, `method`, `path`. |
| `notSelected` | Every other operation, with `reason`: `write` (`init` never selects one), `over-limit`, or `not-chosen`. |
| `files` | `{ "kind", "path", "written" }` for the `configuration` and, when it was downloaded, the `description`. `written` is `false` with `--dry-run`. Empty when writing failed. |
| `configuration` | The text of the configuration file. |

### `init <preset> --json`

With the name of a [preset](how-to/start-from-a-preset.md), the document has the same fields, and:

| Field | Meaning |
| ----- | ------- |
| `preset` | `name` and `description`; `verified`, `true` when the downloaded description is the one the preset was checked against; `verifiedSha256`, the hash of that one. When `verified` is `false` there is a warning `preset-description-changed`, and `document.sha256`, which the configuration pins, is the downloaded one's. |
| `baseUrlFrom`, `selection` | Both `preset`. |
| `credential` | `state` is `written` when the preset names a variable (`env`, with `type`), `none` when the API needs no credential. |
| `notSelected` | `reason` is `write` or `not-chosen`. |

## `presets --json`

`presets` is a list of `{ "name", "description" }`, in name order. Nothing is downloaded.

When nothing is selected, `init` writes the configuration with every operation as a comment and exits 1, as without `--json`: `ok` is `false`, the error is `no-operations-selected`, and `files` says what was written.

## `validate --config <file> --json`

The fields `validate --json` has had since it was added (`configuration`, `api`, `upstream`, `tools`, `toolMode`, `searchable`, `modes`, `toolList`, `notExposed`) are unchanged and described in [Check a configuration](how-to/check-a-configuration.md#get-the-result-as-json). `ok`, `command`, `warnings` and `errors` were added, and an invalid configuration now prints `{"ok": false, ...}` with one error per problem where stdout used to be empty.

With `--check-credentials` the document has `credentials`: `checked` is `true` when a token was asked for and given, with `type` and `tokenUrl` (without its query), for `login` only `type` and, with `credentials.logout`, `logoutStatus` (the status the logout answered, or `null` without an answer), or, for `oauth2-refresh-token`, `provider`, its name; `false` when there was nothing to ask, for a `bearer`, `header`, `query`, `cookie`, `soap-header`, `basic`, `digest`, `aws-sigv4`, `wss-username` or `signed-jwt` credential or none. A token that is not given is the error `credential-unavailable`. No token is in the output.

With a private key in `credentials.jwt` the document has `signingKey`: `kind` (such as `RSA, 2048 bits`), `algorithm`, and `publicKeySha256`, the fingerprint of the public key in base64. None of them is secret.

## `fetch <url> --json`

`path` (where the document was saved), `url` (what was downloaded), `sha256`, `bytes`, `api`, and `operations`, the number of operations in the document. The example at the top of this page is a whole document.

## `import postman <file> --json`

```json
{
  "ok": true,
  "command": "import",
  "path": "/work/openapi.yaml",
  "api": { "title": "Pets", "version": "unversioned", "format": "OpenAPI 3.1" },
  "operations": 5,
  "hosts": [{ "host": "{{baseUrl}}", "requests": 5 }],
  "leftOut": [
    {
      "request": "Upload",
      "code": "multipart-body",
      "reason": "its body is a multipart form, which cannot be sent"
    }
  ],
  "dropped": [
    {
      "request": "List pets",
      "code": "credential-parameter",
      "reason": "the header X-Api-Key, which carries a credential"
    }
  ],
  "check": [],
  "scripts": 2,
  "authBlocks": 2,
  "warnings": [],
  "errors": []
}
```

| Field | Meaning |
| ----- | ------- |
| `path`, `api`, `operations` | The OpenAPI file that was written, its title, version and format, and the number of operations that can be loaded from it. One that cannot is a warning with the loader's code. |
| `hosts` | The hosts of the imported requests: `host`, as the collection writes it, and `requests`, the number imported. `host` is what `--host` takes. It is `null` when `--host` cannot name the host: the requests have none, or its name cannot be written down as it is, for example because it holds what may be a secret. |
| `leftOut` | The requests that are not in the file. |
| `dropped` | Parts of the imported requests that are not in the file. |
| `check` | What to look at in the file. What holds for every import is not repeated here: types are guessed, only path parameters are required, and names and descriptions may hold something private. |
| `scripts`, `authBlocks` | How many the collection has. No script was run, and neither is copied. |

An entry of `leftOut`, `dropped` or `check` is `{ "request", "code", "reason" }`. `request` is the request's name, cleaned and on one line; two requests can have the same one. A request has one entry for each thing there is to say.

| List | `code` | Meaning |
| ---- | ------ | ------- |
| `leftOut` | `no-url`, `dot-segment` | The request has no URL; its path has a `.` or `..` segment. |
| `leftOut` | `unreadable` | From Bruno: its file has a mistake, is a link, or holds no request. |
| `leftOut` | `not-http` | From Insomnia, Bruno or a HAR file: it is a gRPC, WebSocket or Socket.IO request. |
| `leftOut` | `other-host` | It goes to a host that `--host` does not name. |
| `leftOut` | `unsupported-method` | OpenAPI does not describe its method. |
| `leftOut` | `duplicate-request` | Another request with the same method and path was imported. |
| `leftOut` | `unsupported-body`, `multipart-body`, `file-body`, `graphql-request` | Its body is not JSON or a URL-encoded form; is a multipart form; is a file; is a GraphQL query. |
| `leftOut` | `secret-content-type` | Its `Content-Type` holds what may be a secret. |
| `dropped` | `credential-parameter` | A header or query parameter that carries a credential. |
| `dropped` | `unusable-name` | A parameter, field or property whose name cannot be used. |
| `dropped` | `read-request-body` | The body of a GET, HEAD or OPTIONS request. |
| `check` | `path-value-replaced` | A part of the path looked like an example value and is now a parameter. |
| `check` | `path-parameters-renamed` | The path parameters have the names another request to the same path gives them. |
| `check` | `credential-in-path`, `credential-in-body` | A path parameter, or a field of the body, looks like a credential. |
| `check` | `repeated-name` | A parameter or field is repeated in the request, and is in the file once. |
| `check` | `unknown-body-schema` | Nothing is known of the body, so any JSON is accepted. |
| `check` | `content-type-parameters` | The parameters of the `Content-Type` were not copied. |

On failure nothing was written. The errors `several-hosts` and `unknown-host` have `hosts`, the hosts to choose from, in the form above. With `no-operations`, `leftOut` says why for each request.

## `import insomnia <file> --json`

The fields and codes of `import postman`. `scripts` and `authBlocks` count the scripts and the `authentication` of requests, folders and the collection; one that is switched off or of type `none` is not counted. A variable is written `{{base_url}}` in `hosts`, for `{{ _.base_url }}` in Insomnia; `--host` takes both.

## `import bruno <path> --json`

The fields and codes of `import postman`. `scripts` counts the scripts and tests of requests, folders and the collection, and `authBlocks` their `auth`; one that is `none` or `inherit` is not counted.

## `import curl <file> --json`

The fields and codes of `import postman`. There is one request, called `the curl command` in every `request`. `hosts` has its host, `scripts` is `0`, and `authBlocks` is the number of options that sign in (`--user`, `--oauth2-bearer`): neither is copied. A credential in a header or a cookie is in `dropped`.

## `import har <file> --origin <origin> --json`

The fields and codes of `import postman`. A recorded request has no name: every `request` is its method and its path as it is in the file, such as `GET /orders/{orders_value}`. Requests to the same method and path are one operation, so `requests` in `hosts` can be more than `operations`, there is no `duplicate-request`, and an entry that would be repeated is there once. Requests to other origins, and those for pages, scripts, styles, images and fonts, are in no list. `scripts` and `authBlocks` are `0`; the headers and cookies that sign in are in `dropped`.

## `refresh --config <file> --json`

| Field | Meaning |
| ----- | ------- |
| `configuration`, `source`, `local` | The configuration file, `api.source.url`, and the file at `api.openapi`. |
| `changed` | The downloaded document differs from the local file. |
| `pinChanged` | `api.source.sha256` is not the hash of the downloaded document. |
| `sha256` | `old` (the local file; `null` when it cannot be read), `new` (the download), `pinned` (`api.source.sha256` before this run; `null` when not set). |
| `operations` | `before` and `after`: the number of operations. `before` is `null` when the local file does not load. |
| `added`, `removed` | Lists of `{ "operationId", "method", "path" }`. |
| `changedOperations` | Same operationId, different method or path: `{ "operationId", "before", "after" }`. |
| `affected` | Allowlisted operations among the removed and changed ones: `{ "operationId", "effect" }`. Review these before serving the new document. `newOperationId` is present when the configuration names the operation by a made id and the new document gives it this operationId: write it in place of the made one. |
| `compared` | `false` when the four lists are empty because nothing was compared: the document did not change, or the local file does not load. |
| `written` | The paths written. Empty without `--write`. |

## An MCP server as the upstream

The same commands, for an MCP server in place of an API ([configuration](configuration.md#an-mcp-server-as-the-upstream)). A tool of the server is listed as an operation with `kind: "mcp"` and without `method` and `path`.

### `operations --mcp <url> --json`

| Field | Meaning |
| ----- | ------- |
| `mcp` | `url`, `server` (the `name` and `version` the server gives itself, each as one cleaned line) and `protocolVersion`. |
| `snapshot` | `sha256` and `bytes` of the snapshot `init --mcp` would write for this list. |
| `counts` | `operations`, `read`, `write`, and `unusable`: the tools that cannot be listed in a configuration. |
| `operations` | One entry per tool, with the fields of `operations <url-or-file> --json`. `access` is the class `init --mcp` would write: `read` only when the server's own definition says `readOnlyHint: true`. `exposable` is `false`, with `reason`, for a tool that cannot be listed. |

### `init --mcp <url> --json`

`dryRun`, `mcp` and `counts` as above; `snapshot` with its `path` as well; `credential` (`state` is `none`, or `written` with `type: "bearer"` and `env` or `keychain`); `selected` (`operationId`, `toolName`, `kind`, `access`); `notSelected` (`operationId`, `kind`, and `reason`: `write`, `not-chosen` or `unusable`); `files` (`kind` is `snapshot` or `configuration`); and `configuration`, the text of the file. Selecting nothing is not a failure here: `ok` is `true`, and every tool is in the file as a comment.

### `refresh --config <file> --json`, with `api.mcp`

| Field | Meaning |
| ----- | ------- |
| `configuration`, `mcp`, `local` | The configuration file, the server (as above), and the snapshot file. |
| `changed`, `pinChanged`, `sha256`, `compared`, `written` | As for an API, for the snapshot and `api.mcp.sha256`. |
| `tools` | `before` and `after`: the number of tools. `before` is `null` when the local snapshot does not load. |
| `added`, `removed` | Lists of tool names. |
| `changedTools` | `{ "operationId", "fields", "listed" }`: which of `name`, `title`, `description`, `inputSchema`, `outputSchema`, `annotations` and `execution` changed, and whether the configuration lists the tool. |
| `affected` | The listed tools among them. `effect` is `removed`; `unusable`, with `reason`; or `changed`, with `fields`, `title` and `description` (each `{ "old", "new", "hiddenOnly" }`, cleaned text, when that field changed), `inputSchemaChanged`, `access` (what the entry says) and `readOnlyHint` (`old` and `new`: what the server says). |

## A GraphQL endpoint as the upstream

The same commands, for a GraphQL endpoint ([configuration](configuration.md#a-graphql-endpoint-as-the-upstream)). An operation of your document is listed with `kind: "graphql"` and without `method` and `path`; `validate --json` gives each tool `operationType` (`query` or `mutation`) and `rootFields` as well.

### `operations --graphql <url> --json`

| Field | Meaning |
| ----- | ------- |
| `graphql` | `url`, and `schemaUrl` when the schema was downloaded from one. |
| `snapshot` | `sha256` and `bytes` of the snapshot `init --graphql` would write for this schema. |
| `schema` | `types`, `queryFields` and `mutationFields`: the counts, and the names of the root fields. |
| `documents` | The document that was checked, with `--documents`. |
| `counts` | `operations`, `read` (queries), `write` (mutations and the operations that cannot be listed), and `unusable`. |
| `operations` | One entry per operation of the document, with the fields of `operations <url-or-file> --json`. `exposable` is `false`, with `reason`, for one that cannot be listed. Empty without `--documents`. |

### `init --graphql <url> --json`

`dryRun`, `graphql` and `schema` (the counts) as above; `snapshot` with its `path`, `sha256` and `bytes`; `credential` as for `init --mcp`; `files` (`kind` is `snapshot`, `documents` or `configuration`; `written` is `false` for a document that existed and was kept); and `configuration`, the text of the file. No operation is listed, and that is not a failure: `ok` is `true`.

### `refresh --config <file> --json`, with `api.graphql`

| Field | Meaning |
| ----- | ------- |
| `configuration`, `graphql`, `local`, `documents` | The configuration file, the endpoint (as above), the snapshot file and your document. |
| `changed`, `pinChanged`, `sha256`, `compared`, `written` | As for an API, for the snapshot and `api.graphql.sha256`. |
| `operations` | One entry per listed operation that is affected: `operationId`; `validates`, with `problem` when it is `false` (it no longer validates, or is not in the document); `variables`, those whose type changed; and `fields`, `{ "field", "change" }` with `change` `deprecated`, or `type` with `from` and `to`. |
| `affected` | Their operationIds. |
| `otherChanges` | `breaking` and `dangerous`: how many changes of the schema can break a client and how many may change what one gets. `null` when the schemas were not compared. |

## A SOAP service as the upstream

The same commands, for a SOAP service ([configuration](configuration.md#a-soap-service-as-the-upstream)). An operation is listed with `kind: "soap"` and without `method` and `path`; `validate --json` gives each tool `soapVersion` (`1.1` or `1.2`) and `action` as well.

### `operations --wsdl <url-or-file> --json`

| Field | Meaning |
| ----- | ------- |
| `soap` | `name` of the service, `port` (`null` for a WSDL without a service), `soapVersion`, and `address`, the one in the WSDL or `null`. |
| `snapshot` | `sha256` and `bytes` of the snapshot `init --wsdl` would write; `files`, how many it holds; and `missing`, a list of `{ "address", "reason" }` for each file that was not read. |
| `counts` | `operations`, and `unusable`: those among them that cannot be listed. |
| `operations` | One entry per operation of the port, with the fields of `operations <url-or-file> --json`. `access` is always `write`: a WSDL does not say which only read. `exposable` is `false`, with `reason`, for one that cannot be listed. |

### `init --wsdl <url-or-file> --json`

`dryRun`, `soap` and `counts` as above, with `soap.url`, the address written to the configuration, and `soap.source` for a WSDL that was downloaded; `snapshot` with its `path` as well; `credential` (`state` is `none` or `written`, then `type`, and the names it was given); `files` (`kind` is `snapshot` or `configuration`); and `configuration`, the text of the file. No operation is listed, and that is not a failure: `ok` is `true`.

### `refresh --config <file> --json`, with `api.soap`

| Field | Meaning |
| ----- | ------- |
| `configuration`, `soap`, `local` | The configuration file, the service (as above), and the snapshot file. |
| `changed`, `pinChanged`, `sha256`, `compared`, `written` | As for an API, for the snapshot and `api.soap.sha256`. |
| `missing` | The files that were not read, as above. |
| `operations` | One entry per listed operation that is affected: `operationId`; `usable`, with `problem` when it is `false`, also when a configured SOAP header cannot be sent with it any more; `wasUsable`, absent when the local snapshot does not load (when it is `false` and `usable` is `true`, all of the operation is new); `newRequired`, the paths of the fields that must be given now, also those that must be given only with others of their group, with `[]` after a list; `inputChanged`, `answerChanged`, `actionChanged` and `headersChanged`, which is also `true` when what a header that is sent holds changed; and `newHeaders`, the names of the SOAP headers it asks for now and did not before and which are not sent (those under `api.soap.headers`, those of `soap-header` credentials and, with `wss-username`, that of the username token are). |
| `affected` | Their operationIds. |
| `otherChanges` | `added`, `removed` and `changed`: how many operations that are not listed. `null` when the two were not compared. |
| `addressChange` | `old` and `new`, the address in the WSDL, each `null` when it has none. `null` when it did not change or the two were not compared. Calls go to `api.soap.url` all the same. |
| `policiesChange` | `old` and `new`, what the policies ask for that is not supported (`signing`, `encryption`, `signing or encryption`, `WS-Addressing`). The two are equal when something else in the policies changed, or where one is attached. A policy of an operation that was added or removed counts only when it changes this list. `null` when nothing did or the two were not compared. |
| `newSubstitutes` | For information: `operationId` and `names`, such as `Dog in place of Pet`, for each listed operation with new types or elements that may stand in place of an offered one. They are not offered, and the operation is not in `affected` for them. |

## Error codes

| Code | Commands | Meaning |
| ---- | -------- | ------- |
| `usage` | all | The arguments were wrong. Exit status 2. |
| `invalid-url`, `insecure-url`, `blocked-destination` | `init`, `operations`, `fetch`, `refresh` | The URL is not an absolute URL; is plain `http`; or leads to a private, loopback or link-local address. The last two are allowed by `--allow-private-network`. |
| `timeout`, `network`, `http-status`, `redirect-refused`, `too-many-redirects`, `unsupported-encoding` | `fetch`, `refresh`, `init <preset>` | The download failed: no answer in time; no connection; an error status; a redirect that was not followed; too many of them; a content encoding that is not read. |
| `description-not-found` | `init`, `operations` | No OpenAPI or Swagger 2.0 document was found at the URL or at the common paths under it. The message lists each path tried and why it failed, which covers a host that cannot be reached. |
| `too-large` | all | The document is larger than `--max-document-bytes`. |
| `file-not-found`, `not-a-file` | `init`, `operations`, `validate`, `import` | The local document is not there or cannot be read, or is not a file. |
| `parse-error`, `invalid-document`, `unsupported-version`, `limit-exceeded` | all | The document is not JSON or YAML; is not a valid description; is not OpenAPI 3.0, 3.1, 3.2, Swagger 2.0 or a Google Discovery document with `protocol: rest`; or is beyond a limit of the loader. For `import`: the file is not JSON (or YAML, for Insomnia and Bruno); is a Postman collection of another format than 2.1, or an Insomnia export of another version than 4 and 5, or a Bruno export of another version than 1; is a file of a Bruno collection that its requests depend on, and has a mistake or is a link; or has too many requests, nested folders or headers of a folder. |
| `not-a-collection`, `postman-environment` | `import` | The file is JSON and not a Postman collection; is an environment, or the globals, exported from Postman. |
| `several-hosts`, `unknown-host` | `import` | The requests go to several hosts and `--host` was not given; or `--host` names one that no request goes to. `hosts` lists them. |
| `no-operations` | `import` | No request of the collection can be imported. For `import har`: the origin has only pages and what they are made of. |
| `converted-document-invalid` | `import` | The document made from the collection does not load. |
| `not-an-insomnia-export` | `import insomnia` | The file is not an Insomnia export, or is one with no requests, such as an environment. |
| `not-a-bruno-collection` | `import bruno` | The folder has no `bruno.json` or `opencollection.yml`; or the file is not the YAML file that Bruno exports. |
| `not-a-har-file` | `import har` | The file is JSON and has no `log` with `entries`. |
| `unknown-origin` | `import har` | No request in the file goes to the origin given with `--origin`. The message does not name the others. |
| `not-a-curl-command`, `several-commands` | `import curl` | The file does not start with `curl`; has more than one command, URL or request. |
| `unsupported-syntax`, `unknown-option`, `unsupported-url` | `import curl` | The command has something only a shell can work out, is not written for bash or is not complete; has an option curl does not have; has a URL that is not `http` or `https`. |
| `unsupported-option` | `import curl` | The command has `--request-target`, which asks for another path than the URL has, or `--no-head`. |
| `request-in-file` | `import curl` | A part of the request is in another file (`@file`, `--config`), which is not opened. |
| `output-is-input` | `import` | `--out` is the file that is imported, or one in the folder that is. |
| `hash-mismatch` | `validate` | The local document, or snapshot, is not the one its `sha256` pins. |
| `invalid-config` | `validate`, `refresh` | A problem in the configuration file. One error per problem, with `path`, the field. |
| `credential-unavailable` | `validate --check-credentials` | The token endpoint gave no token, the sign-in of `oauth2-refresh-token` has ended, or its store could not be used. The message says which. |
| `invalid-catalog` | `validate`, `init` | The allowlist cannot become tools: an operationId that is not in the document, two that get the same tool name, an operation no tool can be made from. |
| `base-url-unknown` | `init` | Neither the document nor the argument says where the API is served, or the address in a WSDL cannot be used. Pass `--base-url`. (A warning for `operations`.) |
| `unknown-operation`, `write-operation`, `unknown-tag` | `init` | `--operations` names an operationId the document does not have, or a write; `--tag` matches no read operation. |
| `credential-conflict` | `init` | The selected operations need different credentials, and a configuration sends one. |
| `no-operations-selected` | `init` | Nothing was selected, so the configuration is not usable yet. |
| `config-path-conflict`, `not-a-directory`, `file-exists`, `write-failed` | `init`, `fetch`, `refresh`, `import` | The document is at the path the configuration would get; `--out` is not a directory; a file is in the way (pass `--force`); a file could not be written. |
| `unexpected-error` | all | Something the command does not expect, such as a file system error it has no more precise code for. The message is the error's own. |
| `generated-config-invalid` | `init` | The configuration `init` built does not load. A bug; please report it. |
| `unknown-preset` | `init` | The argument is a plain name that is no preset, and no file has that name. The message lists the presets. |
| `preset-out-of-date` | `init <preset>` | The description the preset names no longer has an operation the preset allowlists, or has it as a write. Nothing was written. |
| `invalid-preset` | `init <preset>` | The preset itself cannot be used. A fault in the package; please report it. |
| `no-source-url`, `cached-description`, `pin-update-failed` | `refresh` | `api.source.url` (or `api.soap.source`) is not set; `api.openapi` is in the `serve --api` cache, which `refresh` does not rewrite; `api.source.sha256` (or that of `api.mcp`, `api.graphql` or `api.soap`) could not be set in the configuration file. |
| `nothing-to-download` | `refresh` | The operations are described in the configuration itself, with `request`. |
| `credential-unavailable`, `upstream-refused`, `upstream-http`, `upstream-error`, `upstream-protocol`, `invalid-response`, `response-too-large`, `timeout`, `network`, `blocked-destination`, `redirect-refused`, `too-many-redirects` | `init --mcp`, `operations --mcp`, `refresh` with `api.mcp` | The tool list of the MCP server could not be read: no credential; a 401 or 403; another error status; a JSON-RPC error; no protocol revision in common; an answer that is not JSON-RPC, is too long or came too late; no connection; a private address; a redirect that was not followed. Nothing was written. |

## Warning codes

| Code | Commands | Meaning |
| ---- | -------- | ------- |
| `invalid-operation-id`, `duplicate-operation-id`, `unsupported-construct`, `invalid-operation`, `ignored-parameter`, `ignored-request-body`, `unsupported-parameter-style` | all | From the loader: an operation was skipped, or part of one was left out. With `operation`, the method and path, where there is one. (`missing-operation-id` is no longer given: an operation without an operationId gets a made one.) |
| `schema-simplified` | all | Parts of a [very large input schema](configuration.md#very-large-schemas) accept any value. The message names them. |
| `base-url-unknown` | `operations` | See above. |
| `base-url-other-origin` | `init` | The base URL is on another origin than the URL given. Check it before adding a credential. |
| `preset-description-changed` | `init <preset>` | The downloaded description is not the one the preset was checked against. Every allowlisted operation is still in it, and the configuration pins the downloaded one. |
| `preset-document-limit-raised` | `init <preset>` | The description is larger than the preset allows and was downloaded because `--max-document-bytes` allowed it. The configuration sets `api.maxDocumentBytes` to that value, so `validate` and `serve` load it. |
| `tool-list-too-large` | `init`, `validate` | The tool list is estimated above the limit (`--max-tool-tokens` for `validate`). |
| `shared-account` | `validate` | With `credentials.type: oauth2-refresh-token` and `server.transport: http`: every caller acts as the one account that signed in. |
| `no-sign-in` | `validate` | With `credentials.type: oauth2-refresh-token`: a call would fail now, because nobody signed in or the sign-in ended. The message says what to do. Not given when the store's key is not set, because it cannot be told then. |
| `wsdl-file-not-read` | `init --wsdl`, `operations --wsdl`, `refresh` | A file the WSDL loads was not read, with `address`. The message has the reason; operations that need the file cannot be used. |
| `unusable-soap-operation` | `operations --wsdl`, `validate` | An operation of the WSDL cannot be listed in a configuration, and is not. The message names the operation and the rule. |
| `soap-part-left-out`, `soap-null-not-offered`, `soap-derived-types`, `soap-documentation-left-out` | `validate` | A listed SOAP operation is offered without some optional parts; takes no `null` where the schema allows nil; offers a type as itself though others extend it; or is offered without the text about its fields, which made its input schema too large. |
| `soap-header-not-sent`, `soap-policy`, `soap-address-differs` | `validate` | The service asks for a SOAP header that the configuration does not send; asks for signing, encryption or WS-Addressing, which are not supported; or gives another address in the WSDL than `api.soap.url`. |
| `response-path-unmatched` | `validate` | A `response.select` or `response.omit` path matches nothing in the response the description documents, or in the output schema of a tool of an MCP server. |
| `response-path-unchecked` | `validate` | An operation described by hand, with `request`, has `response.select` or `response.omit`. Nothing describes its response, so the paths are not checked. |
| `operation-not-described` | `validate` | An operation described by hand has no `description`, so the agent is told only its method and path. |
| `header-not-configured` | `validate` | An exposed operation needs several headers together, as the description's `security` says, and the configuration does not send all of them. |
| `key-file-exposed` | `validate` | With `credentials.jwt.key.file`: users other than its owner can read or change the private key's file. The message names the file and its mode. |
| `credential-in-url` | `validate` | `credentials.type` is `query`: the key is in the URL of every request, and the API and any proxy in between may log it. |
| `local-unreadable`, `local-invalid` | `refresh` | The local document cannot be read, or does not load, so operations were not compared. |
| `unusable-tool` | `init --mcp`, `operations --mcp`, `validate` | A tool of the MCP server cannot be listed in a configuration, and is not. The message names the tool and the rule. |
| `read-marked-destructive` | `validate` | An entry says `access: read` for a tool whose own definition says `destructiveHint: true`. |
| `write-not-selected` | `init --mcp` | `--operations` names a tool the server does not mark read-only. It is in the file as a comment. |

## Example: choose, preview, apply

What a setup script or a page that picks operations does, with [jq](https://jqlang.org/):

```sh
# 1. List the operations to choose from. Nothing is written.
npx instant-mcp operations https://api.weather.gov --json > operations.json
jq -r '.operations[] | select(.access == "read" and .exposable) | "\(.approxTokens)\t\(.operationId)"' operations.json

# 2. Show what the choice would produce. Still nothing is written.
npx instant-mcp init https://api.weather.gov --operations point,alerts_active_area --dry-run --json > preview.json
jq -r '.configuration' preview.json

# 3. Apply it, and stop on failure with the reason.
npx instant-mcp init https://api.weather.gov --operations point,alerts_active_area --json > result.json \
  || { jq -r '.errors[] | "\(.code): \(.message)"' result.json; exit 1; }
```
