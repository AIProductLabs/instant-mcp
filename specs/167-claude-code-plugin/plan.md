# Implementation Plan: Claude Code plugin that registers the Instant MCP server

**Branch**: `fv/167-work` | **Date**: 2026-12-09 | **Spec**: [spec.md](spec.md)

## Summary

Two JSON files, a test, two Release Please entries, and documentation. No file under `src/`
changes: the plugin starts `serve` configured from the environment (specs/035-env-only-config).

## What the format requires

Read on 2026-12-09 from Claude Code's documentation at `code.claude.com/docs/en/plugins/`
(`manifest-reference`, `marketplace-reference`, `create-marketplace`, `components`,
`cli-reference`, `install`) and `mcp`, and checked against Claude Code 2.1.341.

- A marketplace is a repository with `.claude-plugin/marketplace.json`: `name`, `owner.name` and
  `plugins`, each with `name` and `source`. A relative `source` is a directory of the same
  repository. `claude plugin marketplace add <owner>/<repo>` clones the default branch.
- A plugin is a directory with `.claude-plugin/plugin.json`. Only `name` is required. `version`
  pins what users have until it changes; when the marketplace entry states one too, `plugin.json`
  wins and validation warns.
- `mcpServers` in `plugin.json` declares servers (`command`, `args`, `env`).
- **`userConfig` declares options the user supplies.** Each has `type`, `title`, `description`,
  and optionally `required`, `default`, `sensitive`. `${user_config.<key>}` in a server's `args`
  or `env` is replaced by the value. `/plugin install` in a session shows a dialog for a required
  option with no value; `claude plugin install --config key=value` sets one without a dialog;
  `/plugin configure` and `claude plugin configure --values-stdin` change them.
- A sensitive option is kept in "the platform's secure credential store", not in `settings.json`.
- **An option left empty.** The documentation does not say what the server receives. Observed
  with 2.1.341, using a plugin whose server wrote down its arguments and environment: an empty
  string, in `args` and in `env` alike.
- `claude plugin validate <path> --strict` checks both files.

## Decision: one generic server entry with options

The issue asked for a choice between a server entry that asks for the API URL and an optional
token, and a plugin that only documents `claude mcp add`. The format supports options, so the
first was chosen. The condition was that no token is stored in a file:

- The token is not in `plugin.json`, `settings.json`, the project, or the command line.
- On macOS the credential store is the Keychain. **On Linux it is a file**: observed with
  2.1.341, the value is under `pluginSecrets` in `.credentials.json` in Claude Code's
  configuration directory, mode 600, the file that holds the Claude Code sign-in. It is removed
  by `claude plugin uninstall`.

So on Linux the token is in a file, though one that only Claude Code's credential store writes
and only the user can read. The alternative for Claude Code, `claude mcp add -e
INSTANT_MCP_TOKEN=...`, writes the token to `.claude.json` as plain configuration, so the plugin
is no worse on any platform and better on macOS. The guide says where the token is kept and
points to `credentials.keychain` for the operating system's keychain on every platform.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Deny by default | Compliant. `serve` from the environment exposes read operations only. |
| II. Outbound requests are constrained | Not affected. `INSTANT_MCP_ALLOW_PRIVATE_NETWORK` and `INSTANT_MCP_BASE_URL` are set to empty, so the environment cannot loosen either. |
| III. Secrets out of config, logs, output | Compliant, with the Linux storage above stated in the guide. The token is a sensitive option, passed in the environment and never in an argument. |
| IV-V | Not affected. |
| VI. Safety boundaries are tested | The test covers the empty token, a token and other variables inherited from the client's environment, and that every variable `serve` reads is set. |

No deviations.

## Design decisions

- **The plugin is in `plugin/`, not the repository root.** Claude Code copies the plugin's
  directory to its cache; a root plugin would copy the repository.
- **`npx -y instant-mcp@X.Y.Z serve`, with the version pinned.** The plugin's version then says
  which Instant MCP runs, and an update of the plugin is an update of the server.
- **The options go in the environment, not in arguments.** `serve --api=<url>
  --operations=<list>` would get `--operations=` for an option left empty, which is an error;
  `serve` from the environment reads an empty variable as not set. So no launcher script is
  needed, unlike the Claude Desktop extension, whose client may pass the placeholder text.
- **Every other variable `serve` reads is set to empty,** and the transport to `stdio`. The
  server inherits the environment Claude Code was started in. The options are then the only
  configuration, as in the extension, where the form is the only source of the token.
- **Three options only,** the same as the extension and for the same reason.
- **Release Please writes both versions.** Its JSON updater replaces the version inside a string,
  so `instant-mcp@0.6.0` in `args[1]` is updated as `version` is.
- **No version in the marketplace entry,** so there is no third place to keep in step.
- **Claude Code's validation is not run in CI.** The client is not a dependency of the package;
  the test checks what the repository can check, and CONTRIBUTING.md names the two commands.

## Not verified here

- **A tool called from a Claude Code session.** The check used an empty configuration directory,
  which has no sign-in, so no model session could be started. `claude mcp list` reported the
  server connected, and the same command and variables, started with the MCP SDK's client,
  listed the tools and called `alerts_active_area`. Recorded in `docs/clients.md`.
- **The dialog of `/plugin install` in a session.** Only the `claude plugin` commands were run.
- **Adding the marketplace without a branch.** `main` did not have the files; the branch of the
  pull request was added with `AIProductLabs/instant-mcp#fv/167-work`.
- **macOS and Windows.** In particular that the token is in the Keychain on macOS, which is what
  the documentation says, and that `npx` is started on Windows.
- **The release pull request's diff of `plugin.json`.** Release Please's updater was read, not
  run.

Verified locally with Claude Code 2.1.341 on Linux: `claude plugin validate . --strict` and
`claude plugin validate plugin --strict` pass; the steps and results are in `docs/clients.md`.
