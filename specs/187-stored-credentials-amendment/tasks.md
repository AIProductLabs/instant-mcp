# Tasks: Constitution amendment for stored credentials

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: The amendment

- [x] T001 [US1] `.specify/memory/constitution.md`, principle III: the rule for stored
  credentials, and its reason in the rationale
- [x] T002 [US1] `.specify/memory/constitution.md`, principle VI: the encryption of stored
  credentials in the list of tested boundaries
- [x] T003 `.specify/memory/constitution.md`: version 1.1.0, last amended 2026-12-10

## Phase 2: Migration

- [x] T004 [US2] Check every place that writes a file under `src/` against the rule: only
  `src/store` keeps credentials, and it meets it
- [x] T005 `specs/136-per-person-upstream/plan.md`: the row for principle III points at the
  amendment
- [x] T006 Check `.specify/templates/plan-template.md`, `CONTRIBUTING.md` and
  `docs/architecture.md` for text that the amendment contradicts: none

## Phase 3: Polish

- [x] T007 [US2] `npx vitest run test/store test/store-cli.test.ts` passes; `npm run lint` passes
