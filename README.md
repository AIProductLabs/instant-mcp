# Instant MCP

Instant MCP is an open-source CLI and runtime for turning configured APIs into tools that MCP-compatible agents can discover and call. It is a shared, reusable utility for developers and technical users who want to connect an agent to an API they can access.

The project is designed to run locally beside an agent and in operator-managed environments. Configuration is explicit and portable, so the same API connection can be inspected, validated, and served across supported deployment modes.

## Product direction

- **CLI for operators:** initialize, inspect, validate, test, and run configurations from the command line.
- **MCP for agents:** connect the runtime to a local agent over stdio or to a remote-capable client through Streamable HTTP.
- **Self-hostable:** use the same runtime configuration in a Docker container and deploy it on a container platform of choice.
- **Spec-led:** start from OpenAPI descriptions and expose selected operations as tools.
- **Safe by configuration:** make exposed operations explicit; keep write access and result caching opt-in.
- **Reusable by design:** keep runtime capabilities behind small interfaces so operators can adapt configuration, credentials, caching, and telemetry to their environment.

## Quick start

Instant MCP is on npm as [`instant-mcp`](https://www.npmjs.com/package/instant-mcp). With Node.js 22.12 or later, there is nothing to build:

```sh
npx instant-mcp --help
npx instant-mcp validate --config /path/to/instant-mcp.yaml
```

An MCP client starts the server with the same package:

```json
{
  "mcpServers": {
    "my-api": {
      "command": "npx",
      "args": ["-y", "instant-mcp", "serve", "--config", "/path/to/instant-mcp.yaml"]
    }
  }
}
```

**Start here:** [Getting started](docs/getting-started.md) takes you from an empty machine to an agent calling the US National Weather Service API, and has an offline example that runs entirely on your machine.

## Project status

Early. `instant-mcp validate` and `instant-mcp serve` load a [configuration file](docs/configuration.md) and a local OpenAPI 3.0 or 3.1 document, and serve the allowlisted operations as MCP tools over stdio. `instant-mcp fetch` downloads a description and prints its hash, and `instant-mcp refresh` shows what changed upstream; the description is [pinned by hash](docs/configuration.md#downloading-and-pinning-a-description) and is never downloaded while serving. Releases are listed in the [changelog](CHANGELOG.md); until 1.0 the configuration schema may still change. Streamable HTTP, the container image, and the other CLI commands are planned; see [the roadmap](docs/roadmap.md).

## Architecture

The runtime is intended to remain portable across transports and deployment models. Local files and environment variables are the initial configuration sources. A separate, optional builder MCP may later help an agent inspect API descriptions and prepare configuration. The execution core stays independent of any particular cloud provider or deployment environment.

See [architecture decisions](docs/architecture.md) and [product direction](docs/product-direction.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for how feature specs are organized and how releases are made. To run from a checkout, see [Build from source](docs/getting-started.md#build-from-source).

## License

Instant MCP is licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE).
