# Tasks: Use one account's OAuth refresh token

**Input**: [spec.md](spec.md), [plan.md](plan.md)

Each phase after the first is one pull request. Phases 2 to 5 start after the specification is accepted.

## Phase 1: Specify

- [x] T001 The parts of #183 and #184 read, and what they lack
- [x] T002 A prototype: one account, two processes, a failed write (not merged)
- [x] T003 spec.md, plan.md and the entry in `docs/roadmap.md`
- [x] T004 Review, and the eight decisions in "Decisions for the reviewer"

## Phase 2: Shared parts

- [x] T005 The lease and taking it over, tested with two child processes: a slow provider, a holder that was killed, and a
      holder whose write failed
- [x] T006 Tokens kept in memory and written again when the store cannot be written, for both modes
- [x] T007 `UpstreamClient`: no secret, `clientAuthentication`, a token endpoint alone, a given redirect URI, no identity
- [x] T008 The account's record: its binding, the digest of the given token, the ended marks that are not
      deleted when unused, and every row of "What an answer does to the store"

## Phase 3: The type, with a given token

- [x] T009 The schema, the loader's rules, the JSON Schema, `docs/configuration.md`
- [x] T010 `serve` and `validate`, with the `shared-account` warning and `--check-credentials`
- [x] T011 The message for a sign-in that ended, and `docs/how-to/fix-common-errors.md`
- [x] T012 The refusals in "Where it does not work"

`refreshTokenEnv` is required until `auth login` exists, and `provider` takes
only the fields a renewal uses. T014 makes the first optional and adds
`authorizationEndpoint`, `scopes`, `authorizationParams`, `identity` and
`redirectUri`.

## Phase 4: Signing in

- [ ] T013 The loopback listener and starting a browser
- [ ] T014 `auth login`, with `--no-browser` and a pasted address
- [ ] T015 `auth status` and `auth logout`

## Phase 5: Guide

- [ ] T016 `docs/how-to/`: the guide, when to choose which, and links from the two neighbouring guides
- [ ] T017 `init`, `install` and `connect`
- [ ] T018 A run by hand against a provider that replaces refresh tokens, on two operating systems
