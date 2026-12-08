# Tasks: Property and fuzz tests

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: Harness

- [x] T001 [US4] `fast-check` in `devDependencies`; `npm run test:property`
- [x] T002 [US4] `test/property/support.ts`: seed and case count from the environment, the
  reproduce line, hostile strings

## Phase 2: Properties

- [x] T003 [US3] `address.property.test.ts`
- [x] T004 [US1] `request.property.test.ts`: origin and segments, query pairs, path separators,
  header line breaks, the credential
- [x] T005 [US2] `loader.property.test.ts`: generated documents, JSON/YAML agreement, subtree
  and byte mutations, arbitrary bytes, depth, reference rings, YAML anchors, prototype names,
  repeated keys, the sanitizer

## Phase 3: Fix what they found

- [x] T006 [US1] `request.ts`: refuse encoded separators in path values
- [x] T007 [US1] `normalize.ts`: skip templates with a stray brace or an encoded dot segment
- [x] T008 [US3] `address.ts`: compare IPv6 groups, refuse `64:ff9b:1::/48`
- [x] T009 [US2] `parse.ts`: sanitize parser messages; check YAML depth before composing
- [x] T010 [US2] `sanitize.ts`: remove hidden characters before collapsing spaces
- [x] T011 `regressions.test.ts`: one example per defect

## Phase 4: CI, documentation and polish

- [x] T012 [US4] `.github/workflows/property.yml`: nightly, new seed, 5,000 cases
- [x] T013 `CONTRIBUTING.md`: "Property tests"; `docs/configuration.md` and
  `docs/how-to/fix-common-errors.md` for the changed behavior
- [x] T014 `npm run lint`, `npm run typecheck`, `npm run test:coverage` pass
