# Tasks: gRPC services, unary calls

**Input**: [spec.md](spec.md), [plan.md](plan.md)

Issue #272 is for a specification and a decision. Phases 1 to 3 are that work and are done. Phase 4 is the
decision. Phase 5 starts only if the decision is to build.

## Phase 1: Read

- [x] T001 The seams in the code: the network client, the address check, the GraphQL kind
- [x] T002 The neighbouring issues: #209, #271, #274, #277, #310

## Phase 2: Try (prototype not merged)

- [x] T003 Nine public descriptor sets read, and their input schemas made
- [x] T004 An HTTP/2 client tried against a server that misbehaves
- [x] T005 Envoy in front of a plain gRPC server, and a public Connect service, called by Instant MCP

## Phase 3: Write

- [x] T006 spec.md: the recommendation, the comparison, the gateway, and the design if it is built
- [x] T007 plan.md: findings, costs, constitution check, follow-up issues
- [x] T008 `docs/how-to/use-a-grpc-service.md`, its entry in the list of guides, and `docs/roadmap.md`

## Phase 4: Decide

- [ ] T009 Review of spec.md and plan.md, and the six decisions in "Decisions for the reviewer"
- [ ] T010 The decision recorded in #272
- [ ] T011 Follow-up issue opened for `access: read` on a `POST`

## Phase 5: Build (only if the decision is to build)

- [ ] T012 The kind, the descriptor set and the input schema
- [ ] T013 The HTTP/2 client and calls
- [ ] T014 Reflection for `init` and `refresh`
