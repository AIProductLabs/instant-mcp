# Implementation Plan: Send a username and password as HTTP Basic authentication

**Spec**: [spec.md](spec.md)

## Design

- **Configuration** (`src/config/schema.ts`, `src/config/loader.ts`): the section and its rules.
  `credentialEnvPlaces` and `credentialKeychainPlaces` list what a section reads, each with the check
  its value must pass, so the loader, `serve`, `serve --api` and `install` need no list of their own.
- **Provider** (`src/executor/basic-credentials.ts`): reads each part with the provider a `bearer`
  value has, so the keychain's cache and its second read after a `401` are the same code.
- **Redaction** (`echoedForms` in `src/executor/credential.ts`): the forms are taken from the header
  that was sent, in the three places that send one. A value that changed during the call is therefore
  still redacted.
- **Choice** (`src/init/document.ts`): Basic is one more proposal, ranked after the others.

## Constitution check

- **II**: no new destination.
- **III**: no secret in the file, in an error or in a log; `emptyPassword` with a plain username is
  refused for that reason.
- **VI**: allowed and refused paths have tests.

No deviation.

## Decisions

- **`emptyPassword: true`, not `env: ""`.** A missing password is the common mistake, and must not
  look like the rare intention.
- **A plain username is not redacted.** It is often an account id that the API's answers are full
  of, and an agent needs it.
- **Operations that take only Basic do not stop others from sharing a token.** They did not before,
  and `serve --api` must not stop starting for such a description.
