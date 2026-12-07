# Tasks: Inbound OAuth for the HTTP transport (MCP authorization)

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Configuration

- [x] T001 [US1] `server.auth.type: oauth` (`issuer`, `audience`, `resource`, `requiredScopes`,
  `allowPrivateNetwork`) in `src/config/schema.ts`
- [x] T002 [US1] Tests: `test/config-server.test.ts`

## Phase 2: The check

- [x] T003 [US1] `InboundAuthenticator` and `AuthDecision` in `src/transport/auth.ts`;
  `BearerTokenAuth.authenticate`
- [x] T004 [US1] `src/transport/oauth.ts`: `OAuthTokenAuth.authenticate` (signature, issuer,
  expiry, audience, algorithms, scopes) and the challenges
- [x] T005 [US4] Issuer discovery, bounded key download, refresh on an unknown key id and on age
- [x] T006 [US2] Protected resource metadata document and paths
- [x] T007 Tests: `test/helpers/auth-server.ts`, `test/transport/oauth.test.ts`

## Phase 3: Transport and CLI

- [x] T008 [US1] `HttpTransportAdapter` calls the authenticator, answers 401 or 403, and serves
  the metadata
- [x] T009 [US3] Subject and token in the request context; `subject` in the log line; the token
  redacted from the log line and the tool result
- [x] T010 [US4] `serve` builds and starts `OAuthTokenAuth` for the HTTP transport and exits 1
  when the issuer cannot be read
- [x] T011 Tests: `test/cli-oauth.test.ts`

## Phase 4: Documentation

- [x] T012 [US5] `docs/how-to/sign-in-with-oauth.md`, `docs/configuration.md`
- [x] T013 `README.md`, `SECURITY.md`, `docs/architecture.md`, `docs/getting-started.md`,
  `docs/how-to/README.md`, `docs/how-to/require-a-token.md`, `docs/how-to/read-the-logs.md`,
  `docs/how-to/fix-common-errors.md`

## Phase 5: Polish

- [x] T014 `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke:pack` pass

## Not done

- [ ] T015 Connect Claude and ChatGPT to a deployed instance and record what each required
  (acceptance item of the issue; needs a deployment and accounts)
