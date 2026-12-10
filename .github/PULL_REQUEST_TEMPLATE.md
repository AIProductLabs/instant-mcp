<!--
The title becomes the changelog entry: write it as a conventional commit, for a user reading
release notes (feat: ..., fix: ..., docs: ...). See "Pull request titles" in CONTRIBUTING.md.
A suspected vulnerability is reported privately, not in a pull request: see SECURITY.md.
-->

## What changed and why

<!-- What a user or a contributor will notice, and the reason. Link the issue: "Closes #123". -->

## How it was tested

<!-- The commands you ran and what they showed. For a how-to guide, the version or build you ran
its commands against. Say what you could not run. -->

## Checklist

Tick what applies; write "not needed" with a reason next to what does not.

- [ ] **Spec:** a feature has its `specs/<number>-<name>/` directory in this pull request.
- [ ] **Tests:** new behavior has tests, and a safety rule has a test that asserts the refusal.
      `npm run lint`, `npm run typecheck` and `npm test` pass.
- [ ] **Docs:** a user-facing change updates `docs/configuration.md` and adds or updates a how-to
      guide; a new error message is in `docs/how-to/fix-common-errors.md`.
- [ ] **Changelog:** the title is the entry. `CHANGELOG.md` is not edited by hand.
- [ ] **Compatibility:** no change listed as breaking in `docs/compatibility.md`, or the title is
      marked with `!` and the description says what a user must change.
