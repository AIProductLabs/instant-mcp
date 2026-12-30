# Tasks: Sign in through an API's own login call

**Input**: [spec.md](spec.md), [plan.md](plan.md)

Each phase after the first is one pull request. Phases 2 and 3 start after the specification is accepted.

## Phase 1: Specify

- [x] T001 The token request of #41, the described calls of #289 and the retry rule read
- [x] T002 A prototype against Pi-hole and qBittorrent, and Metabase with `curl` (not merged)
- [x] T003 spec.md, plan.md and the entry in `docs/roadmap.md`
- [x] T004 Review, and the eight decisions in "Decisions for the reviewer"

## Phase 2: The login

- [x] T005 The schema, the loader's rules, the JSON Schema, `docs/configuration.md`
- [x] T006 `Set-Cookie` headers kept apart, and a cookie's value and lifetime read
- [x] T007 The held token as a part of its own; no change for client credentials
- [x] T008 The login: writing it, the tokens, the lifetime, redaction
- [x] T009 Refused, wait and no answer; a token never accepted; one login a minute after refusals
- [x] T010 `refusedStatus` in the exchange; `401` only for every other type
- [x] T011 `validate`, `--check-credentials`, `install`, `connect`, and the refusals in "The commands"
- [x] T012 Through `serve`, for a token and for a cookie: first login, expiry, refused login, parallel calls
- [x] T013 The messages in `docs/how-to/fix-common-errors.md`

## Phase 3: Logout and guide

- [x] T014 Logout when the server stops and after a token was replaced
- [x] T015 `docs/how-to/`: the guide, which names an API key first, with links from the neighbouring guides
- [x] T016 A run by hand of the built commands against Pi-hole and qBittorrent, and Metabase and the vCenter simulator `vcsim`
  in place of an API of "Read, not run": see "The run of phase 3" in plan.md
