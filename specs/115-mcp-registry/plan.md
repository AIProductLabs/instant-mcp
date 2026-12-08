# Implementation Plan: List Instant MCP in the official MCP Registry

**Branch**: `fv/115-work` | **Date**: 2026-12-07 | **Spec**: [spec.md](spec.md)

## Summary

A metadata file, one field in `package.json`, checks, one workflow job, and documentation. No
file under `src/` changes.

## What the registry requires

Read on 2026-12-07 from the registry's documentation
(`docs/modelcontextprotocol-io/` and `docs/reference/` in
[modelcontextprotocol/registry](https://github.com/modelcontextprotocol/registry)); the registry
is in preview, and its documentation says breaking changes may occur.

- The listing is a `server.json` file, published with the `mcp-publisher` CLI. The current
  schema is `https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json`.
- A GitHub namespace is `io.github.<owner>/<name>`. From GitHub Actions,
  `mcp-publisher login github-oidc` exchanges the run's OIDC token (`id-token: write`) for a
  registry token for `io.github.<repository owner>/*`. No secret is involved. The interactive
  `login github` cannot publish to an organization namespace.
- For an npm package, the registry reads `mcpName` from the package version on npm; it must
  equal the server name. Only `https://registry.npmjs.org` is accepted.
- `description` is at most 100 characters.
- A published version cannot be changed, and publishing the same version again is refused
  (`<name>@<version> already exists`).

## Constitution Check

| Principle | Status |
| --- | --- |
| I-II | Not affected. No runtime change. |
| III. Secrets out of config, logs, output | Compliant. The job stores and reads no secret. `server.json` marks `INSTANT_MCP_TOKEN` as a secret, so a client stores the value it asks for securely. |
| IV-V | Not affected. |
| VI. Safety boundaries are tested | Not affected. The listing describes `serve --api`, which exposes read operations only. |

No deviations.

## Design decisions

- **The listing describes `serve --api` over stdio.** A registry entry is one command line with
  inputs a client can ask for in a form. `serve --api <url>` needs no configuration file, so it
  is the one that fits. Arguments: `--api` (required), `--operations`, `--tag`, `--base-url`;
  environment: `INSTANT_MCP_TOKEN`. The HTTP transport and the container image are not listed.
- **The versions are in the file, not set by the workflow.** Release Please updates
  `$.version` and `$.packages[0].version` (`extra-files`), and `scripts/release-check.mjs`
  compares them with `package.json` on every pull request, so a release pull request with a
  stale `server.json` fails CI before it can be merged.
- **Where each check lives.** `release-check.mjs`: agreement with `package.json` (name and
  `mcpName`, versions, package identifier, description), because it already gates the release.
  `test/server-json.test.ts`: the schema, the README sentence, and the command line.
- **The schema is a committed copy.** `npm test` stays offline. The test requires `$schema` in
  `server.json` to equal the copy's `$id`. `mcp-publisher publish` validates again at release.
- **`mcp-publisher` is pinned by SHA-256**, not installed through an action: the job downloads
  one release archive and checks it against a checksum in the workflow. The registry's own
  example verifies a Sigstore bundle with `cosign`; a pinned checksum needs no further action
  and fixes the exact bytes.
- **Re-running.** The job first asks the registry for the version (`GET
  /v0.1/servers/<name>/versions/<version>`): 200 skips the publish, 404 publishes, anything else
  fails without publishing.
- **Stable only.** The job's condition includes `prerelease != 'true'`, from `release-check.mjs`.
- **A separate job, after `verify-published`,** beside `publish-image`: neither waits for the
  other, and a failure of one does not stop the other.

## Not verified here

- The `publish-registry` job runs only on a version tag, and the registry can only verify a
  version whose package on npm has `mcpName`. 0.3.0 does not. The first listing is made by the
  next stable release.
- That Release Please rewrites both `version` fields. The release pull request shows it, and CI
  on that pull request fails if it did not.

Verified locally: `mcp-publisher validate server.json` (v1.8.23) reports the file valid; the
archive's SHA-256 matches the release's checksums file; the version endpoint answers 404 for
this server and 200 for a listed one.
