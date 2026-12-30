# Implementation Plan: The operator sets the `Accept` header

**Spec**: [spec.md](spec.md)

## Design

- **`src/config`**: `api.accept` and `operations.<id>.accept`, one check for both, and the refusals.
- **`src/executor/accept.ts`**: the default, in one place.
- **`src/executor/executor.ts`**: the order of FR-001.
- **`src/executor/login.ts`**: `api.accept` where `api.headers` goes.
- **`src/cli/serve-env.ts`**: `env --config` refuses both.

## Constitution check

- **I**: an API description cannot set it, and no tool has it as an argument.
- **II**: it does not change where a request goes; another host does not get it.
- **III**: it is not a secret. An error does not quote it, in case one was put there.
- **VI**: the order and the refusals have tests.

No deviation.
