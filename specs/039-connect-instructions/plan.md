# Implementation Plan: Connect instructions from the server, and a tested client compatibility matrix

**Branch**: `fv/39-work` | **Date**: 2026-12-07 | **Spec**: [spec.md](spec.md)

## Summary

`src/clients/` gets one file per client (`claude-code.ts`, `claude-desktop.ts`, `claude-web.ts`,
`chatgpt.ts`, `cursor.ts`, `vscode.ts`). Each holds what `install` already knew (the file, the
field, the stdio entry, the command) and what `connect` needs (the steps to reach a URL, the install
link). `src/install/clients.ts` re-exports the four clients `install` can change.
`src/cli/connect.ts` is the command; `src/clients/connect.ts` turns a client and a target into
steps. `serve` logs the `connect` command over HTTP. `test/e2e/conformance.test.ts` is the
conformance test and `docs/clients.md` the matrix. No dependency is added.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Not affected. `connect` exposes nothing and changes no configuration. |
| II. Fixed, validated upstream destinations | Not affected. `connect` makes no network request; `--url` is printed, not called. |
| III. Secrets out of config, logs, output | Compliant. `connect` loads the configuration without requiring the credential variable, never reads `server.auth` variables, and prints a variable name, an input prompt or a placeholder where a token goes. Tests run it with the variables set and check the values are absent. |
| IV. Small internal interfaces | Compliant. One `Client` type with three kinds; each client is a data file behind it. |
| V. Portable core | Compliant. The client files are data and string building; no client-specific code in the runtime. |
| VI. Safety boundaries are tested | Compliant. The conformance test checks that authenticated modes refuse a caller with no token or a wrong one, in every run. |

No deviations.

## Design decisions

- **One `Client` type, three kinds.** `file` and `command` are what `install` had. `hosted` is new:
  a client that runs on its vendor's servers, which `install` cannot change. `CLIENT_IDS` stays the
  four `install` takes; `CONNECT_CLIENT_IDS` is the six `connect` prints. Each client has a
  `remote()` function for a server reached by URL, because that is where clients differ most (a
  command with a header flag, `${env:NAME}`, an input prompt, a settings screen).
- **The stdio steps are generic.** They are built from the same `entry`, `path`, `serversKey` and
  `addArgs` that `install` uses, and from the same `serveCommand`, so the two cannot print
  different entries. A test compares `connect`'s entry with `install --dry-run`'s.
- **`connect` does not contact the server.** With `--url` alone the authentication is what `--auth`
  says, default `none`, and the output says how to state another. Probing would make a request to a
  URL from the command line, and would need a rule for redirects and private addresses; the
  operator knows the answer.
- **A token is never printed, so a bearer command reads a variable.** On POSIX shells the Claude
  Code command has `"Authorization: Bearer $NAME"`, which works when pasted with the variable set.
  The name is the first of `server.auth.env`, or `INSTANT_MCP_SERVER_TOKEN` (the name the docs use)
  without a configuration. cmd and PowerShell spell a variable differently, so on Windows the
  command has `<token>` and the step says to replace it.
- **Where the URL comes from.** `--url`, then `INSTANT_MCP_PUBLIC_URL`, then
  `server.auth.resource` (for OAuth it is by definition the address clients use), then the listen
  address. `0.0.0.0` and `::` are printed as `127.0.0.1`. The `PORT` variable is followed, as
  `serve` follows it. Port 0 is an error, because the port is not known until `serve` starts.
- **`INSTANT_MCP_PUBLIC_URL` does not change the server.** It is not a configuration override and
  does not replace `server.auth.resource`: it is only printed. An invalid value is a warning at
  `serve` and an error at `connect`.
- **Hosted clients are refused for a URL they cannot reach.** A URL that is not https, or is a
  loopback name or address, cannot be called from a vendor's servers. A literal IP address is
  checked against the ranges the executor refuses (`src/executor/address.ts`): private,
  link-local, shared and reserved addresses are refused too. The check is on the URL's
  text and does not resolve names; a private address behind a public-looking name is not detected.
- **A single client that cannot connect is exit status 1**, with the reason on stderr and nothing
  on stdout, so a script that captures the command does not capture a refusal. In the listing of
  all clients the reason is printed under the client and the status is 0.
- **`serve` suggests `connect --config <path> --url <address>`.** The configuration alone does not
  describe a running server: `--port`, `PORT`, `--transport http` and a port of 0 are outside it.
  The address is `INSTANT_MCP_PUBLIC_URL`, then `server.auth.resource` for OAuth, then the address
  the listener reports with `0.0.0.0` and `::` printed as `127.0.0.1`. `connect` prints the "this
  machine only" line for any loopback URL, whichever way it was given.
- **The VS Code token input is named after the server** (`<name>-token`). Inputs are shared by the
  whole `mcp.json` and VS Code keeps their values, so one id for every server would send one
  server's token to another.
- **Install links.** Cursor: `cursor://anysphere.cursor-deeplink/mcp/install?name=&config=<base64
  of the entry>`. VS Code: `vscode:mcp/install?<URL-encoded JSON with name>`. The VS Code bearer
  entry needs an `inputs` declaration beside `servers`, which a link cannot carry, so no link is
  printed for it.
- **The conformance test starts the built CLI as a process**, as `test/e2e/serve.test.ts` does.
  Two test files starting `dist/` while each rebuilds it would race, so the build moved to
  `test/global-setup.ts`, which Vitest runs once before any test file.
- **The matrix is checked by a test** for shape only: a row per client, and each cell one of the
  four marks. Whether a cell is true is a person's statement, with a date and versions.

## Not verified

- **Only Claude Code was verified by hand** (2.1.339, Linux): stdio with instant-mcp 0.3.0 from
  npm, and HTTP without authentication and with a bearer token against this branch's build. The
  check went as far as `claude mcp list` reporting "Connected"; no tool was called from a session.
  It ran with a separate `CLAUDE_CONFIG_DIR`.
- **Claude Desktop, Claude on the web, ChatGPT, Cursor and VS Code were not run.** Their steps
  (file locations, entry shapes, `${env:NAME}`, the `inputs` prompt, the settings screens' names,
  the install link formats) are written from the clients' documentation as known when this was
  written. Settings screens are renamed often; the ChatGPT path ("Apps & Connectors", Developer
  mode) is the least certain. All of these cells are `Unverified` in `docs/clients.md`.
- **"Not supported" for a bearer token** in Claude Desktop connectors, Claude on the web and
  ChatGPT is from their documentation, not from trying.
- **No OAuth cell is verified**, for any client: that needs a real identity provider (#88).
- **Windows output** (`cmd /c npx`, `%APPDATA%` paths, the `<token>` placeholder) is covered by
  tests of the text only.
