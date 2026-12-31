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
  searchPets:
    # Optional. Return only part of this operation's successful JSON results.
    response:
      select: # keep only these paths
        - results[].id
        - results[].name
      maxBytes: 4000 # then cut the result to this many bytes

# Optional. A reference to the secret, never the secret itself: the name of an
# environment variable, or of an entry in the operating system's keychain
# (keychain: instant-mcp/petstore) in its place.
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
  # Optional, no default. Who may call the http transport.
  auth:
    type: bearer # or oauth; see "OAuth" below
    env: INSTANT_MCP_SERVER_TOKEN # the variable that holds the token

# Optional. Defaults shown. How the allowlist is presented as tools.
tools:
  mode: direct # or search; see "Search mode" below
  direct: [] # with mode: search, operations that stay tools of their own

# Optional, no default. Where secrets obtained while the server runs are kept.
store:
  path: ./instant-mcp-store.db # a file Instant MCP creates
  keyEnv: INSTANT_MCP_STORE_KEY # the variable that holds the key
  deleteUnusedAfterDays: 90
```

## Fields

| Field                      | Required | Rules                                                                                                                                                                                                                       |
| -------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                  | yes      | Must be `1`.                                                                                                                                                                                                                |
| `api.openapi`              | unless `api.mcp`, `api.graphql`, `api.soap`, or operations with a `request` | Path to a local OpenAPI 3.0, 3.1 or [3.2](#openapi-32-descriptions), [Swagger 2.0](#swagger-20-descriptions) or [Google Discovery](#google-discovery-documents) document. URLs are rejected. Relative paths resolve from the directory of the configuration file.                                                                                                   |
| `api.baseUrl`              | unless `api.mcp`, `api.graphql` or `api.soap` | Absolute `http` or `https` URL: scheme, host, optional port, optional base path. No user info, query, or fragment. A trailing slash is removed.                                                                              |
| `api.headers` | no | Map of headers sent with every request to `api.baseUrl`, next to the credential. The values are **not secret**: use `credentials` for a secret. Not with `api.mcp`. See [Fixed headers](#fixed-headers). |
| `api.headers.<id>` | no | `<id>` is here the header's name. The value is a string of 1 to 2048 printable ASCII characters, without a line break and without a space at either end; write a number in quotes. Rejected: `Authorization`, the header `credentials` uses, the headers the HTTP client manages (`Host`, `Content-Length`, `Connection`, `Cookie`, `Content-Type`, `Accept`, `Accept-Encoding`, `User-Agent`, and similar), and a name given twice. For `Accept` there is `api.accept`. |
| `api.accept` | no | The `Accept` header of every request to `api.baseUrl`: one or more media types with a comma between two, at most 2048 characters. Default: `application/json, */*;q=0.5`. Not secret. Not with `api.mcp`, `api.graphql` or `api.soap`. See [The Accept header](#the-accept-header). |
| `api.maxDocumentBytes`     | no       | Largest OpenAPI document to load, in bytes. Integer from 1 to 67108864 (64 MiB). Default 5242880 (5 MiB). Raise it for large descriptions such as GitHub's or Stripe's. The `--max-document-bytes` option of `serve` and `validate` overrides it. |
| `api.source.url`           | with `api.source` | The `http` or `https` URL the document was downloaded from. No user info or fragment. Only `instant-mcp refresh` contacts it; `serve` and `validate` never do. |
| `api.source.sha256`        | no       | SHA-256 of the local document, as 64 hexadecimal characters. When set, `serve` and `validate` hash the file at `api.openapi` and stop if it differs. See [Downloading and pinning a description](#downloading-and-pinning-a-description). |
| `api.mcp.url` | with `api.mcp` | The address of an MCP server to use as the upstream, in place of an API: `https`, a host, an optional port and path. No user info, query, or fragment. Plain `http` only with `http.allowPrivateNetwork: true`. Not with `api.openapi`, `api.baseUrl` or `api.source`. See [An MCP server as the upstream](#an-mcp-server-as-the-upstream). |
| `api.mcp.tools` | with `api.mcp` | Path to the snapshot: the server's tool definitions as `init --mcp` or `refresh --write` saved them. URLs are rejected. Relative paths resolve from the directory of the configuration file. |
| `api.mcp.sha256` | with `api.mcp` | The pin: SHA-256 of the snapshot file, as 64 hexadecimal characters. `serve` and `validate` stop if the file has a different hash. |
| `api.mcp.verifySeconds` | no | How old, in seconds, the comparison of a tool's definition on the server with the pinned one may be when the tool is called. Integer from 0 to 3600; 0 compares before every call. Default 300. See [the check before a call](#an-mcp-server-as-the-upstream). |
| `api.graphql.url` | with `api.graphql` | The GraphQL endpoint to use as the upstream, in place of an API: `https`, a host, an optional port and path. No user info, query, or fragment. Plain `http` only with `http.allowPrivateNetwork: true`. Not with `api.openapi`, `api.baseUrl`, `api.headers`, `api.source` or `api.mcp`. See [A GraphQL endpoint as the upstream](#a-graphql-endpoint-as-the-upstream). |
| `api.graphql.schema` | with `api.graphql` | Path to the schema snapshot: SDL, sorted by name, as `init --graphql` or `refresh --write` saved it. URLs are rejected. Relative paths resolve from the directory of the configuration file. |
| `api.graphql.sha256` | with `api.graphql` | The pin: SHA-256 of the snapshot file, as 64 hexadecimal characters. `serve` and `validate` stop if the file has a different hash. |
| `api.graphql.documents` | with `api.graphql` | Path to your document of named queries and mutations, and the fragments they use. It is your own file: it is not pinned, and `refresh` never writes it. URLs are rejected. |
| `api.graphql.schemaUrl` | no | An `http` or `https` URL of a published schema (SDL, or an introspection result in JSON). `init` and `refresh` download it without a credential, in place of sending the introspection query to `api.graphql.url`. |
| `api.soap.url` | with `api.soap` | The address of the SOAP service to use as the upstream, in place of an API. `https`, no user info or fragment; used exactly as written, with a final `/` and a query. Plain `http` only with `http.allowPrivateNetwork: true`. The address in the WSDL has no effect. Not with `api.openapi`, `api.baseUrl`, `api.headers`, `api.source`, `api.mcp` or `api.graphql`. See [A SOAP service as the upstream](#a-soap-service-as-the-upstream). |
| `api.soap.wsdl` | with `api.soap` | Path to the snapshot: the WSDL and every file it loads, in one JSON file, as `init --wsdl` or `refresh --write` saved it. URLs are rejected. Relative paths resolve from the directory of the configuration file. |
| `api.soap.sha256` | with `api.soap` | The pin: SHA-256 of the snapshot file, as 64 hexadecimal characters. `serve` and `validate` stop if the file has a different hash. |
| `api.soap.source` | no | The `http` or `https` URL the WSDL was downloaded from. Only `instant-mcp refresh` contacts it, without a credential. Absent when the WSDL was a local file. |
| `api.soap.port` | no | The port of the WSDL to use, by its name, or as `<service>/<port>`. Without it: the only SOAP port or, when two differ only in the version of SOAP, the SOAP 1.1 one. |
| `api.soap.importOrigins` | no | List of at most 50 origins, such as `https://schemas.example.com`, that `refresh` may download the WSDL's files from, besides the origin of `api.soap.source`. |
| `api.soap.headers` | no | Map of SOAP headers with a fixed value that is not a secret, at most 50. See [SOAP headers of a service's own](#soap-headers-of-a-services-own). |
| `api.soap.headers.<id>` | no | `<id>` is here the header's element, or a path in it, such as `RequesterCredentials/Credentials/Subject`. The value is text of at most 2048 characters, not empty and without a control character; a number is written in quotes. |
| `operations`               | yes      | Mapping of operationId to options; at least one entry. An empty entry (`listPets:`) or `{}` means read access only.                                                                                                         |
| `operations.<id>.allowWrite` | no     | `true` lets the operation use non-safe methods. Default `false`.                                                                                                                                                            |
| `operations.<id>.access` | no | With a `request`: `write` makes a `GET` or `HEAD` a write, for an API where one changes something; `read` is refused for the other methods. With `api.mcp`: `read` or `write`. Without it the tool is a write, whatever the MCP server says of it. With `api.graphql`: `write` makes a query a write; a mutation is always one, and `read` is refused for it. With `api.soap`: an operation is a write unless this says `read`, because a WSDL cannot say it. With `api.openapi` the HTTP method decides, and the field is refused, except that `read` makes an operation from [`additionalOperations`](#openapi-32-descriptions) a read. |
| `operations.<id>.name` | no | The name a client is given for the tool, in place of the one made from the operationId. 1 to 128 characters of `A-Z a-z 0-9 _ - .`. See [Choosing a tool's name](#choosing-a-tools-name). |
| `operations.<id>.description` | no | The description a client is given for the tool, in place of the one from the API description or the MCP server. At most 4096 characters. |
| `operations.<id>.response.select` | no | List of paths to keep in a successful JSON result; everything else is left out. See [Response shaping](#response-shaping). |
| `operations.<id>.response.omit` | no  | List of paths to leave out of a successful JSON result. With `select` as well, `select` applies first. |
| `operations.<id>.response.maxBytes` | no | Cut the operation's successful JSON result to its first `maxBytes` bytes, after `select` and `omit`. Integer from 1 to 104857600. |
| `operations.<id>.response.xmlToJson` | no | `true` turns a successful XML answer into JSON, before `select`, `omit` and `maxBytes`. Default `false`: XML is returned as text. Not with `api.mcp`, `api.graphql` or `api.soap`. See [An XML answer as JSON](#an-xml-answer-as-json). |
| `operations.<id>.response.files` | no | List of media types (`application/pdf`) and ranges (`image/*`) that are returned to the agent as a file. Default: none, and a file is replaced with a line that gives its size. At most 50. Not with `api.mcp`, `api.graphql` or `api.soap`. See [A file as the answer](#a-file-as-the-answer). |
| `operations.<id>.response.maxFileBytes` | no | The largest file that `files` returns, counted as base64. Integer from 1 to 104857600. Default 1048576 (1 MiB). Only with `files`. |
| `operations.<id>.response.headers` | no | List of response headers to return to the agent, of an error response too. Default: none, and only `Content-Type` is returned. At most 20. Not `Set-Cookie` or a header that carries a credential. Not with `api.mcp`, `api.graphql` or `api.soap`. See [Response headers](#response-headers). |
| `operations.<id>.response.stream.maxItems` | no | `response.stream` reads a successful answer that arrives as a stream, and returns its items as a JSON list; `stream: {}` takes the defaults. Stop after this many items. Integer from 1 to 100000. Default 1000. Not with `api.mcp`, `api.graphql` or `api.soap`, like the three rows below. See [An answer that arrives as a stream](#an-answer-that-arrives-as-a-stream). |
| `operations.<id>.response.stream.maxMs` | no | Stop this many milliseconds after the answer began. Integer from 1 to 300000. Default: none, and `http.timeoutMs` alone applies. |
| `operations.<id>.response.stream.endEvent` | no | The name of the server-sent event that is the last one. Its data is returned. At most 200 characters. |
| `operations.<id>.response.stream.endData` | no | The text of the item that marks the end, such as `[DONE]`. It is not returned. At most 200 characters. |
| `operations.<id>.wait.state` | one of `state` and `runningStatus`, with `wait` | `wait` is for a read that says how work stands which the API finishes later: one call checks until it is done. The path of the field that says so, such as `status` or `job.state`, without `[]`. Not on a write, and not with `response.stream`, `api.mcp`, `api.graphql` or `api.soap`. See [Work that finishes later](#work-that-finishes-later), also for the rows below. |
| `operations.<id>.wait.finished` | with `state` | List of 1 to 20 values of the field that mean finished: texts, numbers, `true` or `false`. Compared exactly, upper and lower case too. |
| `operations.<id>.wait.failed` | no | List of at most 20 values that mean the work failed. The call is then an error. Default: none. |
| `operations.<id>.wait.whenMissing` | no | `finished` or `running`: what a successful answer without the field means. Default `finished`. |
| `operations.<id>.wait.runningStatus` | in place of `state` | List of the 2xx statuses that mean "not yet", such as `[202]`. Not with the four fields above. |
| `operations.<id>.wait.everySeconds` | no | The time between two checks. Integer from 1 to 60. Default 5. A longer `Retry-After` of the API wins. |
| `operations.<id>.wait.maxSeconds` | no | The longest wait of one call. Integer from 1 to 240. Default 45. |
| `operations.<id>.continuesIn.operation` | with `continuesIn` | `continuesIn` is for an operation that starts work which the API finishes later: its answer names the next call. The id of the operation that says how the work stands. It must be listed under `operations`, and be a read. Not with `wait` or `response.stream` on the same operation, and not with `api.mcp`, `api.graphql` or `api.soap`. See [Naming the next call](#naming-the-next-call), also for the rows below. |
| `operations.<id>.continuesIn.arguments` | unless `address` has every required one | Where the value of each argument of that operation's tool is, by the argument's name. At most 50. |
| `operations.<id>.continuesIn.arguments.<id>.json` | one of `json`, `header` and `argument` | The path of a field of the start's JSON answer, such as `id` or `job.id`, without `[]`. |
| `operations.<id>.continuesIn.arguments.<id>.header` | one of the three | A header of the start's answer. Not one that carries a credential or a cookie. |
| `operations.<id>.continuesIn.arguments.<id>.argument` | one of the three | The value the agent gave the start under this argument name, such as a project. |
| `operations.<id>.continuesIn.address.json` | one of `json` and `header`, with `address` | `address` is for an API that gives a link in place of an id: the path of the field that has it. The arguments are read out of the address, which is never requested. |
| `operations.<id>.continuesIn.address.header` | one of the two | The header that has the address, such as `Location`. |
| `operations.<id>.accept` | no | The `Accept` header of this operation's request, in place of `api.accept` and of what `response.files` or `response.stream` asks for. The same rules. See [The Accept header](#the-accept-header). |
| `operations.<id>.request.method` | with `request` | `GET`, `HEAD`, `POST`, `PUT`, `PATCH` or `DELETE`. Every method except `GET` and `HEAD` is a write and needs `allowWrite: true`. See [A call described by hand](#a-call-described-by-hand), also for the rows below. |
| `operations.<id>.request.path` | with `request` | The path under `api.baseUrl`, starting with one `/`. `{name}` is an input. No host, query, fragment, or `.` or `..` segment. |
| `operations.<id>.request.query` | no | Map of query parameters sent with the call. |
| `operations.<id>.request.query.<id>` | no | `<id>` is here the parameter's name. The value is an input, as `"{name}"`, or fixed text. A number is written in quotes. Not the parameter `credentials.parameter` names. |
| `operations.<id>.request.headers` | no | Map of headers sent with the call. A header here wins over the same one in `api.headers`. |
| `operations.<id>.request.headers.<id>` | no | `<id>` is here the header's name. The value is an input, as `"{name}"`, or fixed text. The names and texts that `api.headers` refuses are refused. Not secret. |
| `operations.<id>.request.body.json` | one of `json`, `form`, `xml` and `raw`, with `body` | A JSON body: any value, in which the text `"{name}"` is replaced by that input. Not with `GET` or `HEAD`. |
| `operations.<id>.request.body.form` | one of `json`, `form`, `xml` and `raw`, with `body` | A form body: a map of at least one field. Not with `GET` or `HEAD`. |
| `operations.<id>.request.body.form.<id>` | no | `<id>` is here the field's name. The value is an input, as `"{name}"`, fixed text, or a list of these, which repeats the field. |
| `operations.<id>.request.body.xml` | one of `json`, `form`, `xml` and `raw`, with `body` | An XML body: a map with one key, the root element. See [XML bodies](#xml-bodies). Not with `GET` or `HEAD`. |
| `operations.<id>.request.body.raw` | one of `json`, `form`, `xml` and `raw`, with `body` | `true` for a body that is one text or one file, which the agent gives whole. See [A text or binary body](#a-text-or-binary-body). Not with `GET` or `HEAD`. |
| `operations.<id>.request.body.contentType` | no | With `json`: `application/json` (the default), an `application/...+json` type, or AWS's `application/x-amz-json-1.0` or `-1.1`. With `form` only `application/x-www-form-urlencoded`. With `xml`: `application/xml` (the default), `text/xml` or a type that ends in `+xml`. With `raw`: any other type, `application/octet-stream` by default, or a range such as `image/*`. |
| `operations.<id>.request.inputs` | when there is one | Map of everything the agent gives. Each input is used exactly once, in `path`, `query`, `headers` or `body`. |
| `operations.<id>.request.inputs.<id>.type` | unless `schema` | `string`, `integer`, `number`, `boolean`, `array` or `object`. `<id>` is here the input's name: 1 to 64 characters of `A-Z a-z 0-9 _ - .`, not starting with `-` or `.`. |
| `operations.<id>.request.inputs.<id>.description` | no | What the input is, for the agent. |
| `operations.<id>.request.inputs.<id>.optional` | no | `true` lets the agent leave the input out. Default: it is required. Not for an input in the path. |
| `operations.<id>.request.inputs.<id>.enum` | no | List of the only values accepted: strings, numbers, `true` or `false`, of the input's type. |
| `operations.<id>.request.inputs.<id>.format` | no | A hint for the agent, such as `date`. It is not checked. |
| `operations.<id>.request.inputs.<id>.pattern` | no | With `type: string`: a regular expression the value must match. |
| `operations.<id>.request.inputs.<id>.minLength` | no | With `type: string`: the fewest characters. |
| `operations.<id>.request.inputs.<id>.maxLength` | no | With `type: string`: the most characters. |
| `operations.<id>.request.inputs.<id>.minimum` | no | With `type: integer` or `number`: the smallest value. |
| `operations.<id>.request.inputs.<id>.maximum` | no | With `type: integer` or `number`: the largest value. |
| `operations.<id>.request.inputs.<id>.items` | no | With `type: array`: the JSON Schema of each entry. |
| `operations.<id>.request.inputs.<id>.schema` | in place of `type` | A whole JSON Schema, in place of `type` and the limits above. `$ref` is refused. |
| `credentials` | no | One credential, with the fields below, or a list of 2 to 8 that are all sent with every request. In a list each has `type: bearer`, `header`, `query`, `cookie` or `soap-header` and its own `env` or `keychain`. See [Several credentials together](#several-credentials-together). |
| `credentials.type`         | no       | `bearer` (sends `Authorization: Bearer <value>`), `header` (sends the value in `credentials.header`), `query` (sends the value in the URL, as the query parameter `credentials.parameter`, where it can end up in logs; see [A key in the query](#a-key-in-the-query)), `cookie` (sends the value as the cookie `credentials.cookie`; see [A secret in a cookie](#a-secret-in-a-cookie)), `soap-header` (with `api.soap`: sends the value in the SOAP header `credentials.element`; see [SOAP headers of a service's own](#soap-headers-of-a-services-own)), `basic` (sends a username and a password as `Authorization: Basic`; see [Username and password](#username-and-password)), `digest` (answers an HTTP Digest challenge with a username and a password; see [HTTP Digest](#http-digest)), `aws-sigv4` (signs each request with an AWS access key; see [AWS Signature Version 4](#aws-signature-version-4)), `login` (signs in with the API's own login call and sends the token or cookie it gives; see [A login call of the API's own](#a-login-call-of-the-apis-own)), `wss-username` (with `api.soap`: sends them in the SOAP envelope; see [A WS-Security username token](#a-ws-security-username-token)), `oauth2-client-credentials` (obtains a short-lived access token from `credentials.tokenUrl` and sends it as a bearer token; see [OAuth client credentials](#oauth-client-credentials)), `oauth2-jwt-bearer` (exchanges a token signed with your private key for a short-lived access token at `credentials.tokenUrl`; see [A signed token for an access token](#a-signed-token-for-an-access-token)), `oauth2-refresh-token` (renews one account's sign-in and sends its access token as a bearer token; see [One account's refresh token](#one-accounts-refresh-token)), `signed-jwt` (signs a token with your private key and sends it as a bearer token; see [A signed token](#a-signed-token)), or `person` (the token of the person who signed in, with `server.auth.type: upstream` only, and with no other field; see [Per-person sign-in](#per-person-sign-in)). |
| `credentials.env`          | with `type: bearer`, `header`, `query`, `cookie`, `soap-header`, `basic`, `digest`, `aws-sigv4` or `wss-username`, unless `keychain` (or, for `basic`, `emptyPassword`) is given | Name of the environment variable holding the secret; for `basic`, `digest` and `wss-username`, the password; for `aws-sigv4`, the secret access key. The variable must be set and non-empty when the configuration loads. Its value is read again when a request is made and never stored in the loaded configuration. |
| `credentials.keychain`     | in place of `env` | Name of an entry in the operating system's keychain, as `<service>/<account>`, for example `instant-mcp/github`. `instant-mcp secret set` stores it. For a server on your own machine; see [The operating system's keychain](#the-operating-systems-keychain). Exactly one of `env` and `keychain` is given. Not with `type: oauth2-client-credentials`. |
| `credentials.parameter`    | with `type: query` | Name of the query parameter the secret is sent in, for example `api_key`: 1 to 128 letters, digits or `_ . ~ $ : @ [ ] -`, without `?` or `=`. |
| `credentials.cookie`       | with `type: cookie` | Name of the cookie the secret is sent as, for example `session_id`: 1 to 128 characters a header's name can have, without `=`. |
| `credentials.element`      | with `type: soap-header` | The element of the SOAP header as the WSDL names it, or a path in it, for example `DeveloperToken` or `RequesterCredentials/Credentials/Password`. No prefix. At most 512 characters. |
| `credentials.username`     | with `type: basic`, `digest` or `wss-username`, or one of the next two | The username as it is, when it is not a secret, such as an account id. At most 2048 characters, without a control character. With `basic` and `digest` it may be empty (`""`), and must not contain `:`. |
| `credentials.usernameEnv`  | in place of `username` | Name of the environment variable holding the username, for an API that takes its key there. The value is redacted like a password, and with `basic` and `digest` is refused at startup when it contains `:`. |
| `credentials.usernameKeychain` | in place of `username` | Name of an entry in the operating system's keychain holding the username, as `<service>/<account>`. The rules are those of `usernameEnv`. |
| `credentials.emptyPassword` | in place of `env` or `keychain` | With `type: basic`: `true` for an API that takes its key as the username and no password. No other value is accepted, and `username` is refused beside it: the key is a secret. |
| `credentials.passwordType` | with `type: wss-username` | How the token carries the password, as the service asks for it: `text`, which needs an `https` address in `api.soap.url`, or `digest`. There is no default. |
| `credentials.allowMd5` | no | With `type: digest`: `true` accepts a server that offers MD5 only. No other value is accepted. Default: such a server gets no answer. See [HTTP Digest](#http-digest). |
| `credentials.region` | with `type: aws-sigv4` | The AWS region a request is signed for, for example `eu-west-1`. It is not read from the address. |
| `credentials.service` | with `type: aws-sigv4` | The name AWS uses for the service in a signature: `sqs`, `s3`, `execute-api` for API Gateway, `lambda` for a function URL. |
| `credentials.accessKeyId` | with `type: aws-sigv4`, or the next one | The access key id as it is. It is an identifier and not a secret. |
| `credentials.accessKeyIdEnv` | in place of `accessKeyId` | Name of the environment variable holding the access key id. |
| `credentials.sessionTokenEnv` | with temporary keys | With `type: aws-sigv4`: name of the environment variable holding the session token. When it is named, it must have a value. Required for an access key id that begins with `ASIA`. |
| `credentials.request.path` | with `type: login`, or `url` | The path of the login under `api.baseUrl`, starting with `/`, without a query. No `{name}`: an address ends up in logs. |
| `credentials.request.url` | in place of `path` | The whole address, for a login on another host. Plain `http` is accepted only with `http.allowPrivateNetwork: true`. |
| `credentials.request.method` | no | `POST`, `PUT` or `GET`. Default: `POST`. |
| `credentials.request.query` | no | Query parameters of the login. |
| `credentials.request.query.<id>` | no | Fixed text. A secret is refused here. |
| `credentials.request.headers` | no | Headers of the login, by name. |
| `credentials.request.headers.<id>` | no | A value under `credentials.secrets`, as `"{name}"`, or fixed text. `Authorization` only as `"{name}"`. |
| `credentials.request.basic.username` | with `basic` | For a login that takes HTTP Basic: `"{name}"`, or fixed text. |
| `credentials.request.basic.password` | with `basic` | `"{name}"`. |
| `credentials.request.body.json` | no | A JSON body, in which the string `"{name}"` is replaced by that secret, as one value. Not with `GET`. |
| `credentials.request.body.form` | in place of `json` | A form body (`application/x-www-form-urlencoded`), by field name. |
| `credentials.request.body.form.<id>` | no | `"{name}"`, or fixed text. |
| `credentials.secrets` | with `type: login` | The values the login is given, by a name of your own: 1 to 8. Each must be used in `credentials.request`. |
| `credentials.secrets.<id>.env` | one of the two | Name of the environment variable holding the value. |
| `credentials.secrets.<id>.keychain` | one of the two | Name of an entry in the operating system's keychain, as `<service>/<account>`. |
| `credentials.tokens` | with `type: login` | What the login gives: a list of 1 to 4, each with `from` and, if the default does not fit, `to`. Every one must be in the answer. See [A login call of the API's own](#a-login-call-of-the-apis-own). |
| `credentials.lifetimeSeconds` | no | With `type: login`: how long a token is used, from 60 seconds to 30 days. Default: what `credentials.expiresIn` or the cookie says, or until the API refuses it. |
| `credentials.expiresIn` | no | With `type: login`: the path of a number of seconds in the JSON answer, such as `session.validity`. |
| `credentials.refusedStatus` | no | With `type: login`: the statuses that say that a call is not signed in, of `401`, `403`, `419` and `440`. Default: `[401]`. |
| `credentials.logout.path` | with `logout` | With `type: login`: the path under `api.baseUrl` of the call that ends a session. The logout is sent with the tokens when the server stops and after a token was replaced. Default: no logout. |
| `credentials.logout.method` | no | `POST`, `GET`, `PUT` or `DELETE`. Default: `POST`. |
| `credentials.logout.query` | no | Query parameters of the logout. |
| `credentials.logout.query.<id>` | no | Fixed text. |
| `credentials.logout.headers` | no | Headers of the logout, by name, beside those of `api.headers`. |
| `credentials.logout.headers.<id>` | no | Fixed text. Not `Authorization`, nor the header of a token. |
| `credentials.logout.body.json` | no | A JSON body. It is fixed. Not with `GET`. |
| `credentials.logout.body.form` | in place of `json` | A form body, by field name. |
| `credentials.logout.body.form.<id>` | no | Fixed text. |
| `credentials.tokenUrl`     | with `type: oauth2-client-credentials` or `oauth2-jwt-bearer` | The authorization server's token endpoint: an absolute `https` URL without user info or a fragment. Plain `http` is accepted only with `http.allowPrivateNetwork: true`, and a private, loopback or link-local address is refused without it. The client secret or the signed token is sent there and nowhere else. |
| `credentials.clientIdEnv`  | with `type: oauth2-client-credentials` | Name of the environment variable holding the client id. Must be set and non-empty when the configuration loads. |
| `credentials.clientSecretEnv` | with `type: oauth2-client-credentials`, unless `jwt` is given | Name of the environment variable holding the client secret. Must be set and non-empty when the configuration loads. The secret itself never goes in the file. |
| `credentials.scopes`       | no       | With `type: oauth2-client-credentials` or `oauth2-jwt-bearer`: list of scopes to ask for, at most 64. Default: none, and the authorization server decides. |
| `credentials.audience`     | no       | With `type: oauth2-client-credentials`: sent as the `audience` parameter of the token request, for an authorization server that needs one. The audience of a signed token is `credentials.jwt.audience`. |
| `credentials.refreshTokenEnv` | no | With `type: oauth2-refresh-token`: name of the environment variable holding the first refresh token. Leave it out to sign in with [`instant-mcp auth login`](#sign-in-with-auth-login). When named, it must be set and non-empty when the configuration loads. Once it was used, the tokens in the store are used in its place; a different value replaces them. |
| `credentials.provider.name` | with `type: oauth2-refresh-token` | What messages call the provider, for example `GitHub`. The rules of `server.auth.provider.name`. |
| `credentials.provider.issuer` | in place of the endpoints | With `type: oauth2-refresh-token`, for an OpenID provider: its issuer identifier, an `https` URL. The endpoints are read from its discovery document. |
| `credentials.provider.authorizationEndpoint` | with `tokenEndpoint`, without `refreshTokenEnv` | With `type: oauth2-refresh-token`, for a provider without a discovery document: the `https` URL `auth login` opens to sign in. Not used, and not required, with `refreshTokenEnv`. |
| `credentials.provider.tokenEndpoint` | in place of `issuer` | With `type: oauth2-refresh-token`, for a provider without a discovery document: the `https` URL where a code and a refresh token are exchanged. The code, the refresh token and the client secret are sent there. No user info or fragment. |
| `credentials.provider.revocationEndpoint` | no | With `type: oauth2-refresh-token`: the provider's RFC 7009 revocation endpoint, an `https` URL, when it has one. `auth logout` revokes the refresh token there. |
| `credentials.provider.clientId` | with `type: oauth2-refresh-token` | The id of the client you registered at the provider, with `refreshTokenEnv` the one the refresh token was issued to. It is not a secret. |
| `credentials.provider.clientSecretEnv` | no | With `type: oauth2-refresh-token`: name of the environment variable holding that client's secret. Leave it out for a client that was registered without a secret. When named, it must be set and non-empty when the configuration loads. |
| `credentials.provider.clientAuthentication` | no | With `type: oauth2-refresh-token` and `clientSecretEnv`: how the secret is sent to the token endpoint, `basic` (HTTP Basic) or `body` (in the form). Default: as the issuer's discovery document says, and `body` with `tokenEndpoint`. |
| `credentials.provider.scopes` | no | With `type: oauth2-refresh-token`: list of scopes `auth login` asks for, at most 64 and none twice. Many providers give a refresh token only with one such as `offline_access`. Default: none. |
| `credentials.provider.authorizationParams` | no | With `type: oauth2-refresh-token`: map of further parameters added to the sign-in address, at most 16, for a provider that needs them (Google: `access_type: offline` and `prompt: consent`). Default: none. |
| `credentials.provider.authorizationParams.<id>` | no | `<id>` is here the parameter's name. The rules of `server.auth.provider.authorizationParams.<id>`. |
| `credentials.provider.identity.idToken` | in place of `identity.endpoint` | `true`: the account's identity is the ID token the provider returns. Needs `provider.issuer`. `identity` as a whole is optional: with it, `auth login` and `auth status` show which account signed in. |
| `credentials.provider.identity.endpoint` | in place of `identity.idToken` | An `https` URL that returns the account's identity as a JSON object when called with its new access token. |
| `credentials.provider.identity.subject` | with `identity` | The claim of that identity that is the account's stable id: `sub` for an ID token, `id` at GitHub. |
| `credentials.provider.redirectUri` | no | With `type: oauth2-refresh-token`: where `auth login` receives the answer, for a provider that compares the port or wants `localhost`: an `http` URL on `127.0.0.1`, `[::1]` or `localhost`, with a port and without a query. Default: `http://127.0.0.1:<free port>/oauth/callback`. |
| `credentials.jwt.key.file` | one of `file`, `env` and `keychain` | With `type: signed-jwt` or `oauth2-jwt-bearer`, or with `oauth2-client-credentials` in place of `clientSecretEnv`: path of a file that holds the private key, relative to the configuration file. See [A signed token](#a-signed-token) for the forms a key may have. |
| `credentials.jwt.key.env` | in place of `file` | Name of the environment variable holding the private key. Line breaks may be written as `\n`. Must be set, and hold a key that can be used, when the configuration loads. |
| `credentials.jwt.key.keychain` | in place of `file` | Name of a keychain entry holding the private key as one line, as `<service>/<account>`. `instant-mcp secret set <service>/<account> --key <file>` stores it. |
| `credentials.jwt.key.id` | no | The token's `kid` header, which tells the server which public key to check with. Default: the id in a JWK or a Google key file, if there is one. |
| `credentials.jwt.key.algorithm` | no | `RS256`, `RS384`, `RS512`, `PS256`, `PS384`, `PS512`, `ES256`, `ES384`, `ES512` or `EdDSA`. It must fit the key. Default: `RS256` for an RSA key, and the one that fits for any other. `none` and the shared-secret algorithms (`HS256` and so on) are refused. |
| `credentials.jwt.key.certificateSha256` | no | The SHA-256 thumbprint of the key's certificate, in hexadecimal (with or without colons) or base64url, sent as the `x5t#S256` header, for a server that asks for it. It is not a secret. |
| `credentials.jwt.issuer` | with `type: oauth2-jwt-bearer`, and with `signed-jwt` unless `subject` | The token's `iss` claim. Refused with `oauth2-client-credentials`, where it is the client id. |
| `credentials.jwt.subject` | no | The token's `sub` claim. With `type: signed-jwt` it can stand in place of `issuer`. Refused with `oauth2-client-credentials`, where it is the client id. |
| `credentials.jwt.audience` | with `type: oauth2-jwt-bearer` and `oauth2-client-credentials` | The token's `aud` claim, exactly as the documentation of the API or of the authorization server writes it. It has no default. |
| `credentials.jwt.claims` | no | Map of further claims, at most 32. They are not secret. Default: none. |
| `credentials.jwt.claims.<id>` | no | `<id>` is here the claim's name. A text, a number, `true`, `false` or a list of texts. Not `iss`, `sub`, `aud`, `iat`, `nbf`, `exp` or `jti`. |
| `credentials.jwt.lifetimeSeconds` | no | How long a token lives, from `iat` to `exp`: 120 to 3600. Default 300. |
| `credentials.jwt.type` | no | The token's `typ` header. Default `JWT`. |
| `credentials.header`       | with `type: header` | Header name, for example `X-API-Key`. Headers the HTTP client manages (`Host`, `Content-Length`, `Connection`, `Cookie`, and similar) are rejected.                                                       |
| `http.timeoutMs`           | no       | Integer from 1 to 300000. Default 30000.                                                                                                                                                                                    |
| `http.maxResponseBytes`    | no       | Integer from 1 to 104857600 (100 MiB). Default 5242880 (5 MiB).                                                                                                                                                             |
| `http.maxUploadBytes` | no | Integer from 1 to 104857600 (100 MiB). Default 1048576 (1 MiB). The largest upload a tool sends: a `multipart/form-data` body with its files, fields and part headers together, or [one text or binary body](#one-text-or-binary-body). A call above it is refused and nothing is sent. See [Multipart forms and files](#multipart-forms-and-files). |
| `http.maxCallsPerMinute` | no | Integer from 1 to 10000. The most calls sent to the API, or to the MCP server of `api.mcp`, in any 60 seconds, for all callers of this process together. Default: no limit. See [A limit of calls per minute](#a-limit-of-calls-per-minute). |
| `http.allowPrivateNetwork` | no       | Default `false`. Set `true` only for a legitimate private API. It allows upstream addresses that are private, loopback, or link-local.                                                                                      |
| `server.name` | no | The name the server gives itself when a client connects (`serverInfo.name` in MCP). 1 to 64 letters, digits, `-` or `_`, starting with a letter or digit. Default `instant-mcp`. The `INSTANT_MCP_NAME` environment variable overrides it. See [The server's name](#the-servers-name). |
| `server.transport`         | no       | `stdio` (default) or `http`. The `--transport` option of `serve` overrides it. See [Serving over HTTP](#serving-over-http).                                                                                                  |
| `server.host`              | no       | Address the HTTP transport listens on. Default `127.0.0.1`. Without `server.auth` it must be a loopback address (`127.0.0.1`, `::1`, or `localhost`); anything else stops `serve`. The `--host` option overrides it.        |
| `server.port`              | no       | Port the HTTP transport listens on. Integer from 0 to 65535; `0` picks a free port. Default `3000`. The `PORT` environment variable overrides it, and the `--port` option overrides both.                                    |
| `server.auth.type`         | with `server.auth` | `bearer`: callers of `/mcp` must send a shared token; see [Inbound authentication](#inbound-authentication). `oauth`: callers must send an access token from your identity provider; see [OAuth](#oauth). `upstream`: Instant MCP signs each person in at the API's own provider; this version checks the section and does not serve it, see [Per-person sign-in](#per-person-sign-in). |
| `server.auth.env`          | with `type: bearer` | Name of the environment variable holding the token, or a list of names. A caller is accepted with the value of any of them. Each value must be at least 32 characters. Read when `serve` starts the HTTP transport. |
| `server.auth.issuer`       | with `type: oauth` | The authorization server's issuer identifier, an https URL, exactly as its tokens carry it in `iss` (a trailing slash matters).                                                                                 |
| `server.auth.audience`     | with `type: oauth` | The value a token must carry in `aud`. Normally this server's public URL. Must be an https URL unless `resource` is set.                                                                                        |
| `server.auth.resource`     | no       | With `type: oauth`: this server's public URL, when it differs from `audience`. Default: `audience`.                                                                                                                       |
| `server.auth.requiredScopes` | no     | With `type: oauth`: a list of scopes every token must carry. Default: none; `serve` then prints a line saying that every token for the audience is accepted.                                                                                                                                          |
| `server.auth.writeScopes` | no        | With `type: oauth`: a list of scopes a token must carry, in addition to `requiredScopes`, to call a tool whose operation is a write (`allowWrite: true`). A token without them lists every tool and calls the read tools; see [OAuth](#oauth). Default: none, and every accepted token can call every tool. |
| `server.auth.impliedScopes` | no      | With `type: oauth`: the scope hierarchy of your identity provider, when it has one. A map from a broader scope to the scopes it implies; see [OAuth](#oauth). Default: none, and scopes are compared by name. |
| `server.auth.impliedScopes.<id>` | no | `<id>` is here the name of the broader scope. The value is the list of scopes it implies, at least one. A token that carries the broader scope is treated as carrying those too. |
| `server.auth.allowPrivateNetwork` | no | With `type: oauth`: default `false`. Set `true` only for an identity provider on your own network or a local one. It allows the issuer to use plain http and a private, loopback, or link-local address. With `type: upstream`: the same for `publicUrl` and for the provider's URLs. |
| `server.auth.publicUrl` | with `type: upstream` | This server's URL as clients reach it: an absolute `https` URL without user info, a query or a fragment, normally ending in `/mcp`. Tokens are issued for it, and its origin is the issuer. See [Per-person sign-in](#per-person-sign-in). |
| `server.auth.provider.name` | with `type: upstream` | What the consent page calls the provider, for example `GitHub`. 1 to 100 characters, with no line break or control character, and no space at either end. |
| `server.auth.provider.issuer` | in place of the two endpoints | For an OpenID provider: its issuer identifier, an `https` URL, exactly as its ID tokens carry it in `iss`. Its endpoints and keys are read from its discovery document. Give `issuer`, or `authorizationEndpoint` and `tokenEndpoint`, not both. |
| `server.auth.provider.authorizationEndpoint` | with `tokenEndpoint`, in place of `issuer` | For a provider without a discovery document: the `https` URL people are sent to in order to sign in. No user info or fragment. |
| `server.auth.provider.tokenEndpoint` | with `authorizationEndpoint`, in place of `issuer` | For a provider without a discovery document: the `https` URL where a code and a refresh token are exchanged. The client secret is sent there. No user info or fragment. |
| `server.auth.provider.revocationEndpoint` | no | The provider's RFC 7009 revocation endpoint, an `https` URL, when it has one. `instant-mcp auth remove` revokes the removed person's tokens there. |
| `server.auth.provider.clientId` | with `type: upstream` | The id of the client you registered at the provider for this server: visible characters without spaces. It is not a secret. |
| `server.auth.provider.clientSecretEnv` | with `type: upstream` | Name of the environment variable holding that client's secret. Read when `serve` starts; `validate` does not read it. The secret itself never goes in the file. |
| `server.auth.provider.clientAuthentication` | no | How that secret is sent to the token endpoint: `basic` (HTTP Basic) or `body` (in the form). Default: as the issuer's discovery document says, and `body` when the endpoints are written out. |
| `server.auth.provider.scopes` | no | List of scopes asked of the provider, the same for everyone, at most 64 and none twice. Default: none. |
| `server.auth.provider.authorizationParams` | no | Map of further parameters added to the authorization request, at most 16, for a provider that needs them (Google: `access_type: offline`). Default: none. |
| `server.auth.provider.authorizationParams.<id>` | no | `<id>` is here the parameter's name: letters, digits, `_`, `.` or `-`. The value is a string. The parameters Instant MCP sets itself are rejected: `client_id`, `client_secret`, `redirect_uri`, `response_type`, `response_mode`, `scope`, `state`, `nonce`, `code_challenge`, `code_challenge_method`, `request` and `request_uri`. |
| `server.auth.provider.identity.idToken` | in place of `identity.endpoint` | `true`: the person's identity is the ID token the provider returns. Needs `provider.issuer`, whose keys verify it. Exactly one of `idToken` and `endpoint` is given. |
| `server.auth.provider.identity.endpoint` | in place of `identity.idToken` | An `https` URL that returns the person's identity as a JSON object when called with their new upstream token, for a provider without OpenID Connect (GitHub: `https://api.github.com/user`). |
| `server.auth.provider.identity.subject` | with `type: upstream` | The claim of that identity that is the account's stable id, taken as a string: `sub` for an ID token, `id` at GitHub. Never a login name or an email address. |
| `server.auth.allow.subjects` | one of the three under `allow` | With `type: upstream`, where `allow` is required: the provider's stable ids of the accounts that may sign in. With `type: oauth`, where `allow` is optional: the `sub` claims of the callers that may use the server; see [OAuth](#oauth). A list of strings (a number is written in quotes), at least one, at most 10000, none twice. |
| `server.auth.allow.claims` | one of the three under `allow` | Map of claims the person's identity (`type: upstream`) or the access token (`type: oauth`) must carry, every one of them. At least one, at most 32. |
| `server.auth.allow.claims.<id>` | no | `<id>` is here the claim's name. The value is a string, a number, or `true` or `false`, and is compared exactly, type included. With `type: oauth`, a claim that is a list matches when one of its members is the value. |
| `server.auth.allow.anyone` | one of the three under `allow` | `true`: everyone the provider signs in, or gives a token for the audience, may use this server. No other value is accepted, and it cannot be combined with `subjects` or `claims`. |
| `server.auth.clients.registered` | no | List of clients registered by hand, at most 64, for a client that cannot identify itself with a Client ID Metadata Document. Each is a mapping with `clientId` (none twice), `name`, and `redirectUris`: 1 to 16 URLs, each `https`, or `http` on `127.0.0.1`, `[::1]` or `localhost`, without user info or a fragment. They have no secret. Default: none. |
| `server.auth.clients.metadataDocumentHosts` | no | List of host names, in lower case and without a scheme, port or path, at least one and at most 64. When set, a client's metadata document is accepted only from these hosts. Default: any public `https` host. |
| `server.auth.tokens.accessTokenMinutes` | no | How long an access token Instant MCP issues is valid, in minutes. A whole number from 5 to 60. Default `15`. |
| `server.auth.tokens.refreshTokenDays` | no | Days without use after which a refresh token Instant MCP issued ends. A whole number from 1 to 365. Default `30`. |
| `server.auth.tokens.env` | with `tokens` and `type: oauth` | With `type: oauth` or `type: upstream`: name of the environment variable that holds a shared token, or a list of names, none twice. A caller that sends the value of any of them is accepted without signing in. The rules are those of `server.auth.env` with `type: bearer`; see [Shared tokens beside sign-in](#shared-tokens-beside-sign-in). Default: none. |
| `server.auth.tokens.allowWrite` | no | With `type: oauth` and `writeScopes`: `true` lets a caller with a shared token call the write tools too. Default `false`. Rejected without `writeScopes`, where every accepted caller can call every tool. |
| `server.cors.allowedOrigins` | no     | Origins of the web pages that may call `/mcp` from a browser, for example `https://inspector.example.com`. Each is matched exactly; `*` is rejected. Default: none. See [Clients in a browser page](#clients-in-a-browser-page-cors). |
| `tools.mode`               | no       | `direct` (default): one tool per allowlisted operation. `search`: read operations are reached through three fixed tools, so the tool list stays small for a large allowlist. See [Search mode](#search-mode). |
| `tools.direct`             | no       | With `mode: search`: a list of operationIds that stay tools of their own beside the three search tools. Each must be listed under `operations`, and none twice. Default: none. With `mode: direct` it has no effect. |
| `tools.names`              | no       | `strict`: names made from operationIds have only `A-Z a-z 0-9 _ -` and at most 64 characters, for clients that refuse a dot or a longer name. Without it, dots are kept and the limit is 128. See [Names for strict clients](#names-for-strict-clients). |
| `store.path`               | with `store` | The file of the [encrypted store](#the-encrypted-store). Instant MCP creates it, readable by its owner only. A relative path resolves from the directory of the configuration file. URLs are rejected. |
| `store.keyEnv`             | with `store` | Name of the environment variable that holds the key, or a list of names, none twice. The first encrypts and must be set; every one that is set decrypts. A key is 32 random bytes in base64url (43 characters): `instant-mcp store key` prints one. The key itself never goes in this file. |
| `store.deleteUnusedAfterDays` | no    | A record that nothing read or wrote for this many days is deleted, whatever its own expiry. A whole number from 1 to 3650. Default `90`. |

Fields not listed above are rejected. Because of that, a secret placed inline (for example `credentials.value` or `token`) causes an error instead of being ignored.

### Fixed headers

Some APIs need a header on every request that is not a secret: the name of the client, the version of the app, or the version of the API. In an OpenAPI document this is often a `security` requirement with two schemes that apply together. `api.headers` states such headers:

```yaml
api:
  openapi: ./openapi.json
  baseUrl: https://api.example.com
  headers:
    X-Client-Name: my-agent
```

- **The values are not secret.** They are in the file as they are, and they are not redacted from a tool result. Put a secret in `credentials`. An API that needs two secrets in one request takes [a list](#several-credentials-together).
- **Where they go.** With every request to `api.baseUrl`, for reads and writes, and to no other address: a redirect that leaves `api.baseUrl` is refused, and `credentials.tokenUrl` does not get them.
- **They replace a parameter.** When an operation has a header parameter with the same name (in any case), the fixed value is sent and the tool does not offer the parameter.
- **`validate` says when one is missing.** It warns (`header-not-configured` with `--json`) when an exposed operation needs several headers together and the configuration does not send all of them.

### The Accept header

Every call is sent with `Accept: application/json, */*;q=0.5`: JSON if there is a choice, and anything else otherwise. Some APIs answer an error to that, often a 406 or a 500 to every call, and some choose the version or the form of the answer by this header. `accept` sets another one, for the whole API or for one operation:

```yaml
api:
  openapi: ./openapi.json
  baseUrl: https://api.example.com
  accept: application/json
operations:
  listItems: {}
  getReport:
    accept: application/vnd.example.v2+json
```

The first of these that is set is sent:

1. `accept` of the operation.
2. What [`response.files`](#a-file-as-the-answer) and [`response.stream`](#an-answer-that-arrives-as-a-stream) of the operation ask for.
3. `api.accept`.
4. The default.

- **If an API answers an error to every call**, and the same call works with `curl`, set `api.accept: application/json`, or `"*/*"`, which is what `curl` sends. In YAML a value that starts with `*` needs the quotes.
- **An operation with `files` or `stream`** does not use `api.accept`. If the API refuses the list that is made for it, give the operation an `accept` with the one type it answers with, such as `image/png`.
- **The agent does not see the value** and cannot change it. An `Accept` parameter in the API description is not offered and has no effect.
- **It changes what is asked for, not how the answer is read**: that goes by the answer's own `Content-Type`.
- **Where it goes.** Where `api.headers` go: to `api.baseUrl`, with the [login and logout](how-to/sign-in-with-a-login-call.md) there too, and to no other address.

### Username and password

For an API that signs in with HTTP Basic (RFC 7617):

```yaml
credentials:
  type: basic
  username: my-account # or usernameEnv: EXAMPLE_ACCOUNT
  env: EXAMPLE_PASSWORD
```

Some APIs take the key as the username and want no password. That is said, never assumed: a password variable that is empty is an error.

```yaml
credentials:
  type: basic
  usernameEnv: EXAMPLE_API_KEY
  emptyPassword: true
```

- **What is sent.** `Authorization: Basic` and the base64 form of `username:password`, encoded as UTF-8. It goes to `api.baseUrl` only, under the same rules as the other credentials.
- **What is refused at startup.** A username that contains `:`, which would end it early, and a username or password with a line break or other control character. The error names the field and the variable or keychain entry, never the value.
- **What is never shown.** The password, `username:password` and its base64 form are not logged, and are replaced with `[REDACTED]` in a tool result. A username from `usernameEnv` or `usernameKeychain` is too. One written in the file as `username` is not a secret and is not redacted, so use it for an account id that the API's answers contain.
- **From a description.** `init` and `serve --api` propose this type when the operations take HTTP Basic (`http` with `basic`, or `basic` in Swagger 2.0) and share no other credential. The username is then read from `INSTANT_MCP_USERNAME`, or from the variable `--username-env` names. Given explicitly, `--username-env` asks for HTTP Basic whatever the description declares.

### HTTP Digest

For an API that signs in with HTTP Digest (RFC 7616), as many devices, cameras and older services do:

```yaml
credentials:
  type: digest
  username: my-account # or usernameEnv: EXAMPLE_ACCOUNT
  env: EXAMPLE_PASSWORD
  # allowMd5: true # when the server offers MD5 only
```

- **What is sent.** First the request without a credential and without its body. The server answers `401` with a challenge, and the request is sent again with a hash made from the password and that challenge. The password itself is never sent. An API that asks for Basic instead gets no answer, and the call ends with an error.
- **SHA-256 and MD5.** SHA-256 is used when the server offers it. MD5 is weak: whoever sees the exchange can try passwords against it quickly. So a server that offers MD5 only is refused until you set `allowMd5: true`. Use HTTPS where the API has it.
- **Reads and writes.** A read uses the last challenge again, and is repeated once when the server no longer accepts it. A write always starts with a request without its body, so it takes two requests, and its body is sent once. An API that checks the body before it asks for a sign-in answers that first request with something else, such as `400`; the call then ends with an error and the body is not sent.
- **Limits.** The requests of one call share `http.timeoutMs` and count once for `http.maxCallsPerMinute`.
- **What is never shown.** The password, the `Authorization` header and the hash in it. A username is treated as with `basic`.
- **Where it works.** With an API, `api.graphql` and `api.soap`. Not with `api.mcp`, and not in a list of credentials. `init` and `serve --api` do not propose it: write the section yourself.
- **NTLM and Kerberos** are not supported: see [the decision](architecture.md#ntlm-and-kerberos).

### AWS Signature Version 4

In releases after 0.24.0. For Amazon SQS, S3, IoT Core and other AWS services, and for a private API behind API Gateway or a Lambda function URL. AWS wants each request signed with a secret that is never sent:

```yaml
credentials:
  type: aws-sigv4
  region: eu-west-1
  service: sqs
  accessKeyIdEnv: AWS_ACCESS_KEY_ID # or accessKeyId: AKIA...
  env: AWS_SECRET_ACCESS_KEY # or keychain: aws/orders-agent
  # sessionTokenEnv: AWS_SESSION_TOKEN # only for temporary keys
```

[Call an AWS service](how-to/call-an-aws-service.md) has a whole configuration, with an IAM policy for it. AWS itself has not accepted a request signed by Instant MCP yet: the guide says [what has been run](how-to/call-an-aws-service.md#what-has-been-run).

- **Where keys come from.** Only from the places named here, read again for every call. Nothing is looked for in `~/.aws`, in a profile, or at the addresses where EC2, ECS and EKS give a role's keys. A Lambda function has its role's keys in the three variables above.
- **What is signed.** The request as it leaves: method, address, body, `Host`, `Content-Type` and every `X-Amz-*` header, also those of `api.headers`. The signature goes in the `Authorization` header, never in the URL. S3 and OpenSearch Serverless (`aoss`) also get the hash of the body in `X-Amz-Content-Sha256`, which they require. With VPC Lattice (`vpc-lattice-svcs`) the body is not signed, because AWS does not support it there.
- **Every request has a signature of its own**, also one that follows a redirect and each check of [`wait`](#work-that-finishes-later). A write is sent once. After a `401` or `403` a read is repeated once, and only when the keys have changed in the meantime.
- **Names that belong to the signature.** `X-Amz-Date`, `X-Amz-Security-Token`, `X-Amz-Content-Sha256` and the query parameters of a presigned address (`X-Amz-Signature` and the others) are refused in `api.headers` and in a described call, and left out of a tool's inputs when a description has them.
- **The clock.** A signature is valid for some minutes. When AWS refuses a request with `400`, `401` or `403` and its clock differs from this machine's by more than 30 seconds, the answer has a line that says so. The clock is not corrected.
- **What is never shown.** The secret, the session token, the `Authorization` header and the signature. The access key id is not a secret, and AWS's errors may have it.
- **Where it works.** With an API, a described call, `api.graphql` and `api.soap`. Not with `api.mcp`, and not in a list of credentials. `init` and `serve --api` name it when a description declares it (`x-amazon-apigateway-authtype: awsSigv4`) and do not write it: write the section yourself.

### A WS-Security username token

For a SOAP service ([`api.soap`](#a-soap-service-as-the-upstream)) that takes a username and a password inside the envelope:

```yaml
credentials:
  type: wss-username
  passwordType: digest # or text
  usernameEnv: HR_USER # or username: my-account
  env: HR_PASSWORD
```

- **What is sent.** A `wsse:Security` header with `mustUnderstand="1"` and one `UsernameToken`, as the UsernameToken Profile 1.0 of OASIS has it. No HTTP header is added, and the credential cannot be combined with another one.
- **`text`** sends the password as it is. `api.soap.url` must be `https`, also with `http.allowPrivateNetwork: true`.
- **`digest`** sends Base64(SHA-1(nonce + time + password)) with the nonce and the time, in place of the password. Both are new for every request, also for one that follows a redirect or is sent again after a 401. The service compares the time with its clock, so the clock of the machine must be right. The digest keeps the password out of the message. It does not protect the message: use `https` where the service has it.
- **What is refused at startup.** A username or password that is empty, or has a line break, another control character or a character XML cannot carry. The error names the field and the variable or keychain entry, never the value.
- **What is never shown.** The password and the digest are not logged, and are replaced with `[REDACTED]` in results, faults and errors, also as XML writes them. A username from `usernameEnv` or `usernameKeychain` is too; one written as `username` is not a secret.
- **What is not sent.** A `Timestamp`, a signature, encryption or a SAML token. A service that requires one of them refuses the call. For `text`, no nonce or time.

### SOAP headers of a service's own

For a SOAP service ([`api.soap`](#a-soap-service-as-the-upstream)) that wants headers its WSDL declares, such as an account id and a token:

```yaml
api:
  soap:
    # url, wsdl and sha256, as init wrote them
    headers:
      CustomerId: "1234567"
credentials:
  - type: soap-header
    element: DeveloperToken
    env: ADS_DEVELOPER_TOKEN
  - type: soap-header
    element: AuthenticationToken
    env: ADS_ACCESS_TOKEN
```

- **Fixed or secret.** A value in `api.soap.headers` is in the file as it is and is not redacted. A secret goes in `credentials`, one alone or [several](#several-credentials-together), also beside `bearer` or `header`. Fixed headers can stand beside any credential, a [username token](#a-ws-security-username-token) included.
- **The name** is the header's element in the WSDL. For a value inside it, write the way there: `RequesterCredentials/Credentials/Password`. An attribute is named like an element, and the text beside attributes is `value`. No prefix: the namespaces come from the snapshot. Fixed and secret values can fill parts of one header.
- **Where they go.** In the envelope of each operation whose binding asks for the header, and with no other operation.
- **What the agent can do with them.** Nothing. They are not in the tool, and no argument changes them.
- **What is refused at startup.** A header that no listed operation asks for, a path that does not name one value, a fixed value that is not of its type, and a header that lacks a part the WSDL requires. A secret with a line break, another control character or a character XML cannot carry; whether it is of its type is checked at each call. No message has the value.
- **What is never shown.** The secrets are not logged, and are replaced with `[REDACTED]` in results, faults and errors, also as XML writes them.
- **What is not sent.** `mustUnderstand`, a header the WSDL does not declare, and a signature made for each call. An OAuth token that Instant MCP obtains or renews goes in `Authorization`, not here: a token in a `soap-header` must be kept fresh by something else.

### A key in the query

For an API that accepts its key only as a query parameter (`?api_key=...`):

```yaml
credentials:
  type: query
  parameter: api_key
  env: EXAMPLE_API_KEY
```

**The key is then in the URL of every request, and the API and any proxy in between may write it to their logs.** Instant MCP cannot prevent that. Use this type only when the API takes the key in no other way: many that document a query parameter also accept a header. `validate` repeats this as a warning (`credential-in-url` with `--json`).

- **What is sent.** `<parameter>=<value>`, percent-encoded, after the query parameters of the call. It is added when the request is sent, to that request only, and goes to `api.baseUrl` only: a redirect to another origin is refused, and one within the API carries the key once, whatever the redirect's own query says.
- **What the agent can do with it.** Nothing. A query parameter of the same name in the description is not offered, also when it is required, and a call whose arguments would set it another way (the keys of an object parameter) is refused before anything is sent. Names count as the same when a server could read them as the same: in any case, with `.` for `_`, or with `[...]` after them.
- **What is never shown.** The key is in no URL that Instant MCP logs, reports in an error or returns. A result that repeats it, as it is or percent-encoded, has `[REDACTED]` in its place.
- **What is refused at startup.** A value with a line break or other control character. The error names the variable or keychain entry, never the value.
- **From a description.** `init` and `serve --api` propose this type only when the operations offer no bearer token, OAuth, API key in a header, or HTTP Basic. When they do, that is proposed, and the output says why it is better. If only some operations take nothing but the query parameter, the others decide, and the API refuses the calls of those.
- **Not with** `api.mcp`, `api.graphql` or `api.soap`.

### A secret in a cookie

For an API that reads its key or session from a cookie (`apiKey` with `in: cookie` in a description):

```yaml
credentials:
  type: cookie
  cookie: session_id
  env: EXAMPLE_SESSION
```

- **What is sent.** `Cookie: <cookie>=<value>`, after the cookies of the call. The value is sent as it is, not percent-encoded: store what stands after `<cookie>=`, without the name. It goes to `api.baseUrl` only, under the same rules as the other credentials.
- **What the agent can do with it.** Nothing. A cookie parameter of the same name in the description is not offered, also when it is required. Names count as the same when a server could read them as the same, as for [a key in the query](#a-key-in-the-query).
- **What is refused.** A value with a space, `;`, or a character outside printable ASCII, which would end the cookie or start another one: at startup, and again when a request is made, since the value is read again then.
- **What is never shown.** A result that repeats the value, as it is or percent-decoded, has `[REDACTED]` in its place.
- **Cookies that the API sets are not kept.** A `Set-Cookie` in an answer is ignored. When a session ends, or the API replaces its cookie, set the variable or the keychain entry again. To get the cookie from a login, use [`type: login`](#a-login-call-of-the-apis-own).
- **From a description.** `init` and `serve --api` propose this type only when the operations take nothing else: a cookie is most often the session of a person's browser, which ends.
- **Not with** `api.mcp`, `api.graphql` or `api.soap`.

### A login call of the API's own

For an API that has no key and no standard sign-in, but a login call that takes a username and a password and answers with a token or sets a cookie. If the API can give you a key, use that instead: it can be limited and revoked, and there is no session to keep.

```yaml
credentials:
  type: login
  request:
    path: /api/login # under api.baseUrl; or url, for another host
    body:
      json: { username: "{user}", password: "{password}" } # or form
  secrets:
    user: { env: EXAMPLE_USER }
    password: { env: EXAMPLE_PASSWORD } # or keychain
  tokens:
    - from: { json: data.token }
      to: { header: X-Session-Token }
  logout: { path: /api/logout } # optional: ends the session
```

[Call an API that you sign in to with a password](how-to/sign-in-with-a-login-call.md) is the guide, with examples. For a session cookie, `tokens` is `[{ from: { cookie: SID } }]`: the cookie is sent back under its own name.

- **The login.** It is made when a tool is first called, and calls that arrive together share it. It is not a tool. An operation with its method and address is refused at startup, and a call whose path would make it that address, or that the API redirects there, is refused too. Fixed text in `request.query` is part of the address, so an API with one path for everything can be used when a query parameter names the operation. One that tells its calls apart by the body only, such as JSON-RPC, cannot.
- **`request`.** `"{name}"` as a whole value is a secret from `secrets`; it is encoded for its place, so any character is safe in it. A secret is refused in the path, the address and its query, and a password written in the file is refused. `api.headers` are sent too when the login goes to the origin of `api.baseUrl`. A redirect is not followed.
- **`tokens`.** `from` has one of `json` (the path of a text in the answer), `header`, `cookie`, or `body: true` (the whole answer is the token). `to` has one of `header`, with an optional `scheme` such as `Token`, `cookie`, or `query`. Without `to`, a cookie is sent as the same cookie, and anything else as `Authorization: Bearer`. A token in the query can end up in logs, and `validate` warns of it. Tokens go to `api.baseUrl` only, and are kept in memory only.
- **How long a token is used.** `lifetimeSeconds`; without it the seconds at `expiresIn`; without that the `Max-Age` or `Expires` of a cookie in `tokens`; without any, until the API refuses it. A new login is made shortly before the end. State a lifetime when you know it: then a write does not meet an ended session.
- **When the API refuses a call.** With a status in `refusedStatus` the token is replaced by a new login, and a read is sent once more. **A write is not sent again**: the agent gets the API's answer, and the next call uses the new token. Add `403` only for an API that answers it when there is no session, since most use it for a missing permission. Refusals cause at most one login a minute, and none while no call was ever accepted with the token.
- **When the login is refused.** Any other `4xx`, a redirect, or a success without every token counts as refused, and it is **not tried again** until a secret's value changes or the server restarts: repeated logins lock accounts. After `408`, `425` or `429` the next login waits as long as `Retry-After` says, from 1 to 15 minutes. After a `5xx`, no answer, or an answer that is cut off or broken it waits 5 seconds, then twice as long each time, up to 5 minutes. Until then calls fail at once and nothing is sent to the API.
- **What is never shown.** Every value under `secrets`, every token and the `Authorization` header made from `basic`. Of the login's answer only the status is ever shown.
- **One account.** Every caller acts as the account that signs in. Give the agent one of its own, with few rights. Over HTTP `validate` warns of it.
- **`logout`.** The call is sent with the tokens, as every call is, and with fixed text only. It is sent when the server stops, for 5 seconds at most, and for a token that was replaced, after `http.timeoutMs`: until then a call that is on its way may still carry it. A logout that fails is ignored, and a redirect is not followed. It is not a tool, and an operation with its method and address is refused as the login is. Without `logout` the session is left to end by itself. Some APIs allow only a few at a time. A process that is killed (`SIGKILL`) and the Lambda function log nothing out.
- **Not with** `api.mcp`, `api.graphql`, `api.soap`, a list of credentials, `serve --api`, `serve --manage` or a configuration from environment variables alone. `init` does not propose it: write the section yourself, then run `validate --check-credentials`.

### Several credentials together

For an API that asks for two secrets in one request, such as an application id and a key, `credentials` is a list:

```yaml
credentials:
  - type: header
    header: X-App-Id
    env: EXAMPLE_APP_ID
  - type: header
    header: X-App-Key
    env: EXAMPLE_APP_KEY
```

- **What can be in it.** 2 to 8 entries of type `bearer`, `header`, `query`, `cookie` or `soap-header`, in any combination, also two query parameters or two cookies. Each has the fields and the rules it has alone, and its own `env` or `keychain`. `basic`, `digest`, `aws-sigv4`, `wss-username`, `login`, `oauth2-client-credentials`, `oauth2-jwt-bearer`, `signed-jwt`, `oauth2-refresh-token` and `person` are used alone.
- **What is sent.** All of them, with every request to `api.baseUrl`. When one has no value, nothing is sent and the error names it.
- **What is refused at startup.** Two in the same place: the same header in any case, `bearer` beside a header named `Authorization`, or query parameters or cookies a server could read as the same name. Also a variable that is not set or a keychain entry that does not exist, named by its place in the list (`credentials[1].env`).
- **What is never shown.** Each secret is redacted from results, errors and the log, and none goes to another origin after a redirect. [A key in the query](#a-key-in-the-query) can still end up in the logs of the API, and `validate` warns of each.
- **After a `401` from the API.** Every entry kept in the keychain is read again. If one changed, a read is sent once more.
- **From a description.** When an operation's `security` names schemes that apply together, `init` writes the list as a comment, with a variable name to fill in for each; `--token-env` or `--keychain` names one secret and does not say which it is, so it is not used. `--username-env` still asks for HTTP Basic: that section is written, with a comment that names what else the operation needs. When one of the schemes cannot be sent beside the others, `init` names it and writes no section. When only some operations need several and they cannot all be sent, the credential of the others is written, with a comment that says what is missing.
- **Not from arguments or variables.** `serve --api`, `serve` from the environment and `serve --manage` send one credential, and say when an operation needs more. `env` refuses a file that has a list.
- **With `api.mcp`, `api.graphql` and `api.soap`** a list can have `bearer` and `header`, not `query` or `cookie`. With `api.soap` it can have `soap-header` too, which goes nowhere else.

A value that is not a secret, such as the name of the client, goes under [`api.headers`](#fixed-headers) instead.

### OAuth client credentials

For an API that has no long-lived token and issues short-lived access tokens for a client id and secret (the OAuth 2.0 client credentials grant, RFC 6749 section 4.4):

```yaml
credentials:
  type: oauth2-client-credentials
  tokenUrl: https://auth.example.com/oauth/token
  clientIdEnv: EXAMPLE_CLIENT_ID
  clientSecretEnv: EXAMPLE_CLIENT_SECRET
  scopes: [read:items] # optional
  audience: https://api.example.com # optional, for providers that need it
```

- **When a token is asked for.** On the first tool call, not at startup. It is kept in memory, used for every call and every caller, and replaced shortly before it expires (60 seconds before, or a tenth of its lifetime if that is less). Concurrent calls share one token request. The token is never written to disk.
- **After a `401` from the API.** One new token is asked for. A read is sent once more with it; a write is never sent twice.
- **The token request.** `POST` to `tokenUrl` with `grant_type=client_credentials`, `scope` and `audience` in the form body, and the client id and secret in an HTTP Basic `Authorization` header, or [a signed token in the body](#a-signed-token-for-an-access-token). It has the time limit of `http.timeoutMs` and the address rule of `http.allowPrivateNetwork`, and a redirect is not followed.
- **What is never shown.** The client secret and the access token are not logged, and both are replaced with `[REDACTED]` in a tool result. A token request that fails is a `credential-unavailable` tool error with a fixed message: the token endpoint's status code, the error code when it is one of the six of RFC 6749 (such as `invalid_client`), and nothing else it answered.
- **Checking it.** `validate` checks that both variables are set. `validate --check-credentials` also asks for a token; see [`validate`](#validate---check-credentials).

[Call an API that issues short-lived tokens](how-to/use-oauth-client-credentials.md) is the guide. This is separate from [`server.auth`](#oauth), which decides who may call Instant MCP.

### A signed token

For an API that takes a token (JWT) you sign with your own private key as the bearer token, such as App Store Connect, Snowflake, or GitHub for the calls about an app. The API has the public half of the key. [Call an API that wants a token signed with a private key](how-to/sign-in-with-a-private-key.md) is the guide, with Google, Okta and App Store Connect.

```yaml
credentials:
  type: signed-jwt
  jwt:
    key:
      file: ./AuthKey_ABC123.p8 # or env, or keychain
      id: ABC123
    issuer: 57246542-96fe-1a63-e053-0824d011072a
    audience: appstoreconnect-v1
```

- **What the key may look like.** A PEM (`PRIVATE KEY`, `RSA PRIVATE KEY` or `EC PRIVATE KEY`), a JWK, a Google key file, or the PKCS#8 key as one line of base64, which is what a keychain entry can hold. Of a Google key file only `private_key` and `private_key_id` are read; no address in it is used. The kinds are RSA of at least 2048 bits, P-256, P-384, P-521 and Ed25519. A public key, a certificate alone, a key with a passphrase and a shared secret are refused, each with its own message.
- **The key is checked at startup.** `validate` and `serve` stop when it cannot be used. `validate` prints its kind, the algorithm, and the SHA-256 fingerprint of the public key, which some APIs ask for and which is not secret.
- **A key file other users can read is a warning**, `key-file-exposed` with `--json`, from `validate` and `serve`: when users outside the file's owner and group can read or change it, or its group can change it. The server starts, because Docker and Kubernetes often mount a secret so. On Windows this is not checked.
- **When a token is signed.** On the first tool call. It is kept in memory, used for every call and every caller, and signed again shortly before it expires (a tenth of its lifetime, at most 60 seconds). The key is read again each time, so a key that was replaced is used from the next token on, without a restart.
- **The times in it.** `iat` is 30 seconds in the past, so that a clock a little ahead does no harm, and `exp` is `iat` plus `lifetimeSeconds`. If the API refuses every token, compare the clock, `issuer`, `audience` and the fingerprint first.
- **After a `401` from the API** a new token is signed. A read is sent once more with it; a write is never sent twice.
- **What is never shown.** The key and the token are not logged, and both are replaced with `[REDACTED]` in a tool result. A message about a key never quotes it.
- **Where the token goes.** To the API's configured address only. A redirect that leaves it is refused.

This type does not work with `instant-mcp env`, `serve --api`, a server configured from environment variables alone, or in a list of credentials.

### A signed token for an access token

Two ways to exchange a token signed with your private key for a short-lived access token. The section `jwt` is the one of [A signed token](#a-signed-token), and so are the forms of the key, the check at startup and the warning about its file.

**The JWT bearer grant** (RFC 7523, section 2.1), as for a Google service account:

```yaml
credentials:
  type: oauth2-jwt-bearer
  tokenUrl: https://oauth2.googleapis.com/token
  jwt:
    key:
      file: /run/secrets/google.json # or env, or keychain
    issuer: reports@my-project.iam.gserviceaccount.com
    audience: https://oauth2.googleapis.com/token
    claims:
      scope: https://www.googleapis.com/auth/drive.readonly
```

**Client credentials without a client secret** (`private_key_jwt`, RFC 7523, section 2.2), as with Okta and Microsoft Entra:

```yaml
credentials:
  type: oauth2-client-credentials
  tokenUrl: https://example.okta.com/oauth2/v1/token
  clientIdEnv: OKTA_CLIENT_ID
  scopes: [okta.users.read]
  jwt: # in place of clientSecretEnv
    key:
      env: OKTA_PRIVATE_KEY
      id: my-key-1
    audience: https://example.okta.com/oauth2/v1/token
```

- **`audience` is required, and there is no default**, because providers differ: some want the address of the token endpoint, others the authorization server's issuer identifier. Take it from the provider's documentation.
- **Who signs.** With `oauth2-jwt-bearer`, `issuer` is required, and `subject` is sent only when you give it. With `oauth2-client-credentials` both are the client id, and setting them is an error.
- **Scopes.** `scopes` is a parameter of the token request. Google wants them in the signed token instead, as `jwt.claims.scope`.
- **A signed token is used once.** Each token request has a new one, with its own `jti`, an `iat` and `nbf` 30 seconds in the past, and the lifetime `jwt.lifetimeSeconds`. The key is read again each time.
- **Where it goes.** In the form body of the `POST` to `tokenUrl`, and nowhere else. The `token_uri` in a Google key file is not used, and neither is any address in the endpoint's answer.
- **The access token** is kept, shared, renewed and replaced after a `401` as with [a client secret](#oauth-client-credentials).
- **When the endpoint refuses it**, the message has the status and the error code, and for `invalid_grant` and `invalid_client` what to check: the audience, the issuer, the key and the clock.
- **What is never shown.** The key, the signed token and the access token are not logged, and are replaced with `[REDACTED]` in a tool result.

These do not work with `instant-mcp env`, `serve --api`, a server configured from environment variables alone, or in a list of credentials.

### One account's refresh token

For an API that a person signs in to with OAuth, when every call may act as one account, such as your own on your own machine. You sign in once, and Instant MCP renews the short-lived access tokens from then on. Either sign in with [`instant-mcp auth login`](#sign-in-with-auth-login), or give a refresh token you obtained elsewhere:

```yaml
credentials:
  type: oauth2-refresh-token
  provider:
    name: Example
    tokenEndpoint: https://auth.example.com/oauth/token # or issuer
    clientId: my-client-id
    clientSecretEnv: EXAMPLE_CLIENT_SECRET # leave out for a client without a secret
  refreshTokenEnv: EXAMPLE_REFRESH_TOKEN
store:
  path: ./instant-mcp.store
  keyEnv: INSTANT_MCP_STORE_KEY # npx instant-mcp store key
```

- **Everyone is one account.** Whoever calls the server acts as the account that signed in. With `server.transport: http`, `validate` and `serve` warn of it. For each person's own access use [per-person sign-in](#per-person-sign-in).
- **Why a store is required.** Many providers replace the refresh token at each renewal, and the old one stops working. The new one is kept in the [encrypted store](#the-encrypted-store), so a restart goes on from it. The value in the variable is then no longer used.
- **When it is renewed.** On the first call that needs a token, and shortly before an access token expires. Several servers on one computer can use the same store, for example one per MCP client: one of them renews, and the others use the result.
- **After a `401` from the API.** The token is renewed once. A read is sent once more with it; a write is never sent twice.
- **When the sign-in ends.** The provider can end it: it was revoked, or not used for too long. Calls then fail and say what to do: run `instant-mcp auth login`, which a running server notices at its next call, or, with `refreshTokenEnv`, put a new refresh token in the variable and restart the server. The server starts without a usable sign-in too, and says so on stderr. `validate` warns when a configuration without `refreshTokenEnv` has no sign-in yet.
- **Addresses.** The provider's URLs must be `https` and public, unless `http.allowPrivateNetwork: true` is set.
- **What is never shown.** The refresh token, the access token and the client secret are not logged, and are replaced with `[REDACTED]` in a tool result.
- **Where it does not work.** `serve --manage`, `serve` from the environment, `instant-mcp env`, the library and AWS Lambda refuse it: they have no store on disk to keep the renewed token in, or no way to state the provider.

[Call the API as one account that signs in](how-to/sign-in-as-one-account.md) is the guide, and says [when to choose which](how-to/sign-in-as-one-account.md#when-to-choose-which).

#### Sign in with `auth login`

Leave `refreshTokenEnv` out, and give the address to sign in at (or `issuer`) and the scopes:

```yaml
credentials:
  type: oauth2-refresh-token
  provider:
    name: Example
    authorizationEndpoint: https://auth.example.com/oauth/authorize # or issuer, in place of both
    tokenEndpoint: https://auth.example.com/oauth/token
    clientId: my-client-id
    scopes: [read, offline_access]
store:
  path: ./instant-mcp.store
  keyEnv: INSTANT_MCP_STORE_KEY
```

```bash
npx instant-mcp auth login --config instant-mcp.yaml
```

| Command | What it does |
| --- | --- |
| `auth login --config <path>` | Opens the provider's sign-in page in your browser, waits up to five minutes, and stores the sign-in in place of any there. The old one is not revoked. Refused while `refreshTokenEnv` is named. |
| `auth login --no-browser --config <path>` | Prints the address instead. When the browser runs on another computer it ends at a page that does not load: copy that address from the browser, paste it into the terminal and press Enter. |
| `auth status --config <path>` | Prints whether there is a sign-in, since when, for which account (with `provider.identity`) and scopes, and when the access token expires. It asks nothing of the provider and changes nothing. |
| `auth logout --config <path>` | Deletes the sign-in, and revokes it at the provider when `provider.revocationEndpoint` is set. It says whether that was done, and what is left for you to do. With `refreshTokenEnv` the given token is not used again on this store either; the command then usually needs that variable set. |

- **Register the redirect address.** The answer comes back to `http://127.0.0.1:<port>/oauth/callback` on your computer. The port is a free one each time, which providers that follow RFC 8252 accept. For one that compares the port, register an address such as `http://localhost:8765/callback` and set it as `provider.redirectUri`.
- **What is accepted.** Only a request to that address, on this computer, with the random `state` of this sign-in. Anything else is refused, and the command goes on waiting.
- **The store is tried first.** If it cannot be written the browser is not opened. If it cannot be written afterwards, the command tries for 30 seconds and then says that the sign-in is lost.
- **Each command needs the store's key** in the environment, and works with or without a server running. None prints a token, a code or a secret.

### `validate --check-credentials`

`validate` makes no network request by default. With `--check-credentials` and credentials of type `oauth2-client-credentials` or `oauth2-jwt-bearer`, it asks the token endpoint for a token, as the first tool call would, prints `Credentials: the token endpoint <url> gave an access token`, and exits 1 with the reason when none is given. The token is dropped and never printed, and the API itself is not called. With `oauth2-refresh-token` it renews the sign-in once and keeps the new tokens in the store, because dropping them could end the sign-in; it needs the store's key, and may run beside a server. With `login` it signs in once, which counts as an attempt at the API, says whether every token was in the answer, and drops them; the session it opened is left to end by itself. With `signed-jwt` it signs a token and does not send it. For `bearer`, `header`, `query`, `basic`, `digest`, `aws-sigv4` and `wss-username` there is nothing to ask: the line says that the values are there.


### Editor support

The rules in the table are published as a JSON Schema,
[`schema/instant-mcp.v1.schema.json`](../schema/instant-mcp.v1.schema.json), generated from the definitions the loader validates with. It is also in the npm package, at `node_modules/instant-mcp/schema/instant-mcp.v1.schema.json`. An editor with YAML language support uses it to complete field names, show their descriptions, and mark unknown fields, when the file starts with this line:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/AIProductLabs/instant-mcp/vX.Y.Z/schema/instant-mcp.v1.schema.json
```

`vX.Y.Z` is the release tag of the version you run. `instant-mcp init` writes the line into a new configuration. The line is a comment: `instant-mcp` ignores it, and nothing is downloaded by `serve` or `validate`. The schema states field names, types, allowed values, and limits; rules that need more than that (the form of a URL, operationIds that must exist in the OpenAPI document) are checked by `validate` only. See [Get completion and error checking in your editor](how-to/editor-completion.md).

### How the allowlist becomes tools

- Each allowlisted operationId must exist in the OpenAPI document. An operationId that is missing (or that was skipped while loading the document) stops startup with an error that names it.
- An allowlisted operation becomes one MCP tool named after its operationId. Allowlist entries use the operationId exactly as the document writes it. The tool name is the operationId with every character outside `A-Z a-z 0-9 _ - .` replaced by `_`, cut to 128 characters: `repos/list-for-org` becomes the tool `repos_list-for-org`. If two allowlisted operationIds give the same tool name, startup fails with an error naming both; allowlist only one of them, or [give one another name](#choosing-a-tools-name). Its arguments are the operation's path, query, header, and cookie [parameters](#parameters), plus `body` for a [request body](#request-bodies). When two parameters in different locations share a name, both are renamed `<in>.<name>` (for example `path.id` and `query.id`). There is never an argument for the upstream URL or host.
- Write operations (any method other than GET, HEAD, OPTIONS, or QUERY) are left out unless their entry sets `allowWrite: true`. The same check runs again on every call, so a write cannot be invoked by naming it directly.
- Tool annotations such as `readOnlyHint` and `destructiveHint` come from the HTTP method. They are hints for clients and do not grant or deny anything.
- Hidden characters are removed from titles and descriptions, also those inside an input schema: control, bidi and zero-width characters, and Unicode's tag characters (U+E0000 to U+E007F), which can carry text that a model reads and you do not see. The flag of a region, such as Scotland's, is written with tag characters and becomes a plain black flag. An operation is skipped with a warning when its operationId, or the name of a parameter or schema property, has such a character. Data in a schema (`enum`, `default`, `example`) is left as it is.

### Parameters

A parameter is sent as its `style` and `explode` say. For a value `blue`, a list `blue`, `black`, and an object `R: 100`, `G: 200`:

| In | `style` | `explode` | Text | A list | An object |
| --- | --- | --- | --- | --- | --- |
| path, header | `simple` (the default) | `false` (the default) | `blue` | `blue,black` | `R,100,G,200` |
| path, header | `simple` | `true` | `blue` | `blue,black` | `R=100,G=200` |
| path | `label` | `false` (the default) | `.blue` | `.blue,black` | `.R,100,G,200` |
| path | `label` | `true` | `.blue` | `.blue.black` | `.R=100.G=200` |
| path | `matrix` | `false` (the default) | `;c=blue` | `;c=blue,black` | `;c=R,100,G,200` |
| path | `matrix` | `true` | `;c=blue` | `;c=blue;c=black` | `;R=100;G=200` |
| query | `form` (the default) | `true` (the default) | `c=blue` | `c=blue&c=black` | `R=100&G=200` |
| query | `form` | `false` | `c=blue` | `c=blue,black` | `c=R,100,G,200` |
| query | `spaceDelimited` | `false` (the default) | | `c=blue%20black` | `c=R%20100%20G%20200` |
| query | `pipeDelimited` | `false` (the default) | | `c=blue%7Cblack` | `c=R%7C100%7CG%7C200` |
| query | `deepObject` | `true` (the default) | | | `c%5BR%5D=100&c%5BG%5D=200` |
| cookie | `form` (the default) | `true` (the default) | `c=blue` | | |
| cookie | `form` | `false` | `c=blue` | `c=blue,black` | `c=R,100,G,200` |

A parameter described with `content` in place of `schema`, with the one media type `application/json` or `application/...+json`, is sent as JSON text. The agent gives the value itself, not the text. In a header, characters outside ASCII are written as JSON escapes.

- **What cannot be sent is not guessed.** An empty cell above has no defined form. Neither has a list or an object inside a list or an object, `deepObject` with `explode: false`, `spaceDelimited` or `pipeDelimited` with `explode: true`, another style, or `content` of another type. An optional parameter is left out of the tool, and an operation that requires one is skipped, each with a warning (`unsupported-parameter-style`). A parameter that takes several kinds of value is offered with those that have a form in one of the styles after `form`, and the same warning says so.
- **`label` and a list in it.** Versions of the specification before 3.0.4 and 3.1.1 print `.blue.black` for a list also without `explode`. That was corrected to the form above, which is the one of RFC 6570 that all of them refer to.
- **Some values are refused in a call** (`invalid-arguments`, nothing is sent), because the API would read something else: a space, a `|` or a tab inside a value that is separated by it; a `.` inside a value of an exploded `label`; an empty list or object in every style but `simple` and the `form` of a query; and an object key that is empty, or has `[` or `]` with `deepObject`. In a path, `/`, `\`, `..` and their encoded forms are always refused.
- **No argument adds another parameter.** Every value is percent-encoded, in a cookie too. The keys of an exploded object are names of their own, and one that is the name of another parameter of the operation is refused; with `matrix`, of another one in the same segment of the path. Two objects that would send the same key there are refused too. So is a key of a `deepObject` when its whole name, such as `filter[id]`, would set another one. Names count as the same when a server could read them as the same: PHP reads `filter.id` as `filter_id`.
- **Cookies** go in one `Cookie` header. A header parameter named `Cookie` is ignored, as before, and the cookie that [carries the credential](#a-secret-in-a-cookie) is not offered.

### Request bodies

A body is sent in one of five forms. When the description offers several, the first in this order is used:

| Media type | Sent as |
| --- | --- |
| `application/json` | JSON. |
| `application/...+json` (`application/merge-patch+json`, `application/vnd.api+json`) | JSON, with the media type the description names. |
| `application/x-www-form-urlencoded` | A form: the body's properties are its fields. |
| `multipart/form-data` | A form whose fields can be [files](#multipart-forms-and-files). It is used before a URL-encoded form when it takes a file. |
| One text or binary type, such as `text/csv`, `application/octet-stream` or `image/*` | [The content the agent gives](#one-text-or-binary-body), as it is. |

How a list or an object becomes fields of a URL-encoded form is what the description's `encoding` says:

| Value | `encoding` | Sent (before percent-encoding) |
| --- | --- | --- |
| A list | none, or `style: form` | `ids=1&ids=2` |
| A list | `explode: false` | `ids=1,2` |
| An object | `style: form` | `w=3&h=4` |
| An object | `style: form`, `explode: false` | `size=w,3,h,4` |
| An object | `style: deepObject` | `size[w]=3&size[h]=4` |

- **What cannot be sent is not guessed.** These have no defined form: an object without a `style` or `explode`; a list or an object inside a list or an object; `deepObject` for a list, for a plain value, or with `explode: false`; any other style; an `encoding` with only a `contentType` other than `text/plain`. An optional field is left out of the tool, with a warning that names it (`ignored-request-body`); an operation that requires one is skipped (`unsupported-construct`). Where a field takes several kinds of value, the ones that can be written stay. Where a body has alternatives (`anyOf`, `oneOf`), one that requires such a field is removed and the others stay.
- **Only the fields the description declares are sent**, also when its schema allows others.
- **Some values are refused in a call** (`invalid-arguments`, nothing is sent), because the API would read something else: null, an empty list, an empty object, a comma inside a comma-separated value, and an object key that is empty, contains `[` or `]`, or is the name of another field, also one that was left out.
- **Not supported**: XML, and `multipart/*` types other than `multipart/form-data`. An optional body is left out and an operation that requires one is skipped, each with a warning.

### Multipart forms and files

Each field of a `multipart/form-data` body is a part of its own. The rules above on declared fields, null and empty lists apply here too. An upload is a write, and needs `allowWrite: true`. See [Upload a file](how-to/upload-a-file.md).

| Value | Sent as |
| --- | --- |
| Text, a number, a boolean | Text in UTF-8, with the `text/...` type in the field's `encoding`, if there is one. |
| An object | JSON, with the type `application/json` or the `+json` type in `encoding`. |
| A list | One part for each item, with the same name. |
| A file: `format: binary`, or `type: file` in Swagger 2.0; in OpenAPI 3.1 also a string with a `contentMediaType` other than JSON, and a schema that says nothing | The file's bytes, with its name and media type. |

In the tool's input a file is an object:

| Property | Value |
| --- | --- |
| `filename` | A name of 1 to 255 bytes, without `/`, `\`, `"` or a control character. |
| `content` | The content itself. **Never a path**: the server does not read a file from its own machine. |
| `encoding` | `text`, or `base64` for a binary file (standard alphabet, with padding, no line breaks). `text` is sent as UTF-8, so a file whose type names another `charset` must be `base64`. |
| `contentType` | Only when the description does not name one type. Required when it names several or a range such as `image/*`; otherwise optional, `application/octet-stream` by default. `multipart/*` and `message/*` are refused. |

- **The size limit** is `http.maxUploadBytes`, 1 MiB by default. It counts the whole body: files, fields and part headers. A larger call is refused (`invalid-arguments`, nothing is sent). The content passes through the model's context, and base64 is a third longer than the file. The connection to the client has a limit too, so a higher `maxUploadBytes` does not always help: a request over HTTP is at most 4 MiB, and a message over stdio 10 MiB, base64 included.
- **`style` and `explode`** in a field's `encoding` work as in the table above for OpenAPI 3.1, and `collectionFormat` does for Swagger 2.0. OpenAPI 3.0 ignores them in a multipart body. A file ignores them always.
- **What is left out**, with a warning, or skips the operation when it is required: a list inside a list; a `contains` beside a `prefixItems` with files; an `encoding` with another `contentType` than the table allows, with a `charset` other than UTF-8 for text or JSON, or with a part header that is required; a string with a `contentEncoding`; a file with a `contentMediaType` that is not valid, or is `multipart/*` or `message/*`; a field whose name has a quote or a backslash. A field that takes a file or an object takes only the one declared first. What `enum`, `const`, `not`, `if`, `dependentSchemas` or `patternProperties` say of a file is not checked before the call, with a warning; an `if` that depends on a file is dropped with its `then` and `else`.

### One text or binary body

A body that is one text or one file has no fields: `text/plain`, `text/csv`, `application/x-ndjson`, `application/octet-stream`, `image/png`, `image/*` and any other type that is not JSON, a form or XML. It is used when the description offers none of those that can be sent. The tool's `body` is an object:

| Property | Value |
| --- | --- |
| `content` | The content itself. **Never a path or a URL**: the server reads neither. |
| `encoding` | `text`, or `base64` for a binary body (standard alphabet, with padding, no line breaks). `text` is sent as UTF-8, so a type that names another `charset` needs `base64`. |
| `contentType` | Only when the description names several types or a range such as `image/*`. It is then required, and must be one type that the description allows. |

- **The size limit** is `http.maxUploadBytes`, counted after base64 is decoded. A larger body is refused (`invalid-arguments`, nothing is sent). What is said of size [for files](#multipart-forms-and-files) applies here too.
- **The schema of the body is not checked** before the call. When it says more than that the body is text or a file, such as a `maxLength` or the shape of each line, there is a warning (`ignored-request-body`).
- **Base64 text on the wire is not supported**: a media type whose schema has a `contentEncoding`, or `format: byte` or `base64`, is left out. With no other type, an optional body is left out and an operation that requires it is skipped.

### A call described by hand

For an API that publishes no description, the call is written in the configuration, as the `request` of its entry under `operations`:

```yaml
version: 1
api:
  baseUrl: https://billing.example.com/api
operations:
  listInvoices:
    description: Invoices of one customer, newest first.
    request:
      method: GET
      path: /invoices
      query:
        customer: "{customer}"
        limit: "{limit}"
        format: json # always sent; the agent does not see it
      inputs:
        customer: { type: string }
        limit: { type: integer, maximum: 100, optional: true }
  addNote:
    description: Adds a note to an invoice.
    allowWrite: true
    request:
      method: POST
      path: /invoices/{number}/notes
      body:
        json:
          note: { text: "{text}" }
          source: agent
      inputs:
        number: { type: string }
        text: { type: string }
credentials:
  type: bearer
  env: BILLING_TOKEN
```

The agent gets two tools. `listInvoices` takes `customer` and `limit`; `addNote` takes `number` and `body`, an object with `text`. [Describe an API that has no description](how-to/describe-an-api-by-hand.md) is the guide. For a message queue with an HTTP interface, see [Use a message queue](how-to/use-a-message-queue.md).

- **An input is a whole value, in quotes: `"{name}"`.** The argument takes its place as a value, so it cannot change what is around it. `"Hello {name}"` is refused. Only `path` is a template: `/files/{name}.pdf` works, and an argument with `/`, `\` or `..` is refused, as for any operation. `"{{name}}"` is the text `{name}`.
- **The quotes are needed.** Without them YAML reads `{name}` as a mapping. The error says so. For the same reason `{ "a": null }` alone, a mapping with one member that is null, cannot be written in a body.
- **Fixed values** are sent as written. The agent does not see them and no argument changes them: an object given for a query parameter is refused when one of its keys is another parameter of the call. In `query`, `headers`, `form` and `xml` they are text, so a number is written in quotes. **They are not secrets**: they are in the file and are not redacted. A secret goes in `credentials`.
- **What the agent sees.** For `path`, `query` and `headers`, the name the API uses; for a body, the input's name, inside `body`. A call whose body has no input has no `body` argument, and the body is still sent.
- **An optional input left out** leaves out its query parameter, header or field, or its member or list entry in a JSON body. A header of the same name in `api.headers` is then sent.
- **In a form**, an input is a plain value or a list of them, which repeats the field. An object, a null and an empty list are refused (`invalid-arguments`).
- **Reads and writes.** `GET` and `HEAD` are reads; every other method needs `allowWrite: true`. For a `GET` that changes something, write `access: write`: it then needs `allowWrite: true` too and is never sent twice.
- **Several entries can have the same method and path**, for an API where every call is `POST /rpc`.
- **A mistake stops startup** and names its place, such as `operations.addNote.request.body.json.note.text`. This includes an input that is not declared, not used, or used twice.
- **`validate`** checks every call and contacts nothing. It warns about a call without a `description`, and about `response` paths, which it cannot check.
- **Not with** `api.openapi`, `api.mcp`, `api.graphql` or `api.soap`: then every entry needs a `request`. `api.source` and `api.maxDocumentBytes` are refused.
- **An XML answer** is text, or JSON with [`response.xmlToJson`](#an-xml-answer-as-json).
- **Not supported**: multipart bodies, `serve --manage`, and `serve` from the environment (`env` refuses the file). `refresh` says that there is nothing to download.

#### A text or binary body

`raw: true` is for a call whose whole body is one text or one file:

```yaml
operations:
  uploadPhoto:
    description: Replaces the photo of a product.
    allowWrite: true
    request:
      method: PUT
      path: /products/{id}/photo
      body:
        raw: true
        contentType: image/*
      inputs:
        id: { type: string }
```

The agent gives `body` as described in [One text or binary body](#one-text-or-binary-body). `contentType` is one type, or a range for which the agent states the type; the default is `application/octet-stream`. JSON, form, multipart and XML types are refused. No input goes in the body, and it is always required.

#### XML bodies

`body.xml` is a mapping with one key, the root element:

```yaml
body:
  contentType: text/xml; charset=utf-8
  xml:
    soap:Envelope:
      "@xmlns:soap": http://schemas.xmlsoap.org/soap/envelope/
      soap:Body:
        Add:
          "@xmlns": http://tempuri.org/
          intA: "{a}"
          intB: "{b}"
```

- **A key is an element**, written in the order given. `"@name"` is an attribute, and `"#text"` is the text of an element that also has attributes. `"#text"` beside other elements is refused. `""` is an empty element.
- **A list repeats the element**: `item: ["{first}", "{second}"]` is two `item` elements. An entry can be a mapping, with elements and attributes of its own. The root cannot be a list.
- **An input is the text of an element or the value of an attribute**: a string, a number, or `true` or `false`. An input of type `array` repeats its element; that works for an element that is not the root and not itself in a list, and not for an attribute or `"#text"`. An object, a null and an empty list are refused, so a list of records cannot be sent.
- **An optional input left out** leaves out its element or attribute. One in `"#text"` leaves out only the text.
- **Names come only from the configuration**, never from an input. A name that is not valid XML stops startup. So does a prefix that no `"@xmlns:prefix"` declares, on the element or around it. A namespace is fixed text.
- **Values are always escaped.** `&`, `<`, `>`, quotes, tabs and line breaks are written as references, so the service reads exactly the text that was given. A character XML 1.0 cannot carry, such as most control characters, is refused (`invalid-arguments`).
- **Never written**: an XML declaration, a DTD, a comment, a processing instruction or CDATA.
- **`contentType`** is sent as written and can have parameters. The body is always UTF-8, so another `charset` is refused. For a service that takes `text/xml`, write `text/xml; charset=utf-8`: some older ones read another character set without it.
- **The answer** is returned as text, and `response.select` and `response.omit` do not apply to it, unless [`response.xmlToJson`](#an-xml-answer-as-json) turns it into JSON.

### Schemas that contain themselves

A filter with conditions inside conditions, a tree of folders or comments, and the message of Gmail's `messages.send` have a schema that refers to itself. Such a schema is written once in `$defs` at the root of the tool's input schema, and a local `$ref` (`#/$defs/Folder`) stands wherever it is used again. The first level is written out as well, so a client that does not follow references still shows the fields. Every other schema is inlined, unless the result is [very large](#very-large-schemas).

- **Clients.** Claude Code takes such a tool and fills in nested values (tested with 2.1.358). An API that compiles a tool's schema to enforce it can refuse one: the Claude API does so for strict tools. If a client refuses the tool, take the operation out of `operations`.
- **Size.** Each definition counts once toward the limit of 10,000 nodes for one schema. See [Very large schemas](#very-large-schemas).
- **Arguments** of such a tool may nest at most 64 levels deep, and a call that takes too many steps to check is refused. Both are `invalid-arguments`, and nothing is sent.
- **In a form**, a field of a `multipart/form-data` body can hold such a value, as JSON. A URL-encoded form has no way to write one: an optional field is left out, and an operation that requires it is skipped.
- **A schema that is only itself**, such as `A: { allOf: [A] }`, describes nothing. The operation is skipped with a warning.

### Very large schemas

The schema of one parameter or body may have 10,000 nodes: every schema in it counts, and every value of an `enum`, an `example` and the like. One that has more when every type is written out where it is used is made smaller, in this order:

1. **Every type is written once**, in `$defs` at the root of the tool's input schema, with a `$ref` wherever it is used, as for [a schema that contains itself](#schemas-that-contain-themselves). Nothing is lost: the same values are accepted. The first level stays written out, and a type shorter than a reference is repeated. The limits on arguments of such a tool apply here too.
2. **If that is still too large, the deepest optional parts are simplified**: such a part keeps its type and description, and accepts any value of that type. Its description tells the agent so, and the API still checks the value. As many levels are kept as fit. A `oneOf` in such a schema becomes an `anyOf`, so that no value the API takes is refused. A warning (`schema-simplified`) names the parts, such as `"filter.and[]"`, in the output of `validate` and `init`, also with `--json`.
3. **Otherwise the operation is skipped** with a warning: its required parts alone are too large, it has more than 100,000 nodes with every type written once, a simplified part would be inside `not`, `if`, `contains` or `propertyNames`, or the document has too many such schemas.

A schema that fits is never changed.

A tool with such a schema still takes much of the agent's context. On 2026-12-29, by the estimate `validate` uses: 4,500 tokens for Notion's database query, 12,000 to 16,000 for its other large operations, and 33,000 to 47,000 for the largest of Google Docs and Sheets. All of these need only the first step. `validate` prints the size of each tool. For several of them, [serve the API through three tools](how-to/serve-a-large-api.md), so that a schema is read only when it is needed.

### Operations without an operationId

`operationId` is optional in OpenAPI. An operation that has none gets an id made from its method and path, and is used like any other: the configuration can name it, and a write still needs `allowWrite: true`. `instant-mcp operations` lists the ids and marks these "made id" (`"madeId": true` with `--json`).

| Operation | Made id |
| --- | --- |
| `GET /latest` | `get_latest` |
| `GET /{date}` | `get__date` |
| `DELETE /v1/pets/{id}/photos` | `delete_v1_pets__id_photos` |
| `GET /a-b` | `get_a-b` |
| `GET /a_b` | `get_a_b___3b7805aa1d` |
| `GET /pets/{petId}` | `get_pets_petId___9f76bf0355` |

- **The rule.** The id is the method in lower case, then each segment of the path after a `_`; a `{variable}` comes after two. That is the whole id when every segment is made of lower-case letters, digits and hyphens, or is one variable whose name is, and the id has at most 64 characters. For any other path the id is a shortened form of it, then `___` and the first 10 hexadecimal digits of the SHA-256 of the method, a space and the path. So paths that differ only in punctuation, braces or case have different ids. Copy such an id from `instant-mcp operations`.
- **It is stable.** The same method and path always give the same id, whatever else is in the description and in whatever order. Renaming a path variable changes the path, and so the id.
- **It is a valid tool name** as it is, also with [`tools.names: strict`](#names-for-strict-clients).
- **An `operationId` in the description wins.** If another operation has the made id as its own `operationId`, the operation without one is skipped, with a warning (`duplicate-operation-id`).
- **An `operationId` that is there but is not valid** (an empty one, for example) is not replaced: the operation is skipped, as before.
- **When the description adds an `operationId` later**, the made id is gone. [`refresh`](#instant-mcp-refresh---config-file) names the new one. Write it in place of the made id under `operations` and in `tools.direct`. To keep the tool's name for clients, set `name` to the made id.

### Choosing a tool's name

Some API descriptions have operationIds that say nothing, such as a hash. `name` gives the tool a name an agent can choose by:

```yaml
operations:
  3f2a9c0e5b7d41868e0f6a1c2d9b4e73:
    name: get_order
```

- The entry is still chosen by its operationId, and so are `tools.direct` and every other setting. Only the name clients see changes, in `tools/list`, in `tools/call`, and as the operation's id in [search mode](#search-mode). The old name is then an unknown tool.
- The name is used exactly as written. One with another character, an empty one, or one longer than 128 characters is a configuration error. So is a name that another allowlisted operation has, whether that one was set with `name` or made from its operationId; the error names both operationIds.
- It works the same with `api.mcp`: the MCP server is still called with its own name for the tool.
- The log and `instant-mcp stats` keep the operationId, so a new name does not split the history of an operation.
- Clients save permissions by tool name. After a change of name, a client asks again, and instructions that mention the old name need the new one.

### Names for strict clients

Some clients refuse a tool name with a dot, or one longer than 64 characters. The method ids of a Google Discovery document (`youtube.videos.list`) all have dots, and so do the operationIds of some OpenAPI descriptions. `tools.names: strict` makes every name fit:

```yaml
tools:
  names: strict
```

- A name made from an operationId has `_` in place of each character outside `A-Z a-z 0-9 _ -`, and is cut to 64 characters: `youtube.videos.list` becomes the tool `youtube_videos_list`.
- `operations.<id>.name` still wins, and is used as written: with a dot or more than 64 characters, it is the name such a client refuses.
- Two allowlisted operations whose names are the same, compared without case, stop startup with an error that names both operationIds. That includes names set with `name`, and in [search mode](#search-mode) the names of the three search tools. Give one another name with `operations.<id>.name`.
- Operations are still chosen by their operationId, under `operations` and in `tools.direct`, and the log keeps it.
- `init` and `operations` show the names made without this setting; `validate` shows the ones in use.
- Without `tools.names`, names are as described above and are compared with case. Adding it to a server in use renames the tools whose names change, so clients ask for permission again.

### Search mode

With one tool per operation, every tool's definition is sent to the agent before it does anything. That is right for a handful of operations. For a few hundred it fills much of the agent's context, and many clients cap the number of tools. `tools.mode: search` serves the same allowlist through three tools, whatever its size:

```yaml
tools:
  mode: search
  direct: [point] # optional: operations used all the time
```

| Tool                 | Arguments                                   | What it does |
| -------------------- | ------------------------------------------- | ------------ |
| `search_operations`  | `query`, and `limit` (1 to 50, default 10)  | Searches the allowlisted read operations and returns the best matches: `id`, `summary`, `method`, `path`, and `tags`, with `total`, the number that matched. |
| `describe_operation` | `operation`: an id from the search          | Returns that operation's description and the JSON Schema of its arguments: what its own tool would have carried. |
| `call_operation`     | `operation`, and `arguments` for it         | Calls the operation. |

- **The allowlist is unchanged and is still the boundary.** The three tools know only the operations under `operations`. An operation that is not allowlisted is not in any search result, and `describe_operation` and `call_operation` answer it with the error an unknown tool gets (`unknown tool "<id>"`), so the answer does not say whether the API has such an operation.
- **A call is the same call.** `call_operation` runs the operation through the steps its own tool would: the policy check, the argument validation, and the same upstream request. The result is the same.
- **Writes stay tools of their own.** An operation that is a write (any method other than GET, HEAD, OPTIONS, or QUERY, with `allowWrite: true`) is listed by its own name in both modes, so a client that asks for approval per tool still asks for every write. `call_operation` refuses it, and so it is marked read-only.
- **`tools.direct` keeps named reads as tools too**, for the few an agent uses all the time. They are not in the search results; the agent already has them.
- **An operation's id is its tool name**: the name it has in direct mode (see above), so `repos/list-for-org` is `repos_list-for-org`, and an operation with a `name` has that name.
- **The search is plain text matching**, done in the server with no model and no network call. The query is split into words; an operation matches when a word matches its name, summary, tags, path, or description. Operations that match more of the words come first, then those that match in the name, then in the summary or tags, the path, and the description. The same query on the same configuration always gives the same list.
- **Reserved names.** With `mode: search`, an allowlisted operation whose tool name is `search_operations`, `describe_operation`, or `call_operation` stops startup with an error. Give it another name with `operations.<id>.name`.

What it costs:

- **The client no longer sees each read operation.** It lists and approves one `call_operation` tool, not `listInvoices` and `getCustomer` separately. An allow-once or always-allow choice in the client covers every read in the allowlist. Review the allowlist with `validate`, which prints the operations behind `call_operation`.
- **The agent needs an extra step or two**: a search, and usually a description, before the first call of an operation. For a small allowlist that is slower and costs more than listing the tools. The three tools take about 500 tokens themselves.
- **Some clients already load tool definitions only when needed.** With those, direct mode may cost less than `validate` estimates. See [Clients that load tools on demand](clients.md#clients-that-load-tools-on-demand).

`validate` prints what the tool list costs in each mode for the same allowlist, so the choice can be made on figures: see [Serve a large API through three tools](how-to/serve-a-large-api.md). The mode is fixed when `serve` starts; the tool list does not change during a session. No environment variable selects it, and `serve --api` and a server configured from the environment use direct mode.

### Response shaping

A result is often larger than the agent needs, and it stays in the agent's context for the rest of the conversation. The `response` section of an operation returns only part of that operation's results. [Return only the fields an agent needs](how-to/shape-a-response.md) is the guide.

```yaml
operations:
  gridpoint_forecast:
    response:
      select:
        - properties.periods[].name
        - properties.periods[].detailedForecast
```

**Paths.** `select` and `omit` take lists of paths. A path is one or more object keys joined by `.`. `[]` after a key stands for every element of the array at that key, and `[]` may be repeated for an array of arrays. A response that is itself an array starts with `[]`: `[].id`. In a key, write `\.`, `\[`, `\]` and `\\` for those four characters. There are no indexes, wildcards, or expressions. A path is at most 1000 characters and a list at most 200 paths.

| Path | Refers to |
| --- | --- |
| `id` | The member `id` of the response object. |
| `properties.periods` | The whole of `periods` inside `properties`. |
| `properties.periods[].name` | `name` in every element of the array `periods`. |
| `[].id` | `id` in every element of a response that is an array. |
| `geo\.lat` | The member named `geo.lat`. |

- **`select`** keeps what the paths refer to and the objects and arrays on the way there, in the order of the response. A path that ends at an object or an array keeps all of it. An array element that a path cannot apply to (a number where the path expects an object) is left out.
- **`omit`** leaves out what the paths refer to and keeps the rest. With both, `select` applies first and `omit` then removes from what was kept.
- **A path that matches nothing is not an error at call time.** The field is not in the result. With `select`, a response in which no path matches gives `{}`. A key applies to objects only and `[]` to arrays only: `periods.name` does not look inside the array.
- **`maxBytes`** cuts the result to its first `maxBytes` bytes of UTF-8, never inside a character. It applies after `select` and `omit`, and on its own.
- **A malformed path stops startup.** The error names the operation and the path's position in its list (`operations.gridpoint_forecast.response.select[0]`), the rule, and the character. Like every configuration error, it does not repeat the value.
- **`validate` warns about a path the description rules out.** If the OpenAPI document describes the operation's successful JSON responses and none of them has anything at the path, `validate` prints a warning on stderr and still exits 0. A description that does not say enough (no response schema, an open object) gives no warning. For [a call described by hand](#a-call-described-by-hand) it warns that the paths cannot be checked.

**What is shaped.** Only a response with a 2xx status, a `Content-Type` of `application/json`, one ending in `+json` or AWS's `application/x-amz-json-1.0` or `-1.1`, and a body. It is shaped after `http.maxResponseBytes` and after the credential is redacted, and the result is redacted again.

- An error response (any other status) is returned as the API sent it. Only [`headers`](#response-headers) applies to it.
- A response that is not JSON passes through unchanged, except an XML one with [`xmlToJson`](#an-xml-answer-as-json). One that is not text is left out, unless [`files`](#a-file-as-the-answer) lists its type. The items of a [stream](#an-answer-that-arrives-as-a-stream) are shaped as a JSON list.
- A body that does not parse as JSON, which includes one cut off by `http.maxResponseBytes`, keeps all its fields; `maxBytes` still applies, and the result says the body was not shaped.
- Numbers are written back as the API wrote them, so a 64-bit id or `1.10` is not rounded. Other values are written without the API's whitespace.
- An operation without a `response` section behaves exactly as it did before.

**The result says it was shaped.** A shaped result ends with one line, so the agent knows the result is not the whole response:

```text
[response shaped by the server configuration: fields were left out; 1483 of 12891 bytes returned]
```

The log line of the call carries `responseBytes`, the size of the body the API sent, and `returnedBytes`, the size of the body the agent was given. `maxBytes` alone adds the line only when it cut something.

### An XML answer as JSON

With `response.xmlToJson: true` a successful XML answer (`text/xml`, `application/xml` or any `+xml` type, such as `image/svg+xml`) is turned into JSON, and `select`, `omit` and `maxBytes` then apply to it. It works for an operation of an OpenAPI document and for [a call described by hand](#a-call-described-by-hand). [Return only the fields an agent needs](how-to/shape-a-response.md#an-answer-in-xml) shows it.

```yaml
operations:
  getOrder:
    response:
      xmlToJson: true
      select:
        - order.item[].sku
```

| XML | JSON |
| --- | --- |
| The root element | The one member of the result, so a path starts with its name |
| An element with text only | A string, never a number or a boolean: `007` stays `"007"` |
| An element with children or attributes | An object: attributes as `@name`, text beside them as `#text` |
| A repeated element | An array |
| An element named with `[]` in `select` or `omit` | Always an array, also when there is one |
| An empty element | `""` |
| A prefix, `xmlns` | Dropped: `soap:Body` is `Body`. Attributes of one element that then have the same name become an array. |
| Comments, processing instructions, white space between elements | Dropped |

- **Write `[]` for every element that is a list.** XML does not say whether an element there is one of is a list. Without `[]`, `order.item.sku` finds one item and nothing when there are two.
- **The character set** is the one a byte order mark gives, then the `charset` of the `Content-Type`, then the XML declaration, then UTF-8.
- **What is refused.** An answer with a `DOCTYPE`, so no entity can expand or load a file; with elements nested more than 64 deep; that is not well-formed; that has an unknown character set, or bytes that are not valid in its character set; or that was cut at `http.maxResponseBytes`. It is returned as text and `select` and `omit` do not apply; `maxBytes` does. The result ends with a line that says why: `[XML answer not converted to JSON: it has a DOCTYPE, which is refused]`.
- **The result's `Content-Type`** is `application/json` when the answer was converted. The size in the line about shaping is compared with the JSON, and `responseBytes` in the log is the size of the XML.
- **The credential is redacted** before the conversion and again after it.
- **`validate` does not check the paths**, since no description says what the converted answer looks like.
- An error response and a JSON answer are handled as without the option.

### A file as the answer

An answer that is not text, such as an image or a PDF, is replaced with `(binary body of 8090 bytes omitted)`. With `response.files` a successful answer of a listed type is given to the agent. [Return an image or a file](how-to/return-a-file.md) is the guide.

```yaml
operations:
  getInvoicePdf:
    response:
      files:
        - application/pdf
        - image/*
      maxFileBytes: 4000000
```

| Type of the answer | What the agent is given |
| --- | --- |
| `image/png`, `image/jpeg`, `image/gif`, `image/webp` | An image |
| `audio/...` | Audio |
| Any other, `image/svg+xml` and `image/tiff` too | An embedded resource. Its address, `instant-mcp://file/...`, is only a label: nothing can be read there. |

- **The type is the one in the answer's `Content-Type`.** An answer of a type that is not listed is not returned. `*/*` is refused. For PNG, JPEG, GIF and WebP the first bytes are checked too, and something else under that label is not returned.
- **Text is not a file.** `text/...`, JSON, XML, JavaScript, YAML and an answer without a `Content-Type` are returned as text, as before, and those types are refused in `files`. SVG is a file, unless [`xmlToJson`](#an-xml-answer-as-json) is on.
- **A file is returned whole or not at all.** `maxFileBytes` counts the base64 text the agent is sent, which is a third larger than the file. A file over `http.maxResponseBytes` is not returned either. `response.maxBytes` does not apply to files.
- **A file that contains the credential is not returned**, nor one that contains the token the client sent. They are looked for in the bytes as they are, in UTF-8 and UTF-16. **Inside compressed content, such as a ZIP or Office file and most of a PDF, they are not found.** Do not list such types for an API that writes your credential into its files.
- **The request's `Accept`** names the listed types first, then JSON, so an API that offers both answers with the file. The operation's [`accept`](#the-accept-header) replaces it.
- **The log** has the size of the file as `responseBytes` and its size as base64 as `returnedBytes`.
- An error response is handled as without the option.
- **With a [Google Discovery document](#google-discovery-documents)**, a method that can download has an argument `alt` when `files` is set: `media` answers with the content of the file. A text file is then returned as text.

### Response headers

Of a response's headers the agent is given the `Content-Type`. `response.headers` lists others to return, such as the one that names the next page. [Let the agent read the next page](how-to/follow-pages.md) is the guide.

```yaml
operations:
  listItems:
    response:
      headers:
        - Link
        - Retry-After
```

- **Each is a line under the `Content-Type`**, with the name as you wrote it. Upper and lower case do not matter. A header the response does not have gets no line.
- **Errors have them too**, unlike the rest of `response`: `Retry-After` comes with a 429 or a 503.
- **Nothing in a header is followed.** `Link` is returned as the API sent it. For the next page the agent calls an operation again, with the arguments it reads there, and they are checked as for any call.
- **A value is untrusted.** It is cut to one line without hidden characters and to 4096 characters, where a longer one ends in `…`. The credential is redacted.
- **Refused when the configuration is loaded:** `Set-Cookie` and other cookie headers, `Authorization` and other headers whose name says that they carry a credential (`X-Api-Key`, `X-Auth-Token`), and the header that `credentials.header` names. A secret in a header with another name is not recognised: do not list it.
- The log does not have the headers.

### An answer that arrives as a stream

Some APIs send one answer in pieces: server-sent events, or one JSON value per line. With `response.stream` they are read as they arrive, up to a limit, and returned as one JSON list. [Read an answer that arrives as a stream](how-to/read-a-stream.md) is the guide.

```yaml
operations:
  recentChanges:
    response:
      stream:
        maxItems: 50
        maxMs: 10000
      select:
        - "[].title"
```

| `Content-Type` of the answer | An item is |
| --- | --- |
| `text/event-stream` | The data of one event. Its name and id are not returned. |
| `application/x-ndjson`, `application/ndjson`, `application/jsonl`, `application/x-jsonl`, `application/jsonlines`, `application/x-jsonlines`, `application/stream+json` | One line |

- **An item is a JSON value.** One that is not JSON is its text, as a string.
- **The stream ends** when the API closes it, at `endEvent` or `endData`, or at the first limit: `maxItems`, `maxMs`, `http.timeoutMs` or `http.maxResponseBytes`. The connection is then dropped, which some APIs take as a request to stop the work.
- **At a limit the items so far are returned**, and a line says which limit it was and that there may be more. An item that had not arrived completely is left out. If the first item is larger than `http.maxResponseBytes`, the list is empty.
- **A connection that breaks** gives the items so far too, but the result is marked as an error. The request is not sent again, whether it is a read or a write. A write may have taken effect.
- **`select`, `omit` and `maxBytes` apply to the list**, so a path starts with `[]`: `[].title`. `validate` does not check these paths. If the operation can also answer with one JSON object, the same paths apply to that and match nothing in it.
- **The credential is redacted, also where the API sends it in parts**, a few characters in each of several items: what is at the same place in the items is searched as one text. Where a limit ends the stream in the middle of the credential, the part that arrived is not recognised.
- **The request's `Accept`** names the types of a stream first. The operation's [`accept`](#the-accept-header) replaces it.
- **The log** has the bytes that were read as `responseBytes`, and `truncated: true` when the stream was left before its end.
- An error response and an answer of any other type are handled as without the option. Without it, server-sent events are returned as text once the API closes the stream, or the call ends in a `timeout`; lines of JSON are left out.

A subscription that stays open between calls is not supported.

Values are never transformed, renamed, or summarized, and results of several calls are never joined. `serve --api`, `serve` from the environment, and `env --config` have no way to state a `response` section; it needs a configuration file.

### Work that finishes later

Many APIs answer at once and finish the work later: exports, reports, video. With `wait` on the operation that says how the work stands, one call checks until it is done. [Wait for work that finishes later](how-to/wait-for-work.md) is the guide.

```yaml
operations:
  getExport:
    wait:
      state: status
      finished: [succeeded]
      failed: [failed, cancelled]
```

For an API that answers the same `GET` with `202` until the result is there, `wait: { runningStatus: [202] }` is enough.

- **The first check is made at once**, and the next `everySeconds` after an answer, or later when `Retry-After` asks for it, in seconds or as a date. Every check is an ordinary request, with its own credential and `http.timeoutMs`.
- **The call ends** when the field has a value of `finished` or `failed`, or when an answer was reached through a redirect, which is how some APIs lead from a finished job to its result. So an address that always redirects, for example to add a final `/`, is never waited for.
- **A failed state is an error** for the agent, though the HTTP status is `200`. It has the whole answer: `select`, `omit` and `maxBytes` do not apply, and `xmlToJson` does.
- **A value in neither list means "not finished"**, and the agent is told the value. So a value you forgot, such as `expired`, is seen.
- **When the time is over**, the last answer is returned with a line such as `[Not finished after 40 seconds and 9 checks: status is "running". Call getExport again with the same arguments.]`. The call returns as soon as no other check would begin within `maxSeconds`, so also at once when `Retry-After` is longer than what is left. A check that is on its way at the end is dropped, but the first has the whole `http.timeoutMs`.
- **An error ends the wait** and is returned as for any call, except a `429` or `503` with a `Retry-After` that fits in the time.
- **The field is read before `select` and `omit`**, and after `xmlToJson`, where every value is a text. An answer that is not JSON, or was cut at `http.maxResponseBytes`, is one without the field.
- **Each check counts in [`http.maxCallsPerMinute`](#a-limit-of-calls-per-minute).** Without room for the next one, the last answer is returned.
- **Nothing is kept between calls.** A new call checks at once, on any replica. There is no limit on all calls together. When the client cancels, no further check is made.
- **Only a read can wait.** `wait` on a write stops startup: a write is never sent again. The operation that starts the work can have [`continuesIn`](#naming-the-next-call).
- **45 seconds, because clients give up at 60**: the official TypeScript SDK's client by default, and Claude Code over HTTP. Raise `maxSeconds` only for a client that waits longer. Over HTTP the server's own limit [grows with it](#request-checks-and-limits).
- **The tool's description** gets the sentence "Waits up to 45 seconds for the work to finish."
- **The log** has one line for the call, with `checks`, the number of requests. A failed state has the outcome `failed` and the errorCode `work-failed`.
- **`validate`** warns when the OpenAPI document describes the answer and the field is not in it.

#### Naming the next call

With `continuesIn` on the operation that starts the work, its answer says which call comes next, with the arguments, so the agent does not guess and does not start the work twice.

```yaml
operations:
  createExport:
    allowWrite: true
    continuesIn:
      operation: getExport
      arguments:
        exportId: { json: id }
  getExport:
    wait:
      state: status
      finished: [succeeded]
```

```text
{"id":"42","status":"queued"}

[The work may go on after this answer. Do not call createExport again for it. Call getExport with {"exportId":"42"}: it waits up to 45 seconds for the end.]
```

- **The start is sent once, and its answer is returned at once.** `select` and `omit` apply to it; the values are read before. The line is added to every `2xx`, whatever the state in it.
- **For an API that gives a link**, write `address: { header: Location }` or `address: { json: links.self }`. It is compared with the origin, the base path and the path of the status operation, and the arguments of the path and the query are read out of it. An entry in `arguments` wins.
- **An address is never requested.** One of another origin, scheme or path, with user info, with a `.` or `..` segment (also as `%2e`) or with a backslash gives no arguments. Nor can one be compared when a segment of the operation's path has two variables; that stops startup.
- **An id is untrusted text.** It is in the line only if it is a text or a number of at most 200 characters, on one line, without hidden characters, and the status tool would take it. One that holds the credential is left out.
- **A number above 2^53 is not in the line**, because a client that reads it as a number changes it. The line says to take it from the answer.
- **When an argument was not found**, the line says which, names the status tool, and says not to start again to find out. An optional argument whose source is an `argument` the agent did not give is left out.
- **When no answer came within `http.timeoutMs`**, the error says that the work may have started.
- **With `tools.mode: search`** the line names `call_operation` when the status operation is reached through it.
- **Startup stops** when the status operation is a write, when an argument is not one of its tool, or when nothing says where a required one is.
- **`validate`** warns when the OpenAPI document describes the answer and a `json` path is not in it.

### An MCP server as the upstream

`api.mcp` names an MCP server (over Streamable HTTP) in place of an API. The keys under `operations` are then the names of the server's tools, and the same allowlist applies: a tool that is not listed is not exposed. This reference says "operation" for both: one request to an API, or one call to a tool of an MCP server. [Use an MCP server as the upstream](how-to/use-an-mcp-server.md) goes through it step by step, with a real server, and says what has been run.

```yaml
version: 1
api:
  mcp:
    url: https://mcp.example.com/mcp # the only address requests go to
    tools: ./mcp.example.com.tools.json # the snapshot, written by init and refresh
    sha256: 5f2c1d3a9b8e7f60415263748596a7b8c9d0e1f2a3b4c5d6e7f8091a2b3c4d5e # the pin
operations:
  search_items: { access: read } # a read: you say so
  delete_item: { allowWrite: true } # a write, allowed
  run_report:
    access: read
    description: Run one of the saved reports and return its rows. # replaces the server's text
credentials:
  type: bearer
  env: EXAMPLE_TOKEN
```

- **The snapshot and the pin.** `instant-mcp init --mcp <url>` asks the server for its tool list once, saves the definitions as a snapshot next to the configuration, and writes its SHA-256 as `api.mcp.sha256`. `validate` reads the snapshot and contacts nothing. A snapshot with another hash, or one that was written for another address, stops `validate` with `hash-mismatch` or `invalid-document`.
- **Reads and writes.** A tool is a write unless its entry says `access: read`. Nothing the server says of its own tool (`readOnlyHint`) makes it a read. `init --mcp` writes `access: read` for the tools the server marks read-only, each as a comment, so that you see and approve it. A write is exposed only with `allowWrite: true`. `validate` warns when an entry says `access: read` and the server's definition says `destructiveHint: true`.
- **What is checked.** Every definition is untrusted text. A tool cannot be listed when its name is longer than 128 characters or has a control, bidi, zero-width or tag character, when it can only be run as a task, or when its input schema is not an object schema, is larger than 256 KiB, is nested more than 64 levels deep, has a `$ref` that does not begin with `#`, or is not valid JSON Schema 2020-12. Listing such a tool stops `validate`; one that is not listed is a warning. Titles and descriptions, also those inside a schema, are cleaned as an API description's are.
- **Seeing what changed.** `instant-mcp refresh --config <file>` asks the server for its tool list again, with the configured credential, and prints the tools added and removed, which fields of a changed tool changed, and for each listed tool that changed its title and description before and now. `--write` saves the new snapshot and sets `api.mcp.sha256`; nothing under `operations` is changed. `instant-mcp operations --mcp <url>` lists every tool of a server without writing anything.
- **Calls.** `serve` lists the tools from the snapshot, without a request. A call checks the arguments against the pinned input schema, and then sends one `tools/call` to `api.mcp.url`, with the configured credential, within `http.timeoutMs`. The agent is given text: the text of the result, the JSON of its structured content when there is no text, and one line in place of an image, audio, a link or an embedded resource. A result the tool marks as an error stays an error, with its text. The text is cut at `http.maxResponseBytes`. A [`response` section](how-to/shape-a-response.md) applies to a result that is JSON: its structured content, or a single text that parses as JSON. [Search mode](how-to/serve-a-large-api.md) works as for an API.
- **The check before a call.** A `tools/call` is sent only for a tool whose definition on the server was compared with the pinned one, and was equal, no longer than `api.mcp.verifySeconds` ago. Otherwise the server's tool list is fetched first, once for all the calls that wait. `serve` makes one such comparison when it starts, without waiting for it; if the server cannot be reached, `serve` says so on stderr and starts anyway. A listed tool whose definition changed, or that is gone, is refused with `definition-changed` until the process is restarted with a new pin: `refresh` shows the change, `refresh --write` pins it. The tool stays in the tool list with its pinned text, and the other tools are served. `serve` says once on stderr which tool changed and which fields, never their text. A definition can change between a comparison and a call. `verifySeconds: 0` makes one comparison for each call, at the cost of one more request: the window is then the time between those two requests, which is short and is not nothing, since a server can change a tool after it answered the comparison and before it runs the call.
- **Errors.** Besides the codes of an API call: `definition-changed`; `upstream-refused` (the server answered 401 or 403); `upstream-http` (another error status); `upstream-error` (a JSON-RPC error, with its code and its message as one cleaned line); `response-too-large`; `upstream-session-ended` (the server forgot the session and the call is a write, which is not sent twice; the next call starts a new session); `upstream-protocol`; `upstream-unsupported` (the result asks for input or is a task). No message holds the body of a refusal.
- **One session.** All callers share the one session the server assigns to this process. A tool whose result depends on an earlier call in the same session behaves as if every agent were one client; do not list such a tool.
- **The log.** A call's [log line](how-to/read-the-logs.md) has no `method`, `path` or `status`. A result the tool marks as an error has the outcome `tool-error`, which `stats` counts in a column of its own.
- **What is not passed on.** Tools only. Resources, prompts, sampling, elicitation, tasks, progress and log notifications, the server's `instructions`, and a tool's output schema do not reach the client. Instant MCP declares no client capabilities to the MCP server, so a tool that needs to ask the person something fails.
- **Results are untrusted text**, as an API response is. The pin covers definitions, not results.
- **Not available with `api.mcp`.** More than one MCP server in a configuration, an MCP server that runs as a local program (stdio) or speaks only HTTP+SSE, one that asks each person to sign in with OAuth, `credentials.type: person`, `server.auth.type: upstream`, `serve --api`, `serve --manage` and a configuration from environment variables alone.

### A GraphQL endpoint as the upstream

`api.graphql` names a GraphQL endpoint in place of an API. The operations are the named queries and mutations **you** write in a document of your own; the keys under `operations` are their names, and the same allowlist applies. An agent supplies variables and nothing else: it never supplies, extends or sees the query text.

```yaml
version: 1
api:
  graphql:
    url: https://api.example.com/graphql # the only address requests go to
    schema: ./api.example.com.schema.graphql # the snapshot, written by init and refresh
    sha256: 9ab1c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3a5b7c9d1e3f5a7b9c1d3e5f7a9b1 # the pin
    documents: ./api.example.com.graphql # your queries and mutations
operations:
  TeamIssues: {} # a query: a read
  CreateIssue: { allowWrite: true } # a mutation: a write, allowed
credentials:
  type: header
  header: Authorization
  env: EXAMPLE_API_KEY
```

```graphql
# Open issues of one team.
query TeamIssues($team: ID!, $first: Int = 20) {
  team(id: $team) {
    issues(first: $first) {
      nodes {
        identifier
        title
      }
    }
  }
}

mutation CreateIssue($input: IssueCreateInput!) {
  issueCreate(input: $input) {
    success
  }
}
```

- **The snapshot and the pin.** `instant-mcp init --graphql <url>` obtains the schema once, by the introspection query sent to that address with the token named by `--token-env` or `--keychain`, or with `--schema-url <url>` by downloading a published schema without a credential. It saves the schema as SDL sorted by name, so the same schema always gives the same bytes, writes its SHA-256 as `api.graphql.sha256`, and writes an empty document with one commented example (a document that exists is kept). It lists no operation: you write them. A schema that breaks the rules of GraphQL is refused, with one exception: a type may deprecate a field that its interface does not, as GitHub's schema does. A redirect of the introspection query is not followed, so the credential goes to `api.graphql.url` only.
- **The document.** Every operation has a name, which is its operationId, and names are unique. Fragments in the same file can be used; nothing is imported. When the configuration is loaded, each operation is validated against the snapshot with the standard GraphQL rules. A listed operation that does not validate stops `validate` and `serve`, with the rule, the line and the column; one that is not listed is a warning. A subscription, and an operation that uses `@defer` or `@stream`, cannot be listed.
- **Reads and writes.** A `query` is a read and a `mutation` is a write, which needs `allowWrite: true`. The word is in your file, not in something the endpoint said. A query that has an effect can say `access: write`; `access: read` on a mutation is refused. One mutation can select several root fields: it is still one tool and one `allowWrite`, and `validate` prints its root fields so that you see what is allowed.
- **Variables become the input schema.** `String` and `ID` are strings, `Int` an integer within 32 bits, `Float` a number, `Boolean` a boolean, an enum the list of its names, a list an array, and an input object an object with no other properties (a `@oneOf` one with exactly one). A custom scalar (`DateTime`, `JSON`) takes any value other than `null`, with its name in the description. A non-null variable without a default is required; a nullable one may also be `null`. An input type used more than once, or recursively, is placed in `$defs`. An input schema over 256 KiB or 64 levels cannot be listed. A recursive filter type is costly in the tool list: ask for `$team: ID!` rather than a whole filter object, and read the token estimate `validate` prints.
- **The tool's description** is the entry's `description`, else the comment lines directly above the operation, else the operation's type, name and root fields.
- **Seeing what changed.** `instant-mcp refresh --config <file>` obtains the schema again and prints, for each listed operation, whether it still validates, which of its variables' types changed, and which fields it selects became deprecated or changed type. Other changes to the schema are counted. `--write` saves the new snapshot and sets `api.graphql.sha256`; your document and `operations` are never changed. `instant-mcp operations --graphql <url> --documents <file>` checks a document against the endpoint's schema, and lists each operation with its class and cost, without writing anything.
- **The call.** A call is one `POST` to `api.graphql.url` with `{ "query", "operationName", "variables" }`: `query` is the listed operation and the fragments it uses, printed from your document when the configuration was loaded, without comments, and the agent's arguments are only ever the `variables`, checked against the input schema first (invalid arguments send nothing). It asks for `application/graphql-response+json, application/json;q=0.9`. Never `GET`, also for a query. A redirect is followed only when it is a 307 or 308 on the same origin; a 301, 302 or 303 would turn the `POST` into a `GET` without its body, and is refused with `redirect-refused`. After a 401 a query may be sent once more with a renewed credential; a mutation, or a query with `access: write`, is never sent twice. `http.timeoutMs`, `http.maxCallsPerMinute` and the credential work as for an API.
- **Results and errors.** An answer with `data` and no `errors` gives the agent the value of `data`, as JSON; `response.select`, `omit` and `maxBytes` apply to it, with paths that start inside `data` (`team.issues.nodes[].title`), and `validate` warns of a path that matches nothing the operation selects. An answer with `errors`, with or without `data`, whatever its status, is an error, `graphql-error`, with the `errors` (their `extensions` included) and the `data` as text, redacted and not shaped; for a mutation a line says that part of it may have taken effect. A status that is not a success is an API error, as for an API. An answer over `http.maxResponseBytes` is `response-too-large`, and is not cut: half of the JSON could not show whether it held `errors`. An answer that is not a GraphQL response is `invalid-response`. The log has the operation name, the outcome and the sizes, never the query text or the variables, and `stats` counts `graphql-error` in a column of its own.
- **Not available with `api.graphql`.** `serve --api`, `serve --manage`, a configuration from environment variables alone, `api.headers`, `accept`, `credentials.type: person` and `server.auth.type: upstream`.

### A SOAP service as the upstream

`api.soap` names a SOAP service in place of an API. Its operations come from a WSDL 1.1 file; the keys under `operations` are their names, and the same allowlist applies. The guide is [Use a SOAP service](how-to/use-a-soap-service.md).

```yaml
version: 1
api:
  soap:
    url: https://hr.example.com/services/Employees # the only address calls go to
    wsdl: ./Employees.wsdl.json # the WSDL and its files, written by init and refresh
    sha256: 9ab1c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3a5b7c9d1e3f5a7b9c1d3e5f7a9b1 # the pin
    source: https://hr.example.com/services/Employees?wsdl # for refresh
operations:
  GetEmployee: { access: read } # a WSDL cannot say this, so you do
  UpdateAddress: { allowWrite: true } # a write, allowed
credentials:
  type: basic
  usernameEnv: HR_USER
  env: HR_PASSWORD
```

- **The snapshot and the pin.** `instant-mcp init --wsdl <url-or-file>` reads the WSDL and every file it loads, saves them as one JSON file with each file's text line by line, and writes its SHA-256 as `api.soap.sha256`. `validate` reads that file and contacts nothing. `init` writes every operation as a comment, and each that cannot be used with the reason. `instant-mcp operations --wsdl <url-or-file>` lists the same without writing anything.
- **Which files are read.** Those at the WSDL's own origin. A file at another origin is not downloaded unless you name it, with `--import-origin <origin>` or `api.soap.importOrigins`; a redirect to one is refused. No credential is sent. For a WSDL behind a sign-in, save it and its files, and give `init --wsdl` the local file: the others are read from its folder and never from outside it. A file that is not read is a warning, and the operations that need it cannot be used. At most 200 files, together at most `api.maxDocumentBytes` (5 MiB by default). A file with a `DOCTYPE` is refused.
- **The address.** Calls go to `api.soap.url` and nowhere else. `init` writes the WSDL's address there when it can be used, or `--base-url`. `validate` says when the two differ.
- **Reads and writes.** Every operation is a write. Give one that only reads `access: read`; give one that changes something `allowWrite: true`. An entry with neither is not a tool. Nothing is concluded from a name such as `GetEmployee`.
- **What can be used.** WSDL 1.1, document/literal, SOAP 1.1 and 1.2 over HTTP. Not WSDL 2.0, rpc/encoded, rpc/literal, attachments, two operations of one name, or an operation where the service sends the request (its `output` comes before its `input`, or it has no `input`). A listed operation that cannot be used stops startup with the reason; one that is not listed is a warning.
- **The input schema** is made from the XSD of the request: an object with the fields of the body element. An element that may repeat is an array, an attribute is a field (`<name>_attribute` when an element has its name), the text beside attributes is `value`, and `nillable` accepts `null`. A body that is a plain value or a list is `{ "value": … }`. **`long`, `integer` and `decimal` are strings of digits**, so that no id or amount is rounded. A type used more than once, or recursively, is placed in `$defs`.
- **What is left out.** `any`, `anyType`, an abstract type or element, mixed content, a union, a repeated group of several elements, two elements of one name, and a type that `redefine` or `override` changes. When such a part is optional the tool works without it, and `validate` lists it; when it is required the operation cannot be used, and the message names the part. A required `nillable` element whose fields cannot be given takes only `null`, and `validate` says so. A type that others extend is offered as itself. A choice is described in words: "Give exactly one of: …".
- **Limits.** Where a JSON Schema keyword means the same as the XSD limit, it is in the schema. Every other limit is in the field's description. **Checked before a call:** ranges and digits of numbers, also of those written as text, lengths, bytes, allowed values, and the form of dates, times, durations, `NMTOKEN`, `Name`, `NCName`, `ID`, `IDREF`, `ENTITY` and `language`. A number for an `xs:float` is also checked after rounding to single precision. **Only described:** a `pattern`, a range of dates, and `key`, `keyref` and `unique`: the service decides. An allowed value is given exactly as it is listed (`5`, not `5.0`), and spaces count for a longest length. `INF` and `NaN` cannot be given. Where a type states a wider limit than the type it is made from, the narrower one holds.
- **Descriptions** come from the WSDL's documentation, cleaned. Those of fields are cut at 300 characters, and left out, with a warning, when they would take an input schema over 256 KiB.
- **What `validate` warns of**, besides the parts left out: a SOAP header the service asks for and the configuration does not send (see [headers of the service's own](#soap-headers-of-a-services-own) and the [username token](#a-ws-security-username-token)); and a policy that asks for signing, encryption or WS-Addressing, which are not supported.
- **The call.** A call is one `POST` to `api.soap.url`. The envelope is written from the schemas in the snapshot, with their namespaces and their order of elements; an argument is only ever the text of an element or an attribute, and is escaped. With SOAP 1.1 the `Content-Type` is `text/xml; charset=utf-8` and `SOAPAction` is sent, also when it is empty; with SOAP 1.2 the action is in `Content-Type: application/soap+xml`. Arguments are checked first, against the input schema and then against what it says only in words: the limits of numbers written as text, one branch of a choice, and fields that come together. An empty text is refused where the schema has a default, since the service would read the default. Arguments that do not fit send nothing. A redirect is followed only when it is a 307 or 308 on the same origin; another is `redirect-refused`. After a 401 an operation with `access: read` may be sent once more with a renewed credential; a write is never sent twice. `http.timeoutMs`, `http.maxCallsPerMinute` and the credential work as for an API.
- **The answer** is the content of the answer's element, as JSON. **An element that may repeat is always a list**, also when there is one of it. That is read from the schemas, also for types made from the one the WSDL names; of content that is `any` nothing is known, and only what comes more than once is a list. Values stay text (`"007"`), an attribute is `"@name"`, and the text beside attributes is `"#text"`. `xsi:nil` is `null`; beside other attributes it is `"@nil": "true"`. The result is always an object: a plain value is `{ "value": … }`. `response.select`, `omit` and `maxBytes` apply, with paths that start inside the answer's element (`FullCountryInfoResult.Languages.tLanguage[].sName`), and `validate` warns of a path that matches nothing in the WSDL. SOAP headers of the answer are dropped. An operation without an answer gives a fixed line that says it was accepted.
- **Faults and errors.** A fault is an error, `soap-fault`, whatever the HTTP status, with its code, reason and detail as text, redacted and not shaped. Another status that is not a success is an API error, as for an API. An answer over `http.maxResponseBytes` is `response-too-large`, and is not cut: a fault could be in the part that is missing. An answer that is no envelope of the version that was sent, has a `DOCTYPE`, nests deeper than 64 levels, or has another element than the WSDL says is `invalid-response`. With a write, each of these but the API error says that it may have taken effect. The log has the operation name, the outcome and the sizes, never the arguments or the text of a fault, and `stats` counts `soap-fault` in a column of its own.
- **Seeing what changed.** `instant-mcp refresh --config <file>` downloads the files again and prints, for each listed operation, whether it can still be used, which fields are now required, and whether its input, its answer, its SOAP action or the SOAP headers it asks for changed (by their names; it lists the new ones that the configuration does not send). For the service it says when the address in the WSDL changed, which calls do not go to, and when its policies did. New types and elements that may stand in place of an offered one are mentioned; they are not offered. Changes to words alone, or to the names of types, are not reported as changes of an operation. `--write` saves the new snapshot and sets `api.soap.sha256`; `operations` is never changed.
- **Not available with `api.soap`.** WS-Security other than a [username token](#a-ws-security-username-token), and SOAP headers the WSDL does not declare; `serve --api`, `serve --manage`, a configuration from environment variables alone, `api.headers`, a `request`, `response.xmlToJson` (the answer is always JSON), `response.files`, `response.headers`, `response.stream`, `credentials.type: person`, `query` or `cookie`, and `server.auth.type: upstream`.

## OpenAPI 3.2 descriptions

A document that declares `openapi: 3.2.x` is read by the rules of 3.1, and gives the same tools as the same document marked 3.1. What 3.2 adds is read as follows:

| OpenAPI 3.2 | Read as |
| --- | --- |
| `query` (the `QUERY` method) | A read, with its request body. HTTP defines `QUERY` as safe, like `GET`. |
| `additionalOperations` | An operation with the method that is the key, such as `COPY`. It is a write, whatever the method, and needs `allowWrite: true`. When you know that it changes nothing, write `access: read` in its entry instead: it is then a read, which may be sent again after a 401. |
| `in: querystring` | One argument that is the whole query, sent as a form: an object of plain values, whose keys are the names. The key that carries the credential is not offered, also when the description requires it, and a call that sets it is refused. With such a key, the agent's argument is checked less strictly: rules that count keys, compare the whole object or use `not` or `if` are left to the API, and `oneOf` is read as `anyOf`. |
| `$self` | The document's own address. A `$ref` that starts with it is followed inside the document. Nothing is requested, and a reference to any other document is still refused. |
| A `security` requirement that names a scheme by its address (`#/components/securitySchemes/<key>`) | The same as one that names it by its key. |

What is not supported is reported by `validate` as a warning:

- **A method in `additionalOperations` that cannot be sent as written** is skipped: one that OpenAPI has a field for (`POST`), one with a lower-case letter, and `CONNECT`.
- **`in: querystring` in another form** (JSON, a list inside the object, or with an `encoding`): an optional parameter is left out; an operation that requires it is skipped.
- **A sequence of items** (`itemSchema`, `prefixEncoding`, `itemEncoding`): the operation is offered. A body such as `application/jsonl` is [one text](#one-text-or-binary-body), and its items are neither described to the agent nor checked. An answer is given whole, when it has ended.
- **`oauth2MetadataUrl` and the `deviceAuthorization` flow**: neither is used. Obtain the token yourself and configure it as a [credential](#fields).
- **A security scheme marked `deprecated`** can still be used; the warning names it.

```yaml
operations:
  searchFiles: {} # QUERY /files
  copyFile: { allowWrite: true } # COPY, from additionalOperations
  listProperties: { access: read } # PROPFIND, from additionalOperations: you say so
```

## Swagger 2.0 descriptions

`api.openapi` may point at a Swagger 2.0 (OpenAPI 2.0) document: one whose first field is `swagger: "2.0"`. Nothing else in the configuration changes. `validate` prints the format it detected (`Description format: Swagger 2.0`). The document is read into the same operations as an OpenAPI 3 document, with the same size limit, operation limit, reference limits and text sanitizing, and a tool call sends the request the OpenAPI 3 form of the document would send.

| Swagger 2.0 | Read as |
| --- | --- |
| `host`, `basePath`, `schemes` | The server URL `init` proposes for `api.baseUrl`, with `https` when the document offers it. With no `schemes`, the scheme is the one the document was downloaded with, and `https` for a local file. A downloaded document with no `host` takes the host that answered with it, after any redirect, with its `schemes` and its `basePath`; with no `basePath` the API is at the root of that host. Requests always go to `api.baseUrl`. |
| Path, query and header parameters (`type`, `format`, `items`, `enum`, ...) | The same parameter with those keywords as its schema. |
| `collectionFormat: csv` (the default) | Values joined with commas. |
| `collectionFormat: multi` (query only) | The name repeated once per value. |
| `collectionFormat: ssv`, `tsv` or `pipes` (query only) | Values joined with a space, a tab or a `\|`, percent-encoded. A value that contains the separator is refused in a call. |
| An `in: body` parameter | The JSON request body, with its `schema`, sent as `application/json` or the `+json` type in `consumes`. With no `consumes`, the body is JSON. With other types only, [one text or binary body](#one-text-or-binary-body) of those types. |
| `in: formData` parameters | A [form body](#request-bodies) with one field each, when `consumes` has `application/x-www-form-urlencoded` or is absent. A [multipart form](#multipart-forms-and-files) when there is a `type: file` parameter, or when `consumes` has `multipart/form-data` and not the other. `collectionFormat` `csv` joins values with commas and `multi` repeats the name. |
| `definitions` and `#/definitions/...` references | Schemas, inlined as for OpenAPI 3. |
| `securityDefinitions` (`apiKey`, `basic`, `oauth2`) | What `init` and `serve --api` read to propose a credential. `flow: application` is the client credentials flow. |
| `produces` | Not used: `Accept` is the runtime's own or the one [you set](#the-accept-header), as for OpenAPI 3. |

What cannot be sent is not guessed. Each case is reported by `validate` as a warning:

- **`collectionFormat` `ssv`, `tsv` or `pipes` in a path or a header**: an optional parameter is left out of the tool; an operation that requires it is skipped (`unsupported-parameter-style`).
- **A form field with one of those formats, or a list of lists**: left out when it is optional (`ignored-request-body`); an operation that requires it is skipped (`unsupported-construct`).
- **A file (`type: file`) when `consumes` has no `multipart/form-data`**: left out when it is optional; an operation that requires it is skipped.
- **XML bodies** (an `in: body` parameter, and `consumes` with XML types only): an optional body is left out; an operation that requires it is skipped.
- **Operations without an `operationId`**, which many Swagger 2.0 documents have, get [an id made from the method and path](#operations-without-an-operationid), as for OpenAPI 3.

## Google Discovery documents

`api.openapi` may point at a Google Discovery document: one whose `kind` is `discovery#restDescription`. Google publishes one for most of its APIs and no OpenAPI description. Nothing else in the configuration changes. `validate` prints `Description format: Google Discovery`. The document is converted in memory to OpenAPI 3.1 and read like one, with the same size limit, operation limit, reference limits and text sanitizing. Its `protocol` must be `rest`.

```sh
instant-mcp init 'https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest'
```

| Discovery | Read as |
| --- | --- |
| A method's `id` (`calendar.events.list`) | The operationId, unchanged. |
| `rootUrl` + `servicePath` | The server URL `init` proposes for `api.baseUrl`. Requests always go to `api.baseUrl`. |
| `httpMethod`, `path` | Method and path. `GET` is a read; every other method is a write, including the many Google methods that read with `POST` (`testIamPermissions`, BigQuery's `jobs.query`). |
| A `{+name}` path variable | The method's `flatPath`, with one string argument per segment: `v1/projects/{projectsId}/topics/{topicsId}`. The tool takes ids, not the full resource name, and refuses a value with a `/`, as for any path value. The last argument's description gives the original one and its pattern. |
| `parameters` | Path and query parameters. `repeated: true` is an array, sent as the name repeated once per value. A pattern is shown in the description, not enforced. |
| `request`, `response` | The JSON request body; the documented response. |
| `schemas` | Schemas, inlined as for OpenAPI 3; one that [contains itself](#schemas-that-contain-themselves) is referred to. `type: any` accepts any value. `default`, `minimum` and `maximum`, which Discovery writes as text, take the schema's type; a 64-bit integer stays a string. `annotations.required` is added to the description, not enforced. `enumDescriptions` are left out. |
| Resources, nested to any depth | Tags (`projects.topics`), which `init --tag` selects by. |
| `scopes` | An OAuth 2.0 requirement, so `init` proposes a bearer token. Getting the token is up to you: see [Use a Google API](how-to/use-a-google-api.md#3-get-an-access-token). |
| `deprecated` | Deprecated. |

Parameters that apply to the whole API: `fields` is offered on every method as an optional query parameter. All the others are dropped: `key`, `access_token`, `oauth_token` and `bearer_token` are credentials, which an agent must not supply; `alt`, `callback`, `prettyPrint`, `pp`, `$.xgafv`, `uploadType` and `upload_protocol` change the form of the exchange; `quotaUser` and `userIp` speak for someone else. A global parameter not in this list is dropped with a warning.

**Pinning.** Google sends the same document with its members in another order on each request. `fetch`, `init`, `refresh` and `serve --api` therefore save a Discovery document in canonical form (members sorted, indented by two spaces, one final newline), and `api.source.sha256` is the hash of those bytes, so `refresh` reports no change when only the order changed. A new `revision` is a change. A Discovery document saved by hand loads as it is; the first `refresh --write` rewrites it. OpenAPI and Swagger 2.0 documents are still saved exactly as received.

What cannot be sent is not guessed. Each method below is skipped with a warning that names its id, and listing one in `operations` is an error:

- **A `{+name}` path with no `flatPath`**, or a `flatPath` that has a `{+name}` variable itself.
- **A request schema over the size limit**, such as Sheets' `spreadsheets.batchUpdate`.
- **A reference to a schema the document does not define**, a path variable with no parameter, a parameter outside the path and the query, or two methods with the same method and path.

Not supported: media upload (a method that supports it is called with its JSON metadata only), batch requests and push subscriptions. Media download (`alt=media`) is offered where [`response.files`](#a-file-as-the-answer) is set.

## Environment-variable overrides

These variables replace the matching value in the file. The result is then validated the same way as the file. Empty variables are ignored.

| Variable                              | Overrides               |
| ------------------------------------- | ----------------------- |
| `INSTANT_MCP_BASE_URL`                | `api.baseUrl`           |
| `INSTANT_MCP_HTTP_TIMEOUT_MS`         | `http.timeoutMs`        |
| `INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES` | `http.maxResponseBytes` |
| `INSTANT_MCP_NAME` | `server.name` |

`INSTANT_MCP_PUBLIC_URL` is not an override: it changes nothing the server does. It is the server's MCP URL as clients reach it, for a server behind a proxy or on a host that gives it another address. `serve` prints it at startup over HTTP, and [`connect`](clients.md#print-the-steps-for-a-client) uses it in the steps it prints.

The operation allowlist, `allowWrite`, credentials, `allowPrivateNetwork`, `api.openapi`, `api.source`, `server.auth`, and `server.cors` cannot be overridden from the environment. They change what an agent can reach, so they have to be set in the reviewed configuration file.

There are two exceptions, and both run without a configuration file. With [`serve --api`](#instant-mcp-serve---api-url-or-file), the arguments of the command decide what is exposed, and they are refused when `--config` is given. With [`serve` from the environment](#instant-mcp-serve-from-the-environment), the variables listed there decide, and they are not read when `--config` is given.

## The server's name

When a client connects, an MCP server says what it is called (`serverInfo.name` in the answer to `initialize`). Instant MCP says `instant-mcp` unless `server.name` or `INSTANT_MCP_NAME` gives another name, for example `weather`. Nothing else changes with it: the tools, their names, and what is exposed are the same. The setting is in releases after 0.6.0.

Most clients do not show this name. They list a server, and prefix its tools, by the name of their own entry for it:

| Where the server is added | The name the client lists it under | What `server.name` changes there |
| --- | --- | --- |
| Claude Code, an entry from [`install claude-code --name weather`](how-to/connect-a-client.md) or `claude mcp add weather` | `weather`, the entry's name. Tools are `mcp__weather__<tool>`. | Nothing that Claude Code shows. |
| Claude Code, the [plugin](how-to/install-in-claude-code.md) | `plugin:instant-mcp:instant-mcp`, the plugin's name and the key in its manifest. Tools are `mcp__plugin_instant-mcp_instant-mcp__<tool>`. | Nothing that Claude Code shows. A plugin's option cannot rename its server. |
| Claude Desktop, the [extension](how-to/install-in-claude-desktop.md) | Instant MCP, the extension's display name. | Nothing in the list of extensions. |
| Claude Desktop, Cursor and VS Code, an entry from `install --name weather` | `weather`, the entry's name. | Nothing in the list of servers. |

The Claude Code rows were observed with Claude Code 2.1.341 (`claude mcp list`): a server that answered `initialize` as `weather` from an entry named otherwise was listed under the entry's name. The other rows are how those clients are documented to name a server and have not been checked by hand. The name is for what does read `serverInfo`: a client's log, an MCP inspector, a gateway in front of several servers, or a client that shows it.

So to see `weather` in a client's list, name the entry: `instant-mcp install <client> --config <file> --name weather`. For two APIs, install two entries with two names.

## How upstream requests are made

- Every request goes to `api.baseUrl` plus the operation's path template. Tool arguments fill in path, query, and header parameters and the body; they cannot change the scheme, host, port, or base path. Path values containing `/`, `\`, or `..` are rejected, also when percent-encoded (`%2f`, `%5c`, `%2e%2e`, `%252f`).
- `http.timeoutMs` covers the whole exchange, including reading the body. A body longer than `http.maxResponseBytes` is cut off and the tool result says so.
- Before connecting, the runtime resolves the host name and refuses private, loopback, link-local, cloud-metadata, and other reserved addresses unless `http.allowPrivateNetwork` is `true`. This is checked for every connection, including after a redirect.
- Redirects are followed (at most 5) only when they stay on the same origin and under the base path. Any other redirect is refused.
- A request is sent a second time in one case only: a read that the API answered with `401`, once, when a new credential could be obtained. Nothing else is retried. A read with [`wait`](#work-that-finishes-later) is sent until the work is done.
- Non-2xx responses are returned to the agent as tool errors. Credentials, request headers, and bodies are not logged.

### A limit of calls per minute

An agent in a loop can send many calls in a short time. `http.maxCallsPerMinute` limits how many reach the API:

```yaml
http:
  maxCallsPerMinute: 60
```

- **Without it there is no limit.** Many APIs answer `429` themselves; an internal API often does not.
- **The window slides.** A call is sent only when fewer than the limit were sent in the 60 seconds before it. So no 60 seconds, wherever they begin, have more calls than the limit. The whole limit may be used at once, and each call makes room again 60 seconds after it was sent.
- **A call above the limit sends no request**, also not for a token or a tool list. The agent gets the tool error `Error (call-limit): the limit of 60 calls per minute (http.maxCallsPerMinute) is reached; try again in 12 seconds`. The connection stays open. Nothing is queued or sent later: the agent or the person decides. After that time there is room for one call, which another caller may take first.
- **What counts**: a call whose request is sent, whatever the answer. When Instant MCP sends the call again itself (after a `401` with a new credential, or to an MCP server that ended the session), that counts again; without room for it, the call ends with the same error. A redirect that is followed does not count again.
- **What does not count**: `tools/list`, `search_operations` and `describe_operation`, and a call that is refused before a request, such as one with invalid arguments. With `api.mcp`, the handshake and the comparison with the pin are not calls, but they are made for a call only when the limit has room for it. A call they were made for counts, also when it is then not sent.
- **It is for one process**, and all its callers share it, over stdio and HTTP. Two processes count apart: two clients that each start the server over stdio, several containers, or the instances of a function. A restart begins at zero.
- **The log** has the refused call with the outcome `rejected` and the errorCode `call-limit`, and [`stats`](#usage-report) counts it in a column of its own.

## Serving over HTTP

`serve` speaks MCP over stdio by default: the client starts the process. With `--transport http` (or `server.transport: http`) it listens for [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http) instead, for clients that add a server by URL. The tools, the allowlist, and the way upstream requests are made are the same over both transports.

```sh
instant-mcp serve --config instant-mcp.yaml --transport http
# instant-mcp serve: serving 3 tool(s) over http at http://127.0.0.1:3000/mcp
# instant-mcp serve: for the steps to add it to a client, run: instant-mcp connect --config /path/to/instant-mcp.yaml --url http://127.0.0.1:3000/mcp
```

| Setting   | Command line  | Environment | File               | Default     |
| --------- | ------------- | ----------- | ------------------ | ----------- |
| Transport | `--transport` |             | `server.transport` | `stdio`     |
| Host      | `--host`      |             | `server.host`      | `127.0.0.1` |
| Port      | `--port`      | `PORT`      | `server.port`      | `3000`      |

The command line wins over the environment, which wins over the file. `--host` and `--port` are errors when the transport is stdio; `PORT` is ignored there.

The container image runs `serve --config /config/instant-mcp.yaml --transport http --host 0.0.0.0` by default, so it needs `server.auth`: see [Run with Docker](how-to/run-with-docker.md).

### Endpoints

| Request        | Answer                                                                                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /mcp`    | MCP. Each request is answered with one JSON response. With `server.auth`, `401` unless the request carries the token.                                                  |
| `GET /.well-known/oauth-protected-resource` | With `server.auth.type: oauth` and `server.auth.type: upstream` only: the protected resource metadata, also served with the path of the server's URL appended (`.../oauth-protected-resource/mcp`). It needs no token. |
| `GET /healthz` | `200` with `{"status":"ok","version":"...","tools":N}`. It is answered from memory and never contacts the upstream API, so it stays `200` when the API is unreachable. It needs no token and reveals nothing else. |
| Anything else  | `404`. `GET` and `DELETE` on `/mcp` are `405`. With `server.auth.type: upstream`, the paths of the sign-in are served as well: see [What `serve` does in this mode](#what-serve-does-in-this-mode). |

The server is stateless. It keeps no session between requests and opens no server-to-client stream, so any request can be answered by any instance, and an instance can be stopped between requests. The legacy HTTP+SSE transport is not supported.

[Per-person sign-in](#per-person-sign-in) (`server.auth.type: upstream`) is the exception. The server then keeps each person's tokens in a store, holds a sign-in in progress in memory, and must run as one instance.

### Loopback only without authentication

**Without `server.auth` the HTTP transport accepts every caller, so it only listens on a loopback address.** The process holds the upstream credential; anyone who can reach the port can call the tools with it. `serve` therefore refuses any other address, including `0.0.0.0`, and exits 1:

```text
instant-mcp serve: refusing to listen on 0.0.0.0: without inbound authentication the HTTP transport only binds to a loopback address (127.0.0.1, ::1 or localhost), because anyone who can reach the port could use the upstream credential. Set server.auth to listen on another address.
```

Configuring [inbound authentication](#inbound-authentication) is the only way to listen on another address. There is no option that turns the rule off by itself.

### Inbound authentication

`server.auth` with `type: bearer` makes every request to `/mcp` present a shared secret as a bearer token. For sign-in per person, see [OAuth](#oauth). With it, `--host` and `server.host` may be any address.

```yaml
server:
  transport: http
  host: 0.0.0.0
  auth:
    type: bearer
    env: INSTANT_MCP_SERVER_TOKEN
```

```sh
export INSTANT_MCP_SERVER_TOKEN="$(npx instant-mcp token)"
npx instant-mcp serve --config instant-mcp.yaml
# instant-mcp serve: serving 3 tool(s) over http at http://0.0.0.0:3000/mcp
# instant-mcp serve: for the steps to add it to a client, run: instant-mcp connect --config /path/to/instant-mcp.yaml --url http://127.0.0.1:3000/mcp
# instant-mcp serve: callers of /mcp must send a bearer token (1 accepted)
```

- **The file names a variable; it never contains the token.** This is the same rule as for `credentials`. The variable is read once, when `serve` starts the HTTP transport. `validate`, and `serve` over stdio, do not read it.
- **Minimum strength.** A token shorter than 32 characters stops `serve` with a message that names the variable and does not print the value. A token must also be visible ASCII without spaces, so that it can be sent in a header. `instant-mcp token` prints a new random one (43 characters); it is not saved anywhere.
- **The check.** Every request to `/mcp`, whatever its method, must carry `Authorization: Bearer <token>`. The token is compared in constant time, before the request body is read. Otherwise the answer is `401` with a `WWW-Authenticate: Bearer` header, no tool runs, and no upstream request is made. Only the header counts: a token in the query string (`?token=`, `?access_token=`) or in another header is ignored. `/healthz` stays open.
- **Rotation.** `env` may be a list. A caller is accepted with the value of any listed variable, and a listed variable that is unset or empty is skipped (at least one must be set). To rotate: set the new token in the second variable and restart, move the clients to the new token, then unset the old variable and restart.

  ```yaml
  server:
    auth:
      type: bearer
      env: [INSTANT_MCP_SERVER_TOKEN, INSTANT_MCP_SERVER_TOKEN_NEXT]
  ```

- **Never logged or returned.** Request headers are not logged. If a caller passes the token as a tool argument, the log line and the tool result show `[REDACTED]` in its place, as for the upstream credential. The token is never sent to the upstream API; the upstream gets only the credential named in `credentials`.
- **A shared token identifies the deployment, not a person.** Everyone who holds it can call every tool the configuration exposes, with the same upstream credential, and the log cannot tell callers apart. Give it only to clients that may do all of that, and rotate it when someone who knew it should no longer have access. For per-user identity, use [OAuth](#oauth).
- **Use HTTPS.** The server does not terminate TLS, and a bearer token sent over plain HTTP can be read on the network. When the server listens beyond loopback, put it behind a reverse proxy or a host that provides HTTPS.

[Require a token over HTTP](how-to/require-a-token.md) shows how to pass the header from Claude Code, Cursor, VS Code, and a script.

### OAuth

OAuth support is a preview: the protocol behaviour is tested, and Claude Desktop has connected through Auth0 (2026-12-08), but Claude on the web, ChatGPT and other identity providers have not been checked; see [#88](https://github.com/AIProductLabs/instant-mcp/issues/88).

`server.auth.type: oauth` makes every request to `/mcp` present an access token issued by your identity provider. Hosted clients that add a server by URL and sign in with OAuth (Claude on the web, ChatGPT) need this. As with a shared token, `--host` and `server.host` may then be any address.

```yaml
server:
  transport: http
  host: 0.0.0.0
  auth:
    type: oauth
    issuer: https://auth.example.com/ # the authorization server
    audience: https://mcp.example.com/mcp # this server's public URL
    requiredScopes: [mcp:tools] # optional
    writeScopes: [mcp:write] # optional
    allow: # optional: who may call the server
      claims:
        org_id: org_123
```

- **Checked against revision `2026-07-28` of the [MCP authorization specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization).** Each requirement it places on a resource server, with whether it is met, is in the [checklist](../specs/133-mcp-authorization-2026-07-28/checklists/resource-server.md). This is the one place the revision is stated. It is separate from the MCP protocol revision a client and the server settle on, which is 2025-11-25 or earlier; a request that names a later one gets the same sign-in challenge.
- **Instant MCP is the resource server.** It validates access tokens and issues none. Sign-in, consent, client registration, and token issuance belong to the authorization server named in `issuer`. The configuration holds no secret.
- **Discovery.** The server answers `GET /.well-known/oauth-protected-resource` (and the same path with the path of the server's URL appended) with the protected resource metadata of [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728): `resource`, `authorization_servers` (the issuer), `scopes_supported`, and `bearer_methods_supported`. A request to `/mcp` without a token is answered `401` with `WWW-Authenticate: Bearer resource_metadata="<that URL>"`, plus `scope="..."` when scopes are required.
- **The check, on every request.** The token must be a JWT. Its signature must verify against a key the issuer publishes; `iss` must equal `issuer`; it must not have expired (`exp` is required; 30 seconds of clock difference are allowed); and `aud` must contain `audience`. A token the issuer signed for another service is refused. Accepted algorithms are RS256, RS384, RS512, PS256, PS384, PS512, ES256, ES384, ES512, and EdDSA; `none` and the shared-secret family (HS256 and so on) are refused. A refused token is answered `401` with `error="invalid_token"` and a fixed `error_description`. The check runs before the request body is read, and only the `Authorization` header counts.
- **Scopes.** Every scope in `requiredScopes` must be in the token's `scope` claim (separated by spaces) or `scp` claim. Otherwise the answer is `403` with `error="insufficient_scope"` and the required scopes in `scope="..."`. Every challenge names all of them, so a client asks once. `requiredScopes` applies to every request; `writeScopes` adds to it for write tools. `offline_access` is refused in `requiredScopes` and in `writeScopes`: it asks the provider for a refresh token, which a client requests by itself, and it is not needed to call this server.
- **A separate scope for writes.** With `writeScopes`, a token must carry those scopes as well to call a tool whose operation is a write, which is one that has `allowWrite: true`. A token without them is accepted: it gets the same `tools/list` as everyone, write tools included, and can call every read tool. A `tools/call` that names a write tool is answered `403` with `WWW-Authenticate: Bearer error="insufficient_scope", error_description="the token does not carry a scope required for write operations", scope="..."`, where `scope` names `requiredScopes` and `writeScopes` together, so a client that supports it can ask the person for the missing scope and send the call again (step-up). Nothing is sent to the API. A batch that holds one such call is refused as a whole. The `401` for a request without a token still names `requiredScopes` only, so a client asks for the write scope when a write is first called; `scopes_supported` lists both. A scope may not be in both lists. The rule needs a token that carries scopes: it has no effect with `type: bearer` (the field is refused there) or over stdio. A [shared token beside OAuth](#shared-tokens-beside-sign-in) carries none, and is refused a write tool unless `tokens.allowWrite` is `true`. A scope does not decide who gets it: grant the write scope to the right people at the identity provider.
- **Scope hierarchies.** If your provider has a broader scope that includes a narrower one, say so in `impliedScopes`, a map from the broader scope to the scopes it implies: `impliedScopes: { "mcp:admin": ["mcp:tools"] }`. A token that carries `mcp:admin` then satisfies `requiredScopes: [mcp:tools]`. `writeScopes` are satisfied the same way. It works over several steps, and never the other way round. Without it scopes are compared by name, because only the provider knows which of its scopes includes which. Challenges and `scopes_supported` name the scopes of `requiredScopes` and `writeScopes`, never the broader ones.
- **Keys.** When `serve` starts the HTTP transport it reads the issuer's metadata (`/.well-known/oauth-authorization-server`, then `/.well-known/openid-configuration`), checks that it names the same issuer, and downloads the keys from its `jwks_uri`. If that fails, `serve` exits 1 with the URL and the reason, unless [shared tokens](#shared-tokens-beside-sign-in) are accepted too and the provider only could not be reached. The keys are kept in memory. They are downloaded again when a token names a key that is not among them, which is how a key rotation is picked up without a restart, and when they are older than 15 minutes. Downloads caused by unknown keys happen at most once a minute, so tokens with made-up key ids cannot make the server send requests. `validate`, and `serve` over stdio, contact nothing.
- **Fetching is bounded.** The metadata and the keys are fetched over https only, with the same address check as upstream requests (private, loopback, link-local, and metadata addresses are refused), no redirects, a 5 second limit, and a 512 KiB limit. `allowPrivateNetwork: true` under `server.auth` lifts the https and address rules for an identity provider on your own network. It is separate from `http.allowPrivateNetwork`.
- **No token passthrough.** The access token is never sent to the upstream API. The upstream call uses the credential named in `credentials`, one per deployment, whoever signed in. If a caller passes their token as a tool argument, the log line and the tool result show `[REDACTED]`.
- **Identity in the log.** Each tool call's log line carries `subject`, the token's `sub` claim. Nothing else of the token is logged. A request refused for its token is not logged, except one from a caller `allow` does not admit (below). A call to a write tool refused for a missing write scope is: one line with `tool`, `operationId`, `outcome: "rejected"`, `errorCode: "insufficient-scope"` and the `subject`.
- **`allow` says who may call the server.** It is compared with the claims of the verified token, on every request. `subjects` lists the `sub` claims that are admitted. `claims` names claims the token must carry, every one of them. With both, a token must satisfy both. Values are compared exactly, type included: `true` is not the text `"true"`. A claim that is a list, such as `groups`, matches when one of its members is the value; to ask for two groups is not possible. A claim that is one text of several words is not a list. The claim must be in the access token, not only in the ID token. `anyone: true` admits every token, as leaving `allow` out does, and cannot stand beside the other two; `serve` prints a warning for it. An empty `allow`, list or map is an error.
- **A genuine token that `allow` does not admit is answered `403` without `WWW-Authenticate`,** because signing in again would not help. This is decided before the scopes, so such a caller is not asked for a scope either. The log has one line, `{"event":"tool-call","outcome":"rejected","errorCode":"caller-not-allowed","durationMs":0,"requestId":"..."}`, for each request refused, whether or not it was a tool call. It holds neither the person's id nor the token. A change to `allow` takes effect when the server restarts; a change to a person's claims, when their token is next renewed.
- **Without `allow`, anyone your identity provider will give a token for this audience can call every tool.** Instant MCP then does not check who the person is. If the provider lets people create their own accounts and lets clients register themselves (Client ID Metadata Documents or Dynamic Client Registration), which is the default of a new Auth0 tenant, then anyone on the internet can sign in and use the upstream credential. `requiredScopes` does not prevent that, because the provider grants scopes to whoever it lets in. Set `allow`, or restrict sign-in at the provider, before the server is reachable: [Decide who can sign in](how-to/sign-in-with-oauth.md#3-decide-who-can-sign-in). When `requiredScopes` is empty and there is no `allow`, `serve` prints `no requiredScopes: every token <issuer> issues for <audience> is accepted; restrict who can sign in at the identity provider` on stderr at startup.
- **Everyone who signs in gets the same list of tools.** There is no per-user or per-group filtering. `writeScopes` decides who can call the write tools in it, not who sees them.
- **Use HTTPS.** As with a shared token, put the server behind a reverse proxy or a host that provides HTTPS. `audience` and `resource` must be the public https URL.

[Let people sign in with OAuth](how-to/sign-in-with-oauth.md) has a worked example with an identity provider, what Claude and ChatGPT need for client registration, and what each refusal means.

### Shared tokens beside sign-in

A script, a scheduled job or a health check cannot open a sign-in page. `server.auth.tokens.env` names variables that hold shared tokens, accepted beside the access tokens of `type: oauth`:

```yaml
server:
  auth:
    type: oauth
    issuer: https://auth.example.com/
    audience: https://mcp.example.com/mcp
    tokens:
      env: [CI_TOKEN]
```

- **The rules are those of `type: bearer`.** At least 32 characters, compared in constant time, sent as `Authorization: Bearer <token>`, redacted from the log and from results, and never sent to the API. `env` may list several variables for rotation; one that is unset is skipped, and `serve` stops when none is set.
- **A shared token has no scopes and names no person.** It passes `requiredScopes` and `allow`. Its calls are logged without a `subject`.
- **With `writeScopes`, it cannot call a write tool.** The call is answered `403` with `error_description="a shared token may not call write operations"`. `tokens.allowWrite: true` allows it. Without `writeScopes` it can call every tool, as every accepted caller can.
- **It works while the identity provider is down.** When the provider does not answer at startup, or answers `429` or a `5xx` status, `serve` starts, prints a warning with the reason, and accepts the shared tokens. An access token is refused with `401` and `error_description="the identity provider's keys are not loaded yet"`. An access token that arrives makes the server try the provider again, at most once a minute, and stderr says when the keys are loaded. An answer that waiting does not mend, such as `404` or the metadata of another issuer, still stops `serve`.
- **With `type: upstream`** the same `tokens.env` stands beside the lifetimes. Such a caller passes `allow`, and has no account at the API: it can list the tools, and a call is answered `Error (credential-unavailable)`. `tokens.allowWrite` is rejected there.
- **Whoever holds the token does not sign in.** Neither `allow` nor restricting sign-in at the provider restricts them. Remove the variable's value and restart to end its use.

To move a server from a shared token to sign-in without cutting off its clients, see [Move from a shared token](how-to/sign-in-with-oauth.md#move-from-a-shared-token).

### Per-person sign-in

**Preview.** `instant-mcp serve` serves this mode, and it is tested against an offline provider, a scripted browser and a scripted client. [Let each person call the API as themselves](how-to/call-the-api-as-each-person.md) is the guide, with GitHub and Google as worked examples. On 2026-12-11 both examples were run against the providers' real endpoints as far as that goes without an account there; nobody has yet signed in at GitHub or Google through this mode, and no MCP client that people use has been connected to it. The guide records what has been run, and the rest is tracked in [#186](https://github.com/AIProductLabs/instant-mcp/issues/186). Until then the fields and the behavior may still change. [What `serve` does in this mode](#what-serve-does-in-this-mode) says what is there now.

With `bearer` and `oauth`, the API sees one credential, whoever signed in. With `server.auth.type: upstream` and `credentials.type: person`, each person signs in once at the API's own provider (GitHub, Google), and their calls reach the API with their own token. Instant MCP is then the authorization server for its own `/mcp`, and one client of the provider that you registered there by hand. What it will do with these settings is specified in [`specs/136-per-person-upstream`](../specs/136-per-person-upstream/spec.md).

```yaml
version: 1
api:
  openapi: ./api.github.com.json
  baseUrl: https://api.github.com
operations:
  repos/list-for-authenticated-user:
credentials:
  type: person # the signed-in person's own token; names no variable
server:
  transport: http
  host: 0.0.0.0
  auth:
    type: upstream
    publicUrl: https://mcp.example.com/mcp
    provider:
      name: GitHub
      authorizationEndpoint: https://github.com/login/oauth/authorize
      tokenEndpoint: https://github.com/login/oauth/access_token
      clientId: Iv23liEXAMPLE
      clientSecretEnv: GITHUB_CLIENT_SECRET
      identity:
        endpoint: https://api.github.com/user
        subject: id
    allow:
      subjects: ["583231", "1024025"]
store:
  path: /var/lib/instant-mcp/store.db
  keyEnv: INSTANT_MCP_STORE_KEY
```

For an OpenID provider, `provider.issuer` takes the place of the two endpoints and `identity.idToken: true` the place of `identity.endpoint`:

```yaml
    provider:
      name: Google
      issuer: https://accounts.google.com
      clientId: 1234567890-example.apps.googleusercontent.com
      clientSecretEnv: GOOGLE_CLIENT_SECRET
      scopes: [openid, email]
      authorizationParams:
        access_type: offline # without it Google gives no refresh token
      identity:
        idToken: true
        subject: sub
    allow:
      claims:
        hd: example.com
        email_verified: true
```

The rules the loader applies, besides those of each field:

- **The two halves name each other.** `server.auth.type: upstream` is refused without `credentials.type: person`, and `credentials.type: person` without `server.auth.type: upstream`. Sign-in with a shared credential would call the API as one account for everybody, and a person's credential without sign-in has no person.
- **`allow` is required.** Being able to sign in at GitHub or Google says nothing about being welcome here, so nobody is admitted by default. It has `subjects`, `claims`, or both, and a person must satisfy each one given. To admit everyone the provider signs in, write `anyone: true`. It cannot stand beside `subjects` or `claims`: read as "either" that would admit everyone, and read as "both" it would say nothing.
- **`allow` is checked when a person signs in**, and not again. Taking someone out of `allow` and restarting keeps them from signing in again; it does not end a sign-in they already have, and their client goes on renewing its tokens. `instant-mcp auth remove <subject>` ends it: their next request is refused. To shut someone out, do both.
- **Ids, not names.** `allow.subjects` lists the provider's stable ids for accounts, as strings. A login name or an email address can change hands.
- **HTTP only.** `server.transport` must be `http`, and `serve --transport stdio` is refused: over stdio nobody signs in.
- **A `store` section is required.** Each person's tokens are kept in the [encrypted store](#the-encrypted-store), under its key. [What is kept](#what-per-person-sign-in-keeps) says what, and which commands look after it.
- **https.** `publicUrl` and every URL of the provider must use `https`. `server.auth.allowPrivateNetwork: true` accepts plain `http`, for a provider on your own network or a trial on one machine.
- **No secret in the file.** `provider.clientSecretEnv` names a variable. `serve` stops with `server.auth.provider.clientSecretEnv: environment variable <NAME> is not set` when it has no value.
- **Not from environment variables.** `instant-mcp env` refuses a configuration in this mode.

#### What `serve` does in this mode

`instant-mcp serve` is then three things at one address: the MCP server at `/mcp`, the authorization server that MCP clients sign in at, and one client of the provider. It prints `callers of /mcp sign in at <provider> through this server, and each calls the API as themselves`, with the path of the store, and with `allow.anyone` a second line that says everyone the provider signs in is admitted.

| Path | What it is |
| --- | --- |
| `/.well-known/oauth-protected-resource/mcp` | Tells a client that this server is its own authorization server. Open. |
| `/.well-known/oauth-authorization-server` | The authorization server's metadata: PKCE with `S256`, public clients only, Client ID Metadata Documents, no registration endpoint. Open. |
| `/oauth/authorize` | Where a client sends the person. A valid request is answered with the consent page, every time: no consent is remembered. |
| `/oauth/consent/<id>` | The consent page and its form. It shows the host the person will be sent back to, the full redirect URI, the name the client gave itself, the provider and the scopes asked of it, and a warning when the redirect URI is on the person's own computer. |
| `/oauth/callback` | Where the provider sends the person back. **Register `<origin of publicUrl>/oauth/callback` as the redirect URI of your OAuth app at the provider.** |
| `/oauth/token` | Where the client exchanges its code, and later its refresh token. |
| `/oauth/jwks` | The public keys access tokens are signed with. |

What to know before you run it:

- **A person is sent to the provider only after they pressed Allow** on the consent page, and comes back to the browser they pressed it in. The form is answered with a short page that sends the browser on, not with a redirect, because the consent page's policy lets its form go to this server only. A link to any later step, opened in another browser, is refused.
- **A client is known by its metadata document or by `clients.registered`.** There is no Dynamic Client Registration. A metadata document is downloaded over https from a public address, at most 5 KB, without following a redirect; `clients.metadataDocumentHosts` limits which hosts are asked. A redirect URI is `https`, or `http` on a loopback address, where the port is not compared. A redirect URI with a scheme of its own (`myapp://`) is not accepted.
- **A person who is not admitted by `allow` gets a page that says so**, nothing about them is stored, and the tokens the provider issued for them are revoked there when it has a revocation endpoint. The server's stderr names the subject that was refused, which is the value to put in `allow.subjects`.
- **Access tokens last `tokens.accessTokenMinutes`; a client renews with a refresh token that changes at every use.** A refresh token that comes back a second time ends that sign-in, also after a restart.
- **`instant-mcp auth remove <subject>` takes effect at the person's next request**, while the server runs. So does `auth rotate-key`.
- **Run one instance on a store.** A sign-in in progress is kept in memory by the instance that started it, so a second instance behind the same address would refuse it. Nothing detects a second instance. Signed-in people are in the store and survive a restart; a sign-in that was in progress when the server stopped is started again by the client.
- **Behind https.** The cookies of the sign-in have the `__Host-` prefix and `Secure`, and `publicUrl` is the address everything is issued for, whatever the proxy in front writes into `Host`. With `allowPrivateNetwork: true` and a `publicUrl` on plain `http`, for a trial on one machine, the cookies are set without the prefix and without `Secure`.
- **`serve` only.** The library's request handlers and the Lambda entry refuse a configuration in this mode: it keeps a store on disk and runs as one instance.
- **A web page cannot be the client.** The token endpoint sends no CORS headers; MCP clients call it from their own program or their own servers.

#### What per-person sign-in keeps

In the [encrypted store](#the-encrypted-store) the mode keeps:

| Kind (as `store list` prints it) | One per | Holds |
| --- | --- | --- |
| `auth.grant` | person | Their upstream access token, their upstream refresh token when the provider gave one, when the token was obtained and when it expires, the scopes granted, their subject, and the claims `allow` was checked against. |
| `auth.sign-in` | sign-in (one person, one client, one approval) | Its id, the subject, the client id, when it ends, and SHA-256 digests of its refresh tokens: the current one, and the first 8 bytes of each spent one for as long as a replay must be recognized. No refresh token itself. It expires when the sign-in ends. |
| `auth.signing-key` | signing key | An ES256 key pair that signs the access tokens Instant MCP issues, named by its key id. A key that was replaced carries the time it is withdrawn, and expires then. |
| `auth.index-key` | store | A random key that turns a subject into a record's owner. |

- **No subject is readable without the store's key.** The owner of a person's record is `p-` and an HMAC-SHA-256 of their subject under the index key, which is itself encrypted. A sign-in's name is hashed the same way. `store list` therefore shows how many people have signed in, how many sign-ins each has, and when, and no subject. `auth list` decrypts, and needs the key.
- **A record belongs to one person.** The store binds each value to its owner, so a person's record moved under another person's does not decrypt. The subject is in the value too and is compared when it is read.
- **A spent refresh token is known after a restart.** One that is presented again ends its sign-in. A sign-in remembers at most 3,500 spent tokens, each for `tokens.refreshTokenDays`; one that reaches that number ends, and the person signs in again, so that no replay goes unseen. A client that renews a 15-minute access token day and night for 30 days makes 2,880.
- **The commands and the server share the store.** In this mode a process holds the store's lock for one change and not for as long as it runs. Every write raises a change counter, `<path>.change`, before it replaces the file, and a process reads the file again before it answers from a copy the counter has moved past. Before a change it reads the file whatever the counter says. So a command run beside the server takes effect at the server's next request, and a change the server makes starts from what the command left: a person who was removed is not written back by a renewal of their tokens that was in flight.
- **One server instance.** Two servers on one store are not detected and do not work. The commands are not a second instance.
- **A person's token is renewed before it expires.** The part that will do this is in this version as well, ahead of the server. When the provider states how long an access token lives, it is replaced with the person's refresh token a minute before it expires, or a tenth of its life before when that is less, so that a write, which is never sent twice, does not meet an expired token. A token with no stated life is sent until the API answers `401`, and renewed then; a read is sent once more and a write is not. One renewal runs at a time for one person, and a call whose `401` arrives after the token was renewed renews nothing: providers such as GitHub end the old tokens with each renewal.
- **A grant the provider ended is deleted.** When the provider refuses a person's refresh token (`invalid_grant`, or GitHub's `bad_refresh_token`), their tokens are deleted and their sign-ins ended, so their client sends them to sign in again; the call that met it fails with `credential-unavailable`. The same happens when a token that nothing can renew has expired. Any other failure of a renewal (a wrong client secret, a provider that is down) deletes nothing: the token in hand is sent until it expires, and the provider is asked again no more often than every five seconds.
- **How the provider is asked.** Every request goes to an address from this file or, with `provider.issuer`, from the issuer's discovery document, which must name that issuer exactly; no redirect is followed, and a private address is refused unless `server.auth.allowPrivateNetwork` is set. The authorization request always uses PKCE (`S256`). The client secret is sent to the token and revocation endpoints only: in the request body when the endpoints are written out, as GitHub documents it, and with HTTP Basic when they come from a discovery document, unless that document lists `client_secret_post` and not `client_secret_basic`. An ID token is verified against the issuer's keys, the issuer, this client's id, and the nonce of the sign-in.
- **`store.deleteUnusedAfterDays` applies.** A person whose tokens were not used for that long is forgotten, and signs in again.

#### `instant-mcp auth <action>`

`auth login`, `status` and `logout` are for [one account's sign-in](#sign-in-with-auth-login). These are for per-person sign-in:

| Command | What it does |
| --- | --- |
| `auth list --config <path>` | Prints the subject of everyone whose tokens are kept, when they signed in, when their tokens were last used, and how many sign-ins of theirs have not ended. A subject is printed in full, as a JSON string. It reads only and takes no lock. |
| `auth remove <subject> --config <path>` | Deletes that person's upstream tokens and ends their sign-ins, as one change. It exits with status 1 when nothing of that subject is kept. With `provider.revocationEndpoint` it first revokes their refresh token at the provider (their access token, when there is no refresh token), which needs the client secret's variable set; it says whether that was done, and removes the person either way. Without that setting the tokens work at the provider until they expire or the grant is revoked there (GitHub has no such endpoint: revoke the grant in its settings). It does not stop the person signing in again: take them off `allow` for that. |
| `auth rotate-key --config <path>` | Makes a new signing key. The key that signed until now stays published for `tokens.accessTokenMinutes`, so access tokens in use work until they expire. |
| `auth rotate-key --now --config <path>` | Withdraws every older key at once, which ends every access token in use; clients get a new one with their refresh token. For when the store or its key may have been copied. |

Each needs the store's key in the environment, because subjects and keys are encrypted, and each works with or without a server running. No action prints a token or a key. `remove` and `rotate-key` change nothing when the store holds records that a key not in `store.keyEnv` encrypted. `store list` and `store delete --owner <owner>` work on this store as on any other and need no key: `store delete` with an owner as `store list` prints it removes a person whose key is lost.

### Clients in a browser page (CORS)

An MCP client that runs inside a web page (the MCP Inspector connecting directly, a web playground) is subject to the browser's cross-origin rules. Before the real request the browser sends a preflight, `OPTIONS /mcp`, which carries no `Authorization` header, and it shows the page a response only if the response names the page's origin. By default the server answers no preflight and sends no CORS header from `/mcp`, so such a client cannot connect. Clients that connect from their own servers (Claude on the web, ChatGPT) and local clients do not need this.

```yaml
server:
  transport: http
  auth:
    type: bearer
    env: MCP_SERVER_TOKEN
  cors:
    allowedOrigins:
      - https://inspector.example.com
```

- **An origin is a scheme, a host, and a port**, written as the browser sends it in the `Origin` header: lower case, the port only when it is not the default, no path and no trailing slash. `https://app.example.com` and `http://localhost:6274` are origins; `https://app.example.com/` and `https://App.example.com:443` are rejected, because they would never match.
- **There is no wildcard.** `*`, `null`, and patterns such as `https://*.example.com` are rejected, with or without `server.auth`. The list states which pages may hold a token for this server and read its answers; `*` would state nothing. Without `server.auth` it would also undo the `Origin` check that protects a server on a loopback address from every other web page.
- **For a listed origin**, `OPTIONS /mcp` is answered `204` before authentication, with `Access-Control-Allow-Origin` (the origin itself), `Access-Control-Allow-Methods: POST`, `Access-Control-Allow-Headers: authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id`, and `Access-Control-Max-Age: 600`. Every other response from `/mcp` to that origin, including `401` and `403`, carries `Access-Control-Allow-Origin` and `Access-Control-Expose-Headers: WWW-Authenticate, x-request-id`, so the page can read the challenge. A preflight runs nothing and reaches no tool.
- **Any other origin gets no CORS header**, and its preflight is treated like any other request without a token (`401`, or `403` on a loopback address). The browser then refuses the page.
- **`Access-Control-Allow-Credentials` is never sent.** The token travels in the `Authorization` header, which the page sets itself; cookies play no part.
- **`Vary: Origin`** is on every response from `/mcp` once an origin is listed, because the answer then depends on that header.
- **The token is still required.** CORS only lets the browser show the answers to the page. The page, and every script it loads, holds the token while it is connected, so list only origins you trust with it.
- **Without `server.auth`**, a listed page can call every tool on a server that listens on a loopback address, with no token. `serve` prints a line saying so at startup.
- **Only `/mcp` changes.** `/healthz` has no CORS headers. The protected resource metadata keeps `Access-Control-Allow-Origin: *`, as before.

[Connect a client that runs in a browser](how-to/connect-from-a-browser.md) shows the requests and what each refusal looks like.

### Request checks and limits

- **`Host` and `Origin`.** A web page on another site can make a browser send requests to `127.0.0.1` (DNS rebinding). While the server listens on a loopback address, every request, including `/healthz`, must carry a `Host` header naming `localhost`, `127.0.0.1`, `[::1]`, or the address the server listens on, with any port. If an `Origin` header is present it must name one of those hosts too. Anything else is answered `403`. An origin listed in `server.cors.allowedOrigins` is accepted in `Origin` as well; the `Host` check stays as it is. On any other address (possible only with `server.auth`) the server is reached by names it cannot know, such as a proxy's, so these headers are not checked; the token protects `/mcp` there.
- **Body size.** A request body larger than 4 MiB is answered `413`.
- **Time.** A request that has no response after `http.timeoutMs` plus 5 seconds is answered `504`. When the longest [`wait.maxSeconds`](#work-that-finishes-later) is longer than `http.timeoutMs`, it is that plus 5 seconds. The time is counted from the arrival of the request, so it includes the time its body takes to arrive. A tool call that is running at that point is cancelled, and so is one whose client disconnects. A client that takes more than 30 seconds to send its request is disconnected.

### Logs

Logs go to stderr, as over stdio: one JSON line per tool call, with the same fields plus `requestId`. The same id is returned to the client in the `X-Request-Id` response header. Request headers and bodies are never logged. See [Read the logs](how-to/read-the-logs.md).

With `--log-file <path>`, over either transport, each tool-call line is also appended to that file, byte for byte as on stderr. See [Usage report](#usage-report).

### Shutdown

On `SIGTERM` or `SIGINT` the server stops accepting connections and lets requests in flight finish. Requests still running after 10 seconds are closed and their upstream requests are cancelled, so nothing keeps the process running. With `credentials.logout` the logout is then sent, for up to 5 seconds. The process then exits 0.

## The operating system's keychain

A local MCP client starts the server, so with `credentials.env` the token is written in the client's configuration file, in plain text. `credentials.keychain` names an entry in the operating system's keychain in place of a variable: the token is then in no file, and the client's entry needs no `env`. [Keep an API token in the keychain](how-to/keep-a-token-in-the-keychain.md) is the guide.

```yaml
credentials:
  type: bearer
  keychain: instant-mcp/github # <service>/<account>
```

- **Which keychain.** The macOS Keychain, Windows Credential Manager, and on Linux the Secret Service (GNOME Keyring, KWallet), which needs the `secret-tool` command (the `libsecret-tools` package on Debian and Ubuntu, `libsecret` on Fedora and Arch). Each is reached through a command of the platform itself (`/usr/bin/security`, Windows PowerShell, `secret-tool`), so Instant MCP takes no native dependency.
- **The name** is `<service>/<account>`: two names of letters, digits, `.`, `_` or `-`, each starting with a letter or digit and at most 64 long. The keychain files the entry under that service and account, so it is also found in the keychain's own application. One of `env` and `keychain` is given, never both.
- **For a server on your own machine.** A container, a CI job and a server without a desktop session have no keychain. There `validate` and `serve` stop with a message that says to use `credentials.env`, and a hosted deployment keeps using the host's secret settings through variables. `serve --api`, `serve` from the environment and `env` do not use a keychain.
- **Checked at startup.** `validate` and `serve` read the entry before anything starts and stop with exit status 1 when the keychain cannot be used or has no entry under the name. `install`, `connect`, `stats`, `refresh` and `store` do not read it.
- **Read when a tool is called.** The value is read from the keychain when a call needs it and kept in memory for at most 30 seconds, because a read starts the platform's command. After a `401` from the API the entry is read again at once, unless it was read in the last 5 seconds; when it holds a new value, a read operation is repeated once with it. A call that was refused with a value that has been read again since is repeated with the new one, with no further read. So a token replaced with `secret set` is used within 30 seconds, without a restart.
- **Never in an argument, a log or a result.** A value goes to the platform's command on its standard input and comes back on its standard output. It is not logged, and it is replaced by `[REDACTED]` in a tool result, like a value from a variable. What a keychain's command printed while failing is never part of a tool result.
- **What a value can be.** Printable ASCII, with no space at either end, at most 2048 characters: what an HTTP header can carry and every keychain returns unchanged.
- **Who can read it.** Any program that runs as you can ask the keychain for the entry, as it can read a file of yours. The keychain keeps the token encrypted on disk and out of files that get copied, shared and committed; it does not hide it from your own account.

### `instant-mcp secret <action>`

| Command | What it does |
| --- | --- |
| `secret set <service>/<account>` | Stores a value under the name, in place of any it had. On a terminal the value is typed at a prompt that does not show it; otherwise it is read from standard input, less one line break at the end. It is never an argument. The value is read back from the keychain before the command says it was stored. |
| `secret set <service>/<account> --key <file>` | Stores the private key in the file (a PEM, a JWK or a Google key file) as one line of base64, for `credentials.jwt.key.keychain`. The key is checked first, and its kind and the fingerprint of its public key are printed, never the key. The entry does not keep a key id or an algorithm the file states, so the command prints them for the configuration. An RSA key of 3072 bits or more is too long for an entry and is refused. The file is not changed. |
| `secret delete <service>/<account>` | Removes the entry. Exit status 0 also when there was none. |
| `secret list` | Prints the names `secret set` stored, one per line. Never a value. An entry made another way is used by `credentials.keychain` but not listed. |

`secret set` marks what it stores so that `list` finds it: the kind `instant-mcp secret` on macOS, the same text as the comment on Windows, and the attribute `application` on Linux. On macOS `list` reads the attributes of the keychain's items, not their passwords. On Linux the Secret Service returns each listed entry with its value, which is dropped unread.

## The encrypted store

Some credentials are obtained while the server runs, for example a refresh token. Kept only in memory they are lost on restart, and they must not be on disk in plain text. The `store` section names a file to keep them in, and the environment variable that holds the key they are encrypted with. Without the section there is no store. A `bearer` or `header` credential does not use it, and no credential type writes to it yet: this section describes the store itself. [Keep secrets between restarts](how-to/keep-secrets-between-restarts.md) is the guide.

`serve` opens the store before it listens. It stops with exit status 1 when the first key variable is unset or does not hold a key, when the file is not safe or not a store, when records in it were encrypted with a key that is not set, or when another process has it open. `validate` checks the section and reads neither the key nor the file. From environment variables alone (`serve` with `INSTANT_MCP_API`, or `--api`) there is no store, and `env` refuses a configuration that has one.

### What is encrypted

- **Each record's value is encrypted on its own** with AES-256-GCM, under a 256-bit key and a new random nonce for every write.
- **What identifies a record is not encrypted, and is bound to the value**: its kind, owner and name, the times it was created and written, and its expiry. Changing any of them in the file, or copying one record's value into another record, makes that record fail to decrypt. So a record cannot be moved to another owner.
- **The last-used time is not bound**, because a read changes it. Someone who can write the file can make a record look used or unused, which at most deletes it early or keeps it until its expiry. They can delete it anyway.
- **Each record carries the id of its key**: 16 hex characters derived from the key with HMAC-SHA-256. It says which key, and nothing about the key.
- **A record is read whole or not at all.** A wrong key, a changed record, or a file that is not a store gives an error that names the file or the record (kind, name and owner), never a value.
- **What the file shows without the key**: how many records there are, their kinds, owners, names and times, and roughly how long each value is.

### The file

- **Owner only.** The file and its lock are created with mode `0600`. On macOS and Linux, a file that the group or other users can read or write is refused (`chmod 600` it), and so is a symbolic link.
- **Windows** has no such permission bits, so there is no check: the file gets the permissions of its directory. Keep it in a directory only the server's account can read, such as one under `%LOCALAPPDATA%`.
- **Written atomically.** Every change writes a new file beside the store and renames it over it once it is on disk, so a crash leaves the old file or the new one.
- **A change counter.** Every change first writes a higher number to `<path>.change`, created with mode `0600`, and then replaces the file, which carries the same number. It is how a process that shares the store sees another's change; see [What per-person sign-in keeps](#what-per-person-sign-in-keeps). It holds nothing else. When it is lost, or a writer stopped between the two, the counter and the file do not agree: a process that shares the store then reads the file every time, and the next change, or the next start, writes both again.
- **One process**, except with [per-person sign-in](#what-per-person-sign-in-keeps). The server keeps the records in memory and holds `<path>.lock` while it runs. A second process that opens the store to write is refused with a message that names the first, and so is a second open in the same process, also through another path to the same file; a lock left by a process that no longer runs is taken over, by one process at a time (`<path>.lock.takeover` exists for that moment). Sharing one store between several server instances is not supported: give each its own file.
- **Limits.** The file is at most 33554432 bytes (32 MiB): a change that would take it past that is refused with `the store <path> is full`, and the file keeps what it had. A value is at most 65536 bytes of well-formed text. An expiry is at most 8640000000000000 milliseconds since the epoch, the last time a date can hold. A kind is 1 to 64 of `a-z`, `0-9`, `.`, `_`, `-`. An owner is at most 1024 characters and a name 256.

### Housekeeping

A record past its expiry, or not read or written for `store.deleteUnusedAfterDays` days, is not returned from that moment. It is removed from the file when `serve` starts and once an hour while it runs. A record's last-used time is written at most once a minute, so reading a token on every call does not rewrite the file on every call.

### Logs and results

No log line or message contains a key or a record's value. A value read from the store while a tool call runs is added to what is redacted for that call: it is replaced in the result the agent gets and in the call's log line, like the credential that was sent.

### `instant-mcp store <action>`

| Command | What it does |
| --- | --- |
| `store key` | Prints a new key: 32 random bytes in base64url. It is not saved anywhere. |
| `store list --config <path>` | Prints each record's kind, owner, name, key id, and the times it was created, last used and expires. No value. An owner and a name are printed in full, as JSON strings, so that `\"`, `\\` and `\uXXXX` stand for one character each. It reads the file only: it needs no key, takes no lock, and works while a server runs. With the key variables set, it also names them with their key ids, and marks records that none of them opens. |
| `store rotate --config <path>` | Encrypts with the first key of `store.keyEnv` every record another key encrypted, after which the other variables can be removed. It changes every record or none. |
| `store delete --config <path> --owner <subject>` | Deletes every record of one owner, given exactly: the text `list` prints between the quotes, with the character itself wherever `list` shows an escape. `--owner ""` is the server's own records. It needs no key. |

`rotate` and `delete` change the file, so they are refused while a server has the store open. With `server.auth.type: upstream` or `credentials.type: oauth2-refresh-token` they run beside the server instead, as `instant-mcp auth` does. `rotate` reads every record first, also those the first key already encrypted, and changes nothing when one does not decrypt. To replace a key: put the new variable first in `store.keyEnv` and keep the old one after it, restart, run `store rotate`, then remove the old one.

## Usage report

### `instant-mcp serve --log-file <path>`

Appends the JSON line of each tool call to a file, in addition to stderr. The file has those lines and nothing else, and each is identical to the line on stderr.

| Option                  | Meaning                                                                                                                                         |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `--log-file <path>`     | The file. A relative path is from the directory the server is started in. It is created readable by its owner only, and appended to if it exists. |
| `--log-max-bytes <n>`   | The size at which the file is rotated, from 1024 to 1073741824. Default 10485760 (10 MiB).                                                      |

A line that would take the file past the limit moves the file to `<path>.1` first, replacing the previous `<path>.1`, so at most two files exist. Servers that share a file rotate it one at a time: the one that rotates holds `<path>.lock` for that moment, and the others append without waiting, so with several servers the file can pass the limit by a few lines. A file that cannot be created stops startup with exit status 1. A write that fails later is reported once on stderr and the server keeps serving. Both options are for `serve` with `--config`, with `--api`, and from the environment; there is no environment variable for them.

### `instant-mcp stats --config <path> --log <file>`

Prints, for each operation in `operations`, what the log says: calls, calls that succeeded, errors by kind (HTTP error, invalid arguments, timeout, call limit, other), the median duration, and the median response size. Operations with no call are listed as unused. Names that were called and are not tools of the server are listed with their counts, and so are operations the log has and the configuration does not. In search mode, the searches and descriptions are counted apart.

| Option          | Meaning                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------ |
| `--config`      | The configuration whose allowlist is reported on.                                          |
| `--log <file>`  | A log: the file `--log-file` writes, or a saved stderr. May be repeated; give the oldest first. |
| `--json`        | Print the report as JSON.                                                                  |

- **It reads the configuration file and the logs, and nothing else.** The OpenAPI document is not loaded, the credential's variable may be unset, and no network request is made, so a log and a configuration from another machine can be read.
- **It suggests and never changes.** The report may suggest removing operations that were never called, shaping a response of 8 KiB or more, or looking at an operation whose calls all failed. The configuration is not written, and nothing is added to or removed from the allowlist.
- **The log is untrusted input.** Lines that are not tool calls, and lines longer than 16 KiB, are skipped. An operation is matched to the allowlist by its operationId exactly as logged. Names are made printable and cut to 120 characters where they are printed, and at most 1000 distinct names are kept per list; calls to further names are counted together. Memory does not grow with the length of the log: a median is exact for an operation's first 4096 calls and within 1% of the true median past that. Operations that are not in the configuration get counts only.
- **Nothing leaves the machine.** The log holds operation ids, methods, paths, statuses, sizes and durations, and no arguments other than those in the path, no headers, and no bodies. A path can contain an identifier, such as a customer number.

See [See which tools are used](how-to/see-which-tools-are-used.md).

## Downloading and pinning a description

`api.openapi` is always a local file. With a configuration file, `serve` and `validate` never use the network to load a description, so the operations an agent can call are decided by a file you have reviewed, and that file cannot change underneath you. Two commands download a description when you ask for it, and `api.source` records what was downloaded. `serve --api` downloads one on its first start only, and pins it the same way.

### `instant-mcp init <url-or-file>`

`init` writes a whole configuration: it downloads the description the way `fetch` does (same checks, same limits), saves it next to the new `instant-mcp.yaml`, and records `api.source.url` and `api.source.sha256`. It selects read operations only and never writes a credential value. See [Start from an API URL](how-to/start-from-an-api-url.md).

`--dry-run` does everything except write, and prints the configuration that would be written. `--json` prints the result as one JSON document: the files, the operations selected and why the rest were not, the base URL, the credential variable named, and the configuration's text. See [JSON output for scripts and tools](json-output.md).

### `instant-mcp operations <url-or-file>`

```sh
npx instant-mcp operations https://api.weather.gov
```

Lists every operation of an API, to choose which to expose: operationId, read or write, the approximate number of tokens its tool takes in an agent's context, method and path. The argument is what `init` takes, and the description is found, downloaded and checked the same way. Nothing is written, and no credential is read or sent. `--json` adds the tool name, tags and summary of each operation, the base URL `init` would use, the credential scheme the description declares, and the document's URL and SHA-256; see [JSON output for scripts and tools](json-output.md).

| Option                       | Meaning                                                                                              |
| ---------------------------- | ---------------------------------------------------------------------------------------------------- |
| `--json`                     | Print the result as one JSON document.                                                               |
| `--base-url <url>`           | Where the API is served. Default: the document's first absolute `servers` entry, then the URL argument. |
| `--allow-private-network`    | Allow plain `http`, and private, loopback, and link-local addresses.                                 |
| `--max-document-bytes <n>`   | Largest document to load. Default 5242880 (5 MiB), at most 67108864 (64 MiB).                        |

### `instant-mcp serve --api <url-or-file>`

Runs with no configuration file. It takes the argument `init` takes and builds the configuration with the same code, into a per-user cache instead of your directory. `--api` and `--config` cannot be used together. See [Run from an API URL](how-to/run-from-an-api-url.md).

| Option                      | Meaning                                                                                                                                         |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `--operations <id>,<id>...` | Expose exactly these operationIds. A write operation is an error.                                                                               |
| `--tag <name>`              | Expose the read operations with this tag. May be repeated.                                                                                      |
| `--max-operations <n>`      | Most read operations to expose when neither of the two above is given. Default 20. Above it the server does not start and prints the choices.   |
| `--token-env <NAME>`        | The environment variable that holds the credential; for HTTP Basic, the password. Default `INSTANT_MCP_TOKEN`.                                                                |
| `--username-env <NAME>` | Send HTTP Basic, with the username from this variable. Default, when the description asks for HTTP Basic: `INSTANT_MCP_USERNAME`. |
| `--base-url <url>`          | Where the API is served. Default: the document's first absolute `servers` entry, then the URL argument.                                         |
| `--refresh`                 | Download the description again and use it from now on.                                                                                          |
| `--print-config`            | Write the generated configuration to stdout, save a copy of the description in the current directory for it to refer to, and exit. Needs no credential.                                                                     |
| `--allow-private-network`   | Allow plain `http` and private, loopback and link-local addresses, for the download and for calls (`http.allowPrivateNetwork: true`).           |
| `--max-document-bytes <n>`  | Largest description to load.                                                                                                                    |

Rules:

- **Read operations only.** GET, HEAD, OPTIONS and QUERY. No flag enables a write; that needs a configuration file with `allowWrite: true`.
- **The cache.** One directory per URL under `$XDG_CACHE_HOME/instant-mcp` or `~/.cache/instant-mcp` (Linux), `~/Library/Caches/instant-mcp` (macOS), or `%LOCALAPPDATA%\instant-mcp\Cache` (Windows); `INSTANT_MCP_CACHE_DIR` overrides it. An entry holds the description, a record of its URL and SHA-256, and the last generated `instant-mcp.yaml`. After the first start no network request is made at startup. A cached description whose hash no longer matches the record stops startup. Cached descriptions are never rewritten: `--refresh` saves the new one under a name that carries its hash, a configuration from `--print-config` refers to its own copy outside the cache, and `refresh --write` refuses a configuration whose `api.openapi` is a cached description. No credential value is written there.
- **Which scheme.** The credential is sent with the scheme the exposed operations take, by their own `security` or the document's, not the first one the document declares. Two schemes that put the same thing on the wire (a bearer token and OAuth) count as one. HTTP Basic is used only when the operations share no other credential, a key in the query only when none of them takes one in a header, and a cookie only when none of them takes anything else. If the exposed operations need different credentials, the server does not start.
- **The credential.** When the description declares a bearer token, OAuth, or an API key in a header, the query or a cookie, the value is read from the variable above. A key in the query is sent in the URL, and the log says so at startup. For HTTP Basic that value is the password, and the username is read from `INSTANT_MCP_USERNAME` or the variable `--username-env` names; both have to be set. An API that takes no password needs a configuration file, with `emptyPassword: true`. If the exposed operations require it (their `security`, or the document's, has no alternative that needs no credential) and the variable is not set, the server does not start. If it is only offered, it is sent when the variable is set. `--token-env` given explicitly always sends the variable, as a bearer token when the description has no usable scheme.
- **The base URL.** If it comes from the description's `servers` and is on another origin than the URL given, and a credential would be sent, the server does not start until `--base-url` names it. `--print-config` still prints the configuration, and says on stderr where the credential would go.
- **stdio only.** `--transport http`, `--host` and `--port` are refused; `server.auth` exists only in a configuration file.
- The [environment-variable overrides](#environment-variable-overrides) apply as they do to a file. The base-URL rule above is applied to the URL after `INSTANT_MCP_BASE_URL`: an override is yours, like `--base-url`, so it is accepted, and the log says so when it points to another origin.

At startup it prints the description's source, its SHA-256, whether it came from the cache, and the tool count, on stderr.

### `instant-mcp serve` from the environment

With neither `--config` nor `--api`, and `INSTANT_MCP_API` set, `serve` is configured by environment variables alone, for a host that sets variables and secrets and mounts no file. It is `serve --api` with its arguments in variables, built by the same code. See [Configure a hosted server from environment variables](how-to/configure-from-environment.md).

| Variable                                                    | Meaning                                                                                                                                                 |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INSTANT_MCP_API`                                           | What `--api` takes: an API base URL, the URL of an OpenAPI document, or a local file. Required.                                                         |
| `INSTANT_MCP_OPERATIONS`                                    | Expose exactly these operationIds, separated by commas. A write operation is an error.                                                                  |
| `INSTANT_MCP_TAGS`                                          | Expose the read operations with these tags, separated by commas.                                                                                        |
| `INSTANT_MCP_API_SHA256`                                    | The SHA-256 the description must have, as 64 hexadecimal characters. A description with another hash stops startup.                                     |
| `INSTANT_MCP_TOKEN`                                         | The upstream credential, sent the way the description declares. The rules are those of `serve --api` without `--token-env`.                             |
| `INSTANT_MCP_USERNAME` | The username, when the description declares HTTP Basic. `INSTANT_MCP_TOKEN` is then the password. |
| `INSTANT_MCP_BASE_URL`                                      | Where the API is served, as `--base-url`. Required for a local file whose description has no absolute `servers` entry.                                  |
| `INSTANT_MCP_NAME` | The name the server gives itself to a client: `server.name`. Default `instant-mcp`. See [The server's name](#the-servers-name). |
| `INSTANT_MCP_TRANSPORT`                                     | `stdio` (default) or `http`. `--transport` overrides it.                                                                                                |
| `INSTANT_MCP_HOST`, `PORT`                                  | Where HTTP listens. `--host` and `--port` override them.                                                                                                |
| `INSTANT_MCP_SERVER_TOKEN`                                  | Inbound authentication with a shared token: `server.auth` of type `bearer`. At least 32 characters.                                                     |
| `INSTANT_MCP_OAUTH_ISSUER` and `INSTANT_MCP_OAUTH_AUDIENCE` | Inbound authentication with OAuth: `server.auth.issuer` and `server.auth.audience`, both https URLs. Not together with `INSTANT_MCP_SERVER_TOKEN`.      |
| `INSTANT_MCP_ALLOW_PRIVATE_NETWORK`                         | `true` allows plain `http` and private, loopback and link-local addresses, for the download and for calls. Default `false`.                             |
| `INSTANT_MCP_MAX_DOCUMENT_BYTES`                            | Largest description to load. `--max-document-bytes` overrides it.                                                                                       |

An empty variable is the same as an unset one. `INSTANT_MCP_HTTP_TIMEOUT_MS` and `INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES` apply as [overrides](#environment-variable-overrides), and so does `INSTANT_MCP_NAME`.

Rules:

- **The rules of `serve --api` hold.** Read operations only, and no variable enables a write. More read operations than the limit (20) with neither `INSTANT_MCP_OPERATIONS` nor `INSTANT_MCP_TAGS` stops startup and prints the choices. The credential and base-URL rules are the same; where `serve --api` says to pass `--base-url`, set `INSTANT_MCP_BASE_URL`.
- **The description is downloaded at every start.** A host's disk may not persist, so nothing is taken from an earlier start. The startup log always prints the description's SHA-256, so it can be copied into `INSTANT_MCP_API_SHA256`. With that set, a description that does not match stops startup, the log shows the expected and the actual hash, and the description is not saved. A local file is checked the same way. The download is saved in the [cache directory](#instant-mcp-serve---api-url-or-file) before it is loaded, so that directory must be writable; `INSTANT_MCP_CACHE_DIR` moves it.
- **HTTP needs inbound authentication to leave loopback**, as with a file. Without `INSTANT_MCP_SERVER_TOKEN` or the two OAuth variables, the server listens on a loopback address only. OAuth `requiredScopes`, `writeScopes`, `impliedScopes`, `tokens`, `allow`, `resource`, several tokens, and `server.cors` need a configuration file.
- **One place decides.** `INSTANT_MCP_API` together with `--config` or `--api` is an error that names both; it is never merged. With `--config` or `--api`, the variables in this table other than `INSTANT_MCP_BASE_URL`, `INSTANT_MCP_NAME`, `INSTANT_MCP_TOKEN`, `INSTANT_MCP_USERNAME` and `INSTANT_MCP_SERVER_TOKEN` are not read, and a warning lists the ones that are set. `INSTANT_MCP_TOKEN` and `INSTANT_MCP_SERVER_TOKEN` are read with a file only when the file names them in `credentials.env` or `server.auth.env`. So with a file, no variable changes the allowlist, `allowWrite`, credentials, or `allowPrivateNetwork`.
- **The environment is the configuration.** With no file, whoever controls the service's environment controls what is exposed, where requests go, and who may connect.

An AWS Lambda function (the package's `instant-mcp/lambda` entry, see [Deploy to AWS Lambda](../deploy/lambda/README.md)) reads these variables too, under stricter rules. `INSTANT_MCP_API` must be a local file: a URL is refused, and nothing is downloaded or written. `INSTANT_MCP_API_SHA256` is required. One of `INSTANT_MCP_SERVER_TOKEN` and the two OAuth variables is required, because a function has no loopback address. `INSTANT_MCP_TRANSPORT`, `INSTANT_MCP_HOST` and `PORT` are not read. A function that breaks one of these rules answers every request `503` and logs the reason.

### `instant-mcp env --config <path>`

Prints, as `NAME=value` lines on stdout, the variables that make `serve` from the environment expose what a read-only configuration exposes. `INSTANT_MCP_API` is `api.source.url`, or the path of the local document when the file records no URL; `INSTANT_MCP_API_SHA256` is the hash of the local document; `INSTANT_MCP_BASE_URL` is `api.baseUrl`. No secret is read or printed: stderr names the variables to set them in.

A configuration that says something no variable can say is refused with exit status 1, and nothing is printed: operations with a `request`, an operation with `allowWrite: true`, an `access`, an `accept`, a `response` section or a `name` other than the one made from its operationId, `api.headers`, `api.accept`, `http.maxCallsPerMinute`, `server.cors`, more than one `server.auth` token, OAuth `requiredScopes`, `writeScopes`, `impliedScopes`, `tokens` or `allow`, a `resource` that differs from the audience, or `allowPrivateNetwork`, a credential of type `oauth2-client-credentials`, `oauth2-jwt-bearer`, `signed-jwt` or `oauth2-refresh-token`, and a credential sent another way than the OpenAPI document declares for the selected operations. A write operation listed without `allowWrite` is not exposed by the file and is left out.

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
| `--json`                     | Print the saved path, the URL, the SHA-256 and the size as one JSON document. See [JSON output for scripts and tools](json-output.md).                        |

### `instant-mcp import postman <file>`

```sh
npx instant-mcp import postman ./collection.json --out openapi.yaml
```

Writes an OpenAPI document from a Postman collection (format 2.1), once, for a person to review. The guide is [Import a Postman collection](how-to/import-a-postman-collection.md). Schemas are guessed from the examples and marked `x-inferred: true`, which changes nothing when the file is loaded. Scripts are never run; `auth` blocks, saved variables, example values and example responses are not copied; a header or query parameter that carries a credential is dropped. `{{variable}}` and `:variable` in a path become path parameters. The document has no `servers`, so `init` needs `--base-url`. The command prints what was left out and what to check.

| Option                       | Meaning                                                                                      |
| ---------------------------- | -------------------------------------------------------------------------------------------- |
| `-o`, `--out <file>`         | Where to write it. Default `openapi.yaml`. A `.json` file is written as JSON, anything else as YAML. |
| `--force`                    | Replace the file if it already exists. The collection itself is never replaced.              |
| `--host <host>[,<host>...]`  | Import only the requests to these hosts, as the collection writes them (`api.example.com`, `{{baseUrl}}`). Needed when the requests go to more than one. |
| `--max-document-bytes <n>`   | Largest collection to read. Default 5242880 (5 MiB), at most 67108864 (64 MiB).              |
| `--json`                     | Print the result as one JSON document: the file, the hosts, and what was left out or is to be checked. See [JSON output for scripts and tools](json-output.md#import-postman-file---json). |

### `instant-mcp import insomnia <file>`

```sh
npx instant-mcp import insomnia ./insomnia.yaml --out openapi.yaml
```

Writes an OpenAPI document from an Insomnia export (version 5, or version 4 in JSON or YAML), once, for a person to review. The guide is [Import an Insomnia export](how-to/import-an-insomnia-export.md). What is guessed, marked and left out is as with `import postman`, and so are the options. Environments, cookies, certificates and saved examples are not copied. `{{ _.name }}`, a template tag and `:name` in a path become path parameters; no tag or script is run. A header of a folder or of the collection is in each of its requests. gRPC, WebSocket and Socket.IO requests are left out.

### `instant-mcp import bruno <path>`

```sh
npx instant-mcp import bruno ./my-collection --out openapi.yaml
```

Writes an OpenAPI document from a Bruno collection, once, for a person to review. `<path>` is the collection's folder, with `.bru` or `.yml` files, or the YAML file that Bruno exports. The guide is [Import a Bruno collection](how-to/import-a-bruno-collection.md). What is guessed, marked and left out is as with `import postman`, and so are the options. `--max-document-bytes` is the limit for all files of a folder together. Environments, variables and saved examples are not copied; no script is run. A header of a folder or of the collection is in each of its requests. gRPC and WebSocket requests are left out. In a folder, what `ignore` names is not read, a link is not followed, and a request whose file has a mistake is listed as left out.

### `instant-mcp import curl <file>`

```sh
npx instant-mcp import curl ./request.sh --out openapi.yaml
```

Writes an OpenAPI document with one operation from one curl command, for a person to review. The guide is [Import a curl command](how-to/import-a-curl-command.md). The command is read as bash would read it and never run; no file it names is opened. `$NAME` in the path becomes a path parameter. Schemas are guessed and marked, credentials and values are left out, and the document has no `servers`, as with `import postman`. The options are those of `import postman` without `--host`. With every format, a `<file>` of `-` is standard input.

### `instant-mcp import har <file> --origin <origin>`

```sh
npx instant-mcp import har ./session.har --origin https://api.example.com --out openapi.yaml
```

Writes an OpenAPI document from a HAR file, a session recorded in a browser, for a person to review. The guide is [Import a HAR file](how-to/import-a-har-file.md). Only the requests to `--origin` are imported: the scheme, host and port of the API, without a path. It is required. Everything else in the file is read only so that its values can be removed from the document, and no other origin is printed. Requests for pages, scripts, styles, images and fonts, and those a browser makes itself (`OPTIONS` before a call to another site), are left out. A number, an email address, an id, or the name of a user in a path becomes a path parameter. Requests to the same method and path become one operation with the parameters of all. Schemas are guessed and marked, credentials and values are left out, and the document has no `servers`, as with `import postman`. The other options are those of `import postman` without `--host`.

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
- If the configuration names an operation by [an id that was made](#operations-without-an-operationid) and the new document gives it an `operationId`, `refresh` says so and which id to write in place of the made one.
- With [calls described by hand](#a-call-described-by-hand) there is nothing to download, and `refresh` says so.
- `refresh` does not read the upstream credential, so `credentials.env` does not have to be set, and a `credentials.keychain` entry is not looked for.
- `--json` prints the result as one JSON document: whether the document changed, the old and new SHA-256, and the operations added, removed and changed, as lists. See [JSON output for scripts and tools](json-output.md).

`refresh` takes `--allow-private-network` and `--max-document-bytes` with the same meaning as `fetch`. Without `--max-document-bytes`, the limit is `api.maxDocumentBytes`. The time limit is `http.timeoutMs`; for `fetch` it is 30 seconds.

### How a description is downloaded

- Only `https` URLs are accepted. Plain `http` is accepted only together with `--allow-private-network`.
- The host name is resolved and private, loopback, link-local, cloud-metadata, and other reserved addresses are refused unless `--allow-private-network` is given. The check runs on the address that is connected to, for every connection, including after a redirect. `http.allowPrivateNetwork` in the configuration applies to API calls only; it does not allow a private download address.
- At most 5 redirects are followed. A redirect may go to another host (descriptions are often served from a CDN), but each target must pass the same scheme and address checks.
- The download stops as soon as the body is longer than the size limit, and the command fails.
- No credentials are sent: no `Authorization` header, no cookies, and not the credential named in `credentials`. A description that needs authentication to download has to be downloaded another way and saved as a local file.
- The request is not retried, and proxy environment variables are ignored.
