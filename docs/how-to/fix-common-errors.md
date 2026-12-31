# Fix common errors

**Goal:** find an error message, learn what it means, and know what to change.

There are two kinds. [Startup errors](#startup-errors) stop `validate` and `serve` before any tool
exists; you see them in your terminal or in the client's server log.
[Tool errors](#tool-errors) happen during a call; the agent sees them, and so do you in the log.

Messages name fields and rules. They never repeat a value from the configuration, so a secret
pasted in the wrong place is not printed.

## Startup errors

Each is printed to stderr after `instant-mcp validate:` or `instant-mcp serve:`, and the command
exits with status 1. Fix the configuration, then run `validate` again; it reports every
configuration problem it finds, not only the first.

### The command line

These exit with status 2 and print the usage text.

| Message                                         | What to change                                                                                                                  |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `--config is required`, `--config or --api is required` | Add `--config <path>`. `serve` also takes `--api <url>` instead: see [Run from an API URL](run-from-an-api-url.md).     |
| `--api and --config cannot be used together`    | Use one. A configuration file already says what to serve.                                                                       |
| `--<option> is only used with --api`            | `--operations`, `--tag`, `--max-operations`, `--token-env`, `--base-url`, `--refresh`, `--print-config` and `--allow-private-network` belong to `serve --api`. With `--config`, set these in the file. |
| `--manage needs --config, ...`                  | Manager mode writes the configuration a person approves, so it needs the file's path: `serve --manage --config <path>`. The file need not exist. It is not used with `--api` or `INSTANT_MCP_API`. |
| `--manage serves over stdio only`               | Remove `--transport http`, or `server.transport: http` from the configuration. See [Add an API from inside the chat](add-an-api-from-chat.md#what-it-does-not-do). |
| `--config must name a .yaml, .yml or .json file: with --manage, ...` | Manager mode writes the file in the format its name says. Give `--config` a name with one of those endings. |
| `--allow-private-network is only used with --api or --manage` | With `--config` alone, set `http.allowPrivateNetwork` in the file.                                                 |
| `--api serves over stdio only; ...`             | Serving over HTTP needs a configuration file: `serve --api <url> --print-config > instant-mcp.yaml`, then `serve --config`.     |
| `unknown command '...'`                         | Use a command listed by `npx instant-mcp --help`. A command from newer documentation may not be in the version you have; check `npx instant-mcp --version`. |
| `--max-document-bytes must be an integer from 1 to 67108864` | Give a whole number of bytes in that range.                                                                        |
| `--max-tool-tokens must be an integer from 1 to 100000000` | Give a whole number of tokens in that range. It is an option of `validate` only. |
| `--log-max-bytes must be an integer from 1024 to 1073741824` | Give a whole number of bytes in that range. It is used with `--log-file` only. |
| `cannot write --log-file <path>: ...`           | The server did not start because it could not create the file `--log-file` names. Create the directory, or name a file you can write: see [See which tools are used](see-which-tools-are-used.md). |
| `--log is required`                             | `stats` needs a log to read: `stats --config <path> --log <file>`.                                                              |

### The configuration file

These follow `Invalid configuration in <file>:`, one per line, each starting with the field.

| Message                                                    | Meaning and what to change                                                                                                                                                                              |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `file not found`                                           | The path given to `--config` does not exist. A relative path is resolved from the directory the command runs in, which under an MCP client is not yours: use an absolute path in the client.            |
| `permission denied`, `path is a directory`                 | The path is not a readable file.                                                                                                                                                                        |
| `unsupported file extension; use .yaml, .yml, or .json`    | Rename the file.                                                                                                                                                                                        |
| `invalid YAML at line N, column N (...)`, `invalid JSON at line N, column N` | The file does not parse. Look at that position; in YAML the usual cause is indentation.                                                                                               |
| `version: unsupported or missing version; expected 1`      | Add `version: 1` at the top.                                                                                                                                                                            |
| `<field>: is required`                                     | Add the field. `credentials.env` is required whenever `credentials` is present, and `credentials.header` when `type` is `header`.                                                                       |
| `unknown field '...'`                                      | The field is not part of the schema: a typo, wrong indentation, a secret written in the file (`credentials: unknown field 'token'`), or a field from a newer version than the one you run. Compare with the [field list](../configuration.md#fields). |
| `api.openapi: must be a local file path, not a URL`        | Download the description and give the path of the file.                                                                                                                                                 |
| `api.baseUrl: must be an absolute URL`, `must use http or https`, `must not contain a query`, `must not contain a fragment` | Write the base URL as scheme, host, optional port, and optional base path, for example `https://api.example.com/v1`. The same messages appear when `INSTANT_MCP_BASE_URL` is set to a bad value. |
| `api.headers.Authorization: must not be set here; ...` | The value would be a secret in the file. Use a [`credentials` section](add-credentials.md). |
| `api.headers["..."]: must not be the header named by credentials.header, ...` | The credential is sent in that header. Remove it from `api.headers`. |
| `api.headers["..."]: must not be a header managed by the HTTP client` | Instant MCP sets that header itself. Remove it. For `Accept`, use [`api.accept`](../configuration.md#the-accept-header). |
| `api.accept: must be one or more media types ...` (also `operations.<id>.accept`) | Write it as the header has it: `application/json`, or `text/csv, application/json;q=0.5`. A word such as `json` is not a media type. |
| `operations.<id>.accept: is not used with api.mcp: ...` (also `api.graphql`, `api.soap`) | The protocol decides the header there. Remove the field. |
| `api.headers["..."]: must be a string; ...`, `must be printable ASCII without line breaks, ...` | Write the value on one line, and a number in quotes: `X-Api-Version: "2"`. |
| `http.maxCallsPerMinute: must be a number`, `must be an integer`, `must be greater than 0`, `must be at most 10000 calls` | Write a whole number from 1 to 10000, without quotes. For no limit, remove the field. |
| `http.maxUploadBytes: must be a number`, `must be an integer`, `must be greater than 0`, `must be at most 104857600 bytes` | Write a whole number of bytes, without quotes: `1048576` is 1 MiB. |
| `operations: no operations selected; list at least one operationId`            | List at least one operationId. In a file written by `init`, remove the `# ` in front of the operations you want: [Start from an API URL](start-from-an-api-url.md#when-the-api-has-many-operations).     |
| `operations.<id>.allowWrite: must be true or false`        | Write `true` or `false`, without quotes.                                                                                                                                                                |
| `operations.<id>.request...: must be written in quotes, as "{name}": ...` | Put quotes around the braces. Without them YAML reads a mapping. |
| `operations.<id>.request...: the input {name} must be the whole value, ...` | An input cannot be part of a longer text, except in `path`. Let the agent give the whole text, or send the fixed part on its own. |
| `operations.<id>.request...: the input {name} is not declared under inputs`, `...inputs.<name>: is not used: ...`, `is used N times; ...` | Each input is declared once under `inputs` and used once. See [A call described by hand](../configuration.md#a-call-described-by-hand). |
| `operations.<id>.request.body.contentType: must be one media type, such as text/csv, or a range, ...` | With `raw`, `contentType` is one type or one range. For JSON, a form or XML use `json`, `form` or `xml` in place of `raw`. |
| `operations.<id>.request.body.xml...: is not a valid XML name`, `has a prefix that is not declared: ...` | A key under `xml` is an element, `"@name"` or `"#text"`. Declare a prefix with `"@xmlns:prefix"` on the element or around it. See [XML bodies](../configuration.md#xml-bodies). |
| `operations.<id>.request.body.xml...: must be a string; ...`, `must have a value; write "" for an empty one` | In XML every value is text. Write a number in quotes, and an empty element as `""`. |
| `operations.<id>.request: is not used with api.openapi: ...` (also `api.mcp`, `api.graphql`, `api.soap`) | One configuration has one source. Remove the `request`, or `api.openapi` and give every operation a `request`. |
| `operations.<id>.name: must be 1 to 128 letters (A-Z, a-z), digits, '_', '-' or '.'` | A tool name cannot have a space, a slash or any other character. See [Choosing a tool's name](../configuration.md#choosing-a-tools-name). |
| `tools.mode: must be 'direct' or 'search'`                 | Write one of the two. Without `tools`, the mode is `direct`.                                                                              |
| `tools.names: must be 'strict'; leave it out for the default names` | `strict` is the only value. See [Names for strict clients](../configuration.md#names-for-strict-clients). |
| `tools.direct[N]: must be an operationId listed under operations` | The entry at that position (counted from 0) names an operation the allowlist does not select. `tools.direct` chooses how an allowlisted operation is presented; add the operation under `operations`, or remove it from the list. |
| `operations.<id>.response.select[N]: is not a valid path: ... at character N` (also `.omit[N]`) | The path at that position in the list (counted from 0) is not written as the [path syntax](../configuration.md#response-shaping) requires: keys joined by `.`, with `[]` after a key for an array. The message gives the rule and the character; it does not repeat the path. |
| `operations.<id>.response.xmlToJson: is not used with api.mcp: only an HTTP API answers in XML` (also `api.graphql`, `api.soap`) | Remove `xmlToJson`. The other `response` settings work there. |
| `operations.<id>.response.files: is not used with api.mcp: ...` (also `api.graphql`, `api.soap`) | Remove `files`. Only an HTTP API's files are returned. |
| `operations.<id>.response.files[0]: is a type of text, ...`, `must not be */*: ...`, `must be one media type without parameters, ...` | Text needs no entry. List types such as `application/pdf`, or a range such as `image/*`. |
| `operations.<id>.response.maxFileBytes: is used only with files` | Add `files`, or remove `maxFileBytes`. |
| `operations.<id>.response.headers[0]: must not be a header that carries a credential or a cookie`, `must not be the header named by credentials.header, ...` | Remove the header. It is never given to an agent. |
| `operations.<id>.response.headers[0]: is always returned, so it is not listed` | Remove `Content-Type`. |
| `operations.<id>.response.headers: is not used with api.mcp: ...` (also `api.graphql`, `api.soap`) | Remove `headers`. Only an HTTP API's headers are returned. |
| `operations.<id>.response.stream: is not used with api.mcp: ...` (also `api.graphql`, `api.soap`) | Remove `stream`. Only an HTTP API's answer is read as a stream. |
| `operations.<id>.wait is only used on a read: ...` | Move `wait` from the operation that starts the work to the one that [says how it stands](wait-for-work.md). |
| `operations.<id>.wait: must have state and finished, or runningStatus` (also `is not used with api.mcp: ...`, `is not used together with response.stream: ...`) | See [Work that finishes later](../configuration.md#work-that-finishes-later). |
| `operations.<id>.continuesIn.operation must be a read: ...`, `operations.<id>.continuesIn.operation: must be an operationId listed under operations` | Name the operation that [says how the work stands](wait-for-work.md), and list it under `operations`. |
| `operations.<id>.continuesIn: nothing says where "NAME" is, a required argument of TOOL` | Add the argument to `continuesIn.arguments`, with `json`, `header` or `argument`. |
| `operations.<id>.continuesIn.arguments: "NAME" is not an argument of TOOL` | Write the name as the tool's input schema has it. With `argument`, it is a name of the operation that starts the work. |
| `operations.<id>.continuesIn.address: no argument of TOOL can be read out of an address. ...` | Use `continuesIn.arguments`. See [Naming the next call](../configuration.md#naming-the-next-call). |
| `operations.<id>.response.stream: must be a mapping with maxItems, ...` | Write `stream: {}` for the defaults, not `stream: true`. |
| `the SOAP operation "NAME" cannot be used: ...` | The configuration lists an operation of a WSDL that has no safe form, such as one that is rpc/encoded or needs an abstract type. The message names the part. Remove the entry. When it says that a file was not read, allow the file's origin with `init --wsdl <url> --import-origin <origin>`. |
| `cannot load the snapshot of the WSDL: ... does not match api.soap.sha256: ...` | The snapshot changed since it was pinned. Restore it, or see what the service's WSDL is now with `instant-mcp refresh`, and pin it with `--write`. |
| `it has several SOAP ports; name one with api.soap.port (--soap-port): ...` | Write one of the names in the message as `api.soap.port`, or give it to `init --wsdl` as `--soap-port`. |
| `a configuration with api.soap cannot be served with --manage: ...` | The manager sets up an API from its description. Run the configuration with `serve --config`. |
| `credentials.env: is required, unless keychain is given` | `credentials` names where the secret comes from: add `env`, or `keychain` for an entry in the operating system's keychain. |
| `credentials: must have env or keychain, not both` | Keep one. The secret comes from one place. |
| `credentials.keychain: must be <service>/<account>: ...` | The name of a keychain entry, such as `instant-mcp/github`, not the token: [Keep an API token in the keychain](keep-a-token-in-the-keychain.md). |
| `credentials.keychain: <keychain> has no entry named NAME. Store the secret with: instant-mcp secret set NAME` | Run that command, as the user the client starts the server as. |
| `credentials.keychain: <keychain> cannot be used: ... Where there is no keychain (a container, CI, a server without a desktop session), keep the secret in an environment variable and name it with credentials.env` | There is no keychain here, or it is locked. On Linux, `the secret-tool command was not found` means the `libsecret-tools` package is missing. On a server or in a container, use `credentials.env`: [Add an API key or token](add-credentials.md). |
| `credentials.env: environment variable NAME is not set`    | The variable is missing or empty in the environment of the process. In a client, set it in the server's `env`: [Add an API key or token](add-credentials.md#2-pass-the-variable-from-your-client).      |
| `credentials.usernameEnv: environment variable NAME must not contain ':', which ends the username in HTTP Basic` | The variable holds `username:password`, or a username HTTP Basic cannot carry. Put the username alone in it, and the password in the variable `credentials.env` names. |
| `credentials.env: environment variable NAME must not contain a line break or other control character` | With `credentials.type: basic`, `wss-username`, `soap-header` or `query`: the value was often copied or read from a file with its last line break. Set it again without one. |
| `credentials.parameter: must be the name of a query parameter alone, without '?', '=' or a value` | With `credentials.type: query`: write the name, such as `api_key`, and put the key in the variable `credentials.env` names. |
| `credentials.type: digest is not supported with api.mcp: ...` | An MCP server takes a credential in a header. Use `bearer`, `header` or `basic`. |
| `credentials.type: aws-sigv4 is not supported with api.mcp: ...` | An MCP server takes a credential in a header. Use `bearer`, `header` or `basic`. |
| `credentials.sessionTokenEnv: is required: an accessKeyId that begins with ASIA is a temporary one, ...`, `credentials.accessKeyIdEnv: environment variable NAME holds the id of a temporary key ...` | Temporary AWS keys have three parts. Name the variable with the session token in `credentials.sessionTokenEnv`. |
| `api.headers.X-Amz-Date: must not be set: it belongs to the signature that credentials.type: aws-sigv4 adds to each request` (also in a `request`, and other `X-Amz-*` names) | Remove it. Instant MCP sets it for each request. |
| `credentials.env: environment variable NAME must be printable ASCII without a space or a line break` | With `credentials.type: aws-sigv4`: the key was often copied or read from a file with its last line break. Set it again without one. |
| `credentials.type: login is not supported with api.graphql yet: ...` (also `api.mcp`, `api.soap`) | [A login call of the API's own](../configuration.md#a-login-call-of-the-apis-own) is for an API called through its operations. |
| `credentials.request.query.<name>: must be fixed text: ...`, `credentials.request.path: must not have a value in braces: ...` | An address is written to logs. Send the secret in `body`, `headers` or `basic`. |
| `credentials.request.body.json.password: must not be written in this file: ...` | Name the variable or the keychain entry under `credentials.secrets`, and write its name here, as `"{password}"`. |
| `allowlisted operationId "..." is the login that credentials.request makes, which is not a tool: ...` | The server signs in by itself. Remove the operation from `operations`. |
| `allowlisted operationId "..." is the logout that credentials.logout makes, which is not a tool: ...` | The server logs out by itself. Remove the operation from `operations`. |
| `credentials.type: wss-username is only used with api.soap: ...` | A WS-Security username token is part of a SOAP envelope. For an API that takes a username and a password, use `type: basic`. |
| `credentials.type: soap-header is only used with api.soap: ...` | It writes the secret in a SOAP envelope. For a header of an HTTP request, use `type: header`. |
| `the SOAP header "..." is configured, and no listed operation asks for it; they ask for ...` | A key of `api.soap.headers` or a `credentials.element` starts with a name the WSDL does not give these operations. Correct it to one of those listed, in the same case, or remove it. |
| `"..." is not one value; add a part of it to the path, one of ...` | The SOAP header has elements in it. Write the way to the one you mean, such as `RequesterCredentials/Credentials/Password`. |
| `the SOAP header "..." cannot be written: ... must have ...` | The WSDL requires that part of the header. Give it under `api.soap.headers`, or in `credentials` when it is a secret. |
| `credentials.passwordType: text needs an https address in api.soap.url, ...` | The password would cross the network as it is. Use the service's `https` address, or `passwordType: digest` if the service accepts it. |
| `credentials.type: query is not supported with api.mcp: ...` (also `api.graphql`, `api.soap`, and `cookie`) | A key in the query or in a cookie is for an API called through its operations. Use `bearer`, `header` or `basic`. |
| `credentials.env: environment variable NAME must be printable ASCII without a space or ';', which a cookie cannot carry` | With `credentials.type: cookie`: put the value of that one cookie in the variable, without its name, a line break, or the other cookies a browser shows beside it. |
| `credentials[1]: is sent in the X-Key header, as credentials[0] is: a request carries one of them` | Two entries of the list go in the same header, query parameter or cookie. Remove one, or correct its `header`, `parameter` or `cookie`. `bearer` is sent in `Authorization`. |
| `credentials[1].type: type must be 'bearer', 'header', 'query', 'cookie' or 'soap-header' in a list of credentials` | The other types are used alone: write that one without the list. |
| `credentials: must list two credentials or more; ...` | Write a single credential as `credentials:` with its fields, without the `-`. |
| `credentials.jwt.key.<place>: ... holds no private key: ...`, `holds a public key; the private key is needed` (also a certificate, a shared secret, or a key that is cut off) | The place does not hold a private key as a PEM, a JWK or one line of base64. An API often gives two files: use the private one. In a variable, write the line breaks of a PEM as `\n`. |
| `instant-mcp secret set: ... is too long for a keychain entry: ...` | An RSA key of 3072 bits or more does not fit. Keep it in its file and name that with `credentials.jwt.key.file`. See [Keep the key in the keychain](sign-in-with-a-private-key.md#keep-the-key-in-the-keychain). |
| `credentials.jwt.key.<place>: ... holds a private key with a passphrase, ...` | Write a copy without one, for example `openssl pkcs8 -topk8 -nocrypt -in key.pem -out key.p8`, and protect that file. |
| `credentials.jwt.key.<place>: ... that cannot sign with RS256; use ES256` | `credentials.jwt.key.algorithm` does not fit the key. Leave it out, or use one the message names. |
| `warning: the private key file PATH can be read or changed by other users (mode 644); ...` | Run the `chmod` it gives. For a mounted secret, set its mode where it is mounted (Kubernetes: `defaultMode: 0440`). |
| `credentials.jwt.audience: is required: ...` | A signed token that goes to a token endpoint says who it is for. Take the value from the provider's documentation: the token endpoint's address, or the authorization server's issuer identifier. |
| `credentials.clientSecretEnv: is required, unless jwt is given` | With `credentials.type: oauth2-client-credentials`: name the variable with the client secret, or describe a [signed token](../configuration.md#a-signed-token-for-an-access-token) in `credentials.jwt`. |
| `credentials.type: person needs server.auth.type: upstream, ...` | `credentials.type: person` sends the token of the person who signed in, and only `server.auth.type: upstream` signs people in. Add that section, or use another credential type. See [Per-person sign-in](../configuration.md#per-person-sign-in). |
| `credentials: must be person with server.auth.type: upstream: ...` (also `credentials.type`) | With `server.auth.type: upstream` each person calls the API with their own token. Write `credentials:` with `type: person` and nothing else. |
| `server.transport: must be http with server.auth.type: upstream: over stdio nobody signs in` | Add `transport: http` under `server`. |
| `store: is required with server.auth.type: upstream: ...` | Add a [`store` section](../configuration.md#the-encrypted-store): each person's tokens are kept there, encrypted. |
| `server.auth.allow: is required`, `server.auth.allow: must say who may sign in: subjects, claims, or anyone: true. Nobody is admitted by default` | With `server.auth.type: upstream`, say who may sign in: list the accounts' ids under `allow.subjects`, the claims they must carry under `allow.claims`, or write `anyone: true`. |
| `server.auth.allow: must say who may call the server: subjects, claims, or anyone: true. Nobody is admitted by default` | With `server.auth.type: oauth`, `allow` is there and empty. List `sub` claims under `subjects`, name the claims a token must carry under `claims`, or remove `allow`. See [Say who may call in the configuration](sign-in-with-oauth.md#say-who-may-call-in-the-configuration). |
| `server.auth.allow.subjects[N]: must be the sub claim of a token, written as a string (in quotes when it is a number)` | With `server.auth.type: oauth`: write the value in quotes, `subjects: ["583231"]`. |
| `server.auth.allow.anyone: cannot be combined with subjects or claims: ...` | `anyone: true` admits everyone the provider signs in. Remove it to keep the limit, or remove `subjects` and `claims` to admit everyone. |
| `server.auth.allow.subjects[N]: must be the provider's id for an account, written as a string (in quotes when it is a number)` | Write the id in quotes: `subjects: ["583231"]`. It is the provider's id for the account, not a login name or an email address. |
| `server.auth.provider: must have issuer, or authorizationEndpoint and tokenEndpoint, not both`, `server.auth.provider.tokenEndpoint: is required, unless issuer is given` (also `authorizationEndpoint`) | For an OpenID provider give `issuer` alone. For any other give both endpoints and no `issuer`. |
| `server.auth.provider.identity.idToken: needs provider.issuer: ...`, `server.auth.provider.identity: must have idToken or endpoint, not both` | The person's identity comes from one place: an ID token, which needs `provider.issuer` to be verified against, or `identity.endpoint`. |
| `server.auth.provider.authorizationParams.<name>: is a parameter Instant MCP sets itself and cannot be given here` | Remove it. The client id, redirect URI, scopes, state, nonce and PKCE parameters are not configurable; scopes go in `provider.scopes`. |
| `<field>: must use https; plain http is accepted only with allowPrivateNetwork: true` (under `server.auth` with `type: upstream`) | Use an `https` URL. For a provider on your own network, or a trial on one machine, set `server.auth.allowPrivateNetwork: true`. |
| `INSTANT_MCP_HTTP_TIMEOUT_MS: must be a positive integer` (also `INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES`) | An override variable is set to something that is not a whole number. Fix or unset it.                                                                           |

### Serving over HTTP

These come from `instant-mcp serve --transport http`.

| Message                                                    | What to do                                                                                                                                                                                              |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `refusing to listen on <host>: without inbound authentication ...` | Without `server.auth` the HTTP transport accepts every caller, so it only listens on `127.0.0.1`, `::1`, or `localhost`. Remove `--host` or `server.host`, or [require a token](require-a-token.md) to listen on another address. |
| `the token in environment variable <NAME> is shorter than 32 characters` | The token for `server.auth` is too short. Run `instant-mcp token` and put its output in the variable.                                                                                     |
| `server.auth: environment variable <NAME> is not set`      | `serve` over HTTP needs the token named by `server.auth.env`. Set the variable in the environment of the server process.                                                                                |
| `server.auth.provider.clientSecretEnv: environment variable <NAME> is not set` | With `server.auth.type: upstream`, `serve` reads the secret of the client registered at the provider from that variable. Set it in the environment of the server process. |
| ``server.auth.type: upstream is served by `instant-mcp serve` only: ...`` | The configuration is right, and it was given to a request handler made from the library or to the Lambda entry. Per-person sign-in keeps a store on disk and runs as one instance: run it with `instant-mcp serve`. See [What `serve` does in this mode](../configuration.md#what-serve-does-in-this-mode). |
| `per-person sign-in cannot start: ...` | The store could not be read or written when `serve` started, or the protocol library refused a client in `clients.registered`. The rest of the line says which. |
| A page: `This sign-in cannot continue`, `The request to sign in was refused (invalid_client)` or `(invalid_redirect_uri)` | The MCP client is not known to this server, or its redirect URI is not one of its own. For a client with a metadata document: the document must be reachable over https from the server, name its own address as `client_id`, and list the redirect URI. Otherwise add the client to `server.auth.clients.registered`. |
| A page: `You may not sign in here` | The person signed in at the provider and `server.auth.allow` does not admit them. The server's stderr has `a sign-in was refused: the account with subject "<id>" ...`: that id is what `allow.subjects` lists. |
| A page: `This sign-in was not started in this browser, was already used, or has expired` | The address the provider sent the person back to was opened in another browser, a second time, or more than ten minutes after Allow. Start again from the MCP client. If it happens every time, the server is not reached at `publicUrl` over https, so the browser does not keep its cookies. |
| A page: `The sign-in at <provider> could not be completed` | The provider answered the sign-in with an error, or its answer failed a check. The server's stderr has `a sign-in failed: ...` with the provider's error code. A `redirect_uri` error there means the OAuth app at the provider does not list `<origin of publicUrl>/oauth/callback`. [If a sign-in fails](call-the-api-as-each-person.md#if-a-sign-in-fails) lists the lines seen with GitHub and Google. |
| `credentials.type: person needs the HTTP transport: over stdio nobody signs in, ...` | Remove `--transport stdio`. |
| `cannot read the authorization server's metadata: ...`     | With `server.auth.type: oauth`, `serve` reads the issuer's metadata and keys at startup. The message gives the URL and the reason. See [Let people sign in with OAuth](sign-in-with-oauth.md#if-it-does-not-start). |
| `warning: access tokens are refused until the identity provider's keys are loaded: ...` | `serve` started, and accepts the shared tokens in `server.auth.tokens`. The identity provider could not be reached; the message says why. The server tries again when an access token arrives, at most once a minute. |
| The client gets `403` on a write tool, with `error_description="a shared token may not call write operations"` | `server.auth.writeScopes` is set, and a shared token has no scopes. Set `server.auth.tokens.allowWrite: true` if its callers may write. |
| `no requiredScopes: every token <issuer> issues for <audience> is accepted; ...` | Not an error: `serve` started. With `server.auth.type: oauth` and no `requiredScopes`, the issuer and the audience are the only checks. Whether or not you add a scope, restrict who can sign in at the identity provider: [Decide who can sign in](sign-in-with-oauth.md#3-decide-who-can-sign-in). |
| `no server.auth: any script on those pages can call every tool on this machine without a token` | Not an error: `serve` started. `server.cors.allowedOrigins` lists a web page and no token is required. See [Connect a client that runs in a browser](connect-from-a-browser.md#on-your-own-machine-without-a-token). |
| The client gets `403` on a write tool, with `error_description="the token does not carry a scope required for write operations"` | The access token lacks a scope in `server.auth.writeScopes`. Grant the scope to that person at the identity provider, then sign in again. See [A separate scope for write tools](sign-in-with-oauth.md#a-separate-scope-for-write-tools). |
| The client gets `403` with `forbidden` and no `WWW-Authenticate` header, and the log has `"errorCode":"caller-not-allowed"` | With `server.auth.type: oauth`: the token is genuine and `server.auth.allow` does not admit it. Check that the claim is in the access token, not only in the ID token, with that exact value and type. See [Say who may call in the configuration](sign-in-with-oauth.md#say-who-may-call-in-the-configuration). |
| `server.auth.allow.anyone: everyone <issuer> gives a token for <audience> is admitted; ...` | Not an error: `serve` started, and `anyone: true` admits every token for the audience. Name `subjects` or `claims` to limit it. |
| The client gets `401` or `403` with `resource_metadata` in `WWW-Authenticate` | OAuth refused the access token; `error_description` in that header says why. See [Check that it worked](sign-in-with-oauth.md#check-that-it-worked). |
| The client gets `401`                                      | The request has no `Authorization: Bearer <token>` header, or the token is not the server's. A token in the URL is ignored. See [Require a token over HTTP](require-a-token.md#3-give-the-token-to-the-client). |
| The client gets `403` with `this server has no inbound authentication and answers on a loopback address only` | A program that embeds Instant MCP with `createHttpHandler` received the request on an address other than loopback, and the configuration has no `server.auth`. Add `server.auth`, or see [`createHttpHandler`](../library.md#createhttphandler). |
| `cannot listen on <host>:<port>: the port is already in use` | Another process has the port. Pick another with `--port`, `PORT`, or `server.port`.                                                                                                                    |
| `PORT must be an integer from 0 to 65535`                  | The `PORT` environment variable is set to something else. Fix or unset it, or pass `--port`.                                                                                                            |
| `--config or --api is required, or the environment variable INSTANT_MCP_API` | `serve` needs one source: a configuration file, an API URL, or `INSTANT_MCP_API` for [a server configured from the environment](configure-from-environment.md).                         |
| `--port is only used with --transport http`                | Add `--transport http`, or set `server.transport: http` in the file.                                                                                                                                    |
| The client gets `403`                                      | The server listens on a loopback address and the request's `Host` or `Origin` header names a host other than `localhost` or `127.0.0.1`. Connect to `http://127.0.0.1:<port>/mcp` directly rather than through another name. |

### The store

These come from `instant-mcp serve` when the configuration has a `store` section, and from
`instant-mcp store`. See [Keep secrets between restarts](keep-secrets-between-restarts.md). None of
them quotes a key or a record's value.

| Message | What to do |
| --- | --- |
| `store.keyEnv: environment variable NAME is not set; ...` | The first variable `store.keyEnv` names holds the key that encrypts, and must be set where the server runs. `instant-mcp store key` makes a key. |
| `store.keyEnv: environment variable NAME does not hold a store key: ...` | The value is not 43 base64url characters. Paste the key as `store key` printed it, without quotes or a line end. |
| `the store file <path> can be read or written by other users (mode 644); run: chmod 600 <path>` | Run the command it gives. The file must be the owner's alone. |
| `the store file <path> is a symbolic link; ...`, `is not a regular file` | `store.path` must name the file itself. |
| `the store <path> is in use by another instant-mcp process (pid N): ...` | A server has the store open. Stop it before `store rotate` or `store delete`, and give each server its own store. If no such process runs, delete the `.lock` file the message names. |
| `the store <path> is being opened by another instant-mcp process: try again. ...` | Two processes started at the same moment after one was killed, and the other is taking over its lock. Start again. If it repeats and no such process runs, delete the `.lock.takeover` file the message names. |
| `the store <path> is full: with this change its file would be N bytes, and the limit is 33554432. ...` | A tool error or a log warning, not a startup error: the record was not written and the store keeps what it had. Delete records with `store delete --owner`, or lower `store.deleteUnusedAfterDays`. |
| `cannot lock the store <path>: its directory does not exist` (also `permission denied`) | Create the directory of `store.path`, or name a file in a directory the server can write. |
| `the store file <path> is damaged: ...` | The file is not a store document. Restore it from a backup, or move it away: the server then starts with an empty store and people sign in again. |
| `the store file <path> has format version N, ...` | A newer version of Instant MCP wrote the file. Run that version. |
| `N record(s) in the store <path> were encrypted with a key that is not in store.keyEnv (key id ...)` | The key in the environment is not the one the records were written with. Set the right key. `store list` shows which records carry which key id; `store delete --owner` removes records whose key is lost. |
| `N record(s) in the store <path> cannot be read with the keys given, so nothing was changed: ...` | From `store rotate`. Add the variable that holds the old key to `store.keyEnv`, after the new one, or delete the records it names. |
| `warning: record "<kind>" "<name>" of owner "<owner>" in the store does not decrypt: ...` | Not an error: `serve` started. That record was changed in the file or is damaged, and reading it fails. Delete it with `store delete --owner`, or restore the file from a backup. |
| `cannot write the store file <path>: its change counter could not be written (...), so nothing was changed` | The small file `<path>.change` beside the store could not be replaced (a full disk, or a directory that became read-only). It is written before the store file, so the store is as it was. Fix that and run the command again. |
| `an answer of the provider could not be stored. It is used from memory, ...` | The store could not be written just after a person's token was renewed (a full disk, or a directory that became read-only). Make it writable **before** you stop the server; it stores the token within a second and says `the store can be written again`. |
| `N answer(s) of the provider could not be stored before the server stopped. ...` | The store still could not be written when the server stopped. Make it writable. Those people may have to sign in again. |
| `instant-mcp auth ...: <file> does not use per-person sign-in (server.auth.type: upstream), ...` | `instant-mcp auth` looks after what that mode keeps. For another configuration use `instant-mcp store`. |
| `instant-mcp auth ...: <file> does not use one account's sign-in (credentials.type: oauth2-refresh-token), ...` | `auth login`, `status` and `logout` are for that type. `auth list`, `remove` and `rotate-key` are for per-person sign-in. |
| `instant-mcp auth login: Example gave no refresh token, so nothing was stored. ...` | Most providers give one only when asked. Add the scope the provider names for it (often `offline_access`) to `credentials.provider.scopes`; at Google set `credentials.provider.authorizationParams` to `access_type: offline` and `prompt: consent`. |
| `instant-mcp auth login: nobody signed in within five minutes. ...` although you signed in | The browser could not reach the command. An error page of the provider about the redirect address: register `http://127.0.0.1/oauth/callback`, or a fixed address set as `credentials.provider.redirectUri`. A page that does not load: the browser is on another computer; use `--no-browser` and paste its address. |
| `instant-mcp auth logout: environment variable NAME is not set here, ...` | A server that has the variable would begin again with its token, so the command has to end that token too. Set the variable to the value the server has, and run it again. |
| `instant-mcp auth remove: nobody with the subject "..." has anything in <path>; ...` | Nothing was removed. Give the subject as `instant-mcp auth list` prints it, without the quotes: the provider's id for the account, not a login name or an email address. |
| `The tokens were not revoked at <provider>: ...` from `instant-mcp auth remove` | Not an error: the person was removed here. Their tokens still work at the provider until they expire. The line says why: no `server.auth.provider.revocationEndpoint` is set, the client secret's variable has no value where the command ran, or the provider did not answer `200`. The tokens are deleted here, so the command cannot be run again for them: revoke the grant at the provider. For the next removal, run the command with the client secret's variable set. |
| `instant-mcp auth ...: N record(s) in the store <path> were encrypted with a key that is not in store.keyEnv (key id ...), so nothing was changed. ...` | The key in the environment is not the store's. Run the command with the key the server uses. |
| `the store <path> is in use by another instant-mcp process ...` from `instant-mcp auth`, after about ten seconds | A change waits for another process's change to finish, which takes milliseconds. A lock that stays is left over: if no instant-mcp process is running, delete `<path>.lock`. |
| `<file> has no store section` | `instant-mcp store list`, `rotate` and `delete` read `store` from the configuration. Add the section. |

### Starting from a preset

Printed after `instant-mcp init:`. See [Start from a preset](start-from-a-preset.md).

| Message | What to change |
| ------- | -------------- |
| `'<name>' is not a preset, and no file has that name` | The argument is a plain name, so `init` looked for a preset. The message lists the presets. For a file, check the path; for an API, pass its URL. |
| `--<option> is not used with a preset` | `--operations`, `--tag`, `--max-operations`, `--base-url`, `--token-env` and `--keychain` decide things the preset already states. Run `init <name>` without them, then edit `instant-mcp.yaml`. |
| `the description at <url> has changed and no longer has what the preset '<name>' allowlists` | The API removed or renamed an operation the preset exposes, or made it a write. Nothing was written. The preset needs an update: report it. Until then, run `init` with the API's URL and `--operations`. |
| `the preset '<name>' cannot be used` | The preset in this installation is faulty. Report it, with the output of `npx instant-mcp --version`. |
| A download error: a time limit, an HTTP status, an address that is refused | The description could not be downloaded from the address the preset names. Check that this machine can reach it; a proxy that rewrites the download is refused like any other answer that is not the document. |

### Importing a Postman collection

Printed after `instant-mcp import:`. See [Import a Postman collection](import-a-postman-collection.md).

| Message | What to change |
| ------- | -------------- |
| `the file is not valid JSON`, `the file is not a Postman collection: ...` | Give the file Postman exports for a collection, not an environment. The file's text is not repeated: it may hold secrets. |
| `only Postman Collection Format 2.1 is supported; ...` | Export the collection again, as Collection v2.1. |
| `the requests go to N hosts, and a document describes one API: ...` | Add `--host` with one of the hosts listed, as it is written there, in quotes. |
| `no request goes to a host given with --host; ...` | Write the host as the message lists it, without `https://` and without a path. |
| `no request can be imported: ...` | The message gives the reason for the first five requests. |
| `--out is the collection itself; name another file`, `--out is a file of the collection; ...` | Give `--out` another name. |
| `the converted document does not load, so nothing was written: ...` | The collection has something the converter let through and the loader refuses, most often its size. Remove that request from the collection, or [open an issue](https://github.com/AIProductLabs/instant-mcp/issues). |

### Importing an Insomnia export

Printed after `instant-mcp import:`. The messages about hosts, `--out` and the converted document are those [of a Postman collection](#importing-a-postman-collection). See [Import an Insomnia export](import-an-insomnia-export.md).

| Message | What to change |
| ------- | -------------- |
| `the file is not valid YAML or JSON, ...` | Export the collection again. The file's text is not repeated: it may hold secrets. |
| `the file is not an Insomnia export: ...`, `the file is an Insomnia export with no requests, ...` | Export the collection, in Insomnia's own format: not as HAR, and not an environment or a mock server. |
| `only Insomnia exports of version 4 and 5 are supported: ...` | Open the file in a current Insomnia and export it from there. |
| `folders are nested deeper than 64 levels`, `a folder has more than 200 headers`, `the export has more than 5000 requests` | Export a part of the collection. |

### Importing a Bruno collection

Printed after `instant-mcp import:`. The messages about hosts, `--out` and the converted document are those [of a Postman collection](#importing-a-postman-collection). See [Import a Bruno collection](import-a-bruno-collection.md).

| Message | What to change |
| ------- | -------------- |
| `the folder is not a Bruno collection: ...` | Name the folder with `bruno.json` or `opencollection.yml` in it, not one above or inside it. |
| `the file is not a Bruno collection: ...`, `the file has no requests: ...` | Name the collection's folder, or the YAML file that Bruno exports. Bruno's older JSON export is not read. |
| `the file is not valid YAML, ...` | Export the collection again. The file's text is not repeated: it may hold secrets. |
| `<path> in the collection cannot be read, is a link, or is not valid` | Correct the file, or put it in place of the link. Every request in its folder depends on it. |
| `only version 1 of the OpenCollection format is supported` | Use the collection's folder. |
| `folders are nested deeper than 64 levels`, `a folder has more than 200 headers`, `the collection has more than 5000 requests`, `the folder has more than 20000 files` | Import a part of the collection. |

### Importing a HAR file

Printed after `instant-mcp import:`. The messages about `--out` and the converted document are those [of a Postman collection](#importing-a-postman-collection). See [Import a HAR file](import-a-har-file.md).

| Message | What to change |
| ------- | -------------- |
| `--origin is required with har: ...` | Give the API's scheme and host, such as `https://api.example.com`, with the port if it has one and without a path. |
| `no request in the file goes to the origin given with --origin: ...` | Copy the origin from a request in the browser's Network panel. The message does not list the origins of the file: they say which sites you visited. |
| `the requests to that origin are only for pages, scripts, styles, images or fonts: ...` | Look in the Network panel, under Fetch/XHR, for the host the page gets its data from. |
| `the file is not valid JSON`, `the file is not a HAR file: ...` | Save the session again, as HAR. The file's text is not repeated: it holds secrets. |
| `the HAR file is larger than N bytes; ...` | Record only the calls you need, or raise the limit, to 64 MiB at most. |

### Importing a curl command

Printed after `instant-mcp import:`. The command is never quoted: it may hold secrets. See [Import a curl command](import-a-curl-command.md).

| Message | What to change |
| ------- | -------------- |
| `the file is not a curl command: ...` | Take out what comes before `curl`, such as `sudo` or a line that sets a variable. |
| `there is more than one command: ...` | Leave one command. If there is only one, its URL has `&` and is not in quotes. |
| `the command has more than one URL: ...` | Leave one URL. If there is only one, a value with a space is not in quotes. |
| `the command has $(...) or a ${...} ...`, `the command has a backtick, ...` | Write a value or `$NAME` there. A command for PowerShell or the Windows command prompt has to be copied for bash. |
| `the command has a < outside quotes: ...` | Put the URL in quotes, or write the body into the command in place of the file. |
| `word N of the command looks like an option, ...` | Count the words from `curl`, which is the first. Correct the option, or put the value before it in quotes. |
| `the command has --request-target, ...` | Write that path in the URL and take the option out. |
| `the command has --no-head, ...` | Take it out. |
| `a part of the request is in another file ...` | Write the content in place of `@file`. |

### Running from an API URL

These come from `instant-mcp serve --api`. See [Run from an API URL](run-from-an-api-url.md).

| Message                                                    | What to do                                                                                                                                              |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `the API has N read operations, more than the limit of 20 (--max-operations), and serve --api does not pick a subset for you` | Add `--operations <id>,<id>` or `--tag <name>` from the list the message prints, or raise `--max-operations`. |
| `the API description has no read operations ...`           | This mode never exposes a write. Create a configuration file with `init` and set `allowWrite: true` on the operations you want.                        |
| `the API description declares <scheme> (...), and the environment variable <NAME> is not set` | The operations need a credential. Set the variable in the client entry's `env`, or name another with `--token-env`. |
| `the description from <origin> says the API is served at <url>, a different origin, and the credential in <NAME> would be sent there` | The description names a server on another host. If that is the API, pass `--base-url <url>`. |
| `no OpenAPI description found from <url>. Tried: ...`      | Nothing at the common paths is an OpenAPI 3 or Swagger 2.0 document. Pass the document's URL, or a local file with `--base-url`.                                      |
| `<operation> needs <schemes> together, and Instant MCP cannot send <scheme> beside the other, ...` | From `init`. The description asks for several credentials in one request, and one is of a kind that is not sent, or not in a list (HTTP Basic). Leave the operation out, or ask the API for another way to sign in. |
| `<operation> needs <schemes> together, and serve --api sends one credential, ...` | Not an error: the server started. Use a configuration file, where `credentials` can be [a list](../configuration.md#several-credentials-together). |
| `the selected operations need different credentials, and one configuration sends one: ...` | The operations take different credentials (a bearer token for one, an API-key header for another). Select operations that share one with `--operations` or `--tag`. `init` reports the same. |
| `<file> already exists and is not this description, so it was not replaced` | `--print-config` saves a copy of the description in the current directory. Run it in another directory, or remove the file. |
| `api.openapi is a description in the 'serve --api' cache (...), which refresh does not rewrite` | From `refresh --write`. Cached descriptions are shared and pinned. Run `serve --api <url> --refresh` to update the cache, or `serve --api <url> --print-config` for a configuration with its own copy. |
| `the cached description <file> changed since it was downloaded` | The file in the cache is not the one that was pinned. Run once with `--refresh`.                                                                   |
| `cannot write the cache directory <dir> (...)`             | Set `INSTANT_MCP_CACHE_DIR` to a directory the process can write to.                                                                                    |
| `no credential is sent: ...`, `INSTANT_MCP_TOKEN is set but not sent: ...` | Not errors: the server started. The line says why no credential goes upstream and how to send one.                                      |

### `serve` from the environment

A server started with neither `--config` nor `--api` reads environment variables. The messages
under [Running from an API URL](#running-from-an-api-url) apply too, naming the variable where they would name an
option.

| Message                                                    | What to do                                                                                                                                              |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--config and the environment variable INSTANT_MCP_API cannot be used together` (also `--api`) | A server is configured by a file, by its arguments, or by the environment, never by two of them. Unset `INSTANT_MCP_API`, or start with `serve` alone. |
| `warning: INSTANT_MCP_OPERATIONS ... set and not read: with --config, the file decides` | Not an error. The variables listed configure a server only when there is no file; with one, they change nothing. Unset them, or drop `--config`. |
| `the API description does not match INSTANT_MCP_API_SHA256: expected SHA-256 <hash>, actual <hash>` | The API published a different description than the one you pinned. Review it (`instant-mcp fetch <url>`), then set the variable to the actual hash. |
| `INSTANT_MCP_API_SHA256 must be a SHA-256 hash: 64 hexadecimal characters` | Copy the hash from the line `API description: ... (SHA-256 <hash>; ...)` in the startup log.                                            |
| `the description is not pinned: it is downloaded at every start` | Not an error. Set `INSTANT_MCP_API_SHA256` to the hash in the message so that a changed description stops startup.                              |
| `INSTANT_MCP_OPERATIONS names a write operation: ...`      | No variable exposes a write. Remove it from the list, or use a configuration file with `allowWrite: true`.                                              |
| `set INSTANT_MCP_SERVER_TOKEN for a shared token, or INSTANT_MCP_OAUTH_ISSUER and INSTANT_MCP_OAUTH_AUDIENCE for OAuth, not both` | Unset the ones you do not use.                              |
| `INSTANT_MCP_OAUTH_AUDIENCE is not set: OAuth needs both ...` (also `..._ISSUER`) | Set the other variable, or unset the one that is set.                                                                        |
| `refusing to listen on <host>: ... From the environment, that is INSTANT_MCP_SERVER_TOKEN, or ...` | `INSTANT_MCP_HOST` is not a loopback address and no inbound authentication is set. Set the token or the two OAuth variables. |
| `INSTANT_MCP_NAME: must be 1 to 64 letters, digits, '-' or '_', and start with a letter or digit` (with a file: `server.name: must be ...`) | The server's name has a space or another character. Change it, or leave it unset for `instant-mcp`. In the Claude Code plugin it is the `server_name` option. |
| `the document has no absolute servers entry, so the base URL is unknown; set INSTANT_MCP_BASE_URL to it` | `INSTANT_MCP_API` is a local file that does not say where the API is served.                                    |
| `<file> cannot be expressed in environment variables: ...` | From `env --config`. The file says something no variable can say; each line names it. Keep the configuration file for that server.                     |

### An AWS Lambda function

A [function](../../deploy/lambda/README.md) that cannot start answers every request `503` with
`the server did not start: the reason is in the function's log`. The reason is in the function's
log group, on a line that begins `instant-mcp lambda:`. The messages under
[`serve` from the environment](#serve-from-the-environment) apply too.

| Message                                                    | What to do                                                                                                                                              |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `refusing to serve: without inbound authentication, anyone who has the function's URL could use the upstream credential` | Set `INSTANT_MCP_SERVER_TOKEN`, or `INSTANT_MCP_OAUTH_ISSUER` and `INSTANT_MCP_OAUTH_AUDIENCE`. A function never serves without one. |
| `INSTANT_MCP_API must be the path of a file in the function's package, not a URL` | A function downloads nothing. Save the description with `instant-mcp fetch <url> --out <file>`, package the file, and set the variable to its path. |
| `INSTANT_MCP_API_SHA256 is not set: a function serves the description in its package only when ...` | Set it to the hash `instant-mcp fetch` printed for the packaged file.                                          |
| `INSTANT_MCP_OAUTH_AUDIENCE must end in /mcp at the root of the function's address` | OAuth is not supported below a named API Gateway stage or a base path: clients could not reach the sign-in metadata there. Use a function URL, the `$default` stage, or a custom domain mapped to the stage. |
| `an invocation was not an HTTP request in payload format version 2.0` | The function was called by something other than a function URL or an API Gateway HTTP API, or the integration uses payload format 1.0. The caller got `400`. |
| `a response of <n> bytes was not sent: it is more than a function can return` | Lambda returns at most 6 MB. The caller got `500`. Lower `INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES`: see [Limits](../../deploy/lambda/README.md#limits). |
| `INSTANT_MCP_TRANSPORT is set and not read: a function has no listener` (also `INSTANT_MCP_HOST`, `PORT`) | Not an error. Remove the variable.                                                                       |
| `could not start: an unexpected <error>`                   | Not one of the reasons above. Please [open an issue](https://github.com/AIProductLabs/instant-mcp/issues/new) with the log lines before it.             |

### The API description

These follow `cannot load the OpenAPI document:`.

| Message                                             | Meaning and what to change                                                                                                                       |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `OpenAPI document not found: <path>`                | `api.openapi` points at a file that does not exist. A relative path is resolved from the configuration file's directory.                         |
| `OpenAPI document is N bytes; the limit is N`       | The description is larger than the limit (5 MiB by default). Raise `api.maxDocumentBytes`, or pass `--max-document-bytes`.                       |
| `invalid JSON: ...`, `invalid YAML: ...`            | The description does not parse. A `.json` file is read as JSON and anything else as YAML. Download it again; a saved error page is a common cause. |
| `invalid YAML: the document nests deeper than 256 levels` | A YAML description may nest 256 levels at most. No real description comes close; the file is damaged or was written to exhaust the parser. |
| `missing "openapi" version field ...`               | The file is not an OpenAPI 3.0, 3.1 or 3.2 or a Swagger 2.0 description: it has neither an `openapi` nor a `swagger` field.                           |
| `Swagger version "..." is not supported`            | Only Swagger 2.0 is read. Convert an older description (1.x) to OpenAPI 3 first.                                                                 |

### The allowlist

These follow `Cannot build the tool catalog:`.

| Message                                                                                     | Meaning and what to change                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allowlisted operationId "..." is not in the API description (or was skipped while loading it)` | The name under `operations` matches no operation. Check spelling and case against the description: [list the operationIds](choose-operations.md#1-list-the-operationids-in-the-description). If a `warning:` line above names the operation, the description itself has a problem there. |
| `allowlisted operationIds "...", "..." all map to tool name "..."; allowlist only one of them, or give one another name with operations.<id>.name` | Two operationIds differ only in characters that tool names cannot contain, or a `name` is one another operation already has. With `(tools.names: strict, compared without case)` in the message, they may also differ only in a dot or after the 64th character, or, where it says `have tool names that differ only in case`, in case. Keep one, or [give one another name](choose-operations.md#4-give-a-tool-a-better-name).                                                                                                                                     |
| `operationId "..." appears more than once in the API description`                           | The description is invalid for that operation. Fix the description, or leave the operation out.                                                                                                                             |
| `operations.<id>.access is not used for POST: ...` | `access: read` is on an operation whose method OpenAPI has a field for. Remove it, and set `allowWrite: true` to expose a write. Only a method from [`additionalOperations`](../configuration.md#openapi-32-descriptions) can be marked as a read. |

### Not errors

- `warning: POST /upload skipped: ...`, and other `warning:` lines, do not stop
  anything. They name parts of the description that were left out.
- `warning: POST /pages: the input schema is too large, so these parts accept any value and only the
  API checks them: ...` means the tool works, with less said about the parts it names. See
  [Very large schemas](../configuration.md#very-large-schemas).
- `Not exposed (1): deletePet: write operation; set allowWrite: true to expose it` in the output
  of `validate` means the allowlist names a write that has not been opted in. See
  [Allow a write operation safely](allow-a-write.md).
- `warning: the tool list takes about ... tokens of the agent's context, more than 10000
  (--max-tool-tokens)` means the tools are valid but take a lot of room in every conversation.
  Remove operations the agent does not need, starting with the ones the warning names. See
  [What the tool list costs the agent](check-a-configuration.md#what-the-tool-list-costs-the-agent).
- `warning: operations.<id>.response.select[N]: path "..." matches nothing in the response the
  OpenAPI document describes for this operation; check its spelling` comes from `validate`. The
  path is valid, but the description has no such field in a successful JSON response of that
  operation, so the path will probably keep (or drop) nothing. See
  [Return only the fields an agent needs](shape-a-response.md#3-check-the-paths).
- `warning: operation "..." needs the headers ... together, ..., and the configuration does not send
  ...` comes from `validate`. The description asks for more than one header in a request. Add the
  one that is missing under [`api.headers`](../configuration.md#fixed-headers) if its value is not
  a secret, or make `credentials` [a list](../configuration.md#several-credentials-together) if it
  is. Until then the API will probably refuse the call.
- `warning: the tool "..." changed at the MCP server since it was pinned (description)` comes
  from `serve` with [`api.mcp`](../configuration.md#an-mcp-server-as-the-upstream). The MCP
  server now defines the tool otherwise than you approved it, and calls to it are answered with
  `Error (definition-changed)`. The other tools are served. Run `instant-mcp refresh --config
  <file>` to read the change, `instant-mcp refresh --config <file> --write` to pin it if you
  accept it, and restart the server.

## Tool errors

A tool error reaches the agent as the text of the tool result, so the agent can read it and often
correct itself. The server log has a line for each one, with the code in `errorCode`; see
[Read the logs](read-the-logs.md).

### Unknown tool

```text
MCP error -32602: unknown tool "alerts_query"
```

The agent asked for a tool the server does not have. Either the operation is not in the allowlist,
or it is a write without `allowWrite: true`, or the agent invented the name. No request was made.
If the agent should have the tool, add the operation
([Choose which operations to expose](choose-operations.md)) and restart the client. If not, there
is nothing to fix: this is the allowlist working.

A client can also hold a tool list from before you edited the configuration. Restart or reload it.

### Invalid arguments

```text
Error (invalid-arguments): invalid arguments: unknown argument "zone"
Error (invalid-arguments): invalid arguments: /path/latitude must be number
Error (invalid-arguments): invalid arguments: arguments must have required property 'path'
```

The arguments do not match the operation's schema, and no request was made. The message says
which argument and which rule. Arguments are grouped by where they go, so `/path/latitude` is the
path parameter `latitude`, `/query/limit` is a query parameter, and `/body/...` is inside the
request body; `must have required property 'path'` means a required path parameter is missing.

Agents usually fix this on the next attempt, using the message. If it keeps happening, the
description is probably stricter than the API really is, or its parameter descriptions are too thin
for the agent to guess the format. Call the tool by hand
([Check a configuration](check-a-configuration.md#3-run-a-tool-call-by-hand)) with the arguments
you expect to work; if those are refused too, correct the description file.

A path value containing `/`, `\`, or `..` is always refused, whatever the schema says.

Where a tool's schema [contains itself](../configuration.md#schemas-that-contain-themselves), such as
a filter inside a filter, the arguments have a limit. Send less, or in several calls:

```text
Error (invalid-arguments): invalid arguments: they nest deeper than 64 levels
Error (invalid-arguments): invalid arguments: they take too many steps to check; send fewer or less deeply nested values
```

For an API that takes a form, these are refused too, because a form cannot carry the value or the
API would read another one ([Request bodies](../configuration.md#request-bodies)):

```text
Error (invalid-arguments): form field "note" has a null, which a form cannot carry; leave it out
Error (invalid-arguments): form field "tags" is empty, which a form cannot carry; leave it out
Error (invalid-arguments): form field "codes" is sent as a comma-separated list, so its values must not contain a comma
Error (invalid-arguments): form field "size" has a nested value the description defines no encoding for
Error (invalid-arguments): form field "size" has the key "email", which would set another field
```

For an [XML body](../configuration.md#xml-bodies), a value must be text that XML can carry:

```text
Error (invalid-arguments): body "note" has a character that XML cannot carry, such as a control character
Error (invalid-arguments): body "note" must be a plain value here: a string, a number, or true or false
```

For a [file](upload-a-file.md), the content must be in the call itself:

```text
Error (invalid-arguments): the upload is larger than the limit of 1048576 bytes (http.maxUploadBytes), files, fields and part headers together; nothing was sent
Error (invalid-arguments): form field "file": content is not valid base64; use the standard alphabet with padding, without line breaks or a "data:" prefix
Error (invalid-arguments): form field "file": filename must be a name of 1 to 255 bytes, without "/", "\", a quote, a line break or a control character
Error (invalid-arguments): form field "photo": contentType must be one media type, such as image/png, that the API accepts: image/*
Error (invalid-arguments): form field "file": text is sent as UTF-8, and the file's type is "text/csv; charset=iso-8859-1"; give the content as base64, in that charset
Error (invalid-arguments): invalid arguments: /body/file must be object
```

For the first, send a smaller file or raise `http.maxUploadBytes`. The last means the agent gave a
path or a URL in place of the file; a tool takes neither.

A [body that is one text or one file](../configuration.md#one-text-or-binary-body) has the same rules:

```text
Error (invalid-arguments): the body is larger than the limit of 1048576 bytes (http.maxUploadBytes); nothing was sent
Error (invalid-arguments): body: content is not valid base64; use the standard alphabet with padding, without line breaks or a "data:" prefix
Error (invalid-arguments): body: contentType must be one media type, such as image/png, that the API accepts: image/*
```

### An HTTP status that is not 2xx

```text
HTTP 404 Not Found
Content-Type: application/json

{"error":"no such pet"}
```

The request was made and the API refused it. The body is the API's own explanation.

| Status       | Usual cause                                                                                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 401, 403     | The credential is missing, wrong, expired, or not allowed to do this. See [Add an API key or token](add-credentials.md). Check `type` and `header` too.          |
| 400, 401, 403 with `[this machine's clock is 20 minutes behind the API's, and a signature is only valid for a short time]` | With `credentials.type: aws-sigv4`: AWS compares the time in the signature with its own clock. Set the machine's clock, or turn on time synchronization. In a virtual machine or a container, it is the host's. |
| 403 with `SignatureDoesNotMatch` | With `credentials.type: aws-sigv4`: the secret access key, `region` or `service` is wrong. See [Call an AWS service](call-an-aws-service.md#check-it-worked). |
| 404          | On every call: `api.baseUrl` is missing its base path (such as `/v1`) or has the wrong one. On some calls: the thing asked for does not exist.                   |
| 400, 422     | The API rejected arguments that the description allowed.                                                                                                         |
| 429          | The API's rate limit. Requests are not retried.                                                                                                                  |
| 406, 500     | On every call, while the same call works with `curl`: the API may refuse the `Accept` header. Set `api.accept: application/json`, or `"*/*"`. See [The Accept header](../configuration.md#the-accept-header). |

### Other codes

| Message                                                                                                                              | Meaning and what to change                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Error (blocked-destination): the upstream address is private, loopback, link-local, or reserved; set http.allowPrivateNetwork to allow it` | The base URL resolves to an address that is not on the public internet. If that is intended, see [Use an API on your own network](private-network.md).               |
| `Error (cancelled): the request was cancelled`                                                                                       | The client cancelled the call or disconnected, the HTTP request ran out of time, or the server was shutting down. The upstream request was dropped. Usually only the log shows this. |
| `Error (network): the request failed (ECONNREFUSED)`                                                                                 | Nothing is listening at the base URL's host and port. Other codes in the brackets: `ENOTFOUND` is a host name that does not resolve; `ECONNRESET` is a dropped connection. |
| `Error (timeout): no complete response within 30000 ms`                                                                              | The API did not finish answering in time. Raise `http.timeoutMs` (or `INSTANT_MCP_HTTP_TIMEOUT_MS`) if the operation is slow by nature.                                    |
| `Error (call-limit): the limit of 60 calls per minute (http.maxCallsPerMinute) is reached; try again in 12 seconds` | Your own configuration limits the calls, and this one was not sent. Wait, or raise [`http.maxCallsPerMinute`](../configuration.md#a-limit-of-calls-per-minute). If the agent repeats one call again and again, look at the [log](read-the-logs.md) first. A `429` is the API's own limit. |
| `Error (redirect-refused): the upstream redirected outside the configured origin and base path`                                      | The API answered with a redirect to another host or path. Set `api.baseUrl` to the address the API redirects to, for example `https` instead of `http`, or with `www`.     |
| `Error (too-many-redirects): more than 5 redirects`                                                                                  | A redirect loop at the API.                                                                                                                                                |
| `Error (credential-unavailable): the upstream credential is not available (the keychain has no entry named NAME; store it with: instant-mcp secret set NAME)` | The entry was deleted while the server ran. Store it again; the next call uses it, with no restart. |
| `Error (credential-unavailable): the upstream credential could not be obtained` | With per-person sign-in: the caller sent a shared token (`server.auth.tokens.env`), which has no account at the API, or the person must sign in again. With `credentials.keychain`: the keychain could not be read for this call, for example because it is locked. Unlock it, or run `instant-mcp secret list` to see what it says. |
| `Error (credential-unavailable): the upstream credential is not available (environment variable NAME is unset or empty)`             | The variable was there at startup and is not there now. Restart the server with it set.                                                                                    |
| `Error (credential-unavailable): the upstream credential could not be obtained: the token endpoint answered 401`                     | With `credentials.type: oauth2-client-credentials`: the authorization server refused the token request. The error code follows the status when it is one of RFC 6749, as in `401 (invalid_client)`. `401` or `400` usually means a wrong client id or secret, a scope the client may not have, or a missing `audience`. Other reasons after the colon: the endpoint did not answer in time, could not be reached, is on a private address, or answered with something that is not a bearer access token. `validate --check-credentials` repeats the request. See [Call an API that issues short-lived tokens](use-oauth-client-credentials.md). |
| `... the token endpoint answered 400 (invalid_grant); check the audience, the issuer, the key and this machine's clock` (or `invalid_client`) | The authorization server did not accept the token signed with your key. Compare, in this order: `credentials.jwt.audience` with the provider's documentation; `issuer`, or the client id; the fingerprint that `validate` prints with the public key the provider has, and `credentials.jwt.key.id`; the machine's clock. |
| `Error (credential-unavailable): the sign-in at Example has ended. Put a new refresh token in the environment variable NAME and restart the server` | With `credentials.type: oauth2-refresh-token`: the provider no longer accepts the refresh token. It was revoked, not used for too long, or used by another program that got the replacement. Obtain a new one, set the variable and restart. See [One account's refresh token](../configuration.md#one-accounts-refresh-token). |
| `Error (credential-unavailable): there is no sign-in at Example, or it has ended. Run "instant-mcp auth login" for this configuration` | With `credentials.type: oauth2-refresh-token` and no `refreshTokenEnv`: nobody signed in yet, or the provider ended the sign-in. Run the command with the same configuration and the same store. A running server uses the new sign-in from its next call. |
| `Error (credential-unavailable): the upstream credential could not be obtained: the API refused the login (401). It is not tried again, because that can lock the account. Check NAME and restart the server` | With `credentials.type: login`: the username or password is wrong, or the account is locked. Correct the variable and restart; a corrected keychain entry is used without a restart. `validate --check-credentials` makes one login. |
| `Error (credential-unavailable): ... the login answered 200 without data.token. It is not tried again, ...` | The login succeeded by its status, but a token in `credentials.tokens` was not in its answer. Some APIs answer a wrong password this way. If the password is right, compare `from` with the API's documentation. |
| `Error (credential-unavailable): ... the login answered with a redirect (302), which is not followed. It is not tried again, ...` | Often a login page rather than a login call, or `http` in place of `https`. Give the address that answers itself. |
| `Error (credential-unavailable): ... the login's answer could not be read: ...` | The answer was cut off (over 256 KiB) or is broken. The login is tried again after a pause of 5 seconds, up to 5 minutes. If it stays, check that `credentials.request` is the login call and not a page. |
| `Error (credential-unavailable): ... the API accepts no login for now (429). The next one is made in 60 seconds or later` | The API limits logins or sessions. Wait. If it happens after each restart, sessions of earlier runs are still open: add [`credentials.logout`](../configuration.md#a-login-call-of-the-apis-own). |
| `Error (credential-unavailable): the upstream did not offer HTTP Digest (it asks for Basic), so nothing made from the password was sent in answer` | With `credentials.type: digest`: the API asks for another sign-in. If you trust it with the password, use the type it asks for. For NTLM and Negotiate, see [NTLM and Kerberos](../architecture.md#ntlm-and-kerberos). |
| `Error (credential-unavailable): the upstream offers HTTP Digest with MD5 only, which is weak; set credentials.allowMd5: true to accept it` | Common with devices. Read [HTTP Digest](../configuration.md#http-digest), then set it, or turn on SHA-256 at the device. |
| `Error (credential-unavailable): the upstream's HTTP Digest challenge is not one that is supported (SHA-256 or MD5, with qop=auth)` | The API offers only `SHA-512-256` or `auth-int`, or its challenge is incomplete. |
| `Error (credential-unavailable): the upstream answered 400 to the first request of HTTP Digest, which has no body, instead of asking for a sign-in; the request with its body was not sent` | The API looked at the request before it asked for a sign-in, or needs none here. If it needs none, remove `credentials`. |
| `Error (credential-unavailable): the upstream credential cannot be sent (the value of environment variable NAME has a character an AWS key does not have)` | With `credentials.type: aws-sigv4`: the variable was changed after the start, and now has a space or a line break. |
| `Error (insufficient-scope): the access token does not carry a scope that server.auth.writeScopes requires for write operations` | With OAuth, the caller's token lacks a write scope. Over HTTP the client normally gets a `403` instead and never sees this text; see [A separate scope for write tools](sign-in-with-oauth.md#a-separate-scope-for-write-tools). |
| `Error (request-rejected): operation "..." is a write and allowWrite is not enabled for it`                                          | The write check that runs on every call refused the operation. Opt in with `allowWrite: true` if the agent should have it.                                                 |
| `Error (graphql-error): the GraphQL endpoint answered with errors; the data it gave is below them` | With [`api.graphql`](../configuration.md#a-graphql-endpoint-as-the-upstream): the endpoint answered with `errors`, whatever its status. The text has the `errors` and any `data`. Partial data is an error so that the agent does not take a part for the whole. For a mutation a line says that part of it may have taken effect. Often the agent can correct its variables from the message; if every call fails, run the operation by hand against the endpoint. |
| `Error (soap-fault): the SOAP service answered with a fault` | With [`api.soap`](../configuration.md#a-soap-service-as-the-upstream): the service refused the call or failed, whatever the HTTP status. The code, the reason and the detail are the service's own. When the operation is a write, check at the service whether it took effect before calling it again. |
| `Error (soap-fault)` with `FailedAuthentication`, `InvalidSecurity` or a reason that names the security header | With `api.soap`: the service did not accept the sign-in. With [`wss-username`](../configuration.md#a-ws-security-username-token) check the username and password, then whether the service wants `passwordType: text` or `digest`, and for `digest` the machine's clock. Without it, the service may want a username token or a header of its own: see [Use a SOAP service](use-a-soap-service.md#a-service-that-takes-a-ws-security-username-token). A service that requires a `Timestamp` or a signature cannot be called. |
| `Error (invalid-response): the answer to "NAME" cannot be read: ...` | With `api.soap`: the message says why. For the other version of SOAP, name the other port in `api.soap.port`. For another element than the WSDL says, run `instant-mcp refresh`. For no SOAP envelope, `api.soap.url` is probably not the service's address: a sign-in page or a proxy answered. |
| `Error (invalid-arguments): ... is empty, which this service reads as its default "..."` | With `api.soap`: an empty text would be another value to the service. The agent gives another value, or leaves the field out if it may. |
| `Error (redirect-refused): the GraphQL endpoint redirected with 301, which would send the request again without its body; ...` | With `api.graphql`: only a 307 or 308 on the same origin is followed. Write the address it redirects to in `api.graphql.url`. |
| `Error (response-too-large): the GraphQL endpoint's answer is larger than http.maxResponseBytes ...` | With `api.graphql` the answer is not cut, because a part of it cannot show whether it held errors. Select fewer fields, or ask for fewer items, in the operation, or raise `http.maxResponseBytes`. |

### Manager mode

The tools of [`serve --manage`](add-an-api-from-chat.md) answer with these. None of them changes
anything.

| Message starts with | Meaning and what to do |
| --- | --- |
| `Error (not-approved): ...` | `apply_proposal` was called without your approval: no code, a wrong code, or a dialog you declined or did not answer. Approve it if you want the change. |
| `Error (unknown-proposal): ...` | The proposal expired (ten minutes), was refused, was discarded after three wrong codes, or was already applied. The agent proposes again. |
| `Error (stale-proposal): ...` | The configuration file, or `INSTANT_MCP_BASE_URL` where the server runs, changed after the proposal was made. The agent proposes again, against things as they are now. |
| `Error (generated-config-invalid): the configuration would not load where the server runs ...` | An override in the server's environment (`INSTANT_MCP_BASE_URL`, `INSTANT_MCP_HTTP_TIMEOUT_MS`, `INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES`) has a value the loader refuses. Correct it where the server is started. |
| `Error (write-operation): ...` | The agent proposed a write. [Allow it by hand](allow-a-write.md) if you want it. |
| `Error (credential-not-set): ...` | The API needs a credential and the variable it is read from is not set where the server runs, or the agent sent something that is not the name of a set variable. Set the variable in the client's entry for the server and restart it. |
| `Error (insecure-url)`, `Error (blocked-destination)` | The URL is plain `http:` or a private, loopback or link-local address. For an API on your network, start the server with `--allow-private-network`. |
| `Error (description-not-found): ...` | No OpenAPI document at the URL or at the common paths under it. Give the agent the document's URL. |
| `Error (base-url-unknown): ...` | The description does not say where the API is served. Create the configuration with `instant-mcp init <url> --base-url <url>`. |
| `Error (name-conflict): ...` | An operation would get the name of one of the server's own tools. Leave it out. |
| `Error (invalid-arguments): ...` | The agent sent an argument the tool does not have, or one of the wrong kind. The message does not repeat it. |
| `Error (unknown-tool): this server has no API tools yet` | The agent called an API tool before a proposal was applied. |

A result ending in `[response truncated: only the first N bytes are shown]` is not an error: the
body was longer than `http.maxResponseBytes`. Raise the limit, or have the agent ask for less (a
smaller page, fewer fields).

A result ending in `[XML answer not converted to JSON: ...]` is not an error either:
[`response.xmlToJson`](../configuration.md#an-xml-answer-as-json) is on, and the answer could not be
converted, so it is the API's text. The line says why. For an answer that was cut, raise
`http.maxResponseBytes`; the other reasons are in what the API sends.

### A stream that stopped

A result ending in `[stream stopped at ...; N complete items read, and there may be more]` is not an
error: [`response.stream`](read-a-stream.md) is on, and the line names the limit that was reached.
Raise that one if the agent needs more, or have it ask the API for less.

`[stream broke: ...]` is marked as an error: the connection failed before the end. The items above the
line did arrive. The request was not sent again. If it was a write, look at what it did before you
repeat it.

`Error (timeout)` or `(binary body of N bytes omitted)` from an API that streams means that the
operation has no `response.stream`.

### A file that is not returned

`(binary body of N bytes omitted)` means that the API answered with a file and the operation has no
`response.files`: see [Return an image or a file](return-a-file.md). With `files`, the line says why a
file is left out:

| `(file of N bytes not returned: ...)` | What to do |
| --- | --- |
| `its type is not one that the operation's response.files allows` | The `Content-Type` line above it has the type. Add it, if the agent may have it. |
| `it is N bytes as base64, and the operation's response.maxFileBytes is M` | Raise `response.maxFileBytes`, or ask the API for a smaller file. |
| `it is larger than http.maxResponseBytes (N bytes)` | Raise `http.maxResponseBytes`, and `response.maxFileBytes` with it. |
| `it is not the image/png that its Content-Type says` | The API sent something else under that name. |
| `it contains a credential` | The file holds the API's credential or the client's token. It is never returned. |

## Check it worked

- For a startup error: `npx instant-mcp validate --config <file>` exits with status 0 and lists
  the tools you expect.
- For a tool error: the same call made by hand
  ([Check a configuration](check-a-configuration.md#3-run-a-tool-call-by-hand)) returns a result
  that starts with a 2xx status, and its log line says `"outcome":"ok"`.

## Related

- [Configuration reference](../configuration.md)
- [Read the logs](read-the-logs.md)
