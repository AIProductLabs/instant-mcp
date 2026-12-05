# Roadmap

This roadmap covers the public open-source utility. It is a sequence of validation steps, not a commitment to support every target at once.

## 0. Repository foundation

- Publish the project under the AI Product Labs GitHub organization.
- Use Apache 2.0 and provide a clear security reporting path.
- Keep documentation source in the repository and publish it with GitHub Pages when repository access is available.
- Agree on the configuration schema and internal provider contracts before adding multiple runtime modes.

## 1. Local runtime

- TypeScript CLI with `init`, `inspect`, `validate`, `test`, and `serve` commands
- Local configuration file and environment-variable loading
- OpenAPI import from a local file
- Operation selection and generated tool schemas
- MCP stdio transport
- Argument validation and bounded upstream HTTP execution
- Per-operation policy with writes disabled until explicitly enabled
- No-op cache default and an interface for cache providers

The first release includes the execution MCP server. An agent-facing builder MCP remains optional; it should reuse the CLI's validation and policy paths.

## 2. Portable self-hosted runtime

- One OCI container image with the same runtime configuration model
- Streamable HTTP transport and health endpoint
- Mounted configuration, environment variables, and container secret guidance
- Optional in-memory cache for development; documented cache adapter contract
- Example Docker Compose deployment

## 3. Self-hosting guidance

- Generic container deployment guide
- Provider-specific examples based on community and operator demand
- Optional Redis/Valkey adapter and multi-replica configuration
- Documented telemetry, limits, and secret-provider integration points

## 4. Additional API description formats

- Evaluate GraphQL introspection, Postman collections, and other structured API descriptions
- Add a format when it can be validated, represented in the common configuration model, and maintained without weakening safety controls

## First milestone

Prove one complete path: configure an OpenAPI file, expose selected tools over stdio, and call a reachable API through an MCP client. This establishes the core utility before adding additional formats or deployment adapters.
