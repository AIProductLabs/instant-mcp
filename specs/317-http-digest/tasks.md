# Tasks: Sign in with HTTP Digest

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 [US1] The section in `src/config`; JSON Schema regenerated
- [x] T002 [US1] `src/executor/username-password.ts`, used by `basic` and `wss-username` too
- [x] T003 [US1] [US3] `src/executor/digest.ts`: challenges and answers
- [x] T004 [US1] [US2] `src/executor/digest-credentials.ts` and `sendWith`
- [x] T005 `validate --check-credentials`, `env`, presets, and the refusal with `api.mcp`
- [x] T006 Tests: `test/executor/digest.test.ts`, `test/executor/digest-credentials.test.ts`,
      `test/digest-credentials.test.ts`
- [x] T007 The decision on NTLM and Kerberos, in the specification and `docs/architecture.md`
- [x] T008 Documentation: the reference, "Add credentials", and the pages that list credential types
