# Tasks: SOAP, calls

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 The envelope: `src/soap/envelope.ts`
- [x] T002 What an answer can hold, and the reader: `src/soap/answer-shape.ts`, `src/soap/answer.ts`
- [x] T003 `SoapExecutor`, wired in the runtime; `serve` accepts `api.soap`
- [x] T004 `validate` checks response paths; `stats` counts `soap-fault`
- [x] T005 `test/soap-calls.test.ts`, with the property test and the check by libxml2; `test/soap-cli.test.ts`
- [x] T006 The guide `docs/how-to/use-a-soap-service.md`, and the reference pages
- [x] T007 Public services run by hand, in [plan.md](plan.md)
