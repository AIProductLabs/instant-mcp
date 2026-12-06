# Changelog

All notable changes to Instant MCP are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Until 1.0, a minor version may change
the configuration schema.

## [0.1.1-rc.0] - 2026-12-06

Pre-release that exercises the new release pipeline. The runtime is the same as 0.1.0.

### Changed

- Releases are published by the Release workflow with npm trusted publishing and a provenance
  attestation, and each release has a GitHub Release with the package tarball attached.

## [0.1.0] - 2026-12-06

First release published to npm. Run it with `npx instant-mcp`.

### Added

- `instant-mcp validate`: load a configuration file and a local OpenAPI 3.0 or 3.1 document, and
  print the tools an agent will see.
- `instant-mcp serve`: serve the allowlisted operations as MCP tools over stdio.
- Configuration file (`version: 1`) with an explicit operation allowlist, `allowWrite` opt-in for
  writes, bearer or header credentials read from environment variables, and HTTP limits.
- Upstream requests pinned to `api.baseUrl`, with private, loopback, link-local, and
  cloud-metadata addresses refused unless `http.allowPrivateNetwork` is set.
- Any operationId can be allowlisted. The MCP tool name is derived from it, so descriptions such
  as GitHub's (`repos/list-for-org`) load.
- `api.maxDocumentBytes` and `--max-document-bytes` raise the 5 MiB limit on the OpenAPI document,
  for large descriptions.
- Getting-started guide with a National Weather Service example and an offline pet store example.

[0.1.1-rc.0]: https://github.com/AIProductLabs/instant-mcp/releases/tag/v0.1.1-rc.0
[0.1.0]: https://github.com/AIProductLabs/instant-mcp/releases/tag/v0.1.0
