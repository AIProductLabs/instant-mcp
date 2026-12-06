# Tasks: Publish to npm

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Package

- [x] T001 [US1] `package.json`: version `0.1.0`, `repository`, `homepage`, `bugs`, `keywords`,
  `prepack`; `package-lock.json` version
- [x] T002 [US1] `scripts/pack-smoke.mjs` and the `smoke:pack` script

## Phase 2: Workflows

- [x] T003 [US1] Run the smoke test in `.github/workflows/ci.yml`
- [x] T004 [US2] `.github/workflows/release.yml`

## Phase 3: Documentation

- [x] T005 [US2] `CHANGELOG.md`; checks and release steps in `CONTRIBUTING.md`
- [x] T006 [US3] `README.md` and `docs/getting-started.md` lead with `npx instant-mcp`

## Phase 4: Polish

- [x] T007 `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`,
  `npm run smoke:pack` pass
- [ ] T008 Maintainer: npm ownership, `NPM_TOKEN` secret, changelog date, `v0.1.0` tag
