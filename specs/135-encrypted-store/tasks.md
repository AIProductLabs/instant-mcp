# Tasks: An encrypted local store for secrets obtained at run time

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: The store

- [x] T001 [US1] `types.ts`: `SecretStore`, `RecordKey`, `RecordInfo`, `StoreError`
- [x] T002 [US1] `crypto.ts`: read keys from the environment, key id, seal and unseal
- [x] T003 [US3] `lock.ts`: one writer; take over a lock whose process is gone
- [x] T004 [US1-3] `file-store.ts`: open, permission check, parse, atomic write, get, put, delete,
  list
- [x] T005 [US4] `file-store.ts`: `rotate`, all records or none
- [x] T006 [US6] `file-store.ts`: expiry, unused time, `sweep`, `deleteOwner`, `unreadable`
- [x] T007 `reads.ts`: values read during a call

## Phase 2: Configuration and commands

- [x] T008 [US1] `schema.ts`, `loader.ts`: the `store` section; regenerate the JSON Schema
- [x] T009 [US5] `cli/store.ts`, `run.ts`: `store key`, `list`, `rotate`, `delete`
- [x] T010 [US3] `cli/store.ts`, `run.ts`: `serve` opens, checks, sweeps and closes the store
- [x] T011 `serve-env.ts`: `env` refuses a configuration with a store
- [x] T012 `executor.ts`: redact what a call read from the store

## Phase 3: Tests and documentation

- [x] T013 [US1-4, US6] `test/store/file-store.test.ts`
- [x] T014 `test/store/redaction.test.ts`
- [x] T015 [US3-5] `test/store-cli.test.ts`
- [x] T016 `docs/configuration.md`, the how-to guide, `fix-common-errors.md`, `architecture.md`,
  `roadmap.md`, `README.md`
