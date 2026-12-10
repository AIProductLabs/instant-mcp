# Tasks: A name for the server that a plugin or extension can set

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: The setting

- [x] T001 Read the current plugin documentation; observe what Claude Code lists
- [x] T002 [US1] `server.name` in `src/config/schema.ts`; `INSTANT_MCP_NAME` in `ENV_OVERRIDES`;
  `schema/instant-mcp.v1.schema.json` regenerated
- [x] T003 [US1] `serve` (stdio, HTTP, `--manage`), `readServeEnv`, `env --config`, and the
  library's server and handlers use it
- [x] T004 [US1] Tests: `test/config-server.test.ts`, `test/serve-env.test.ts`,
  `test/library.test.ts`

## Phase 2: Plugin and extension

- [x] T005 [US2] `plugin/.claude-plugin/plugin.json`: `server_name`;
  `test/claude-code-plugin.test.ts`
- [x] T006 [US2] `extension/manifest.json` and `extension/server/launch.js`: "Server name";
  `test/extension.test.ts`

## Phase 3: Documentation

- [x] T007 [US3] `docs/configuration.md`: the field, the variable, and "The server's name"
- [x] T008 [US3] `docs/how-to/install-in-claude-code.md` and `plugin/README.md`: what Claude Code
  lists, and the named entry for `weather` and for a second API
- [x] T009 `docs/how-to/install-in-claude-desktop.md`, `docs/how-to/configure-from-environment.md`,
  `CONTRIBUTING.md`
- [x] T010 `docs/clients.md`: what was observed, with the Claude Code version

## Phase 4: Checks

- [x] T011 `claude plugin validate` on both files
- [x] T012 Claude Code 2.1.341, empty configuration directory: the plugin with
  `server_name=weather`, a server named `weather` under another entry name, a second install, and
  `install claude-code --name weather`
- [ ] T013 The extension's setting in Claude Desktop (needs a person)
