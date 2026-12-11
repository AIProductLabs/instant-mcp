# Tasks: `invalidate` is told which credential was refused

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 [US1] `src/executor/types.ts`: `RefusedCredentialRequest`; `invalidate` takes it; the
  contract of `resolve` for a credential that expires
- [x] T002 [US1] `src/executor/executor.ts`, `src/mcp-upstream/post.ts`: the credential of the
  refused request passed to `invalidate`, for a read and for a write
- [x] T003 [US3] `src/executor/credential.ts`: `sameCredential`, `tokenTimes`,
  `statedLifetimeMs`
- [x] T004 [US2] `src/executor/client-credentials.ts`, `src/executor/defaults.ts`: the two
  providers with an `invalidate` use the refused credential
- [x] T005 `test/executor/credential.test.ts`, and cases in `credential-provider.test.ts`,
  `client-credentials.test.ts`, `keychain-credential.test.ts`, `test/mcp-upstream/client.test.ts`
- [x] T006 [US4] Every existing test passes; two changed assertions
- [x] T007 `docs/architecture.md`, `docs/how-to/use-oauth-client-credentials.md`,
  `docs/configuration.md`; `specs/136-per-person-upstream/tasks.md` T015
