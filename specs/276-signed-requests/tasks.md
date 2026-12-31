# Tasks: Signed requests (AWS Signature Version 4 and HMAC schemes)

**Input**: [spec.md](spec.md), [plan.md](plan.md)

Issue #276 is for a specification and a decision. Phases 1 to 3 are that work and are done. Phase 4 is the decision.
The build gets issues of its own.

## Phase 1: Read

- [x] T001 The neighbouring specifications: #269, #314, #317, #321
- [x] T002 AWS's rules, its test suite, RFC 9421, and the documentation of the other schemes in the comparison

## Phase 2: Try (nothing merged)

- [x] T003 A signer against AWS's 38 vectors
- [x] T004 The same through the real executor: SeaweedFS, Moto, redirects, redaction, and AWS with a made-up key
- [x] T005 The flat list against published examples
- [x] T006 The survey of public descriptions

## Phase 3: Write

- [x] T007 spec.md: `aws-sigv4`, and the decision on a general form
- [x] T008 plan.md: findings, what was not verified, constitution check
- [x] T009 `docs/roadmap.md` and the section in "Use a message queue"

## Phase 4: Decide

- [ ] T010 Review of spec.md and plan.md, and the six decisions in "Decisions for the reviewer"
- [ ] T011 The decision recorded in #276 and in the status line of spec.md
- [ ] T012 If decision 1 is accepted: an issue for the first step and one for the second
