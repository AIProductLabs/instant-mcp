# Tasks: SOAP services from a WSDL

**Input**: [spec.md](spec.md), [plan.md](plan.md)

Issue #271 is for a specification and a decision. Phases 1 to 3 are that work and are done. Phase 4 is
the decision. Phase 5 starts only if the decision is to build; each item becomes a follow-up issue with
a spec directory of its own.

## Phase 1: Read

- [x] T001 The seams in the code: the GraphQL kind, its snapshot and executor, `download`, the XML writer
  (#290) and the XML reader (#291, pull request #294)
- [x] T002 The neighbouring issues: #269, #275, #276, #277, and the rules set in #209

## Phase 2: Try (prototype not merged)

- [x] T003 Ten public WSDLs read, and their input schemas made
- [x] T004 Random envelopes checked against the services' own schemas
- [x] T005 Three public services called; faults and lists of one looked at

## Phase 3: Write

- [x] T006 spec.md: what is read and refused, the call, the answer, safety, sign-in
- [x] T007 plan.md: findings, code changes, fixtures, constitution check, follow-up issues
- [x] T008 `docs/roadmap.md`: the item, as specified and awaiting a decision

## Phase 4: Decide

- [ ] T009 Review of spec.md and plan.md, and the nine decisions in "Decisions for the reviewer"
- [ ] T010 The decision recorded in #271
- [ ] T011 Follow-up issues opened for what is chosen

## Phase 5: Build (only if the decision is to build)

- [x] T012 The kind, the WSDL and its snapshot
- [x] T013 Calls
- [x] T014 WS-Security username tokens
- [x] T015 SOAP headers of a service's own ([305-soap-headers](../305-soap-headers/spec.md))
