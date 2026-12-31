# Architecture decisions

## Design principle

Define small interfaces at boundaries where local and operator-managed environments may need different implementations. Keep tool generation and invocation behavior common. Provide a simple default for optional capabilities, and avoid a general plugin marketplace before there are real alternate implementations to support.

## Request path

```mermaid
flowchart LR
    A["MCP client"] --> B["Transport adapter"]
    B --> C["Runtime and tool catalog"]
    C --> D["Policy check"]
    D --> E["API executor"]
    E --> F["Configured upstream API"]
    C -. "configured providers" .-> G["Config, credentials, cache, telemetry"]
```

The runtime reads validated configuration, builds the current tool list from the configured API description, checks each invocation against policy, and makes requests only to the configured upstream origin. Tool arguments must never choose an arbitrary destination URL.

The catalog holds one entry per allowlisted operation that policy allows. How those entries are presented is a separate, later step (`src/search`): by default each is a tool, and with `tools.mode: search` the read operations are reached through three fixed tools that search, describe, and call them. That step only chooses among catalog entries, so it cannot expose an operation the allowlist does not select, and a call through `call_operation` takes the same path from the policy check on.

## CLI and MCP surfaces

The CLI is the operator interface; MCP is the agent interface. Both use the same configuration schema and runtime services.

| Surface | Responsibility | Initial role |
| --- | --- | --- |
| CLI | Create, validate, and run configuration | Initial operator workflow |
| Library | The same steps as functions, for a program that embeds the runtime: `import ... from "instant-mcp"` ([Use Instant MCP from another program](library.md)) | One entry, a small set of functions; `validate` and `serve` are built on them |
| Execution MCP | Expose selected upstream operations as tools | Initial agent workflow; stdio and Streamable HTTP |
| Builder MCP | Help an agent inspect an API description and draft configuration | Optional, off by default: `serve --manage` adds four manager tools to a local server over stdio ([Add an API from inside the chat](how-to/add-an-api-from-chat.md)) |

Any builder workflow should produce a proposed configuration for the CLI/runtime to validate. It should not silently enable write operations, persist secrets in generated files, or change the active tool set without operator review. Manager mode (`src/manage`) follows this: a proposal is built by the function `init` uses, which selects read operations only; a person approves its exact text, in the client's dialog or with a one-time code on stderr; and the written file is loaded by the code `serve` starts with before its tools replace the current ones.

## Provider boundaries

| Boundary | Initial implementation | Possible alternate implementation | Why it belongs behind a contract |
| --- | --- | --- | --- |
| Configuration | Local file and environment variables | Mounted configuration or another operator-managed source | Keep one schema across operating environments |
| API descriptions | OpenAPI file | Additional structured API description formats | Add input formats without changing tool execution |
| Credentials | `bearer`, `header`, `query`, `cookie` or `soap-header` value, or a username and password (`basic`, `digest` for HTTP Digest, or `wss-username` in a SOAP envelope), or an AWS access key that signs each request (`aws-sigv4`, in `src/executor/aws-sigv4.ts`; [`specs/276-signed-requests`](../specs/276-signed-requests/spec.md)), from the environment or a mounted secret, or on a desktop from the operating system's keychain; `oauth2-client-credentials`, a token fetched from a token endpoint with a client secret or a signed token, and renewed in memory; `oauth2-jwt-bearer`, the same for the JWT bearer grant; `login`, a token or a cookie from the API's own login call, renewed in memory and logged out when the server stops (`src/executor/login.ts`; [`specs/315-login-call`](../specs/315-login-call/spec.md)); `signed-jwt`, a token signed with a private key and sent directly (`src/executor/signed-token.ts`, the key read in `src/executor/private-key.ts`; [`specs/314-signed-tokens`](../specs/314-signed-tokens/spec.md)); `oauth2-refresh-token`, one account's sign-in, renewed and kept in the store (`src/auth-server/account.ts`), made with `auth login` (`src/cli/account-auth.ts`, on the listener in `src/auth-server/loopback.ts`; [`specs/316-account-refresh-token`](../specs/316-account-refresh-token/spec.md)); `person`, the stored upstream token of the caller, renewed with their refresh token (`src/auth-server/credential.ts`, on the provider's OAuth client in `src/auth-server/upstream.ts`; [`specs/184-upstream-client`](../specs/184-upstream-client/spec.md)) | Token exchange | Keep secret retrieval separate from tool definitions and from the executor |
| Secret store | One local file, each record encrypted with a key from the environment (`store`) | A database | Keep what a credential provider obtains at run time across restarts without putting it on disk in plain text. Per-person sign-in keeps each person's upstream tokens, its sign-ins and its signing keys there (`src/auth-server/store.ts`), and shares the file with the `instant-mcp auth` commands through a lock held for one change and a change counter ([`specs/183-per-person-store`](../specs/183-per-person-store/spec.md)). A lease in it (`src/auth-server/lease.ts`) keeps two processes from renewing one sign-in at once |
| Authorization server | None by default: `bearer` and `oauth` check tokens somebody else issued. With `server.auth.type: upstream`, a built-in one (`src/auth-server`): the client-facing protocol is `oidc-provider`, pinned to an exact version and loaded only in this mode; the consent page, the sign-in at the API's provider and its state, who is admitted, and the check of an access token against the store are written here ([`specs/185-authorization-server`](../specs/185-authorization-server/spec.md)). `instant-mcp serve` only, one instance | Another protocol library behind the same routes | Let each person call the API as themselves without a second service to run, and keep every part that decides something in code this project tests |
| MCP transport | stdio and Streamable HTTP (`serve --transport http`); the same HTTP handling for a web-standard request, which the AWS Lambda adapter (`src/lambda`) uses | Further transports, other function platforms | Let the same runtime serve local, container and function clients |
| Outbound API client | Standard HTTP client with bounded timeouts. It returns a whole body (`send`) or hands the body over as it arrives (`open`), under the same checks and limits | Operator-selected egress proxy | Centralize destination checks, retries, and network policy |
| Upstream MCP client | `UpstreamClient` (`src/mcp-upstream`): the tool list and a tool call of one MCP server, over Streamable HTTP. The executor of the `mcp` kind (`McpExecutor`, `src/mcp-upstream`) calls it, after it compared the tool's definition with the pin | Another transport, a later protocol revision | Keep the handshake, the session and the protocol revision away from the executor |
| Authorization policy | Per-operation allowlist | More detailed local policy providers | Enforce permissions in the runtime, not just in tool descriptions |
| Result cache | No-op by default | In-memory, Redis/Valkey-compatible adapters | Allow opt-in performance without a mandatory service dependency |
| Telemetry | Redacted local logs | Metrics and traces | Preserve operational visibility without logging secrets or payloads by default |

An operation has a kind. `http` is one request to an API, with a method, a path, parameters and a body; it is what the OpenAPI source gives. `mcp` is one call to a tool of an MCP server, with an input schema and none of the rest. `graphql` is one operation of the operator's GraphQL document, with the text that is sent and an input schema made from its variables. `soap` is one operation of a SOAP service, with an input schema made from its WSDL. The catalog, the policy check, search mode and the reports take every kind, and the runtime hands an operation to the executor for its kind. Each kind has a source and an executor ([`specs/176-operation-kind`](../specs/176-operation-kind/spec.md)). Every test of a kind names the kind it accepts, and an operation of a kind the code does not know is refused, never taken for an API operation and sent ([`specs/228-graphql-kind`](../specs/228-graphql-kind/spec.md)).

A call described by hand is of the `http` kind too ([`specs/289-describe-http-call`](../specs/289-describe-http-call/spec.md)). Its source (`src/described`) makes the `request` of each entry an OpenAPI object in memory, with one path and one method, and reads it with the OpenAPI normalizer, so the names, schemas and limits are checked by the code that checks any description. The fixed values and the body template are attached after that, from the configuration only: nothing in an API description can set them. The executor puts the arguments into the template as values (`src/executor/template.ts`) and one serializer writes the body. The names in an XML body are checked when the configuration is read (`src/described/xml.ts`), and the writer (`src/executor/xml.ts`) escapes every value.

The source of the `graphql` kind is two local files: the schema snapshot, SDL sorted by name and pinned by its SHA-256 in `api.graphql.sha256`, and the operator's document, which is not pinned. Both are read at startup with nothing requested; each operation is validated against the snapshot, and its text is printed then, so that what is sent is fixed before the first call (`src/graphql`). The GraphQL library is loaded only for such a configuration and the commands that write one. Its executor (`src/graphql/executor.ts`) sends that text, with the arguments as variables, as one `POST` to `api.graphql.url`, through the same exchange as an API operation (`src/executor/exchange.ts`: the credential, the call limit, the time budget, the redirects it allows and the one retry of a read after a 401), and reports an answer with `errors` as an error whatever its status.

The source of the `soap` kind is one local JSON file: the WSDL and every file it loads, as text, pinned by its SHA-256 in `api.soap.sha256` ([`specs/302-soap-snapshot`](../specs/302-soap-snapshot/spec.md)). `src/soap` reads it in steps, each from the one before: the files into trees of names (`tree.ts`), the schemas into types (`schemas.ts`, `simple.ts`), the port into operations (`wsdl.ts`), and the element of each request into an input schema (`input-schema.ts`). A construct with no safe form becomes a refused part that carries its reason, and whether an operation can do without the part decides whether it can be used. Only `init`, `operations` and `refresh` download (`collect.ts`), from the origins the operator allowed. The reader and the XML parser are loaded only for such a configuration and those commands. The executor (`src/soap/executor.ts`, [`specs/303-soap-calls`](../specs/303-soap-calls/spec.md)) sends one `POST` to `api.soap.url` through the same exchange as an API operation. The same model of the schemas is read three times, so the three agree: for the input schema, by the writer of the envelope (`envelope.ts`), and by the reader of the answer (`answer.ts`), which learns from it which elements are lists (`answer-shape.ts`).

The source of the `mcp` kind is a snapshot: a local JSON file with the tool definitions of the MCP server as `init --mcp` or `refresh --write` received them, pinned by its SHA-256 in `api.mcp.sha256` ([`specs/178-mcp-snapshot-config`](../specs/178-mcp-snapshot-config/spec.md)). It is read from disk and nothing is requested, so `validate` stays offline. Every definition is untrusted: its name, its input schema (size, depth, references that stay inside it, that it compiles) and every title and description are checked or cleaned in `src/mcp-upstream/source.ts` before it is an operation. Whether a tool is a write is the operator's to say: only `access: read` in its entry makes a read, and what the server says of its own tool decides nothing. Each definition has a fingerprint, the SHA-256 of the canonical JSON of its seven fields, which `refresh` compares, and which the executor compares with the server's before a call.

The commands that read a tool list (`init --mcp`, `operations --mcp`, `refresh`) and the executor use the client for the `mcp` kind ([`specs/177-mcp-upstream-client`](../specs/177-mcp-upstream-client/spec.md)). `src/mcp-upstream` holds the interface, the errors, and the one piece of code that makes a request to an MCP upstream: each JSON-RPC message is one bounded `POST` to the configured URL through the outbound HTTP client, so the address checks are the ones API calls have. It asks the credential provider before every request, follows a redirect only to the same origin and only when it keeps the request (307, 308), reads a JSON answer or an event stream up to the size limit, and never sends a `GET`. The protocol itself is the SDK's client, in `src/transport/upstream`, over a transport of ours in place of the SDK's HTTP transport, which opens a stream that stays open and uses `fetch`. That client does the handshake once for the process, keeps the session id the upstream may assign as a secret, starts a new session once when the upstream has forgotten the old one, and never sends a write twice.

Start these as internal interfaces with dependency injection. Document public extension points after multiple implementations prove the contract is useful and stable.

The library entry (`src/index.ts`) does not make these boundaries public. It exports functions that take a configuration and plain values (an `env` object for secrets, the operating system's keychain when the host asks for it, a logger), and the package's `exports` field keeps every other module out of reach. A host passes values in; it does not supply a credential provider, a policy or an HTTP client.

## Agent protocols

The agent protocol is a boundary too. MCP is the only one today, and all of it is in `src/transport`: the front end that agents connect to, and under `src/transport/upstream` the client of an MCP server that is the upstream. The core (the configuration, the API description, the catalog, the policy, the executor and the runtime that joins them) knows no agent protocol.

```mermaid
flowchart LR
    A["Agent, over MCP"] --> B["src/transport"]
    X["Agent, over another protocol"] -.-> Y["Another front end"]
    B --> C["Runtime: catalog, policy, executor"]
    Y -.-> C
    C --> D["Configured upstream API"]
```

A front end is the code that speaks one agent protocol. It is given a `Runtime` (`src/runtime`) and uses two things on it:

| The front end needs | It uses | What it gets |
| --- | --- | --- |
| The tools to offer | `runtime.tools` | Each tool's name, title, description, JSON Schema for its arguments, and annotations, as plain values |
| To run a call | `runtime.callTool(name, args, { signal, subject })` | An `OperationResult`: `ok`, the upstream `status`, `statusText` and `contentType`, the `headers` the operation returns, the `body` as text, a `file` when the operation returns files, `truncated`, or an `errorCode` when the call ended without a response |

A new front end must implement:

- **The tool list in its protocol's form**, from `runtime.tools`. `toMcpTool` in `src/transport/server.ts` is the MCP version.
- **A call**: pass the tool name and the arguments to `runtime.callTool` as the agent sent them. The runtime validates them; the front end does not.
- **The result in its protocol's form**, from the `OperationResult`. `toMcpToolResult` is the MCP version. An `UnknownToolError` becomes the protocol's own error for a tool that does not exist.
- **Cancellation**: abort the `signal` when the agent cancels the call or disconnects, so the upstream request stops.
- **The caller, when the front end authenticates one**: checking the caller's token is the front end's job. It passes only the resulting `subject` to `callTool`, never the token, and it redacts its own tokens from tool names, results and error messages (the executor redacts the upstream credential).
- **Its listener and shutdown**: reading and writing the protocol's messages, and closing when the server stops.

Every front end goes through the same catalog, policy and executor. A front end does not read the API description, build its own tool list, check policy, or make an upstream request: all of that is behind `runtime.tools` and `runtime.callTool`. An operation the allowlist does not select therefore cannot be reached through any protocol, and a rule added to the policy or the executor applies to every front end at once.

Lint enforces the direction of the dependency. `@modelcontextprotocol/sdk` and its subpaths may be imported only under `src/transport`, and under `src/cli` where it wires a front end to a runtime; anywhere else under `src/` the import fails `npm run lint` (`eslint.config.js`, tested by `test/lint-mcp-sdk-boundary.test.ts`). Tests may import the SDK as a client. If code outside those directories needs something from the SDK, move that code into `src/transport`; do not add its directory to the rule. A second protocol would get a directory and a rule of its own in the same way.

There is one front end, and no plugin system for adding others from outside the package. Like the provider boundaries, this is an internal contract until a second implementation shows it is the right one.

## Caching and performance

Caching is optional and disabled by default.

- The default cache provider is no-op, so local and self-hosted installs work without Redis.
- An in-memory provider may be offered for local development and single-process deployments. It is not a shared cache across replicas.
- A Redis/Valkey-compatible provider can be an optional adapter for multi-instance deployments.
- Cache policy is set per operation. Only explicitly allowed, read-only operations are cacheable. Writes, errors, and authorization failures bypass the response cache by default.
- Use a bounded TTL, response-size limit, and explicit invalidation/refresh controls. Honor upstream cache directives and validators where possible.
- Namespace entries by API connection, credential identity, operation, normalized arguments, and relevant representation headers. Never put raw credentials in keys, logs, or traces.
- Do not reuse authenticated responses across identities unless the upstream response explicitly permits shared caching. Follow [RFC 9111](https://www.rfc-editor.org/rfc/rfc9111.html).

Other performance controls can include connection reuse, per-upstream concurrency limits, request timeouts, bounded retries for safe/idempotent calls, response-size caps, and latency/error metrics. Retries must not silently repeat non-idempotent writes.

## Configuration and credential rules

- Use a versioned runtime configuration schema.
- Keep secrets out of ordinary configuration documents where possible. Resolve them at invocation time through a credential provider.
- The executor asks one interface (`CredentialProvider`) for the credential before each upstream request and reads none itself. The provider is given the caller's subject when inbound OAuth established one, says which values to redact for that request, and may say that a credential the upstream refused with `401` has been replaced. In that case the request is repeated once, and only if it is a read. The provider is told which credential was refused, so a call whose `401` arrives late does not make it replace a credential that another call has replaced already. A provider whose credential expires replaces it before it expires, because a write is never sent twice and would otherwise hand its `401` to the agent.
- The operating system's keychain is one more source behind that interface (`credentials.keychain`), for a server on the operator's own machine. It is reached through the platform's own command (`security`, Windows PowerShell, `secret-tool`), with the secret on standard input and output and never in an argument, so no native module is needed. Nothing touches a keychain unless a configuration names an entry.
- A credential that cannot be provided is a tool error with a fixed message. What a provider reports or throws is never shown.
- `oauth2-client-credentials`, and `oauth2-jwt-bearer` with it, is a provider that makes a request of its own, to the token endpoint. It sends it through the same outbound HTTP boundary as upstream requests, so the private-network rule and the time limit are the same, and it follows no redirect. It holds one token in memory, shares one token request between concurrent calls, and gives the executor a closed reason when no token is given: a status code with an error code from a fixed list, a transport error code, or "not a token". Nothing else the token endpoint answers leaves the provider.
- Separate MCP client authentication from authentication to the upstream API.
- Never pass an MCP access token upstream as an API credential.
- Do not log authorization headers, raw secrets, or full request/response bodies by default.

### NTLM and Kerberos

Neither is built, and neither is planned. Both sign in a connection, and Instant MCP opens one for each request and shares none between callers. NTLM is being retired by Microsoft. Kerberos needs the system's tickets, through a native module this package does not have. For such a service, turn on Basic over HTTPS or Digest, or put a gateway in front of it that holds the Windows identity. The reasons, and when to look again, are in [`specs/317-http-digest`](../specs/317-http-digest/spec.md#ntlm-and-kerberos-are-not-built).

## Safety boundaries

- Validate configured API origins and reject private, loopback, link-local, and cloud metadata destinations by default. Provide documented operator controls for legitimate private APIs.
- Revalidate DNS and redirects when importing descriptions or calling upstream APIs to reduce server-side request forgery risk.
- Do not allow tool arguments to alter the upstream host or protocol.
- MCP annotations are descriptive hints; runtime policy is authoritative for writes and other sensitive operations.
- Treat API descriptions and generated tool metadata as untrusted input. Validate them before adding tools to a catalog.
- Over HTTP, check the `Host` and `Origin` headers of every request to block DNS rebinding from a browser, and bound the request body size and the request time.
- Over HTTP, answer cross-origin requests from a browser (CORS) on `/mcp` only for the origins listed in `server.cors.allowedOrigins`; by default for none.

## Runtime and deployment

- Build a TypeScript runtime on the official [MCP TypeScript SDK](https://ts.sdk.modelcontextprotocol.io/v2/).
- Keep the execution core independent of documentation, user interface, and cloud-provider-specific services.
- Use stdio for local agent installation and Streamable HTTP for container hosting.
- Keep HTTP handling stateless where practical so operator-managed replicas can scale horizontally; use external providers only when shared state is needed. The Streamable HTTP transport builds an MCP server per request, keeps no session, and answers `GET /healthz` without contacting the upstream API.
- Without inbound authentication the Streamable HTTP transport binds only to a loopback address. An unauthenticated server that holds an upstream credential must not be reachable from a network, so the only way to listen on another address is to configure inbound authentication.
- Inbound authentication (`server.auth`) is checked on every request to `/mcp` before the body is read, behind one small interface (`InboundAuthenticator`) with three implementations (the third is the built-in authorization server's own check, for per-person sign-in: a token it signed, for a sign-in that still stands in the store). `bearer` is a shared token read from the environment and compared in constant time; it identifies the deployment, not a person. `oauth` validates access tokens from an authorization server the operator names. Shared tokens can be accepted beside `oauth` and `upstream` (`server.auth.tokens.env`): they are looked for first, so their callers do not depend on the identity provider being reachable. Neither credential is ever forwarded upstream. A rule that depends on the tool (`server.auth.writeScopes`) cannot be checked there, because the tool is named in the body. The authenticator decides it from the token and hands the transport the challenge to send; the transport sends it, as a `403`, once the body is parsed and names a write tool, before an MCP server is built. The MCP server applies the same rule where the call runs.
- For OAuth, Instant MCP is a resource server only. It serves protected resource metadata (RFC 9728) and validates JWT access tokens (signature against the issuer's published keys, issuer, expiry, audience, the claims `server.auth.allow` names, required scopes). It does not sign people in, register clients, or issue tokens, so it holds no passwords, user store, or signing keys. The issuer's metadata and keys are fetched with the same bounded, address-checked HTTP client as upstream requests.
- Treat the OCI container as the first self-hosting contract. Add serverless adapters only after validating protocol streaming, authentication, and platform limits.
- AWS Lambda is the one serverless adapter (`src/lambda`, the package's `instant-mcp/lambda` entry; [`specs/038-lambda-adapter`](../specs/038-lambda-adapter/spec.md) records the validation). It is outside the core: it turns a function URL or API Gateway HTTP API event into a web-standard `Request`, hands it to the HTTP transport's handler, and turns the `Response` back. The handler makes every check once, for `node:http` and for a web-standard request alike (`McpRequestHandler` in `src/transport/http.ts`), so a rule added there holds in a function too. No stream is needed: every response is one JSON document. A function has no loopback address, so inbound authentication is required, and the adapter does not start without it. The description is a file in the function's package, pinned by its hash, and nothing is downloaded or written.

## Initial non-goals

- Running arbitrary user code as a runtime extension
- Supporting every cloud deployment target with a custom integration
- Automatic write access to every discovered endpoint
- Caching every API response by default
- A broad extension marketplace before the core contracts stabilize
