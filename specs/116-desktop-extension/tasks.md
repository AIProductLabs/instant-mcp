# Tasks: Claude Desktop extension bundle built on each release

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: The bundle

- [x] T001 [US1] `extension/manifest.json`: the three settings, the `node` server, the variables
- [x] T002 [US1] `extension/server/launch.js` and `index.js`: the form to `serve --api`
- [x] T003 [US1] `test/extension.test.ts`: the mapping (empty token, unfilled placeholder,
  inherited token), the manifest, and the command line starting the server

## Phase 2: Build and checks

- [x] T004 [US3] `scripts/build-extension.mjs`: stage, pinned `mcpb validate` and `pack`, unpack,
  start the packed server; `npm run smoke:extension`
- [x] T005 [US3] `.github/workflows/ci.yml`: run it on every pull request

## Phase 3: Release

- [x] T006 [US2] `publish-extension` in `.github/workflows/release.yml`

## Phase 4: Documentation

- [x] T007 `README.md`: the "Install" section and the feature table
- [x] T008 `docs/how-to/install-in-claude-desktop.md`, listed in `docs/how-to/README.md`
- [x] T009 `docs/clients.md`: the extension, unverified
- [x] T010 `CONTRIBUTING.md`: the job, the "Claude Desktop extension" section, what to do if it
  fails

## Phase 5: Polish

- [x] T011 `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke:pack`,
  `npm run smoke:extension` pass
- [ ] T012 First release after this change: `publish-extension` passes and the README's link
  downloads the file
- [ ] T013 Install the file in Claude Desktop by hand and record it in `docs/clients.md` (#39)
