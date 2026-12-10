# Tasks: Community files and repository metadata

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Files GitHub reads

- [x] T001 [US1] `.github/ISSUE_TEMPLATE/`: three forms and `config.yml`
- [x] T002 [US2] `.github/PULL_REQUEST_TEMPLATE.md`
- [x] T003 [US5] `CODE_OF_CONDUCT.md`, `SUPPORT.md`
- [x] T004 [US1] [US2] [US5] `test/community-files.test.ts`

## Phase 2: Changelog convention

- [x] T005 [US4] `scripts/release-check.mjs`: reject an "Unreleased" section heading
- [x] T006 [US4] `test/release-check.test.ts`
- [x] T007 [US4] `CONTRIBUTING.md`: "The changelog has no Unreleased section"

## Phase 3: Compatibility policy

- [x] T008 [US3] `docs/compatibility.md`
- [x] T009 [US3] `CONTRIBUTING.md`: "Compatibility"; links from `README.md`, `CHANGELOG.md`

## Phase 4: Polish

- [x] T010 `npm run lint`, `npm run typecheck`, `npm test` pass
- [ ] T011 An admin sets the topics and the homepage, and decides on Discussions
- [ ] T012 After the merge: the community profile lists every recommended file, and the new issue
  page offers the three forms
