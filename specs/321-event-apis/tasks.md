# Tasks: WebSocket, webhook and message queue APIs

**Input**: [spec.md](spec.md), [plan.md](plan.md)

Issue #321 is for a specification and a decision. Phases 1 to 3 are that work and are done. Phase 4 is the decision.

## Phase 1: Read

- [x] T001 The neighbouring specifications: #209, #272, #312, #313, and the open issue #276
- [x] T002 The documentation of the brokers and webhook providers, SEP-3415 and AsyncAPI

## Phase 2: Try (nothing merged)

- [x] T003 RabbitMQ, Redpanda and EMQX called through `serve`, and the two ways a message is lost
- [x] T004 A WebSocket client with this repository's address check, against a local server and two public ones
- [x] T005 The survey of public descriptions

## Phase 3: Write

- [x] T006 spec.md: a recommendation for each protocol, and the design of a WebSocket kind
- [x] T007 plan.md: findings, what was not verified, constitution check
- [x] T008 `docs/roadmap.md`

## Phase 4: Decide

- [ ] T009 Review of spec.md and plan.md, and the seven decisions in "Decisions for the reviewer"
- [ ] T010 The decision recorded in #321 and in the status line of spec.md
- [x] T011 #377: an issue for the guide "Use a message queue", if decision 2 is accepted
