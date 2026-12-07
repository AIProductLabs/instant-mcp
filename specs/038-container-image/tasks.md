# Tasks: Official container image, published on release

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Image

- [x] T001 [US1] `Dockerfile`: install stage, final stage, labels, non-root user, health check,
  default command
- [x] T002 [US1] `.dockerignore`: only an `npm pack` tarball enters the build context

## Phase 2: Example

- [x] T003 [US1] `examples/docker/instant-mcp.yaml` and `compose.yaml`: the image beside the pet
  store mock
- [x] T004 [US1] `examples/petstore/mock-api.mjs`: `HOST` chooses the listen address
- [x] T005 [US1] `examples/docker/README.md`: the Compose commands and a `docker run` command
- [x] T006 [US1] `test/examples.test.ts`: the example configuration validates; the Compose file
  passes tokens by variable and publishes on loopback only

## Phase 3: Checks

- [x] T007 [US1] [US2] `scripts/docker-smoke.mjs`, using helpers exported from
  `scripts/smoke-lib.mjs`
- [x] T008 [US4] `.github/workflows/docker.yml`: build from the packed tarball and run the smoke
  test on pull requests that touch the image; no push

## Phase 4: Publishing

- [x] T009 [US3] `publish-image` job in `.github/workflows/release.yml`
- [x] T010 [US3] `.github/dependabot.yml`: the `docker` ecosystem; `.github/CODEOWNERS`: the
  `Dockerfile`

## Phase 5: Documentation

- [x] T011 `docs/how-to/run-with-docker.md`, listed in `docs/how-to/README.md`
- [x] T012 `README.md` status table, `docs/roadmap.md`, `docs/getting-started.md`,
  `docs/configuration.md`, `docs/how-to/require-a-token.md`
- [x] T013 `CONTRIBUTING.md`: "Container image", the `publish-image` row, failure handling, and
  the registry's one-time setup

## Phase 6: Polish

- [x] T014 `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke:pack` and
  `node scripts/docker-smoke.mjs` pass
- [ ] T015 First release after this change: `publish-image` pushes both architectures; the
  maintainer makes the package public
- [ ] T016 After issue #35: the no-file form, and its acceptance line
