# Implementation Plan: Claude Desktop extension bundle built on each release

**Branch**: `fv/116-work` | **Date**: 2026-12-07 | **Spec**: [spec.md](spec.md)

## Summary

A manifest, a small server entry, one build script, a test, a CI step, one Release job, and
documentation. No file under `src/` changes.

## What the format requires

Read on 2026-12-07 from the specification and the tool of
[modelcontextprotocol/mcpb](https://github.com/modelcontextprotocol/mcpb) (`MANIFEST.md`,
`CLI.md`, `README.md`), and from the code of `@anthropic-ai/mcpb` 2.1.2 as published on npm.
Claude Desktop extensions are MCP Bundles (MCPB, formerly DXT): the file extension is `.mcpb`.

- A bundle is a zip file with `manifest.json` at its root. `MANIFEST.md` gives `0.3` as the
  current `manifest_version`; the tool also accepts `0.4`, which it marks experimental and which
  only adds a Python runtime.
- A `node` server names an `entry_point` and an `mcp_config` (`command`, `args`, `env`). All
  dependencies must be in the bundle's `node_modules`. `${__dirname}` is the bundle's directory.
  The documentation says Node.js ships with Claude for macOS and Windows.
- `user_config` declares the settings form. A `string` setting with `sensitive: true` is masked
  and stored securely. `${user_config.<key>}` in `args` or `env` is replaced by the value.
- **A setting left empty.** The documentation does not say what the server receives. The tool's
  substitution code (`dist/shared/config.js`) replaces only the settings that have a value or a
  default: for a setting with neither, `${user_config.<key>}` stays in the string as written, and
  an argument that is only a placeholder with an empty value also stays as written. So the server
  can receive an empty string or the placeholder text.
- `mcpb validate <manifest>` checks the manifest against the schema. `mcpb pack <dir> <file>`
  validates, then zips, leaving out development files (`.git`, `*.map`, `package-lock.json`,
  `node_modules/.bin`, ...). `mcpb unpack` reverses it. `mcpb sign` needs a certificate.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Deny by default | Compliant. The extension runs `serve --api`, which exposes read operations only. |
| II. Outbound requests are constrained | Not affected. `serve --api` applies the same rules as before. |
| III. Secrets out of config, logs, output | Compliant. The token is a `sensitive` setting, kept by the client's secure store, passed in the environment and never in an argument. An unfilled placeholder is never sent as a token. |
| IV-V | Not affected. |
| VI. Safety boundaries are tested | The mapping is tested, including the empty token and a token inherited from the client's environment. |

No deviations.

## Design decisions

- **A server entry, not `instant-mcp` directly.** The manifest could name
  `node_modules/instant-mcp/dist/cli/main.js` with `--api ${user_config.api_url}` and
  `INSTANT_MCP_TOKEN: ${user_config.api_token}`. With the token left empty, the API would then be
  sent the text `${user_config.api_token}`, or an empty `--operations`. The entry
  (`extension/server/`) reads the settings from variables of its own
  (`INSTANT_MCP_EXTENSION_API`, `_OPERATIONS`, `_TOKEN`), treats an empty value and an unfilled
  placeholder as "left empty", and builds the command line. The settings are passed in `env`, not
  `args`, so one rule covers all three.
- **The form is the only source of the token.** The entry removes an `INSTANT_MCP_TOKEN` that it
  inherited from Claude Desktop's own environment. A credential the user did not enter in the
  form is not sent to the API they did enter.
- **`--name=value` arguments,** so a value that starts with a dash is not read as an option.
- **The CLI runs in the entry's process.** The entry sets `process.argv` and imports the file the
  package names in `bin`. There is no second process to start or stop, and no second Node.js to
  find.
- **The mapping is plain JavaScript in the bundle** (`extension/server/launch.js`, with a
  declaration file for the test), not part of `src/`. The bundle is built from a published
  package, so the entry must not need anything the package does not export.
- **The bundle's version is the installed package's version.** The build writes it into the
  manifest; the repository's manifest says `0.0.0`. Nothing for Release Please to rewrite, and
  the two cannot differ.
- **One build script for CI and the release.** It differs only in where the package comes from:
  a tarball packed from the checkout, or `instant-mcp@X.Y.Z` from npm. Both runs validate, pack,
  unpack and start the packed server.
- **The packaging tool is not a dependency.** Its tree is 40 packages, one of them licensed
  `(BSD-3-Clause OR GPL-2.0)`. The script installs the pinned version into a temporary directory
  with `--ignore-scripts` and compares the integrity hash npm recorded with the one in the script.
  The tool's own dependencies are not pinned.
- **One asset name,** `instant-mcp.mcpb`, so `releases/latest/download/instant-mcp.mcpb` is a
  link that does not change. GitHub's "latest" is the newest release that is not a pre-release.
- **A separate job, after `verify-published` and `github-release`,** beside `publish-image` and
  `publish-registry`. The checkout does not keep the token; only the upload step has it.
- **Three settings only.** `--tag` and `--base-url` are left to a configuration file. Each
  setting is a field a non-developer has to understand.

## Not verified here

- **Installing the file in Claude Desktop by hand.** Not done. Recorded as unverified in
  `docs/clients.md`. In particular: which Node.js version Claude Desktop runs the server with
  (Instant MCP needs 22.12 or later), and what it passes for a setting left empty.
- **The `publish-extension` job** runs only on a version tag. Its build step is the command CI
  runs, with `--package`; that was run locally against `instant-mcp@0.4.0` from npm.
- **The README's download link** answers 404 until the first release that attaches the file.

Verified locally: `npm run smoke:extension` builds a 4.1 MB bundle from the checkout; `mcpb
validate` reports the manifest valid; the unpacked server lists `point` and `gridpoint_forecast`
for the weather example with the token left as an unfilled placeholder, and exits 1 with the
reason when the API URL is empty.
