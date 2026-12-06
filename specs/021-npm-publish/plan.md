# Implementation Plan: Publish to npm

**Branch**: `fv/21-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

Packaging, CI, and documentation only. No file under `src/` changes.

## Constitution Check

| Principle | Status |
| --- | --- |
| I-II | Not affected. No runtime change. |
| III. Secrets out of config, logs, output | Compliant. The npm token is a GitHub Actions secret (`NPM_TOKEN`), passed only to the publish step; it is not in any file. |
| IV-V | Not affected. |
| VI. Safety boundaries are tested | Not affected. The smoke test adds a check that the installed package runs. |

No deviations.

## Design decisions

- **One smoke script for CI and releases.** `scripts/pack-smoke.mjs` (`npm run smoke:pack`) is run
  by `ci.yml` and `release.yml`, and by contributors locally. It builds, then packs with
  `--ignore-scripts` so lifecycle output cannot mix into the `npm pack --json` output it parses. It
  installs with `--omit=dev`, so a runtime dependency listed under `devDependencies` fails the
  test.
- **`prepack` builds.** `npm publish` and a manual `npm pack` always package a fresh `dist/`.
- **Tag check first.** The release workflow compares the tag with `package.json` before
  `npm ci`, so a wrong tag fails in seconds.
- **Token authentication.** The issue asked for npm trusted publishing (OIDC) with no stored
  token. The maintainer chose an `NPM_TOKEN` repository secret instead, passed to the publish
  step as `NODE_AUTH_TOKEN`. The job keeps `id-token: write`, which the provenance attestation
  needs. `--provenance` is passed explicitly so a publish without an attestation fails instead of
  succeeding quietly.
- **Examples stay out of the package.** The guide has the reader clone the repository for the
  example files and run `npx` from the parent directory. Inside the checkout, `npx instant-mcp`
  resolves to the local project's own `bin` (verified: it ran the local build), which does not
  exist until the project is built.
- **Changelog date.** The `0.1.0` entry is marked "Unreleased"; the maintainer sets the date when
  tagging.

## Not verified here

The publish step, the provenance attestation, and `npx instant-mcp` against the registry cannot be
run before the maintainer sets up the package on npmjs.com. The name was still unclaimed on
2026-12-06 (`npm view instant-mcp` returned 404).
