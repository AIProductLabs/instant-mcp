# Implementation Plan: What per-person sign-in keeps, and the commands that look after it

**Spec**: [spec.md](spec.md)

## Summary

Two layers. The store of #135 learns to be shared between processes: a lock held for one change,
a change counter, and `transact`. On it, `src/auth-server/store.ts` keeps people, sign-ins and
signing keys. `instant-mcp auth` is a thin command over that. No dependency is added.

## What changes

| Place | Change |
| --- | --- |
| `src/store/change.ts` | New. The counter file: read (at most 32 bytes, not through a link, without waiting) and replace by rename. |
| `src/store/lock.ts` | `acquireStoreLockWaiting`: the existing lock, tried again with a growing, uneven pause for up to ten seconds. |
| `src/store/file-store.ts` | `shared`, `lockWaitMs`; the counter in the document (`change`) and beside it; `#refresh`; `transact`; `refresh()`. `put` and the transaction share one way of sealing a record. |
| `src/store/types.ts`, `index.ts` | `StoreTransaction`, `changePath`, `LOCK_WAIT_MS`. |
| `src/auth-server/store.ts` | New. `PersonStore`: `grant`, `putGrant`, `renewGrant`, `removePerson`, `people`, `startSignIn`, `signIn`, `rotateRefreshToken`, `endSignIn`, `signingKeys`, `rotateSigningKey`. |
| `src/cli/auth.ts`, `src/cli/run.ts` | New command, loaded with `import()` when it is run. `--now`. |
| `src/cli/store.ts` | `store list`, `rotate` and `delete` open the store as shared when the configuration is in the mode. |
| `vitest.config.ts` | Coverage floors for `src/auth-server/**` and `src/store/**`. |
| `docs/` | `configuration.md` ("What per-person sign-in keeps", `instant-mcp auth`, the counter file), `how-to/fix-common-errors.md`, `how-to/keep-secrets-between-restarts.md`, `roadmap.md`. |

## How a shared store stays right

- **Order of a write**: under the lock, read the counter; read the file again if it moved; make
  the change on a copy; replace the file, with the next number in it; replace the counter. The
  lock is released after both.
- **Order of a read**: read the counter; if it is the number the copy in memory was read at,
  answer from the copy; otherwise read the file, and remember the counter that was read *before*
  the file. So the remembered number is never newer than the records beside it: a reader that
  catches a writer between its two renames has new records and an old number, and reads once
  more next time. The opposite, old records under a new number, cannot be made.
- **A counter write that fails** after the file was replaced: the change is in the file and the
  caller gets an error that says so. The number in the file is ahead of the counter file. Opening
  the store to write, and the next change under the lock, write it. Until then a running server
  has not seen the change, which the message says.
- **A counter file that is lost or damaged** reads as "moved", so every read goes to the file
  until a writer makes it again from the number in the file.
- **A read racing a change of the same process**: a read that started reading the file before
  the change finished would put older records back in memory. Each replacement of the records in
  memory is counted, and a read that finds the count moved while it was reading starts over.
- **A stale lock** is taken over as before (spec 135): the process it names no longer runs.
  A lock is now held for milliseconds, so a leftover one is the only kind that lasts.

## Design decisions

- **`shared` is an option, and one process holding the store is still the default.** A server in
  another mode keeps its records in memory without looking at the file again; refusing a second
  writer is what makes that safe, and spec 135 promises the refusal. The counter is raised in
  both, so a store never has a write that a sharing reader cannot see.
- **The format version stays 1.** `change` is a new optional field of the document; an older
  version ignores it, and drops it when it writes. The next number is one more than the larger of
  the two places, so that loses nothing.
- **Every read looks.** `get` and `list` compare the counter themselves. A server cannot forget
  to, and FR-009 of spec 136 does not depend on each caller.
- **Nothing derived is cached in `PersonStore`.** The key that hashes subjects and the signing
  keys are read from the store each time, a few microseconds of AES each. A copy held beside the
  store would be a second thing to keep current, and a record that is only ever read from a copy
  would be deleted as unused after `store.deleteUnusedAfterDays`.
- **The hashing key is a record, not derived from the store's key.** `store rotate` replaces the
  store's key and keeps values; owners made from the store's key would all change with it.
- **`removePerson` returns undefined for nobody, and the command fails.** A mistyped subject must
  not read as "removed".
- **`rotate-key` and `remove` refuse a store with records of another key.** With the wrong key
  set, `rotate-key` would otherwise write a signing key the server cannot read.
- **Sign-in and signing-key records carry the store's own expiry.** The store stops answering
  for a sign-in when it ends and for a key when it is withdrawn, and deletes both. "Withdrawn"
  and "ended" are therefore remembered by absence, which survives a restart.
- **A signing key's id is the RFC 7638 thumbprint of its public key**, checked when it is read.

## Limits, stated

- **Every change rewrites the whole file** (spec 135). A refresh is a change. With many people
  who each hold thousands of spent digests the file is megabytes, written per refresh. It is
  enough for one instance; a store with a record per file, or a database, goes behind the same
  interface.
- **"Tested against a running server"** means against a process that holds the store open as the
  server of #185 will, with the command as a child process. `serve` refuses the mode until #185.
- **A command in another process namespace** (another container on the same volume) cannot tell
  whether a lock's process runs. Run the commands where the server runs, as `docker exec` does.

## Constitution Check

| Principle | Result |
| --- | --- |
| I. Explicit, allowlisted exposure | Not affected. |
| II. Fixed, validated upstream destinations | Not affected. Nothing is requested. |
| III. Secrets out of config, logs, output | The rule added in 1.1.0 is this change's subject: everything kept is encrypted under a key from the environment, and a copy without it yields no credential and no subject. Messages name a file, a variable or a key id; `auth` prints subjects and key ids only. |
| IV. Small internal interfaces | `StoreTransaction` is four methods beside `SecretStore`'s four. `PersonStore` is internal. |
| V. Portable core | **Deviation, as stated in spec 136's plan**: this mode keeps state and runs as one instance. Node.js built-ins only. |
| VI. Safety boundaries are tested | The store read with the key and without; a record under another person; removal seen by another process; a renewal across a removal; replay across a restart, both orders. Each was run with its defense taken out: [checklist.md](checklist.md). |

## Checks

`npm run lint`, `npm run typecheck`, `npm test`, `npm run test:coverage`.
