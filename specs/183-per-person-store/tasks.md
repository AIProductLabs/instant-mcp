# Tasks: What per-person sign-in keeps, and the commands that look after it

**Input**: [spec.md](spec.md), [plan.md](plan.md)

- [x] T001 `src/store/change.ts`: the counter file
- [x] T002 `src/store/lock.ts`: a lock that waits
- [x] T003 `src/store/file-store.ts`: `shared`, the counter on every write, reading again when
  it moved, `transact`
- [x] T004 `test/store/shared.test.ts`, with `test/helpers/store-child.mjs` for several
  processes at once
- [x] T005 `src/auth-server/store.ts`: people, sign-ins, signing keys
- [x] T006 `test/auth-server/person-store.test.ts`
- [x] T007 `src/cli/auth.ts`, `src/cli/run.ts`: `auth list`, `remove`, `rotate-key`
- [x] T008 `src/cli/store.ts`: `store` commands share the store in the mode
- [x] T009 `test/auth-cli.test.ts`: each command as a child process beside an open store
- [x] T010 Each safety test run with its defense taken out ([checklist.md](checklist.md))
- [x] T011 Coverage floors for `src/auth-server/**` and `src/store/**`
- [x] T012 `docs/configuration.md`, `docs/how-to/fix-common-errors.md`,
  `docs/how-to/keep-secrets-between-restarts.md`, `docs/roadmap.md`;
  T017 of [136](../136-per-person-upstream/tasks.md)

Left for the issues that follow:

- #184: revocation at `provider.revocationEndpoint` in `auth remove`; renewal, which calls
  `renewGrant`.
- #185: `serve` opens the store as shared and checks `signIn` and the keys on every request;
  how a refresh token names its sign-in.
