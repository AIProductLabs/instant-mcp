# Tasks: Check that pull request titles are conventional commits

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Script

- [x] T001 [US1] `scripts/pr-title-check.mjs`: title from `PR_TITLE`, types from
  `release-please-config.json`
- [x] T002 [US1] [US2] `test/pr-title-check.test.ts`: accepted and rejected titles, the release
  and Dependabot titles, shell metacharacters, workflow commands

## Phase 2: Workflow

- [x] T003 [US1] `.github/workflows/pr-title.yml`: job `pr-title` on `opened`, `edited`,
  `synchronize`, `reopened`
- [x] T004 [US2] Tests on the workflow file: the title only in `env`, no third-party action
- [x] T005 `.github/CODEOWNERS`: `scripts/pr-title-check.mjs`

## Phase 3: Documentation

- [x] T006 [US3] `CONTRIBUTING.md`: "Pull request titles" and "Footers are typed when merging"
- [x] T007 `CONTRIBUTING.md`: the command that adds `pr-title` to the `main` ruleset

## Phase 4: Polish

- [x] T008 `npm run lint`, `npm run typecheck`, `npm test` pass
- [ ] T009 An admin adds `pr-title` to the required status checks of the `main` ruleset
