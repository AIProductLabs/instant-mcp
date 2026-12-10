# Implementation Plan: Community files and repository metadata

**Branch**: `fv/61-work` | **Date**: 2026-12-09 | **Spec**: [spec.md](spec.md)

## Summary

Documentation and repository files, one new rule in `scripts/release-check.mjs`, and tests. No file
under `src/` changes.

## Constitution Check

| Principle | Status |
| --- | --- |
| I-II | Not affected. No runtime change. |
| III. Secrets out of config, logs, output | Compliant. The forms ask for the configuration and the log line, and say to remove tokens, host names and customer data, because issues are public. |
| IV-V | Not affected. |
| VI. Safety boundaries are tested | Not affected. A test checks that security reports are pointed to the private form. |

No deviations.

## Design decisions

- **The changelog convention is the reverse of the one the issue proposed.** The issue was written
  before Release Please: it asked for a `## [Unreleased]` section that feature pull requests add
  to and the release pull request renames. Release Please now writes each section from the pull
  request titles, and inserts a new version above the first section heading it finds, so entries
  under `## [Unreleased]` would stay below the release and appear in no release notes. The
  convention documented is therefore: the title is the entry, the open release pull request is the
  unreleased section. `release-check.mjs` rejects an "Unreleased" heading so that the habit is
  caught in CI with a message that says where the entry goes.
- **A version heading dated "Unreleased" stays accepted** (`## [1.2.3] - Unreleased`), as before:
  it is the hand-written form for a release made by hand, and `--tag` already rejects it.
- **Issue forms, not Markdown templates**, so that the fields a maintainer needs are required. The
  file names start with a number: GitHub lists forms in file name order.
- **Blank issues stay enabled.** Discussions is off, so a question needs somewhere to go;
  `SUPPORT.md` sends it to a blank issue.
- **Labels are ones the repository has** (`bug`, `enhancement`). GitHub ignores a label that does
  not exist, without an error.
- **The code of conduct is Contributor Covenant 2.0**, the text GitHub's API serves
  (`gh api codes_of_conduct/contributor_covenant`), unchanged except for the contact.
- **The conduct contact is the private report form**, the only private channel the repository
  has: the maintainer's profile and the organization publish no address. The maintainer can
  replace it with an address in one line.
- **The compatibility policy is a page under `docs/`**, because users read it; `CONTRIBUTING.md`
  has the maintainer's half (how a pull request is marked as breaking). It restates what the
  repository already promised in scattered places (the changelog header, `docs/library.md`,
  `docs/json-output.md`) and adds two things that are new commitments: a breaking change never
  arrives in a patch version except to close a safety gap, and a rename keeps the old name for one
  minor version when it can.
- **`SUPPORT.md` at the root**: GitHub links it from the new issue page.

## Needs the maintainer

- **Topics and homepage**, which need no pull request:
  `gh repo edit AIProductLabs/instant-mcp --add-topic mcp,model-context-protocol,openapi,ai-agents,cli --homepage https://www.npmjs.com/package/instant-mcp`
- **Discussions**: off today. If it is turned on, change the question row of `SUPPORT.md` and add a
  contact link to `.github/ISSUE_TEMPLATE/config.yml`.
- **The conduct contact**: confirm the private report form, or replace it with an address.
- **The two new commitments** in `docs/compatibility.md`, named above: confirm or reword.

## Not verified here

GitHub reads issue forms and the pull request template from the default branch, so the new issue
page and the community profile show them only after the merge. The tests parse the forms and check
what GitHub requires of one (unique ids and labels, a field that is not text).
