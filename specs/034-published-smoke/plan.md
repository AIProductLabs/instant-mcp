# Implementation Plan: Exercise the published package in the Release run

**Branch**: `fv/81-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

Scripts, one workflow step, and documentation only. No file under `src/` changes.

## Constitution Check

| Principle | Status |
| --- | --- |
| I-II | Not affected. No runtime change. |
| III. Secrets out of config, logs, output | Compliant. The NWS example has no credential, and the HTTP server is started without `server.auth` on 127.0.0.1. |
| IV-V | Not affected. |
| VI. Safety boundaries are tested | Not affected. |

No deviations.

## Design decisions

- **`scripts/smoke-lib.mjs` holds the checks.** `smokeInstalled(installDir, version)` runs
  `--help`, `--version`, `validate`, and `serve` over HTTP and stdio, and returns the failures.
  `pack-smoke.mjs` packs and installs the tarball, then calls it. `published-smoke.mjs <version>`
  installs `instant-mcp@<version>` from the registry, then calls it.
- **No dependencies.** The scripts use Node.js built-ins only (`fetch`, `child_process`), and
  speak JSON-RPC directly. The `verify-published` job therefore checks out the tag but runs no
  `npm ci`: the only package installed is the published one, in a temporary directory outside
  the checkout.
- **The configuration comes from the checkout.** `examples/` is not in the package. The job runs
  on the tag, so the example is the one that belongs to the version.
- **`--port 0`.** The server picks a free port and prints the endpoint on stderr
  (`over http at <url>`), which the script reads. This avoids choosing a port that may be taken.
- **`serve` is started with `node` and the package's `bin` file**, read from the installed
  `package.json`, not through the `node_modules/.bin` shim. The child process is then the server
  itself, so stopping it leaves nothing behind (on Windows the shim is a `.cmd` script whose
  child would survive). `--help`, `--version` and `validate` still run through the shim, and the
  job's existing `npx` step covers the `npx` path.
- **Stopping.** HTTP: SIGTERM, and the exit code must be 0. Stdio: end of input, and the exit
  code must be 0. If a server has not exited after 20 seconds it is killed and the check fails.
- **Time.** Every wait is limited to 20 seconds, and the workflow step to 2 minutes. Locally the
  whole of `npm run smoke:pack` takes about 3 seconds.

## Not verified here

The `verify-published` step runs only on a version tag. `node scripts/published-smoke.mjs` was run
locally against `0.2.0-rc.0`, the newest version on npm: it installed the package and passed
`--help`, `--version` and `validate`, then failed, correctly, because that version predates
`serve --transport http`. A passing run against the registry needs the next release.
