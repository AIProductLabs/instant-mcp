# Implementation Plan: Check that pull request titles are conventional commits

**Branch**: `fv/80-work` | **Date**: 2026-12-06 | **Spec**: [spec.md](spec.md)

## Summary

One script, one workflow, tests, and documentation. No file under `src/` changes.

## Constitution Check

| Principle | Status |
| --- | --- |
| I-II | Not affected. No runtime change. |
| III. Secrets out of config, logs, output | Compliant. The workflow has `contents: read` and uses no secret. |
| IV-V | Not affected. |
| VI. Safety boundaries are tested | Compliant. The title is untrusted input; tests cover that it runs no command and starts no workflow command. |

No deviations.

## Design decisions

- **`scripts/pr-title-check.mjs`**, Node.js built-ins only, like `release-check.mjs`. It reads the
  title from `PR_TITLE` and the types from `release-please-config.json`. Exit status: 0 accepted,
  1 rejected, 2 the check could not run (no title, no usable configuration).
- **A workflow of its own, `pr-title.yml`**, with the job `pr-title`. `ci.yml` runs on the default
  `pull_request` types; adding `edited` there would re-run lint, tests and the smoke test every
  time a title or description is edited. The title workflow takes a few seconds and installs
  nothing.
- **`synchronize` is included** although a push does not change the title: a required status
  check is read from the pull request's newest commit, so every new commit needs a result.
- **Runs of the same pull request cancel each other.** Only the newest title matters.
- **The pattern is strict where Release Please's parser is lenient**: lower-case type from the
  configured list, a scope without spaces or parentheses, exactly one space after the colon. A
  title this check accepts is always one Release Please reads.
- **Untrusted title.** In the workflow the expression `github.event.pull_request.title` appears
  once, as the value of the `PR_TITLE` environment variable; the `run:` line is a fixed command.
  The script prints the title only through `JSON.stringify`, after its own `pr-title-check: `
  prefix, so line breaks are escaped and no output line can begin with `::`.
- **The workflow checks out the pull request**, so a pull request can change the script that
  checks it. The script and every workflow are in `CODEOWNERS`, and the job has a read-only token
  and no secret.
- **GitHub's revert title** (`Revert "..."`) is rejected: Release Please would not list it. The
  documentation says to retitle it `revert: ...`.

## Not verified here

- **The ruleset change.** Adding `pr-title` to the required status checks of the `main` ruleset
  needs a repository admin. The `jq` filter in `CONTRIBUTING.md` was run against the live ruleset
  and produced the expected rules; the `PUT` request was not sent.
- **`edited` re-running the check** is the documented behavior of the `pull_request` trigger and
  is asserted on the workflow file by a test. It was seen on GitHub only if noted in the pull
  request that added this feature.
