# Feature Specification: What per-person sign-in keeps, and the commands that look after it

**Feature Branch**: `fv/183-work` (issue AIProductLabs/instant-mcp#183)

**Created**: 2026-12-10

**Status**: Implemented. Nothing serves the mode yet: the upstream client is #184 and the
authorization server #185. This change is the store they will use and the commands beside it.

**Input**: "Part of the build of #136 (each person calls the upstream API as themselves, option 3:
a built-in authorization server). Step 3. The encrypted store with its lock and change counter;
`instant-mcp auth list`, `remove`, `rotate-key`, tested against a running server. One instance
only in the first version. Ships with the constitution amendment in #187."

Earlier work: [136-per-person-upstream](../136-per-person-upstream/spec.md) ("Stored upstream
tokens", "Tokens Instant MCP issues") says what must be kept and what a command beside a server
must achieve. [135-encrypted-store](../135-encrypted-store/spec.md) is the store.
[182-per-person-config](../182-per-person-config/spec.md) decided that this mode uses that store,
through the top-level `store` section.
[187-stored-credentials-amendment](../187-stored-credentials-amendment/spec.md) is the rule this
change is held to (constitution 1.1.0, principle III).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A person removed by a command is refused at their next request (Priority: P1)

An operator runs `instant-mcp auth remove <subject>` while the server runs. The command is
another process. When it has returned, the server's next read of that person finds nothing:
no tokens, no sign-in.

**Independent Test**: `test/auth-cli.test.ts`, "instant-mcp auth remove, beside a running
server". The command is the built CLI run as a child process; the server is the test process
holding the store open as the server will.

**Acceptance Scenarios**:

1. **Given** a person with stored tokens and a sign-in that has not ended, **When** the command
   has returned, **Then** the open store answers for neither, and for everyone else as before.
2. **Given** a renewal of that person's upstream tokens that was in flight across the removal,
   **Then** the new tokens are not written, and the person stays removed.
3. **Given** a subject of whom nothing is kept, **Then** the command exits with status 1 and
   changes nothing.
4. **Given** no server running, or no store file yet, **Then** the commands work the same.

### User Story 2 - A copy of the store without its key names nobody (Priority: P1)

**Independent Test**: `test/auth-server/person-store.test.ts`, "a person's upstream tokens".

**Acceptance Scenarios**:

1. **Given** the store file, **Then** it contains no upstream token, no refresh token of Instant
   MCP and no digest of one, no private key, no subject, no claim, no client id and no sign-in
   id, in plain text, base64, base64url or hex.
2. **Given** another key, **Then** nothing is read, and nothing is written beside what the first
   key wrote.
3. **Given** one person's record put in place of another's, or one byte of a record changed,
   **Then** it does not decrypt (D-19 of spec 136).

### User Story 3 - A spent refresh token is known after a restart (Priority: P1)

**Independent Test**: `test/auth-server/person-store.test.ts`, "a sign-in".

**Acceptance Scenarios**:

1. **Given** a refresh token that was used, **When** it is presented again after the store was
   closed and opened, **Then** the sign-in ends: its current refresh token is unknown and its
   access tokens' sign-in is gone. This holds whichever of the thief and the client used it first
   (D-13).
2. **Given** two requests with the same current token at the same moment, from two processes,
   **Then** one rotates and the other ends the sign-in. Never both rotate.
3. **Given** a spent token older than the refresh token lifetime, **Then** it is unknown, and the
   sign-in goes on.

### User Story 4 - The signing key can be replaced while the server runs (Priority: P2)

**Independent Test**: `test/auth-cli.test.ts`, "instant-mcp auth rotate-key, beside a running
server"; `test/auth-server/person-store.test.ts`, "the signing key".

**Acceptance Scenarios**:

1. **Given** `auth rotate-key`, **Then** the open store's next read gives the new key to sign
   with, and the old one as published until one access-token lifetime from now.
2. **Given** `auth rotate-key --now`, **Then** only the new key is published.
3. **Given** the time a key is withdrawn at has passed, **Then** it is not published, also after
   a restart.

### User Story 5 - An operator sees who has signed in (Priority: P2)

**Independent Test**: `test/auth-cli.test.ts`, "instant-mcp auth list".

**Acceptance Scenarios**:

1. **Given** people who signed in, **Then** `auth list` prints each subject in full, when they
   signed in, when their tokens were last used and how many sign-ins they have; no token and no
   key; and it writes nothing and waits for no lock.

### User Story 6 - Nothing changes for a store that one process holds (Priority: P1)

**Independent Test**: `test/store/file-store.test.ts` and `test/store-cli.test.ts` pass. One
assertion changed: the counter file is beside the store.

## Requirements *(mandatory)*

- **FR-001**: `FileSecretStore` MUST take `shared`. A shared store MUST hold its lock for one
  change, wait for another holder's change, and be open in several processes at once.
- **FR-002**: Every write to a store, shared or not, MUST raise a change counter kept in
  `<path>.change`, replaced by rename, before the store file is replaced. The file MUST carry the
  same number.
- **FR-003**: A shared store MUST compare the counter before every read, and MUST read the file
  again unless the counter is the number its copy was read at and the number in the file the
  copy came from. A counter that is missing or unreadable MUST count as moved. Under the lock,
  before every change, it MUST read the file whatever the counter says. A writer that stops at
  any point MUST NOT leave a state in which another process's later write undoes a change that
  reached the file.
- **FR-004**: `transact` MUST run reads and writes as one change: under the lock, from the file
  as it is, written together or not at all, and nothing written when it throws.
- **FR-005**: A person's upstream tokens, each sign-in and each signing key MUST be a record of
  the store. The owner of a person's records and the name of a sign-in's record MUST be keyed
  hashes, under a key that is itself a record of the store.
- **FR-006**: Renewed tokens MUST be written only when the tokens they renew are still what is
  kept. Removing a person MUST delete their tokens and all their sign-ins as one change.
- **FR-007**: A sign-in MUST keep the digest of its current refresh token and of each spent one
  for the refresh token lifetime. A spent one presented again MUST end the sign-in. A sign-in
  that cannot remember one more spent token MUST end.
- **FR-008**: A sign-in MUST NOT be recorded, and MUST NOT be answered for, when its person has
  no tokens stored.
- **FR-009**: There MUST be one signing key that signs, made when first asked for. Replacing it
  MUST keep the older ones published until a given time, or withdraw them at once.
- **FR-010**: `instant-mcp auth list`, `remove <subject>` and `rotate-key [--now]` MUST work with
  and without a running server, MUST need the store's key, MUST print no token and no key, and
  MUST change nothing when the store holds records of a key that is not configured.
- **FR-011**: The code of the mode MUST be loaded by `instant-mcp auth` only.

## What differs from spec 136

| Spec 136 | Here | Why |
| --- | --- | --- |
| "The store is a directory of small encrypted files, one per person"; a record's file name is a keyed hash of the subject | Records of the one-file store of #135; a record's owner is the keyed hash | Decided in spec 182: one store, one key rule. What the hash is for is kept: no subject without the key, and a record bound to its person. |
| The server compares the counter with "one `stat` of one file" | It reads the counter file, at most 32 bytes | A `stat` tells files apart by inode and time. An inode is reused, and some file systems keep time to the second, so two different counters can look alike. The number cannot. |
| "Refresh token ... Only its SHA-256 digest is stored", spent ones "for `tokens.refreshTokenDays`" | The current digest in full; of a spent one, its first 8 bytes and the minute it is remembered until; at most 3,500 per sign-in | A record is at most 64 KiB (spec 135). The short form can only take an unknown token for a spent one, with a chance of 1 in 2^52 per attempt at a sign-in the attacker must already name, and the result is that the person signs in again. A sign-in at the limit ends instead of forgetting, so no replay goes unseen. |
| `auth remove` revokes at `provider.revocationEndpoint` first | It does not, and says so | Revocation is a request to the provider with the client secret: the upstream client of #184. `removePerson` returns the tokens for it. |
| "`auth list` only reads; it takes no lock" | The same, and it needs the key | Subjects are encrypted. `store list` needs no key and shows the hashed owners. |

## Out of scope

- The upstream OAuth client, renewal and revocation (#184). The authorization server, the check
  at `/mcp` and the token endpoint, and `serve` opening the store as shared (#185).
- A store that several server instances share.
- A sign-in found by its refresh token alone. A caller names the person and the sign-in; how a
  refresh token names them is #185's.
