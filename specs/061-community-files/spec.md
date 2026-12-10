# Feature Specification: Community files and repository metadata

**Feature Branch**: `fv/61-work` (issue AIProductLabs/instant-mcp#61)

**Created**: 2026-12-09

**Status**: Implemented, except the repository settings, which only an admin can change (see
"Needs the maintainer" in [plan.md](plan.md)).

**Input**: "GitHub scores the repository's community profile at 62%. It has a README, a license
and a contributing guide, and is missing the rest of what a first-time visitor or contributor
expects."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A report arrives with what is needed to reproduce it (Priority: P1)

Someone whose server does not start opens a new issue. The page offers three forms. The bug report
asks for the version, the Node.js version, the operating system, the client, the configuration
with secrets removed and the log line; the form for an API description that does not load asks for
a link to the description and the `validate` output. A security report is sent to the private
form instead.

**Independent Test**: `test/community-files.test.ts`, "issue forms". After the merge: the
[new issue page](https://github.com/AIProductLabs/instant-mcp/issues/new/choose) lists the three
forms and the security link.

### User Story 2 - A contributor knows what a pull request needs (Priority: P1)

A new pull request starts from a template: what changed and why, how it was tested, and a
checklist for the spec, tests, documentation, changelog and compatibility.

### User Story 3 - A user knows what may change under them (Priority: P1)

`docs/compatibility.md` says which changes count as breaking before 1.0 (configuration fields, CLI
commands and flags, tool naming, the log format, the library entry, the HTTP transport, the
minimum Node.js version), how one is announced, and how to pin a version.

### User Story 4 - A contributor does not write a changelog entry that is lost (Priority: P2)

The changelog is written by Release Please from pull request titles. A contributor who adds a
`## [Unreleased]` section by habit is told by the CI job `check` that the entry belongs in the
title.

**Independent Test**: `test/release-check.test.ts`, "rejects a changelog with the section".

### User Story 5 - A visitor knows where to ask and how people are expected to behave (Priority: P2)

`SUPPORT.md` says where each kind of request goes and that the project is maintained on a
best-effort basis. `CODE_OF_CONDUCT.md` is the Contributor Covenant, with a private way to report.

## Requirements *(mandatory)*

- **FR-001**: `.github/ISSUE_TEMPLATE/` MUST hold three issue forms (bug report, an API
  description that does not load, feature request) and a `config.yml` whose contact link for
  security reports is the private vulnerability report form.
- **FR-002**: Every form MUST tell the reporter to remove secrets, or ask for the configuration
  "with secrets removed".
- **FR-003**: `.github/PULL_REQUEST_TEMPLATE.md` MUST have the two sections and the checklist.
- **FR-004**: `CODE_OF_CONDUCT.md` MUST be the Contributor Covenant with a contact method in place
  of the placeholder. The contact MUST NOT be a personal address that the maintainer has not
  published.
- **FR-005**: `scripts/release-check.mjs` MUST fail when `CHANGELOG.md` has an "Unreleased"
  section heading, and MUST still accept a version's own heading dated "Unreleased" (the
  hand-written form, used before a tag).
- **FR-006**: No runtime behavior changes. No file under `src/` changes.

## Out of scope

Repository topics, the homepage and GitHub Discussions (settings, not files). A deprecation
mechanism in the configuration loader: the policy describes the warning; the first rename
implements it.
