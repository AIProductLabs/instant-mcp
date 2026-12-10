# Implementation Plan: A name for the server that a plugin or extension can set

**Spec**: [spec.md](spec.md)

## What the documentation and the client say

Read on 2026-12-09 (code.claude.com/docs: plugins reference, MCP), and observed with Claude Code
2.1.341 on Linux in an empty `CLAUDE_CONFIG_DIR`:

- `${user_config.KEY}` is substituted in a plugin server's `command`, `args` and `env` (and `url`
  and `headers`). The key under `mcpServers` is literal. The documentation names no way to set it,
  or a display name for the server, from an option.
- A plugin's server is registered as `plugin:<plugin>:<key>` and its tools are
  `mcp__plugin_<plugin>_<key>__<tool>`. Observed: `plugin:instant-mcp:instant-mcp` with
  `server_name=weather`.
- Claude Code lists the entry's name, not `serverInfo.name`. Observed: a server that answered
  `initialize` as `weather`, added as `claude mcp add some-entry`, was listed as `some-entry`.
- One set of options per plugin: `pluginConfigs` in the user's `settings.json` is keyed by
  `<plugin>@<marketplace>`. Observed: a second `claude plugin install --scope project` with other
  options succeeded, replaced the first options, and left one server.
- `instant-mcp install claude-code --name weather` was listed as `weather`.

So the plugin cannot give its server another name in Claude Code, and cannot serve two APIs. The
option still sets `serverInfo.name`, and the documentation gives the named entry as the way to
see `weather`.

## Design

- **One setting, `server.name`**, in `src/config/schema.ts`, with the pattern `install --name`
  already uses (now shared as `SERVER_NAME_PATTERN`).
- **`INSTANT_MCP_NAME` is an override** in `ENV_OVERRIDES` (`src/config/loader.ts`), so it is
  read wherever a configuration is: a file, `serve --api`, and the configuration `serve` builds
  from the environment. `readServeEnv` reads it as well, because the server settings it returns
  replace the generated file's, and so that the message names the variable.
- **Where the name is used**: `serve` over stdio and HTTP and `serve --manage` (the name of the
  configuration at start) pass it to the server; the library's `createMcpServer`,
  `createHttpHandler` and `createWebHandler` (and so the Lambda function) default to it.
- **Default unchanged** (`instant-mcp`), not the API's title: see FR-003.
- **Plugin**: a fourth option, `server_name`, in `INSTANT_MCP_NAME`. The plugin starts the
  released package, so the option is read from the release after 0.6.0; 0.6.0 ignores the
  variable.
- **Extension**: a fourth setting, in `INSTANT_MCP_EXTENSION_NAME`. The entry checks it and says
  what is wrong in the form's words, sets `INSTANT_MCP_NAME`, and removes one inherited from
  Claude Desktop's environment, as it does for the token.

## Not verified here

- What Claude Desktop shows for the extension, and whether it shows `serverInfo.name` anywhere.
  The documentation table says which rows were observed.
- `/mcp` inside a signed-in Claude Code session; `claude mcp list` was used.
