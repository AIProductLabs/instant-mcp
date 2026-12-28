# Tasks: Sources beyond OpenAPI

**Input**: [spec.md](spec.md), [plan.md](plan.md)

Issue #209 is for a specification and a decision. Phases 1 to 3 are that work and are done. Phase
4 is the decision. Phase 5 starts only if the decision is to build; each item becomes a follow-up
issue with a spec directory of its own.

## Phase 1: Read

- [x] T001 The seams in the code: `ApiDescriptionSource`, `Operation` and its kinds, the catalog,
  `ApiExecutor`, path serialization, `init`, `fetch`, `refresh`, `serve --api`
- [x] T002 The Discovery reference, the GraphQL and GraphQL-over-HTTP specifications, Arazzo 1.1.0

## Phase 2: Measure (scripts not merged)

- [x] T003 518 published Discovery documents converted and loaded; repeated downloads hashed; one
  converted method called
- [x] T004 GitHub's and Linear's GraphQL schemas parsed, operations validated, input types sized
- [x] T005 Two OData `$metadata` documents counted

## Phase 3: Write

- [x] T006 spec.md: the seam, the rules, reads and writes, Discovery and GraphQL in detail, the
  order for the rest, testing
- [x] T007 plan.md: the order and its reasons, findings, constitution check, follow-up issues
- [x] T008 `docs/roadmap.md`: the item, as specified and awaiting a decision

## Phase 4: Decide

- [ ] T009 Review of spec.md and plan.md, and the eight decisions in "Decisions for the reviewer"
- [ ] T010 The decision recorded in #209
- [ ] T011 Follow-up issues opened for the chosen sources

## Phase 5: Build (only if the decision is to build)

- [ ] T012 Google Discovery documents as an API description
- [ ] T013 Guide for a Google API, with the run by hand
- [x] T014 GraphQL: the kind, the configuration, the snapshot and the documents ([#228](../228-graphql-kind/spec.md))
- [x] T015 GraphQL: calls ([#230](../230-graphql-calls/spec.md))
- [ ] T016 GraphQL guide, with the run by hand
- [x] T017 `import postman` ([#270](../270-import-postman/spec.md))
