# Tasks: Signed requests (AWS Signature Version 4 and HMAC schemes)

**Input**: [spec.md](spec.md), [plan.md](plan.md)

Issue #276 is for a specification and a decision. Phases 1 to 3 are that work and are done. Phase 4 is the decision.
The build gets issues of its own: phase 5 is the first step, #380.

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

- [x] T010 Review of spec.md and plan.md: decision 1 is accepted, as #380 says
- [x] T011 The decision recorded in the status line of spec.md
- [ ] T012 An issue for the first step (#380), and one for the second

## Phase 5: Build the first step (#380)

- [x] T013 The signer, `src/executor/aws-sigv4.ts`, with AWS's 38 cases (FR-001) and special characters compared with botocore
- [x] T014 The provider, `src/executor/aws-credentials.ts`, on the hook of `digest`, now `perRequest` (FR-002, FR-003, FR-005, FR-007)
- [x] T015 The section, its rules and the names that are refused or left out (FR-004)
- [x] T016 The line about the clocks, for an API, GraphQL and SOAP (FR-006)
- [x] T017 `application/x-amz-json-1.0` and `-1.1` for a described call, and as the type of an answer (FR-012)
- [x] T018 `validate`, `env`, presets, `init`'s note, the refusal with `api.mcp`
- [x] T019 The reference, the guide with SQS and its IAM policy, "Use a message queue", "Fix common errors", the roadmap
- [x] T020 Run against Moto and SeaweedFS, and against real SQS with a made-up key and a wrong clock
- [ ] T021 A run against AWS with a real account. None was available, and the guide says so (FR-008)
