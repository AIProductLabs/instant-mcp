# Feature Specification: An encrypted local store for secrets obtained at run time

**Feature Branch**: `fv/135-work` (issue AIProductLabs/instant-mcp#135)

**Created**: 2026-12-08

**Status**: Implemented.

**Input**: "Credentials that Instant MCP obtains at run time (for example an OAuth refresh token)
are lost on restart if they are kept only in memory, and must not be written to disk in plain
text. There is nowhere to keep them today. This issue adds the store; it adds no credential type."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A secret survives a restart, and only with the key (Priority: P1)

An operator adds a `store` section that names a file and the environment variable holding a key.
A record written while the server runs is read back after a restart with the same key, and by no
other key. Neither the value nor the key is in the file.

**Independent Test**: `test/store/file-store.test.ts`, "a record is read back with the same key
only".

**Acceptance Scenarios**:

1. **Given** a record written by one process, **When** the next process opens the store with the
   same key, **Then** it reads the same value.
2. **Given** another key, **Then** reading the record is an error that names the record and the
   id of the key it needs, and returns nothing of the value.
3. **Given** the store file, **Then** it contains no value and no key, in any encoding.

### User Story 2 - A changed file fails for the record that was changed (Priority: P1)

**Independent Test**: `test/store/file-store.test.ts`, "a changed file".

**Acceptance Scenarios**:

1. **Given** one byte of a record's ciphertext, tag or nonce is changed, or its kind, owner, name,
   creation time, write time or expiry, **Then** reading that record is an error that names the
   record and not its contents, and the other records read.
2. **Given** one record's ciphertext is copied into another record, **Then** neither reads.
3. **Given** a file that is no longer a store document, **Then** the store does not open, the
   message quotes nothing from the file, and the file is left as it was.

### User Story 3 - The file is the owner's alone (Priority: P1)

**Independent Test**: `test/store/file-store.test.ts`, "the file" and "one process has it open";
`test/store-cli.test.ts`, "serve with a store".

**Acceptance Scenarios**:

1. **Given** no file, **When** `serve` starts, **Then** it creates the file with mode `0600`.
2. **Given** a file the group or others can read or write, **Then** `serve` does not start, and
   says which `chmod` to run.
3. **Given** a second process opens the store to write, **Then** it is refused with a message
   that names the first. A lock left by a process that no longer runs is taken over.
4. **Given** a write that fails, **Then** the file and the store in memory keep what they had.

### User Story 4 - The key can be replaced (Priority: P2)

`store.keyEnv` may name several variables: the first encrypts, every one that is set decrypts.
`instant-mcp store rotate` encrypts every record with the first key.

**Independent Test**: `test/store-cli.test.ts`, "instant-mcp store rotate".

**Acceptance Scenarios**:

1. **Given** records written with an old key, **When** `store rotate` runs with the new key first
   and the old key second, **Then** the server starts with the new key alone and reads them.
2. **Given** a record that cannot be read with the keys given, **Then** `rotate` changes nothing
   and names the record.

### User Story 5 - An operator sees and removes what is kept, never a value (Priority: P2)

**Independent Test**: `test/store-cli.test.ts`, "instant-mcp store list", "instant-mcp store
delete".

**Acceptance Scenarios**:

1. **Given** a store with records, **Then** `store list` prints kinds, owners, names, key ids and
   times, and no value, key, ciphertext or nonce. It needs no key and works while a server runs.
2. **Given** `store delete --owner <subject>`, **Then** every record of that owner is removed, and
   no other. It needs no key.
3. **Given** `store key`, **Then** a new key is printed, which `store.keyEnv` accepts.

### User Story 6 - Old records go away (Priority: P3)

**Independent Test**: `test/store/file-store.test.ts`, "housekeeping".

**Acceptance Scenarios**:

1. **Given** a record past its expiry, or not read or written for `store.deleteUnusedAfterDays`
   days, **Then** it is not returned, and it is deleted when `serve` starts and hourly after.

## Requirements *(mandatory)*

- **FR-001**: The configuration MUST take `store.path`, `store.keyEnv` (one variable name or a
  list) and `store.deleteUnusedAfterDays`. It MUST NOT take a key. Without the section there is
  no store.
- **FR-002**: Each record's value MUST be encrypted with AES-256-GCM under a 256-bit key and a
  nonce that is random for every write.
- **FR-003**: A record's kind, owner, name, creation time, write time and expiry MUST be bound to
  its value as additional authenticated data.
- **FR-004**: Each record MUST carry the id of the key that encrypted it. The id MUST NOT reveal
  the key.
- **FR-005**: The first variable of `keyEnv` MUST be set and encrypts. Every variable that is set
  decrypts. A value that is not a key MUST be refused without being quoted.
- **FR-006**: The store MUST offer get, put, delete and list by kind and owner, with an expiry and
  a last-used time per record, behind an interface a database can implement later.
- **FR-007**: The file and its lock MUST be created with owner-only permissions. On macOS and
  Linux a file readable or writable by group or others, and a symbolic link, MUST be refused. The
  Windows behavior MUST be documented.
- **FR-008**: Every change MUST replace the file atomically. Changes within one process MUST be
  applied one after another, and none may be lost: closing the store finishes the changes it
  accepted. A change that would make the file larger than the store reads MUST be refused.
- **FR-009**: A second process that opens the store to write MUST get an error that says the
  store is in use. This MUST hold when several processes start together on a lock that a killed
  process left.
- **FR-010**: A wrong key, a damaged file and a record that fails authentication MUST each give an
  error that names the file or the record, and MUST NOT give a partial value.
- **FR-011**: Records past their expiry or unused for the configured time MUST NOT be returned and
  MUST be deleted. `store list` MUST show no value. `store delete --owner` MUST remove one
  owner's records. `store rotate` MUST re-encrypt all records or none, and MUST read every record to decide,
  including those the first key encrypted. `store list` MUST print an owner in full, in a form
  that identifies it exactly.
- **FR-012**: No log line or message may contain a key or a value. A value read from the store
  while a tool call runs MUST be redacted from that call's result and log line.
- **FR-013**: No credential type is added, and nothing writes to the store yet.

## Out of scope

- What is stored in it. That belongs to the features that use it.
- Sharing a store between several server instances.
- A store configured from environment variables alone.
