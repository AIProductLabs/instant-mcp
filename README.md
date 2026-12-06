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

## Project status

This repository is being established. Runtime behavior, configuration schema, and supported API formats are not yet released. See [the roadmap](docs/roadmap.md) for the proposed sequence.

## Architecture

The runtime is intended to remain portable across transports and deployment models. Local files and environment variables are the initial configuration sources. A separate, optional builder MCP may later help an agent inspect API descriptions and prepare configuration. The execution core stays independent of any particular cloud provider or deployment environment.

See [architecture decisions](docs/architecture.md) and [product direction](docs/product-direction.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for how feature specs are organized.

## License

Instant MCP is licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE).
