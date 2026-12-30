# Tasks: Sign in with a signed token

**Input**: [spec.md](spec.md), [plan.md](plan.md)

Each phase after the first is one pull request. Phases 2 to 4 start after the specification is accepted.

## Phase 1: Specify

- [x] T001 The token request of #41, the keychain of #49 and the redirect rule read
- [x] T002 Six providers' documentation, RFC 7523 and RFC 10070 read
- [x] T003 A prototype: key forms, errors, an independent server, two real endpoints (not merged)
- [x] T004 spec.md, plan.md and the entry in `docs/roadmap.md`
- [x] T005 Review, and the eight decisions in "Decisions for the reviewer"

## Phase 2: The key, and a token sent directly

- [x] T006 The key from its text: every form, every refusal, and no part of it in a message
- [x] T007 The schema, the loader's rules, the JSON Schema, `docs/configuration.md`
- [x] T008 The signer: the claims, the times, a key that is replaced
- [x] T009 The provider for `signed-jwt`: use again, renewal, a `401`, redaction
- [x] T010 `validate` and `serve`: the line about the key, `key-file-exposed`, the refusals in "The commands"

## Phase 3: The token endpoint

- [x] T011 How the client says who it is, as a part of the token request; no change with a secret
- [x] T012 `private_key_jwt`, tested against `oidc-provider`: accepted, wrong key, wrong audience, expired
- [x] T013 `oauth2-jwt-bearer`, tested against a local endpoint: the same four, and Google's key file
- [x] T014 The endpoint's error code, and `docs/how-to/fix-common-errors.md`

## Phase 4: Guide

- [x] T015 `secret set --key`
- [x] T016 `docs/how-to/`: the guide, with Google, Okta and App Store Connect, and links from the neighbouring guides
- [x] T017 A run by hand against a real provider, or the reason it was not done: **not done with a real account**,
      because none was available. On 2026-12-30, with a new key and a made-up account, Google's token endpoint answered
      `400 invalid_grant` and App Store Connect `401 NOT_AUTHORIZED`. That does not show that a signature is accepted.
      The guide says so under "What has been run"
