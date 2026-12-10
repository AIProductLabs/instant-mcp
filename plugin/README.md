# Instant MCP plugin for Claude Code

This directory is a [Claude Code plugin](https://code.claude.com/docs/en/plugins). It registers
one MCP server, which starts the published `instant-mcp` package with `npx` and serves the read
operations of the API you name as tools.

```sh
claude plugin marketplace add AIProductLabs/instant-mcp
claude plugin install instant-mcp@instant-mcp \
  --config api_url=https://api.weather.gov \
  --config operations=point,gridpoint_forecast,alerts_active_area
```

The options (`api_url`, `operations`, `api_token`), where the token is kept, and what to do when
the server does not connect are in
[Install the Claude Code plugin](../docs/how-to/install-in-claude-code.md).

The plugin's version is the version of `instant-mcp` it starts. Both are written by Release
Please; see "Claude Code plugin" in [CONTRIBUTING.md](../CONTRIBUTING.md#claude-code-plugin).
