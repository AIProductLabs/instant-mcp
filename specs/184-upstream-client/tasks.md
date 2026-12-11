# Tasks: The upstream OAuth client and the `person` credential

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 `test/helpers/upstream-provider.ts`: the offline test provider, with its switches (an
  ID token or an identity endpoint, a rotating or a fixed refresh token, a refresh that ends the
  old access token, an error reported with HTTP 200) and an API that answers each person as
  themselves
- [x] T002 [US5] `src/auth-server/upstream.ts`: `begin`, `complete`, discovery, keys, the ID
  token, the identity endpoint
- [x] T003 [US2] `src/auth-server/upstream.ts`: `refresh`, `revoke`
- [x] T004 [US5] `test/auth-server/upstream.test.ts`
- [x] T005 [US3] `src/auth-server/store.ts`: `obtainedAt`, `endGrant`; cases in
  `test/auth-server/person-store.test.ts`
- [x] T006 [US1] [US2] [US3] [US4] `src/auth-server/credential.ts`: `PersonCredentialProvider`
- [x] T007 `test/auth-server/credential.test.ts`, on the real store, upstream client and executor
- [x] T008 [US6] `src/cli/auth.ts`: revocation in `auth remove`; cases in `test/auth-cli.test.ts`
- [x] T009 Each safety test run with its defense taken out ([checklist.md](checklist.md))
- [x] T010 `docs/configuration.md`, `docs/architecture.md`, `docs/how-to/fix-common-errors.md`,
  `docs/roadmap.md`; T018 of [136](../136-per-person-upstream/tasks.md)

Left for the issues that follow:

- #185: the server opens the store, makes `UpstreamClient` and `PersonCredentialProvider` and
  hands the provider to the runtime; it calls `begin` only for an approved consent form and
  `complete` only for a callback whose state belongs to the browser (D-08); it checks `allow`
  before `putGrant` (D-17); `serve` stops refusing the mode.
- #186: GitHub and Google run for real, which settles how each takes the client secret. Seen on
  2026-12-11 with a client neither provider knows
  ([specs/186-per-person-guide](../186-per-person-guide/spec.md)): GitHub's token endpoint, the
  secret in the body, answered `404`; Google's, the secret in a Basic header, answered
  `invalid_client`. Whether each accepts a real client's secret that way is still to be run.
