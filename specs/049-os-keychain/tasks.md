# Tasks: Keep an API token in the operating system's keychain

**Input**: [spec.md](spec.md), [plan.md](plan.md)

## Phase 1: The keychains

- [x] T001 [US2] `keychain/types.ts`: `Keychain`, names, value rules, `KeychainError`
- [x] T002 [US2] `keychain/run.ts`: start a tool with the secret on standard input, a time limit
  and a signal
- [x] T003 [US1] `keychain/macos.ts`: `security`, storing through `security -i`
- [x] T004 [US1] `keychain/windows.ts`: Windows PowerShell and the credential functions
- [x] T005 [US1] `keychain/linux.ts`: `secret-tool`
- [x] T006 [US3] `keychain/index.ts`: `systemKeychain`, and a platform with none

## Phase 2: Configuration, provider and commands

- [x] T007 [US1] `config/schema.ts`, `loader.ts`: `credentials.keychain`, exactly one source;
  regenerate the JSON Schema
- [x] T008 [US1, US4] `executor/defaults.ts`: `KeychainCredentialProvider`; `types.ts`,
  `executor.ts`: the `keychain-missing` reason
- [x] T009 [US2, US5] `cli/secret.ts`, `run.ts`: `secret set`, `delete`, `list`; the hidden prompt
- [x] T010 [US3] `run.ts`: `validate` and `serve` look for the entry before they start
- [x] T011 [US5] `init`: `--keychain`; `install`: no `env`, `--copy-env` refused, the offer
- [x] T012 `serve-env.ts`: `env` says a host has no keychain
- [x] T013 `lib/runtime.ts`, `lib/keychain.ts`, `index.ts`: the `keychain` option and
  `systemKeychain`
- [x] T014 [US1] `executor.ts`: redact the encoded forms of a credential in a result

## Phase 3: Tests and documentation

- [x] T015 [US1-3] `test/keychain/backends.test.ts`, `test/keychain/run.test.ts`
- [x] T016 [US1, US4] `test/executor/keychain-credential.test.ts`
- [x] T017 [US1-3, US5] `test/keychain-cli.test.ts`
- [x] T018 [US1, US3] `scripts/keychain-smoke.mjs`, `.github/workflows/keychain.yml`
- [x] T019 `docs/configuration.md`, the how-to guide, `fix-common-errors.md`, `library.md`,
  `architecture.md`, `roadmap.md`, `README.md`, `CONTRIBUTING.md`
