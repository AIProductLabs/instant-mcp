# Tasks: Resolve the upstream credential per call, behind one interface

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: The interface

- [x] T001 [US2] `types.ts`: `CredentialProvider`, `CredentialContext`, `AppliedCredential`,
  `CredentialUnavailable`; `subject` in `ExecuteOptions`
- [x] T002 [US1] `defaults.ts`: `EnvCredentialProvider` on the new interface;
  `credentialProviderFor`

## Phase 2: The executor

- [x] T003 [US1] `executor.ts`: no `credentials` option, no default provider
- [x] T004 [US2] `executor.ts`: resolve per request with the subject; secrets from the provider
- [x] T005 [US3] `executor.ts`: `invalidate` after a `401`; one retry, reads only
- [x] T006 [US4] `executor.ts`: fixed messages for an unavailable credential; thrown errors hidden

## Phase 3: Wiring

- [x] T007 [US1] `runtime.ts`, `run.ts`: build the provider from `config.credentials`
- [x] T008 [US2] `server.ts`: pass the subject of the current request with the call

## Phase 4: Tests and documentation

- [x] T009 [US1] Existing executor, shaping and property tests build the provider with its section
- [x] T010 [US2-4] `test/executor/credential-provider.test.ts`
- [x] T011 [US2] `test/transport/credential-subject.test.ts`
- [x] T012 `docs/architecture.md`: the credential boundary
