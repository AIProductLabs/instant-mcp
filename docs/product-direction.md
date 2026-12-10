# Product direction

## Purpose

Instant MCP is a shared, reusable utility for turning an API a user can access into a controlled set of tools an MCP-compatible agent can discover and call. It combines an operator-facing CLI with an MCP runtime and a portable configuration model.

The project should remain approachable to developers and technically curious users. Setup should be explicit, documented, and usable from a local machine or an environment operated by the user.

## Supported operating models

| Mode | Configuration | Role |
| --- | --- | --- |
| Local process | Config file and environment variables | Runs beside an agent over stdio |
| Local container | Mounted config and environment variables | Provides repeatable local isolation |
| Self-hosted container | Operator-managed config and secrets | Portable deployment on an OCI-compatible platform |
| Serverless function | Platform environment and secret store | An adapter for AWS Lambda (`instant-mcp/lambda`), behind a function URL or an API Gateway HTTP API. Other platforms are not built |

The OCI container is the portability baseline. Deployment recipes can be added when useful; provider-specific integrations are not required for the core utility.

## Operator interface and agent interface

The CLI and MCP server are complementary interfaces to the same runtime:

- **CLI:** operator-facing commands: `init`, `validate`, `serve`, `fetch`, `refresh`, `token`, `install`, and `uninstall`. It manages local configuration, diagnostics, and process lifecycle. Separate `inspect` and `test` commands were considered and are not built: `validate` lists the tools a configuration exposes, and a tool call is tried by hand through `serve`.
- **Execution MCP:** serves selected API operations to an agent. Locally it uses stdio; a self-hosted container can use Streamable HTTP.
- **Builder MCP (optional):** lets an agent inspect an API description and draft configuration. Any proposal must go through the same validation and policy checks as CLI-created configuration. Built for a local server as `serve --manage`: the agent proposes read operations and a person approves; the hosted form is not built.

## Initial scope

1. Load an OpenAPI description supplied as a local file.
2. Validate and normalize its operations into a runtime tool catalog.
3. Let the operator select which operations are exposed.
4. Generate MCP tool definitions from the selected operations.
5. Validate tool arguments and proxy requests to the configured API origin.
6. Support local stdio first, then a Streamable HTTP container mode.
7. Keep credentials in environment variables or an operator-managed secret mechanism; never emit them in tool output or logs.
8. Make writes and result caching explicit opt-ins.
9. Provide CLI commands to initialize, validate, and serve the configuration.

OpenAPI is the initial input format because it provides a structured description that can be validated. Other API description formats may be considered when they address clear user needs and fit the same configuration and runtime model.

## Extensibility

Keep boundaries small and implementation-neutral where different environments need different providers. Initial examples include configuration, API descriptions, credentials, transports, outbound HTTP, authorization policy, caching, and telemetry. Start with internal interfaces and document public extension points only after multiple implementations establish a stable contract.

Optional capabilities should have useful defaults. For example, caching is disabled by default, and the runtime should work without an external cache service.
