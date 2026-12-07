# Feature Specification: Check that pull request titles are conventional commits

**Feature Branch**: `fv/80-work` (issue AIProductLabs/instant-mcp#80)

**Created**: 2026-12-06

**Status**: Implemented. The check blocks a merge only after an admin adds `pr-title` to the
required status checks of the `main` ruleset (see "Not verified here" in [plan.md](plan.md)).

**Input**: "`main` now accepts squash merges only, and the squash commit is the pull request
title alone. Release Please reads that one line to decide the next version and to write the
changelog entry. A title that is not a conventional commit is silently left out of the changelog
and does not change the version. Nothing checks titles today."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A title Release Please cannot read fails the pull request (Priority: P1)

A contributor opens a pull request titled `Add thing`. A check fails and says what form the title
must have, so the change is not merged with a title that would be left out of the changelog.

**Independent Test**: `PR_TITLE="Add thing" node scripts/pr-title-check.mjs` exits 1;
`PR_TITLE="feat: add thing" node scripts/pr-title-check.mjs` exits 0.

**Acceptance Scenarios**:

1. **Given** a pull request titled `Add thing`, **When** the check runs, **Then** it fails and
   prints the accepted form, the types, and where the rule is documented.
2. **Given** a pull request titled `feat: add thing`, **When** the check runs, **Then** it passes.
3. **Given** a failed check, **When** the title is edited to a conventional commit, **Then** the
   check runs again and passes, without a new push.
4. **Given** the release pull request (`chore(main): release X.Y.Z`) or a Dependabot pull request
   (`chore(deps): ...`, `ci(deps): ...`), **When** the check runs, **Then** it passes.

### User Story 2 - A title cannot run a command (Priority: P1)

Anyone who can open a pull request chooses its title. A title containing shell metacharacters is
checked as text and runs nothing.

**Independent Test**: `test/pr-title-check.test.ts`, "a title with shell metacharacters".

### User Story 3 - A contributor knows the rule before opening a pull request (Priority: P2)

`CONTRIBUTING.md` says that the title becomes the changelog entry, how a breaking change is
marked, and that footers are typed into the squash message when merging.

## Requirements *(mandatory)*

- **FR-001**: A title MUST be `<type>(<optional scope>)<optional !>: <subject>` on one line, with
  one space after the colon and a non-empty subject.
- **FR-002**: The accepted types MUST be read from `changelog-sections` in
  `release-please-config.json`, so the check and Release Please cannot disagree.
- **FR-003**: The check MUST run on `pull_request` events of types `opened`, `edited`,
  `synchronize` and `reopened`.
- **FR-004**: The title MUST reach the script through an environment variable. It MUST NOT appear
  in a `run:` command of the workflow, and the script MUST NOT pass it to a shell.
- **FR-005**: The title MUST NOT be able to start a workflow command (`::error::...`) in the job
  log.
- **FR-006**: No third-party action runs in the workflow.
- **FR-007**: No runtime behavior changes. No file under `src/` changes.

## Out of scope

Checking the commits inside a pull request (they are squashed away), limiting the title's length,
restricting scopes to a list, and changing the `main` ruleset (an admin step, documented in
`CONTRIBUTING.md`).
