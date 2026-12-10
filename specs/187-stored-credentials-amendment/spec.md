# Feature Specification: Constitution amendment for stored credentials

**Feature Branch**: `fv/187-work` (issue AIProductLabs/instant-mcp#187)

**Created**: 2026-12-10

**Status**: Implemented. The constitution is at version 1.1.0.

**Input**: "Part of the build of #136 (each person calls the upstream API as themselves, option 3:
a built-in authorization server). Step 7: constitution amendment for stored per-person credentials
(principle III). Lands with #183."

## Why

Principle III says where secrets must not be: ordinary configuration documents, logs, traces,
cache keys, error messages and tool output. It was written when Instant MCP kept no credential:
each one was resolved from the environment or the keychain when a call needed it.

That is no longer the whole picture. The `store` section (spec 135) keeps what a credential
provider obtains at run time, and the per-person mode (spec 136, issue #183) will keep each
person's upstream tokens, refresh token digests and the signing key of the built-in authorization
server. The principle said nothing about a store, so a store in plain text would not have broken
it. The plan of spec 136 found this in its constitution check and proposed the sentence.

## The amendment

Version 1.0.0 to 1.1.0 (minor: guidance materially expanded, no principle removed or redefined).

1. **Principle III, a fifth rule**:

   > Credentials that Instant MCP obtains or creates while it runs (for example a person's
   > upstream tokens, or a signing key) and keeps in storage of its own MUST be encrypted at rest
   > with a key that is not kept with them. The key is resolved like any other secret: it MUST NOT
   > be in the store or in an ordinary configuration document. A copy of the store without the key
   > MUST NOT yield a credential.

2. **Principle III, the rationale** gains its reason: a store is copied, backed up and mounted by
   people and systems that must not gain the accounts in it.
3. **Principle VI** lists the safety boundaries that must have tests for the allowed and the
   rejected path. "The encryption of stored credentials" is added to that list. The principle
   already covered every boundary of principles I to III; the list now names this one.
4. **The version line**: 1.1.0, last amended 2026-12-10.

The title of principle III is unchanged, so every plan that cites it still reads correctly.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A reviewer can refuse a plain-text store (Priority: P1)

A pull request adds a place where Instant MCP keeps a token it obtained. The reviewer checks it
against the constitution and finds a rule that decides the matter.

**Independent Test**: read principle III of `.specify/memory/constitution.md`.

**Acceptance Scenarios**:

1. **Given** a change that writes an obtained token to a file in plain text, **Then** principle
   III forbids it.
2. **Given** a change that encrypts the token and writes the key into the same file, the same
   directory record or the configuration document, **Then** principle III forbids it.
3. **Given** a change that encrypts the token with a key from the environment, **Then** principle
   III allows it, and principle VI asks for a test of the store read with the key and without it.

### User Story 2 - Existing code already meets the rule (Priority: P1)

Nothing has to migrate when the amendment merges.

**Independent Test**: `npx vitest run test/store` passes on this branch, which changes no code.

**Acceptance Scenarios**:

1. **Given** the `store` section of spec 135, **Then** each value is sealed with AES-256-GCM, the
   key comes from the variables named by `store.keyEnv`, and a key in the configuration is an
   unknown field (`test/store/file-store.test.ts`, "keeps no value, and no key, in the file" and
   "cannot be read with another key, and says which record").

## Requirements *(mandatory)*

- **FR-001**: Principle III MUST require that credentials Instant MCP obtains or creates at run
  time and keeps in its own storage are encrypted at rest.
- **FR-002**: It MUST require that the key is not kept with them: not in the store, not in an
  ordinary configuration document.
- **FR-003**: It MUST state the outcome as well as the means: a copy of the store without the key
  yields no credential.
- **FR-004**: Principle VI MUST name the boundary among those that need tests.
- **FR-005**: The version MUST become 1.1.0 and the amendment date 2026-12-10.
- **FR-006**: No file under `src/` or `test/` changes.

## What the rule does not cover, and why

- **A secret the operator supplies.** `credentials.env` is read from the environment and
  `credentials.keychain` from the operating system's keychain, which `instant-mcp secret set`
  writes to. Neither is storage of Instant MCP's own; the first rule of principle III governs
  them, as before.
- **`instant-mcp install --copy-env`.** It copies a value the operator already holds into another
  program's configuration, only when asked, and says that the file is plain text. It keeps
  nothing for Instant MCP.
- **What is held in memory only**, such as a client-credentials access token (spec 041) or a
  pending authorization code. The rule is about what outlives the process.
- **Which cipher, and where the key comes from beyond "not with them".** Those are design
  decisions of the feature (spec 135: AES-256-GCM, `store.keyEnv`).

## Out of scope

- The sentence "An MCP access token MUST NOT be forwarded upstream as an API credential". The plan
  of spec 136 notes that token exchange would need it reworded. Token exchange is not being
  built, so the sentence stays.
- Principle V's "stateless where practical". The per-person mode states its deviation in its own
  plan, as the governance section asks; that is not an amendment.
