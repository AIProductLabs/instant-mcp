# Tasks: Claude Code plugin that registers the Instant MCP server

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: The plugin

- [x] T001 [US1] Read the current plugin documentation; observe what an empty option becomes
- [x] T002 [US1] `.claude-plugin/marketplace.json`: the marketplace and its one plugin
- [x] T003 [US1] `plugin/.claude-plugin/plugin.json`: the three options, the server, the variables
- [x] T004 [US1] `test/claude-code-plugin.test.ts`: the files parse, versions, description, the
  variables, and the server entry starting the server

## Phase 2: Release

- [x] T005 [US2] `release-please-config.json`: `version` and the package version in `args`

## Phase 3: Documentation

- [x] T006 `README.md`: the two commands in "Install", and the feature table
- [x] T007 `docs/how-to/install-in-claude-code.md`, listed in `docs/how-to/README.md`;
  `plugin/README.md`
- [x] T008 `docs/clients.md`: what was checked in Claude Code, and what was not
- [x] T009 `CONTRIBUTING.md`: the "Claude Code plugin" section and releasing by hand

## Phase 4: Checks

- [x] T010 `claude plugin validate` on both files, with `--strict`
- [x] T011 Marketplace added from GitHub and plugin installed in an empty configuration
  directory; `claude mcp list` connected
- [ ] T012 A tool called from a signed-in Claude Code session (needs a person)
