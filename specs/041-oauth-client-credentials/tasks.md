# Tasks: Upstream OAuth client credentials as a credential type

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Configuration

- [x] T001 [US1] `schema.ts`: the `oauth2-client-credentials` member of `credentials`;
  `CredentialsRef`, `credentialEnvNames`, `tokenUrlProblem`
- [x] T002 [US4, US5] `loader.ts`: `https` unless `http.allowPrivateNetwork`; both variables set
- [x] T003 [US1] `schema/instant-mcp.v1.schema.json` regenerated; field rows in
  `docs/configuration.md`

## Phase 2: The provider

- [x] T004 [US1] `client-credentials.ts`: the token request, the cached token, one request at a
  time, renewal before expiry
- [x] T005 [US2] `invalidate`: drop, ask once, and the five-second floor
- [x] T006 [US3] `types.ts`, `executor.ts`: the `token-endpoint` reason and its fixed messages
- [x] T007 [US1, US4] `defaults.ts`, `runtime.ts`, `lib/runtime.ts`: `credentialProviderFor`
  builds it with the `http` section and the outbound HTTP client

## Phase 3: Commands

- [x] T008 [US5] `run.ts`: `validate --check-credentials`
- [x] T009 [US5] `init`: the commented proposal from a `clientCredentials` flow; `operations --json`
- [x] T010 `install`, `connect`: two variables; `env`: refuse

## Phase 4: Tests and documentation

- [x] T011 [US1-4] `test/executor/client-credentials.test.ts`
- [x] T012 [US4, US5] `test/client-credentials.test.ts`, `test/serve-env.test.ts`
- [x] T013 `docs/how-to/use-oauth-client-credentials.md` and the pages that link to it
