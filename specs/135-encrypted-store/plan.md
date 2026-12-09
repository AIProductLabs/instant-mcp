# Implementation Plan: An encrypted local store for secrets obtained at run time

**Branch**: `fv/135-work` | **Date**: 2026-12-08 | **Spec**: [spec.md](spec.md)

## Summary

`src/store/` holds a small `SecretStore` interface and one implementation, `FileSecretStore`: one
JSON file, each record's value sealed with AES-256-GCM from `node:crypto`. The configuration gets
a `store` section. `serve` opens the store before it listens and closes it when it stops. The
`store` command makes a key, lists, rotates and deletes. The executor collects the values read
from the store during a call and redacts them. No dependency is added.

## Constitution Check

| Principle | Status |
| --- | --- |
| I. Explicit, allowlisted exposure | Not affected. |
| II. Fixed, validated upstream destinations | Not affected. The store makes no request. |
| III. Secrets out of config, logs, output | This feature. The key is named by variable and never written in the file; a key in the configuration is an unknown field. Messages name files, variables and records, never a key or a value. Values read during a call are redacted from its result and log line. |
| IV. Small internal interfaces with simple defaults | `SecretStore` is four methods. The default is no store. The one implementation needs no service. |
| V. Portable core | Node.js built-ins only. The same section works for a local process and a container with a mounted volume. |
| VI. Safety boundaries are tested | Wrong key, changed record, moved record, unsafe permissions, a second writer, and redaction each have a test that asserts the refusal. |

No deviations.

## Design decisions

- **A single JSON file, not SQLite.** `node:sqlite` is experimental on the oldest Node.js this
  package supports (22.12) and prints a warning; a native module would be the first one. A store
  of tokens is small, so reading it whole at start and replacing it whole on each change is
  enough, and gives atomic writes with `rename`.
- **Metadata in the clear, bound to the value.** `list` and `delete` then need no key, which is
  what lets an operator remove records whose key is lost. The additional data is the JSON array
  `["instant-mcp-store", 1, kind, owner, name, createdAt, updatedAt, expiresAt]`, which no two
  different records share.
- **The last-used time is not bound.** Binding it would mean encrypting again on every read. It
  is written at most once a minute. What a writer of the file can do with it is delete a record
  early or keep it until its expiry, and they can delete the record anyway.
- **The key is used directly**, with a random 96-bit nonce per write. The bound of 2^32 writes
  under one key is far beyond a local token store, and `rotate` exists.
- **The key id is the first 8 bytes of HMAC-SHA-256 under the key** of a fixed label.
- **Memory is the file.** A change edits a copy of the records, writes it, and only then replaces
  what the store holds. Changes are queued, so concurrent writes in one process are serialized.
  The exception is the last-used time when its write fails: the read still succeeds.
- **A lock file with the process id**, because Node.js has no `flock`. The process that holds it
  keeps the records in memory, so a second writer would undo its changes. A lock whose process no
  longer runs is taken over; so is one that names this process's own id and is not held by it,
  which is the case in a container, where the server is process 1 on every start. Two containers
  that mount one volume are not told apart: sharing a store is out of scope and documented.
- **A stale lock is removed under a second file, `<path>.lock.takeover`**, created exclusively,
  and only if the lock is still stale when read again there. Without it two processes that start
  together both remove "the stale lock", the second removing the first one's new one. The
  takeover file is never removed by another process: when it is left behind, the message names
  it.
- **Files are opened without waiting** (`O_NONBLOCK`), so a named pipe at `store.path` or at the
  lock is refused as not a file instead of blocking the start.
- **The size limit applies to writing as well as reading.** A change that would take the file
  past it fails with `full` and nothing is written.
- **`store list` prints owners and names as JSON strings**, in full, with the characters a
  terminal acts on as `\uXXXX`. Messages about a record still use the bounded form.
- **`store list` opens read-only**: no lock, no write, so it works beside a running server. The
  file is replaced by `rename`, so it reads the old file or the new one.
- **`serve` fails on an unknown key and warns on a changed record.** A key that is not set is a
  mistake in the environment and would fail every read. A changed record fails alone, when read.
- **Redaction through `AsyncLocalStorage`.** `collectStoreReads` gives the executor every value
  the store returns during one `execute`, so a provider that forgets to list a value still has it
  redacted. This adds an import of `src/store` to the executor and nothing else.
- **The store is not passed to the runtime yet.** Nothing reads it. The credential type that
  does (#41 and after) takes it from where `serve` opens it.

## Files

- `src/store/types.ts`, `crypto.ts`, `lock.ts`, `file-store.ts`, `reads.ts`, `index.ts`
- `src/config/schema.ts`, `loader.ts`, `index.ts`; `schema/instant-mcp.v1.schema.json`
- `src/cli/store.ts`, `src/cli/run.ts`, `src/cli/serve-env.ts`
- `src/executor/executor.ts`
- `test/store/file-store.test.ts`, `test/store/redaction.test.ts`, `test/store-cli.test.ts`
- `docs/configuration.md`, `docs/architecture.md`, `docs/roadmap.md`, `README.md`,
  `docs/how-to/keep-secrets-between-restarts.md`, `docs/how-to/fix-common-errors.md`,
  `docs/how-to/README.md`, `docs/how-to/configure-from-environment.md`
