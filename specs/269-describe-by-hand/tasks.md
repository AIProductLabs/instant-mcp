# Tasks: Describe an HTTP call by hand

**Input**: [spec.md](spec.md), [plan.md](plan.md)

Issue #269 is for a specification and a decision. Phases 1 to 3 are that work and are done. Phase
4 is the decision. Phase 5 starts only if the decision is to build; each item becomes a follow-up
issue with a spec directory of its own.

## Phase 1: Read

- [x] T001 The seams in the code: the normalizer, `NormalizedOperation`, `buildRequest`, the form
  encoder, `renderResponse`, response shaping, `operations` and `api.headers` in the schema
- [x] T002 The neighbouring issues: #268, #270, #271, #274, and the rules set in #209

## Phase 2: Try (prototype not merged)

- [x] T003 Two calls compared with the same calls in an OpenAPI file; one run through `ApiExecutor`
- [x] T004 Property tests of JSON and XML bodies; XML answers converted within limits
- [x] T005 One public SOAP service called

## Phase 3: Write

- [x] T006 spec.md: the format, bodies, responses, the safety rules, what SOAP shares
- [x] T007 plan.md: findings, code changes, constitution check, follow-up issues
- [x] T008 `docs/roadmap.md`: the item, as specified and awaiting a decision

## Phase 4: Decide

- [ ] T009 Review of spec.md and plan.md, and the eight decisions in "Decisions for the reviewer"
- [ ] T010 The decision recorded in #269
- [ ] T011 Follow-up issues opened for what is chosen

## Phase 5: Build (only if the decision is to build)

- [ ] T012 Describe an HTTP call in the configuration
- [ ] T013 XML request bodies
- [x] T014 XML answers as JSON (#291)
