# Tasks: Deploy recipes for quick-start hosts (Fly.io first)

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: The Fly.io recipe

- [x] T001 [US1] `deploy/fly/fly.toml`: the image by version, `serve`, the variables, the HTTP
  service, the `/healthz` check, scale to zero
- [x] T002 [US1] [US3] [US4] `deploy/fly/README.md`: the sequence, OAuth, logs, changes, and what
  was verified
- [x] T003 [US1] Run the image with the recipe's variables under Docker; quote its output

## Phase 2: The page for every host

- [x] T004 [US2] [US4] `docs/deploy.md`: what every deployment needs, the Fly.io section, and the
  table for another host
- [x] T005 [US2] Links from `docs/how-to/README.md`, `docs/how-to/configure-from-environment.md`,
  `docs/roadmap.md` and the README's status table

## Phase 3: Checks

- [x] T006 [US1] [US4] `test/deploy.test.ts`: version tag, no secret, variables accepted by
  `readServeEnv`, the allowlist of `examples/nws`, port and health check, the version stated on
  both pages

## Phase 4: Needs the maintainer

- [ ] T007 [US1] Follow `deploy/fly/README.md` on a Fly.io account; record the date, and the
  measured cost at idle, in `deploy/fly/README.md` and `docs/deploy.md`; correct any step that
  differed
- [ ] T008 A second recipe, for the host that is asked for, by someone who has deployed it
