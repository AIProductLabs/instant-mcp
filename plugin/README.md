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

The options (`api_url`, `operations`, `api_token`, `server_name`), where the token is kept, and
what to do when the server does not connect are in
[Install the Claude Code plugin](../docs/how-to/install-in-claude-code.md).

## The name Claude Code shows

Claude Code lists this server as `plugin:instant-mcp:instant-mcp`, whatever API it serves: the
name comes from the plugin's name and the key in its manifest, and no option of a plugin can
change it (Claude Code 2.1.341). `server_name` sets the name the server gives itself to the
client, which Claude Code does not list. A plugin also has one set of options, so it serves one
API.

For a server listed as `weather`, and for a second API, use a named entry instead:

```sh
npx instant-mcp init https://api.weather.gov --operations point,gridpoint_forecast,alerts_active_area
npx instant-mcp install claude-code --config instant-mcp.yaml --name weather
```

See [The server's name](../docs/how-to/install-in-claude-code.md#the-servers-name).

The plugin's version is the version of `instant-mcp` it starts. Both are written by Release
Please; see "Claude Code plugin" in [CONTRIBUTING.md](../CONTRIBUTING.md#claude-code-plugin).
