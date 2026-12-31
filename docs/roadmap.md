# Roadmap

This roadmap covers the public open-source utility. It is a sequence of validation steps, not a commitment to support every target at once.

Each item is marked **Shipped** (in a release; the entry or the [changelog](../CHANGELOG.md) says which), **Preview** (in a release, and not yet tried in full against real services), **Planned** (has an issue), or **Not built**. An entry that says "in releases after X.Y.Z" is newer than that version. The README's [status table](../README.md#what-works-today-and-what-is-planned) is the short version.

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

The first release includes the execution MCP server. An agent-facing builder MCP is optional and off by default: `serve --manage` (since 0.6.0) adds it to a local server over stdio, reusing the CLI's validation and policy paths ([Add an API from inside the chat](how-to/add-an-api-from-chat.md)). The hosted form, one server to which APIs are added from Claude on the web or ChatGPT, is not built.

## 2. Portable self-hosted runtime

- **Shipped:** Streamable HTTP transport (`serve --transport http`) and the `/healthz` health endpoint
- **Shipped:** Inbound authentication for the HTTP transport: a bearer token, or OAuth access tokens from your identity provider
- **Shipped in 0.4.0:** One OCI container image, `ghcr.io/aiproductlabs/instant-mcp`, for `linux/amd64` and `linux/arm64`, published with each release. See [Run with Docker](how-to/run-with-docker.md).
- **Shipped in 0.6.0:** The API token in the operating system's keychain ([#49](https://github.com/AIProductLabs/instant-mcp/issues/49)). See [Keep an API token in the keychain](how-to/keep-a-token-in-the-keychain.md).
- **Shipped in 0.6.0:** OAuth client credentials for the upstream API ([#41](https://github.com/AIProductLabs/instant-mcp/issues/41)). See [Call an API that issues short-lived tokens](how-to/use-oauth-client-credentials.md).
- **Preview:** One account's OAuth sign-in for the upstream API, kept and renewed: from a refresh token since 0.21.0, and from `instant-mcp auth login` since 0.22.0 ([#316](https://github.com/AIProductLabs/instant-mcp/issues/316)). Tested against an offline provider, not yet run against a real one ([#351](https://github.com/AIProductLabs/instant-mcp/issues/351)). See [Call the API as one account that signs in](how-to/sign-in-as-one-account.md).
- **Preview:** Signing in with a private key, since 0.22.0: `signed-jwt`, `oauth2-jwt-bearer` and `private_key_jwt` ([#314](https://github.com/AIProductLabs/instant-mcp/issues/314)). Tested against offline servers; Google and App Store Connect were reached with a made-up account only, so no real provider has accepted a token yet. See [Call an API that wants a token signed with a private key](how-to/sign-in-with-a-private-key.md).
- **Shipped in 0.22.0:** Signing in through an API's own login call ([#315](https://github.com/AIProductLabs/instant-mcp/issues/315)). See [Call an API that you sign in to with a password](how-to/sign-in-with-a-login-call.md).
- **Shipped in 0.15.0:** A username and password for the upstream API, sent as HTTP Basic ([#265](https://github.com/AIProductLabs/instant-mcp/issues/265)). See [Username and password](configuration.md#username-and-password).
- **Shipped in 0.22.0:** HTTP Digest for the upstream API ([#317](https://github.com/AIProductLabs/instant-mcp/issues/317)). See [HTTP Digest](configuration.md#http-digest). NTLM and Kerberos are [not planned](architecture.md#ntlm-and-kerberos).
- **Preview:** Signed requests for AWS (Signature Version 4), in releases after 0.24.0: `aws-sigv4` ([#380](https://github.com/AIProductLabs/instant-mcp/issues/380)). Tested with AWS's published cases and against emulators; AWS itself has not accepted a request yet. Keys from a file that something else renews are the second step. See [Call an AWS service](how-to/call-an-aws-service.md).
- **Shipped in 0.15.0:** An API key in the query, for an API that takes it nowhere else ([#266](https://github.com/AIProductLabs/instant-mcp/issues/266)). See [A key in the query](configuration.md#a-key-in-the-query).
- **Shipped in 0.18.0:** Cookie parameters, the remaining OpenAPI parameter styles, and an API key in a cookie ([#309](https://github.com/AIProductLabs/instant-mcp/issues/309)). See [Parameters](configuration.md#parameters) and [A secret in a cookie](configuration.md#a-secret-in-a-cookie).
- **Shipped in 0.19.0:** Request schemas that contain themselves, such as nested filters and trees ([#310](https://github.com/AIProductLabs/instant-mcp/issues/310)). See [Schemas that contain themselves](configuration.md#schemas-that-contain-themselves).
- **Shipped in 0.21.0:** Operations with a very large request schema, such as Notion's `POST /v1/pages` ([#344](https://github.com/AIProductLabs/instant-mcp/issues/344)). See [Very large schemas](configuration.md#very-large-schemas).
- **Shipped in 0.6.0:** An encrypted local store for the secrets a credential obtains while the server runs ([#135](https://github.com/AIProductLabs/instant-mcp/issues/135)). Per-person sign-in and one account's sign-in keep their tokens in it. See [Keep secrets between restarts](how-to/keep-secrets-between-restarts.md).
- **Preview:** Each person calls the upstream API as themselves, in place of one credential for the whole deployment, since 0.8.0 ([#136](https://github.com/AIProductLabs/instant-mcp/issues/136)). Tested against an offline provider; the GitHub and Google examples were run against the real endpoints as far as that goes without an account there. Still to do before it leaves preview: a person signing in at GitHub and at Google, and the MCP clients people use ([#186](https://github.com/AIProductLabs/instant-mcp/issues/186)). See [Let each person call the API as themselves](how-to/call-the-api-as-each-person.md).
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

- **Shipped in 0.4.0:** Swagger 2.0 (OpenAPI 2.0). See [Swagger 2.0 descriptions](configuration.md#swagger-20-descriptions).
- **Shipped in 0.20.0:** OpenAPI 3.2 ([#311](https://github.com/AIProductLabs/instant-mcp/issues/311)). See [OpenAPI 3.2 descriptions](configuration.md#openapi-32-descriptions).
- **Shipped in 0.8.0:** An existing MCP server as the upstream, in place of an API description ([#137](https://github.com/AIProductLabs/instant-mcp/issues/137)). On 2026-12-11 it was run by hand against five public MCP servers, none of which needs a credential; a server with a token, a write, and an MCP client in front have not been run. Not built: a stdio server as the upstream, several servers in one configuration, resources and prompts, structured results, and servers that ask each person to sign in. See [Use an MCP server as the upstream](how-to/use-an-mcp-server.md).
- **Shipped in 0.15.0:** `instant-mcp import postman`, which writes an OpenAPI file from a Postman collection, to review ([#270](https://github.com/AIProductLabs/instant-mcp/issues/270)). See [Import a Postman collection](how-to/import-a-postman-collection.md).
- **Shipped:** The same import for [a curl command](how-to/import-a-curl-command.md), [an Insomnia export](how-to/import-an-insomnia-export.md) and [a Bruno collection](how-to/import-a-bruno-collection.md) in 0.20.0, and for [a HAR file](how-to/import-a-har-file.md) in 0.21.0 ([#319](https://github.com/AIProductLabs/instant-mcp/issues/319)).
- **Shipped in 0.11.0:** Google Discovery documents ([#227](https://github.com/AIProductLabs/instant-mcp/issues/227)). See [Use a Google API](how-to/use-a-google-api.md), which says what has not been run with a real token.
- **Planned:** OData ([#273](https://github.com/AIProductLabs/instant-mcp/issues/273)), JSON-RPC ([#274](https://github.com/AIProductLabs/instant-mcp/issues/274)) and XML-RPC ([#318](https://github.com/AIProductLabs/instant-mcp/issues/318)). The list and the order are in [#278](https://github.com/AIProductLabs/instant-mcp/issues/278).
- **Shipped in 0.11.0:** GraphQL with operations the operator wrote ([#228](https://github.com/AIProductLabs/instant-mcp/issues/228), [#230](https://github.com/AIProductLabs/instant-mcp/issues/230)). See [the configuration reference](configuration.md#a-graphql-endpoint-as-the-upstream). There is no guide yet, and no run by hand against a real endpoint is recorded.
- **Shipped in 0.15.0:** An HTTP call described by hand in the configuration, for an API that publishes no description ([#269](https://github.com/AIProductLabs/instant-mcp/issues/269)). XML bodies and XML answers as JSON are in 0.16.0, and a body that is one text or one file in 0.18.0. See [Describe an API that has no description](how-to/describe-an-api-by-hand.md).
- **Shipped in 0.18.0:** An image, a PDF or another file in an answer ([#307](https://github.com/AIProductLabs/instant-mcp/issues/307)). See [Return an image or a file](how-to/return-a-file.md).
- **Shipped in 0.18.0:** Response headers the operator lists, such as `Link` ([#306](https://github.com/AIProductLabs/instant-mcp/issues/306)). See [Let the agent read the next page](how-to/follow-pages.md).
- **Shipped in 0.19.0:** An answer that arrives as a stream, read up to a limit ([#312](https://github.com/AIProductLabs/instant-mcp/issues/312)). Subscriptions that stay open are not part of it. See [Read an answer that arrives as a stream](how-to/read-a-stream.md).
- **Shipped in 0.23.0:** `wait`, for operations that finish later, such as exports ([#366](https://github.com/AIProductLabs/instant-mcp/issues/366)). `continuesIn`, with which the start names the next call, is in releases after 0.23.0 ([#367](https://github.com/AIProductLabs/instant-mcp/issues/367)). See [Wait for work that finishes later](how-to/wait-for-work.md).
- **Shipped in 0.21.0:** SOAP services from a WSDL 1.1 file ([#271](https://github.com/AIProductLabs/instant-mcp/issues/271)). The WS-Security username token and the headers a service defines itself are in 0.22.0. See [Use a SOAP service](how-to/use-a-soap-service.md).
- **Not built:** A gRPC client ([#272](https://github.com/AIProductLabs/instant-mcp/issues/272)). [The specification](../specs/272-grpc-unary/spec.md) recommends against one until someone names a service that needs it: a service that speaks the Connect protocol, or has a gateway in front, works today. See [Use a gRPC service](how-to/use-a-grpc-service.md).
- **Not built:** WebSocket, webhook and message queue APIs ([#321](https://github.com/AIProductLabs/instant-mcp/issues/321)). [The specification](../specs/321-event-apis/spec.md) recommends no new connection type until someone names an API that needs one: a broker with an HTTP interface, such as RabbitMQ, a REST proxy for Kafka or EMQX for MQTT, works today with calls described by hand. See [Use a message queue](how-to/use-a-message-queue.md). Amazon SQS and AWS IoT Core work with [signed requests](how-to/call-an-aws-service.md), in releases after 0.24.0. The specification recommends against receiving webhooks.
- **Not built:** Signed requests for schemes other than AWS's ([#276](https://github.com/AIProductLabs/instant-mcp/issues/276)). A general form for HMAC schemes is designed in [the specification](../specs/276-signed-requests/spec.md) and waits until someone names an API that needs one.
- **Documented, not read directly:** RAML, API Blueprint, WADL, TypeSpec and Smithy, each converted to OpenAPI once with a separate tool ([#320](https://github.com/AIProductLabs/instant-mcp/issues/320)). The guide is [Use an API described in RAML, API Blueprint, WADL, TypeSpec or Smithy](how-to/convert-another-format.md).
- Add a format when it can be validated, represented in the common configuration model, and maintained without weakening safety controls

## First milestone

Prove one complete path: configure an OpenAPI file, expose selected tools over stdio, and call a reachable API through an MCP client. This establishes the core utility before adding additional formats or deployment adapters.

**Shipped** in 0.1.0. [Getting started](getting-started.md) walks through that path.
