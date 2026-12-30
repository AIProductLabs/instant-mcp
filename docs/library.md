# Use Instant MCP from another program

The npm package is a command and a library. A program that wants to check a configuration, list an API's operations, see which tools a configuration exposes, or run the server in its own process imports the package instead of starting `instant-mcp` as a child process:

```ts
import { loadConfig, loadApiDescription, buildCatalog } from "instant-mcp";
```

Available after 0.5.0. The library needs Node.js 22.12 or later and is an ES module; there is no browser build. For a script that only needs a command's result, [`--json`](json-output.md) is simpler.

| Function | What it does |
| --- | --- |
| [`validateConfig(object)`](#validateconfig) | Checks a configuration that is already an object. |
| [`loadConfig(source)`](#loadconfig) | Reads and checks a configuration file, or the text of one. |
| [`loadApiDescription(source, options)`](#loadapidescription) | Loads an OpenAPI or Swagger document from a file, a URL or a string. |
| [`loadToolSnapshot(config)`](#loadtoolsnapshot) | For a configuration with `api.mcp`: the tools of the MCP server, from the pinned snapshot on disk. |
| [`loadGraphqlOperations(config)`](#loadgraphqloperations) | For a configuration with `api.graphql`: the operations of your GraphQL document, validated against the pinned schema snapshot on disk. |
| [`loadSoapOperations(config)`](#loadsoapoperations) | For a configuration with `api.soap`: the operations of the SOAP service, from the pinned snapshot of its WSDL on disk. |
| [`loadDescribedOperations(config)`](#loaddescribedoperations) | For a configuration whose operations each have a `request`: those calls, from the configuration itself. |
| [`buildCatalog(config, description)`](#buildcatalog) | The tools a configuration would expose, and what it leaves out. |
| [`createRuntime(config, options)`](#createruntime) | The part of `serve` that runs tools. |
| [`createMcpServer(runtime, options)`](#createmcpserver) | An MCP server for a transport of your own. |
| [`createHttpHandler(runtime, options)`](#createhttphandler) | The request handler of `serve --transport http`, for your own HTTP server. |

`validate` and `serve` are built on these functions, so the command and the library cannot come to differ.

## What is stable

- **One entry.** `import ... from "instant-mcp"` is the only import. A path inside the package, such as `instant-mcp/dist/cli/run.js`, does not resolve: Node.js answers `ERR_PACKAGE_PATH_NOT_EXPORTED`. Before this entry existed such an import worked by accident and could break in any release.
- **Semantic versioning covers the names this page lists**: the eight functions, the error classes and their codes, and the types. A test compares the exported names with [`test/library-exports.json`](../test/library-exports.json), so a name cannot be added or removed without that file changing. Until 1.0 a minor version may still change them, and the [changelog](../CHANGELOG.md) says so when one does.
- **Not covered:** anything on a returned object that this page does not describe, the wording of messages, and the files under `dist/`.

## What the library does not do by itself

- **Importing it does nothing.** No file or environment variable is read and nothing is written.
- **It does not read `process.env`.** Each function that needs a secret or an override takes an `env` object. Pass `process.env` for what the CLI does, or an object with only the variables you mean to give it.
- **It does not touch the operating system's keychain.** A configuration with `credentials.keychain` reads a keychain only when you pass one to `createRuntime`: `systemKeychain()` for the one of this machine, as the CLI uses.
- **It writes nothing to stdout or stderr.** Tool calls are logged to the logger you pass to `createRuntime`. Warnings about a description are in `description.warnings`.
- **The safety rules are the configuration's, as for the CLI.** Only listed operations become tools, a write needs `allowWrite: true`, requests go only to `api.baseUrl`, and a private address is refused unless the configuration says `http.allowPrivateNetwork: true`. Nothing in an options object widens what a configuration exposes.

## `validateConfig`

Checks a configuration object and returns it with defaults filled in, or returns the problems. It does not throw for an invalid configuration, so it can run on every edit in a form.

```ts
import { validateConfig } from "instant-mcp";

const result = validateConfig({
  version: 1,
  api: { openapi: "./openapi.json", baseUrl: "https://api.weather.gov" },
  operations: { point: {} },
});

if (result.ok) {
  console.log(result.config.api.baseUrl); // https://api.weather.gov
} else {
  for (const issue of result.issues) console.log(issue.path, issue.message);
}
```

| Option | Meaning |
| --- | --- |
| `env` | Environment to check against: the [override variables](configuration.md) are applied from it, and the variable `credentials.env` names must be set in it. Default: none. |
| `requireCredentialEnv` | Report a credential variable that is not set in `env`. Default: true when `env` is given. |
| `path` | The file the object is taken to be. A relative `api.openapi` is resolved from its directory. Default: `instant-mcp.yaml` in the working directory. |

A problem is `{ path, message }`: `path` is the field (`api.baseUrl`), an environment variable's name, or `""` for the whole document. Messages name fields and rules, never a value.

## `loadConfig`

Reads a `.yaml`, `.yml` or `.json` file and checks it. The result is the same as `validateConfig`'s. A file that is missing or does not parse is reported as a problem too.

```ts
import { loadConfig } from "instant-mcp";

const result = await loadConfig("instant-mcp.yaml", { env: process.env });
if (!result.ok) throw new Error(`${result.source} is not valid`);
const config = result.config;
```

For text that is not in a file, such as the content of an editor, pass the text:

```ts
const result = await loadConfig({ text: editor.getValue(), path: "/srv/app/instant-mcp.yaml" });
```

Options are `env` and `requireCredentialEnv` as above, and `cwd`, from which a relative path is resolved.

## `loadApiDescription`

Loads an OpenAPI 3.0, 3.1 or 3.2, Swagger 2.0 or Google Discovery document, in JSON or YAML, and returns its operations and the warnings about what was left out.

```ts
import { loadApiDescription } from "instant-mcp";

const fromFile = await loadApiDescription("./openapi.json");
const fromUrl = await loadApiDescription("https://api.weather.gov/openapi.json");
const fromText = await loadApiDescription({ text: documentText });

console.log(fromFile.title, fromFile.format, fromFile.operations.length);
for (const warning of fromFile.warnings) console.log(warning.code, warning.message);
```

| Option | Meaning |
| --- | --- |
| `maxDocumentBytes` | Largest document accepted. Default 5 MiB, at most 64 MiB. A download stops once it is longer. |
| `allowPrivateNetwork` | For a URL: allow plain `http:` and a private, loopback or link-local address. Default false. |
| `timeoutMs` | For a URL: the time for the whole download. Default 30 seconds. |
| `sha256` | The SHA-256 the document must have, as `api.source.sha256` pins it. A Google Discovery document downloaded from a URL is hashed in canonical form, as `fetch` saves it. |
| `cwd` | Where a relative file path is resolved from. |

- The limits and the network rules are the CLI's. A URL is downloaded with no credentials; every address that is connected to is checked, also after a redirect.
- A URL must be the document's own. The search for a description under an API's base URL, which `init` does, is not part of this function.
- The document is untrusted input: every text taken from it is cleaned, and its schemas are bounded.
- It rejects with `OpenApiLoadError` when the document cannot be read or is not a description, and with `DescriptionFetchError` when a download fails.

Keep the returned object as it is. `buildCatalog` and `createRuntime` accept only an object this function returned, not a copy or one made by hand, because only that object is known to have been checked.

## `loadToolSnapshot`

For a configuration whose upstream is an MCP server ([`api.mcp`](configuration.md#an-mcp-server-as-the-upstream)): reads the snapshot of the server's tool definitions and returns its tools as operations of the `mcp` kind, with the warnings about what cannot be listed.

```ts
import { buildCatalog, loadConfig, loadToolSnapshot } from "instant-mcp";

const loaded = await loadConfig("instant-mcp.yaml");
if (!loaded.ok) throw new Error("not valid");
const description = await loadToolSnapshot(loaded.config);
const catalog = buildCatalog(loaded.config, description);
```

- Nothing is requested. The snapshot is the local file `api.mcp.tools` names, and it must have the hash `api.mcp.sha256` pins.
- The snapshot is untrusted input every time it is read: every definition is checked, and every text is cleaned.
- Whether a tool is a read comes from the configuration: only an entry with `access: read` makes one.
- It rejects with `OpenApiLoadError` when the file cannot be read, has another hash or is not a snapshot; with `CatalogError` when the configuration lists a tool that cannot be one; and with a `TypeError` for a configuration without `api.mcp`.

`createRuntime` reads the snapshot itself when it is given no description. A runtime for such a configuration lists the tools without a request, and a call sends one `tools/call` to `api.mcp.url` once the tool's definition there was found equal to the pinned one ([configuration](configuration.md#an-mcp-server-as-the-upstream)). Call `runtime.close()` when the runtime is no longer used: it ends the session the MCP server may have assigned.

`config.api` is one of these shapes: `openapi` with `baseUrl`, `mcp`, `graphql`, `soap`, or, for operations with a `request`, `baseUrl` alone. In TypeScript, `config.api.openapi` and `config.api.baseUrl` are therefore `string | undefined`; check that `config.api.openapi` is not `undefined` first.

## `loadGraphqlOperations`

For a configuration whose upstream is a GraphQL endpoint ([`api.graphql`](configuration.md#a-graphql-endpoint-as-the-upstream)): reads the schema snapshot and your document, validates each operation against the snapshot, and returns them as operations of the `graphql` kind, with the warnings about those that cannot be listed.

```ts
import { buildCatalog, loadConfig, loadGraphqlOperations } from "instant-mcp";

const loaded = await loadConfig("instant-mcp.yaml");
if (!loaded.ok) throw new Error("not valid");
const description = await loadGraphqlOperations(loaded.config);
const catalog = buildCatalog(loaded.config, description);
```

- Nothing is requested. Both files are the local ones the configuration names, and the snapshot must have the hash `api.graphql.sha256` pins.
- A mutation is a write; a query is one when its entry says `access: write`.
- It rejects with `OpenApiLoadError` when a file cannot be read, the snapshot has another hash or is not a schema, or the document cannot be used as a whole; with `CatalogError` when the configuration lists an operation that cannot be one, or a mutation with `access: read`; and with a `TypeError` for a configuration without `api.graphql`.
- The GraphQL library is loaded by this function, and by `createRuntime` for such a configuration, and by nothing else.

## `loadSoapOperations`

For a configuration whose upstream is a SOAP service ([`api.soap`](configuration.md#a-soap-service-as-the-upstream)): reads the snapshot of its WSDL and returns the operations of the port as operations of the `soap` kind, with the warnings about what is left out and what cannot be listed.

```ts
import { buildCatalog, loadConfig, loadSoapOperations } from "instant-mcp";

const loaded = await loadConfig("instant-mcp.yaml");
if (!loaded.ok) throw new Error("not valid");
const description = await loadSoapOperations(loaded.config);
const catalog = buildCatalog(loaded.config, description);
```

- Nothing is requested. The snapshot is the local file `api.soap.wsdl` names, and it must have the hash `api.soap.sha256` pins.
- An operation is a write unless its entry says `access: read`.
- It rejects with `OpenApiLoadError` when the file cannot be read, has another hash or is not a WSDL that can be used; with `CatalogError` when the configuration lists an operation that cannot be used; and with a `TypeError` for a configuration without `api.soap`.

A runtime calls the operations as one `POST` each. It needs the operation objects this function returned: a copy of one is refused with `request-rejected`, since the schemas its request is written from are not part of it.

## `loadDescribedOperations`

For a configuration whose operations each have a [`request`](configuration.md#a-call-described-by-hand): returns those calls as operations. No file is read and nothing is requested.

```ts
import { buildCatalog, loadConfig, loadDescribedOperations } from "instant-mcp";

const loaded = await loadConfig("instant-mcp.yaml");
if (!loaded.ok) throw new Error("not valid");
const catalog = buildCatalog(loaded.config, await loadDescribedOperations(loaded.config));
```

It rejects with a `TypeError` for any other configuration. In such a configuration `api.openapi`, `api.mcp`, `api.graphql` and `api.soap` are all undefined.

## `buildCatalog`

Answers "what would an agent be given?" without starting anything.

```ts
import { buildCatalog, loadApiDescription, loadConfig } from "instant-mcp";

const loaded = await loadConfig("examples/nws/instant-mcp.yaml");
if (!loaded.ok) throw new Error("not valid");
if (loaded.config.api.openapi === undefined) throw new Error("no API description");
const description = await loadApiDescription(loaded.config.api.openapi);

const catalog = buildCatalog(loaded.config, description);
console.log(catalog.tools.map((tool) => tool.name));
// [ 'alerts_active_area', 'gridpoint_forecast', 'point' ]
```

| Field | Meaning |
| --- | --- |
| `mode` | `direct` or `search` ([Serve a large API through three tools](how-to/serve-a-large-api.md)). |
| `tools` | The tools a client is given, in the order `tools/list` returns them. Each has `name`, `title`, `description`, `inputSchema`, `annotations`, and `operation` (`operationId`, `kind`, `method`, `path`, `isWrite`). `kind` is `http` for an operation of an API. It is `mcp` for a tool of an MCP server (a configuration with `api.mcp`), which has no `method` and no `path`: the two are optional in the type. |
| `searchable` | In search mode, the operations reached through `call_operation`. Empty in direct mode. |
| `excluded` | Listed operations that are not exposed, each with a `reason`. A write without `allowWrite: true` is `write-not-allowed`. |

It throws `CatalogError` when the configuration cannot be applied to the description, for example when it lists an operationId the description does not have. `error.issues` has one line per problem.

## `createRuntime`

Loads the description `config.api.openapi` names, builds the catalog and wires the part that calls the upstream API.

```ts
import { createRuntime } from "instant-mcp";

const runtime = await createRuntime(config, {
  env: { WEATHER_TOKEN: await secrets.get("weather") },
  logger: { log: (entry) => myLog.info(entry) },
});

console.log(runtime.tools.length);
const result = await runtime.callTool("point", { latitude: 39.7, longitude: -104.9 });
```

| Option | Meaning |
| --- | --- |
| `env` | Where the upstream credential is read from: the variable `credentials.env` names. It is read on every call, so a value you change in the object later is used. Default: none, and every call of a configuration with `credentials` answers `credential-unavailable`. |
| `keychain` | Where an entry named by `credentials.keychain` is read from, when a tool is called: `systemKeychain()`, or an object of your own with `get`, `set`, `delete` and `list`. Default: none, no keychain is touched, and every call of such a configuration answers `credential-unavailable`. `createRuntime` does not check that the entry exists; `keychain.get(name)` does. |
| `logger` | Receives one entry per tool call: operation, method, path without the query string, status, outcome, duration, sizes, and over HTTP the request id and the OAuth subject. No header, body or argument value. Default: nothing is logged. |
| `description` | A description from `loadApiDescription` to use in place of the file. `api.source.sha256` is then not checked; pass `sha256` to `loadApiDescription`. |
| `notify` | With `api.mcp`: a function that is given one line of text when a tool is found to be defined otherwise by the MCP server than it was pinned, once for each tool. The line names the tool and the fields that changed, and holds no text of the MCP server. Default: nothing is told. |

A configuration with `credentials.type: oauth2-refresh-token` is refused with `ConfigError`: the renewed tokens are kept in a store on disk, which only `instant-mcp serve` opens.

A runtime has `description`, `tools` (what `tools/list` returns), `callTool(name, args, options)` and `close()`, which ends the session of an MCP server that is the upstream, sends the logout of `credentials.type: login` when the configuration has one, and does nothing for any other API. `callTool` resolves to a result that belongs to no protocol (`OperationResult`); `createMcpServer` turns it into an MCP tool result. It rejects with `UnknownToolError` for a name that is not a listed tool. `options.signal` cancels the upstream request.

| Field | Meaning |
| --- | --- |
| `ok` | `true` for a 2xx response. `false` for any other response, for a [stream](configuration.md#an-answer-that-arrives-as-a-stream) that broke, for work that [failed](configuration.md#work-that-finishes-later), and for a call that was refused or failed. For a tool of an MCP server: `false` when the tool marked its result as an error. |
| `status`, `statusText`, `contentType` | The upstream response's, when there was one. |
| `headers` | The response headers that [`response.headers`](configuration.md#response-headers) lists, by the name as listed. Absent when the response has none of them. |
| `body` | The response body as text, with a note when it was truncated or shaped; a binary body is summarized. For a call without a response, the error message. For a tool of an MCP server, the text of its result; there is then no `status`. |
| `file` | The file the API answered with, when [`response.files`](configuration.md#a-file-as-the-answer) allows it: `mimeType`, and the bytes in `data` (a `Uint8Array`). `body` is then a line that says so. |
| `truncated` | Whether the body was cut at `http.maxResponseBytes`. For a stream: whether it was left, or broke, before its end. |
| `errorCode` | Why a call ended without a response: `invalid-arguments`, `credential-unavailable`, `call-limit`, `request-rejected`, `redirect-refused`, `too-many-redirects`, `blocked-destination`, `timeout`, `network`, `cancelled` or `invalid-response`. With `api.mcp` also `definition-changed`, `upstream-refused`, `upstream-http`, `upstream-error`, `response-too-large`, `upstream-session-ended`, `upstream-protocol` and `upstream-unsupported`. With `api.graphql` also `graphql-error` (the endpoint answered with `errors`; `body` has them, and the `data`) and `response-too-large`. With `api.soap` also `soap-fault` (the service answered with a fault, whatever the status; `body` has its code, reason and detail) and `response-too-large`. |

In search mode, `search_operations` and `describe_operation` answer from the catalog: `ok` is `true`, `body` is JSON, and there is no `status`.

Up to 0.6.0 `callTool` resolved to an MCP tool result (`isError`, `content`). Read `ok` in place of `!isError`, and `body` for the text; the status line and content type that were the first lines of the text are now `status`, `statusText` and `contentType`.

## `systemKeychain`

The keychain of the operating system this process runs on: the macOS Keychain, Windows Credential Manager, or the Secret Service on Linux. See [The operating system's keychain](configuration.md#the-operating-systems-keychain).

```ts
import { createRuntime, systemKeychain } from "instant-mcp";

const runtime = await createRuntime(config, { keychain: systemKeychain() });
```

Calling it starts nothing. Its methods take a name as `{ service, account }` and start the platform's own command: `get` resolves to the value, or `undefined` when there is no entry; `set` stores one; `delete` resolves to whether there was one; `list` resolves to the names the CLI's `secret set` stored. Each rejects with `KeychainError` when the keychain cannot be used.

## `createMcpServer`

An MCP server, as the official SDK defines it, that lists the runtime's tools and runs them. Connect it to any SDK transport. One server serves one connection.

```ts
import { createMcpServer } from "instant-mcp";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const server = createMcpServer(runtime, { name: "weather" });
await server.connect(new StdioServerTransport());
```

Options: `name` and `version` (what `initialize` reports; default `instant-mcp` and the package's version), and `redact`, a list of strings to replace in every result. Put the tokens that authenticate callers of your transport there, so that a caller who passes one as a tool argument does not get it back and does not put it in a log entry: they are replaced in what the runtime's logger receives too. The upstream credential is always redacted.

## `createHttpHandler`

The request handling of `serve --transport http` without the listener, for a `node:http` or `node:https` server you already have.

```ts
import http from "node:http";
import { createHttpHandler, createRuntime } from "instant-mcp";

const runtime = await createRuntime(config, { env: process.env });
const handler = await createHttpHandler(runtime, { env: process.env });

http
  .createServer((req, res) => {
    if (req.url?.startsWith("/mcp") || req.url === "/healthz") return handler(req, res);
    myApp(req, res);
  })
  .listen(3000, "127.0.0.1");
```

The handler answers `POST /mcp` (Streamable HTTP, stateless, one JSON response per request), `GET /healthz`, with OAuth the protected resource metadata under `/.well-known/`, and `404` for any other path. With OAuth and `server.auth.allow`, a caller it does not admit gets `403`, and the runtime's logger gets one entry for the request with `errorCode: "caller-not-allowed"` and no tool. With OAuth and `server.auth.writeScopes`, it also answers `403` to a call of a write tool from a token without those scopes; a server you connect to a transport of your own (`createMcpServer`) sees no token and applies no such rule. Authentication is `server.auth` and CORS is `server.cors`, from the runtime's configuration; the 4 MiB request limit, the time limit (`http.timeoutMs` plus five seconds) and the redaction of inbound tokens from results and log entries are those of `serve`.

| Option | Meaning |
| --- | --- |
| `env` | Where the tokens `server.auth` names are read from, once, when the handler is made. |
| `allowUnauthenticated` | See below. Default false. |
| `allowedHosts` | More names accepted in `Host` and `Origin` on a loopback connection. |
| `maxRequestBytes` | Largest request body. Default 4 MiB. |
| `name`, `version` | As for `createMcpServer`. |

Two rules replace the one `serve` applies when it listens:

- **Without `server.auth`, only a connection that arrives on a loopback address is answered.** `serve` refuses to listen anywhere else without authentication, because anyone who reaches the port can use the upstream credential. The handler cannot choose where your server listens, so it checks each connection and answers the others `403`. If something in front of the handler has already decided who may call it, set `allowUnauthenticated: true`.
- **On a loopback connection the `Host` and `Origin` headers must name `localhost`, `127.0.0.1` or `::1`.** This is what stops a web page from reaching a server on the visitor's machine. When a proxy on the same machine forwards a public name to the handler, list the name in `allowedHosts`. Without `server.auth` that makes the tools available to everyone who can reach the proxy, so list a name only when the proxy or `server.auth` checks callers.

Your server keeps its own limits: set `headersTimeout` and `requestTimeout` on it as you would for any handler, and close it yourself on shutdown.

It rejects with `InboundAuthError` when `server.auth` cannot be set up: a token variable that is not set in `env`, a token shorter than 32 characters, or an OAuth issuer whose metadata cannot be read. With shared tokens beside OAuth (`server.auth.tokens`), an issuer that cannot be reached does not reject: the handler accepts the shared tokens, and refuses access tokens until the issuer answers.

## The Lambda entry

`instant-mcp/lambda` is a second entry of the package, for one purpose: it exports `handler`, the handler of an AWS Lambda function behind a function URL or an API Gateway HTTP API. A function's own code is one line:

```js
export { handler } from "instant-mcp/lambda";
```

Unlike the entry above, importing it does something. It reads the function's environment variables (`process.env`), builds the runtime from them, and writes what it did to standard error; the import is complete when that is done, so Lambda does this work while it initializes an execution environment. It is not a module for another program to import. It is configured the way [`serve` from the environment](configuration.md#instant-mcp-serve-from-the-environment) is, with the rules of a function; see [Deploy to AWS Lambda](../deploy/lambda/README.md). It also exports the types `LambdaHandler`, `LambdaHttpEvent`, `LambdaHttpResult` and `LambdaContext`. Available in the releases after 0.6.0.

There is no exported function that answers a web-standard `Request`, and no adapter for another function platform.

## Errors

A configuration that is not valid is returned, not thrown. Everything else that can go wrong for a reason outside your program is one of these classes, each with a `code` that does not change between releases:

| Class | `code` | Thrown by |
| --- | --- | --- |
| `OpenApiLoadError` | `file-not-found`, `not-a-file`, `too-large`, `hash-mismatch`, `parse-error`, `invalid-document`, `unsupported-version`, `limit-exceeded` | `loadApiDescription`, `createRuntime` |
| `DescriptionFetchError` | `invalid-url`, `insecure-url`, `blocked-destination`, `timeout`, `network`, `http-status`, `redirect-refused`, `too-many-redirects`, `too-large`, `unsupported-encoding` | `loadApiDescription` with a URL |
| `CatalogError` | `invalid-catalog`; the problems are in `issues` | `buildCatalog`, `createRuntime` |
| `InboundAuthError` | `invalid-server-auth` | `createHttpHandler` |
| `UnknownToolError` | `unknown-tool`; the name is in `toolName` | `runtime.callTool` |
| `KeychainError` | `unavailable` (there is no keychain here: no command, no service, no session), `failed` (it is there and refused or failed) | the methods of `systemKeychain()` |

Some messages name the CLI's flag for a setting (`--allow-private-network`, `--max-document-bytes`); the option of the same name is the library's. A `TypeError` or `RangeError` means an argument your program passed is not one the function takes.

## Types

The types of every argument and result are exported: `RuntimeConfig` and the types of its sections, `ConfigResult`, `ConfigIssue`, `ApiDescription`, `NormalizedOperation`, `LoadWarning`, `Catalog`, `ExposedTool`, `Runtime`, `OperationResult`, `ToolCallLogEntry`, and the option types of each function. The declarations ship in the package, so no `@types` package is needed.

## Check it worked

In an empty directory:

```sh
npm init -y && npm pkg set type=module
npm install instant-mcp
curl -o openapi.json https://api.weather.gov/openapi.json
```

Save as `list.js`:

```js
import { buildCatalog, loadApiDescription, validateConfig } from "instant-mcp";

const result = validateConfig({
  version: 1,
  api: { openapi: "./openapi.json", baseUrl: "https://api.weather.gov" },
  operations: { point: {}, gridpoint_forecast: {}, alerts_active_area: {} },
});
if (!result.ok) throw new Error(JSON.stringify(result.issues));
const description = await loadApiDescription(result.config.api.openapi);
console.log(buildCatalog(result.config, description).tools.map((tool) => tool.name));
```

`node list.js` prints `[ 'alerts_active_area', 'gridpoint_forecast', 'point' ]`.

## Related

- [JSON output for scripts and tools](json-output.md): the same information from the command line.
- [Configuration reference](configuration.md): every field of the object `validateConfig` takes.
- [Require a token over HTTP](how-to/require-a-token.md) and [Let people sign in with OAuth](how-to/sign-in-with-oauth.md): the `server.auth` section the HTTP handler reads.
- [Read the logs](how-to/read-the-logs.md): the fields of a tool call's log entry.
