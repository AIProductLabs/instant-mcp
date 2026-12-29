# Roadmap

This roadmap covers the public open-source utility. It is a sequence of validation steps, not a commitment to support every target at once.

Each item is marked **Shipped** (in a release; the [changelog](../CHANGELOG.md) says which), **Planned** (has an issue), or **Not built**. The README's [status table](../README.md#what-works-today-and-what-is-planned) is the short version.

## 0. Repository foundation

- Publish the project under the AI Product Labs GitHub organization.
- Use Apache 2.0 and provide a clear security reporting path.
- Keep documentation source in the repository and publish it with GitHub Pages when repository access is available.
- Agree on the configuration schema and internal provider contracts before adding multiple runtime modes.

## 1. Local runtime

- **Shipped:** TypeScript CLI with `validate`, `serve`, `init`, `fetch`, `refresh`, and `token` commands
- **Shipped:** `install` and `uninstall`: write the server entry into the configuration of Claude Desktop, Claude Code, Cursor, or VS Code
- **Shipped:** `connect`: print the steps to add a server to each client, over stdio or by URL, and a [table of clients](clients.md) with what was verified and when
- **Shipped:** Local configuration file and environment-variable loading
- **Shipped:** OpenAPI import from a local file, and `fetch`/`refresh` to download a description and pin it by hash
- **Shipped:** `init`, which creates a configuration from an API URL
- **Shipped:** `serve --api`, which runs from an API URL with no configuration file: read operations only, the description pinned in a per-user cache
- **Shipped:** Operation selection and generated tool schemas
- **Shipped:** `serve --log-file` and `stats`: a local report of which allowlisted operations an agent calls, which it never calls, and what it asked for that is not exposed ([#54](https://github.com/AIProductLabs/instant-mcp/issues/54)). It suggests and never changes the allowlist; no usage data is sent anywhere.
- **Shipped:** MCP stdio transport
- **Shipped:** Argument validation and bounded upstream HTTP execution
- **Shipped:** Per-operation policy with writes disabled until explicitly enabled
- **Not built:** `inspect` and `test` commands. Earlier versions of this roadmap listed them; they do not exist. `validate` lists the tools a configuration exposes, and [Check a configuration](how-to/check-a-configuration.md) shows how to try a tool call by hand.
- **Shipped:** No-op cache default and an internal interface for cache providers. Nothing is cached: no cache implementation exists and the configuration has no cache setting.

The first release includes the execution MCP server. An agent-facing builder MCP is optional and off by default: `serve --manage` (after 0.5.0) adds it to a local server over stdio, reusing the CLI's validation and policy paths ([Add an API from inside the chat](how-to/add-an-api-from-chat.md)). The hosted form, one server to which APIs are added from Claude on the web or ChatGPT, is not built.

## 2. Portable self-hosted runtime

- **Shipped:** Streamable HTTP transport (`serve --transport http`) and the `/healthz` health endpoint
- **Shipped:** Inbound authentication for the HTTP transport: a bearer token, or OAuth access tokens from your identity provider
- **Shipped:** One OCI container image, `ghcr.io/aiproductlabs/instant-mcp`, for `linux/amd64` and `linux/arm64`, with the same runtime configuration model. It is published with each release, starting with the first release after 0.3.0. See [Run with Docker](how-to/run-with-docker.md).
- **Shipped:** The API token in the operating system's keychain in place of an environment variable, for a server on your own machine: `credentials.keychain`, and the `secret` command to store, delete and list ([#49](https://github.com/AIProductLabs/instant-mcp/issues/49)). See [Keep an API token in the keychain](how-to/keep-a-token-in-the-keychain.md).
- **Shipped:** OAuth client credentials for the upstream API: `credentials.type: oauth2-client-credentials` obtains a short-lived access token and renews it ([#41](https://github.com/AIProductLabs/instant-mcp/issues/41)). See [Call an API that issues short-lived tokens](how-to/use-oauth-client-credentials.md).
- **Specified, awaiting a decision:** One account's OAuth sign-in for the upstream API, kept and renewed: from a refresh token you give, or from `instant-mcp auth login` ([#316](https://github.com/AIProductLabs/instant-mcp/issues/316), [`specs/316-account-refresh-token`](../specs/316-account-refresh-token/spec.md)). Every caller acts as that account; per-person sign-in is below.
- **Shipped:** A username and password for the upstream API, sent as HTTP Basic: `credentials.type: basic` ([#265](https://github.com/AIProductLabs/instant-mcp/issues/265)). See [Username and password](configuration.md#username-and-password).
- **Shipped:** An API key in the query, for an API that takes it nowhere else: `credentials.type: query`, never a default ([#266](https://github.com/AIProductLabs/instant-mcp/issues/266)). See [A key in the query](configuration.md#a-key-in-the-query).
- **Shipped:** Cookie parameters, the remaining OpenAPI parameter styles, and an API key in a cookie: `credentials.type: cookie` ([#309](https://github.com/AIProductLabs/instant-mcp/issues/309)). See [Parameters](configuration.md#parameters) and [A secret in a cookie](configuration.md#a-secret-in-a-cookie).
- **Shipped, in no release yet:** Request schemas that contain themselves, such as nested filters, trees, and the message of Gmail's `messages.send` ([#310](https://github.com/AIProductLabs/instant-mcp/issues/310), [`specs/310-recursive-schemas`](../specs/310-recursive-schemas/spec.md)). See [Schemas that contain themselves](configuration.md#schemas-that-contain-themselves).
- **Shipped:** An encrypted local store for the secrets a credential obtains while the server runs, with the `store` command to make a key, list records, replace the key and delete one owner's records ([#135](https://github.com/AIProductLabs/instant-mcp/issues/135)). No credential type writes to it yet. See [Keep secrets between restarts](how-to/keep-secrets-between-restarts.md).
- **Preview:** Each person calls the upstream API as themselves, in place of one credential for the whole deployment ([#136](https://github.com/AIProductLabs/instant-mcp/issues/136)). Specified in [`specs/136-per-person-upstream`](../specs/136-per-person-upstream/spec.md) and being built in steps. So far the configuration is read and checked (`server.auth.type: upstream`, `credentials.type: person`; see [Per-person sign-in](configuration.md#per-person-sign-in)), and what the mode keeps has its place in the encrypted store, with `instant-mcp auth list`, `remove` and `rotate-key` to look after it ([What per-person sign-in keeps](configuration.md#what-per-person-sign-in-keeps)); and the OAuth client of the API's provider and the credential that sends each person's own token, renewed before it expires, are written and tested against an offline provider ([`specs/184-upstream-client`](../specs/184-upstream-client/spec.md)). `instant-mcp serve` now serves the mode: a built-in authorization server with a consent page at every sign-in, Client ID Metadata Documents and pre-registered clients, and no Dynamic Client Registration ([`specs/185-authorization-server`](../specs/185-authorization-server/spec.md); [What `serve` does in this mode](configuration.md#what-serve-does-in-this-mode)). The guide is [Let each person call the API as themselves](how-to/call-the-api-as-each-person.md), with GitHub and Google as worked examples, each run against the provider's real endpoints as far as that goes without an account there ([`specs/186-per-person-guide`](../specs/186-per-person-guide/spec.md)). Still to do before it leaves preview: a person signing in at GitHub and at Google, and the MCP clients people use ([#186](https://github.com/AIProductLabs/instant-mcp/issues/186)).
- **Shipped:** Mounted configuration and container secret guidance, in [Run with Docker](how-to/run-with-docker.md)
- **Shipped:** Starting a server from environment variables alone, with no configuration file, and `instant-mcp env` to print them for an existing read-only configuration ([#35](https://github.com/AIProductLabs/instant-mcp/issues/35))
- **Not built:** Optional in-memory cache for development; documented cache adapter contract
- **Shipped:** Example Docker Compose deployment, in [`examples/docker/`](../examples/docker/README.md)

## 3. Self-hosting guidance

- **Shipped, not yet verified on the host:** [Deploy to a host](deploy.md): what every deployment needs, and a recipe for Fly.io in [`deploy/fly/`](../deploy/fly/README.md) ([#37](https://github.com/AIProductLabs/instant-mcp/issues/37)). The recipe has not yet been run against a Fly.io account.
- **Shipped, not yet verified on the host:** An AWS Lambda function, behind a function URL or an API Gateway HTTP API: the `instant-mcp/lambda` entry and a recipe in [`deploy/lambda/`](../deploy/lambda/README.md) ([#38](https://github.com/AIProductLabs/instant-mcp/issues/38)). It was run in Lambda's runtime image on a developer machine; it has not yet been deployed to an AWS account.
- **Not built:** Recipes for other hosts, added on demand
- Optional Redis/Valkey adapter and multi-replica configuration
- Documented telemetry, limits, and secret-provider integration points

## 4. Additional API description formats

- **Shipped:** Swagger 2.0 (OpenAPI 2.0), next to OpenAPI 3.0 and 3.1. A 2.0 document is read into the same normalized operations, so the catalog, the policy and the executor are the same for all three. See [Swagger 2.0 descriptions](configuration.md#swagger-20-descriptions).

- **Shipped, in no release yet:** OpenAPI 3.2: the `QUERY` method, `additionalOperations`, a whole-query parameter and `$self`; the rest is named in a warning ([#311](https://github.com/AIProductLabs/instant-mcp/issues/311), [`specs/311-openapi-32`](../specs/311-openapi-32/spec.md)). See [OpenAPI 3.2 descriptions](configuration.md#openapi-32-descriptions).
- **Shipped, in no release yet:** An existing MCP server as the upstream, in place of an API description: the same allowlist, writes off unless allowed, and tool definitions pinned by hash so that one that changes after approval is not served ([#137](https://github.com/AIProductLabs/instant-mcp/issues/137)). Specified in [`specs/137-mcp-upstream`](../specs/137-mcp-upstream/spec.md) and built in five steps: the catalog and the runtime handle an operation that has no method and no path ([`specs/176-operation-kind`](../specs/176-operation-kind/spec.md)); there is a client for an upstream MCP server, tested against a local one ([`specs/177-mcp-upstream-client`](../specs/177-mcp-upstream-client/spec.md)); and an MCP server can be configured with `api.mcp`, its tool definitions saved as a snapshot and pinned, with `init --mcp`, `operations --mcp`, `refresh` and `validate` ([`specs/178-mcp-snapshot-config`](../specs/178-mcp-snapshot-config/spec.md)). `serve` calls the listed tools, and refuses one whose definition changed after it was pinned ([`specs/179-mcp-calls`](../specs/179-mcp-calls/spec.md)). The guide is [Use an MCP server as the upstream](how-to/use-an-mcp-server.md). On 2026-12-11 it was run by hand against five public MCP servers, none of which needs a credential; a server with a token, a write, and an MCP client in front have not been run ([`specs/180-mcp-upstream-docs`](../specs/180-mcp-upstream-docs/spec.md)). Not built: a stdio server as the upstream, several servers in one configuration, resources and prompts, structured results, and servers that ask each person to sign in.

Not built: the formats below.

- **Shipped, in no release yet:** `instant-mcp import postman <file>`: a Postman collection written once as an OpenAPI file, with guessed schemas marked for review ([#270](https://github.com/AIProductLabs/instant-mcp/issues/270), [`specs/270-import-postman`](../specs/270-import-postman/spec.md)). On 2026-12-28 Postman's Echo collection was imported and served.
- **Being built:** the same import for other formats, one at a time ([#319](https://github.com/AIProductLabs/instant-mcp/issues/319), [`specs/319-more-imports`](../specs/319-more-imports/spec.md)). `instant-mcp import curl <file>` is built: one curl command, parsed and never run. Insomnia, Bruno and HAR files come next.
- **Specified, awaiting a decision:** Google Discovery documents first, then GraphQL with queries and mutations the operator wrote, then an import of Postman collections ([#209](https://github.com/AIProductLabs/instant-mcp/issues/209)). [`specs/209-more-sources`](../specs/209-more-sources/spec.md) has the design of the first two and the order for OData, Arazzo, gRPC and others.
- **Being built:** GraphQL with named operations. The kind, `api.graphql`, the pinned schema snapshot and the operator's document, validated at load, with `init --graphql`, `operations --graphql`, `refresh` and `validate` ([#228](https://github.com/AIProductLabs/instant-mcp/issues/228), [`specs/228-graphql-kind`](../specs/228-graphql-kind/spec.md)), and calls: one `POST` of the operator's operation with the agent's variables, `errors` reported as an error, shaping, search and `stats` ([#230](https://github.com/AIProductLabs/instant-mcp/issues/230), [`specs/230-graphql-calls`](../specs/230-graphql-calls/spec.md)). The guide and the run by hand against a real endpoint come next.
- **Being built:** An HTTP call described by hand in the configuration, for an API that publishes no description ([#269](https://github.com/AIProductLabs/instant-mcp/issues/269), [`specs/269-describe-by-hand`](../specs/269-describe-by-hand/spec.md)). JSON and form bodies are built ([#289](https://github.com/AIProductLabs/instant-mcp/issues/289), [`specs/289-describe-http-call`](../specs/289-describe-http-call/spec.md)); the guide is [Describe an API that has no description](how-to/describe-an-api-by-hand.md). XML bodies are built too ([#290](https://github.com/AIProductLabs/instant-mcp/issues/290), [`specs/290-xml-bodies`](../specs/290-xml-bodies/spec.md)). XML answers can be turned into JSON ([#291](https://github.com/AIProductLabs/instant-mcp/issues/291), [`specs/291-xml-answers`](../specs/291-xml-answers/spec.md)). A body that is one text or one file can be sent ([#308](https://github.com/AIProductLabs/instant-mcp/issues/308), [`specs/308-single-body`](../specs/308-single-body/spec.md)).
- **Shipped, in no release yet:** An image, a PDF or another file in an answer, for the operations and types the operator lists, and Google's `alt=media` ([#307](https://github.com/AIProductLabs/instant-mcp/issues/307), [`specs/307-files-in-answers`](../specs/307-files-in-answers/spec.md)).
- **Shipped, in no release yet:** Response headers the operator lists, such as `Link`, for the next page of a list ([#306](https://github.com/AIProductLabs/instant-mcp/issues/306), [`specs/306-response-headers`](../specs/306-response-headers/spec.md)).
- **Shipped, in no release yet:** An answer that arrives as a stream, server-sent events or one JSON value per line, read up to a limit and returned as a JSON list ([#312](https://github.com/AIProductLabs/instant-mcp/issues/312), [`specs/312-streamed-answers`](../specs/312-streamed-answers/spec.md)). Subscriptions that stay open are not part of it.
- **Being built:** SOAP services from a WSDL 1.1 file, as a kind of their own with document/literal messages ([#271](https://github.com/AIProductLabs/instant-mcp/issues/271), [`specs/271-soap-wsdl`](../specs/271-soap-wsdl/spec.md)). The kind, `api.soap`, the pinned snapshot of the WSDL and its files, and the input schema made from its XSD, with `init --wsdl`, `operations --wsdl`, `refresh` and `validate`, are built ([#302](https://github.com/AIProductLabs/instant-mcp/issues/302), [`specs/302-soap-snapshot`](../specs/302-soap-snapshot/spec.md)). **Calls are not built, and `serve` refuses the configuration**; they come next, with the guide, and username tokens after them. One SOAP call can be written by hand today.
- **Specified, awaiting a decision:** gRPC services, unary calls ([#272](https://github.com/AIProductLabs/instant-mcp/issues/272), [`specs/272-grpc-unary`](../specs/272-grpc-unary/spec.md)). The recommendation is not to build a gRPC client now: a service that speaks the Connect protocol, or has a gateway in front, works today. The guide is [Use a gRPC service](how-to/use-a-grpc-service.md).
- Add a format when it can be validated, represented in the common configuration model, and maintained without weakening safety controls

## First milestone

Prove one complete path: configure an OpenAPI file, expose selected tools over stdio, and call a reachable API through an MCP client. This establishes the core utility before adding additional formats or deployment adapters.

**Shipped** in 0.1.0. [Getting started](getting-started.md) walks through that path.
