# Tasks: Operations that finish later

**Input**: [spec.md](spec.md), [plan.md](plan.md)

Phases 2 and 3 start only if decision 1 of the specification is to build. Each is one pull request, with an issue of its own.

## Phase 1: Specify

- [x] T001 The executor, the call limit, the HTTP transport's time limit and `response.headers` read
- [x] T002 The MCP tasks extension, its support in clients and in the SDK read
- [x] T003 A prototype against a local API and UniProt (not merged)
- [x] T004 spec.md, plan.md and the entry in `docs/roadmap.md`
- [x] T005 Review, and the seven decisions in "Decisions for the reviewer"

## Phase 2: The wait

- [x] T006 `wait` in the schema, the loader's rules, the JSON Schema, `docs/configuration.md`
- [x] T007 The state read before shaping; final, failed, missing and unlisted values; `runningStatus`; a followed redirect
- [x] T008 The pause, `Retry-After` in both forms, `maxSeconds`, the call limit, cancellation
- [x] T009 The time limit of a request over HTTP, and the time a platform leaves
- [x] T010 The note, the sentence in the tool's description, one log entry with the number of checks
- [x] T011 A guide in `docs/how-to/`, run against a public API

## Phase 3: The next call

- [x] T012 `continuesIn` in the schema, and the loader's rules
- [x] T013 Arguments from a field, a header, an argument and an address, with a test for each refusal
- [x] T014 The note, in both tool modes, and the added sentence when a start gets no answer
- [x] T015 The guide and `docs/configuration.md`
