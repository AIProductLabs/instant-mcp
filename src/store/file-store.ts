import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { quote } from "../openapi/sanitize.js";
import {
  readChangeCounter,
  whenNotBusy,
  writeChangeCounter,
} from "./change.js";
import { seal, unseal, type StoreKeys } from "./crypto.js";
import {
  acquireStoreLock,
  acquireStoreLockWaiting,
  LOCK_WAIT_MS,
} from "./lock.js";
import { noteStoreRead } from "./reads.js";
import {
  SERVER_OWNER,
  StoreError,
  type ListFilter,
  type PutOptions,
  type RecordInfo,
  type RecordKey,
  type SecretStore,
  type StoreTransaction,
} from "./types.js";

const FORMAT = "instant-mcp-store";
const FORMAT_VERSION = 1;

/** Largest store file read, in bytes. */
export const MAX_STORE_BYTES = 32 * 1024 * 1024;
/** Largest value of one record, in bytes of UTF-8. */
export const MAX_VALUE_BYTES = 64 * 1024;
export const MAX_OWNER_LENGTH = 1024;
export const MAX_NAME_LENGTH = 256;
/**
 * A read moves a record's last-used time only when it is this much later
 * than the time on file, so that reading a token on every call does not
 * rewrite the file on every call.
 */
export const TOUCH_INTERVAL_MS = 60_000;

const KIND = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const KEY_ID = /^[0-9a-f]{16}$/;

/** A record as the file keeps it. */
interface StoredRecord extends RecordInfo {
  readonly nonce: string;
  readonly data: string;
}

type Records = ReadonlyMap<string, StoredRecord>;

function idOf(key: RecordKey): string {
  return JSON.stringify([key.kind, key.owner, key.name]);
}

/**
 * How a message names a record: its kind, name and owner, cleaned and cut
 * like any text a third party wrote. Never its value.
 */
export function describeRecord(key: RecordKey): string {
  return `record ${quote(key.kind)} ${quote(key.name)} of ${
    key.owner === SERVER_OWNER ? "the server" : `owner ${quote(key.owner)}`
  }`;
}

/**
 * What a record's value is bound to: changing any of these in the file, or
 * moving the ciphertext to another record, makes it fail to decrypt. The
 * last-used time is left out, because a read changes it. `keepUnused` is
 * left out too: a version that does not know it drops it, and must still
 * read the record. Whoever can take it away could delete the record.
 */
function boundData(
  record: Omit<RecordInfo, "keyId" | "lastUsedAt" | "keepUnused">,
): Buffer {
  return Buffer.from(
    JSON.stringify([
      FORMAT,
      FORMAT_VERSION,
      record.kind,
      record.owner,
      record.name,
      record.createdAt,
      record.updatedAt,
      record.expiresAt ?? null,
    ]),
    "utf8",
  );
}

function info(record: StoredRecord): RecordInfo {
  return {
    kind: record.kind,
    owner: record.owner,
    name: record.name,
    keyId: record.keyId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastUsedAt: record.lastUsedAt,
    ...(record.expiresAt !== undefined && { expiresAt: record.expiresAt }),
    ...(record.keepUnused === true && { keepUnused: true }),
  };
}

function checkKey(key: RecordKey): RecordKey {
  const { kind, owner, name } = key;
  if (typeof kind !== "string" || !KIND.test(kind))
    throw new StoreError(
      "invalid-record",
      "a record's kind must be 1 to 64 lower-case letters, digits, '.', '_' or '-', and start with a letter or digit",
    );
  if (typeof owner !== "string" || owner.length > MAX_OWNER_LENGTH)
    throw new StoreError(
      "invalid-record",
      `a record's owner must be a string of at most ${MAX_OWNER_LENGTH} characters`,
    );
  if (typeof name !== "string" || name === "" || name.length > MAX_NAME_LENGTH)
    throw new StoreError(
      "invalid-record",
      `a record's name must be a string of 1 to ${MAX_NAME_LENGTH} characters`,
    );
  return { kind, owner, name };
}

/**
 * The latest time a record can carry: the last one a JavaScript `Date` can
 * hold. A larger number is a valid integer and no time, and everything that
 * prints a time would fail on it.
 */
export const MAX_TIME = 8_640_000_000_000_000;

function isTime(value: unknown): value is number {
  return (
    Number.isSafeInteger(value) &&
    (value as number) >= 0 &&
    (value as number) <= MAX_TIME
  );
}

function ioReason(error: unknown): string {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT"
    ? "its directory does not exist"
    : code === "EACCES" || code === "EPERM" || code === "EROFS"
      ? "permission denied"
      : code === "EISDIR"
        ? "the path is a directory"
        : code === "ENOSPC"
          ? "no space left on the device"
          : `${code ?? "unknown error"}`;
}

/** A store document: its records, and the change counter it was written with. */
interface StoreDocument {
  readonly records: Map<string, StoredRecord>;
  /** 0 for a file written before there was a counter. */
  readonly change: number;
}

/** The content of a store document. Throws when `text` is not one. */
function parseDocument(path: string, text: string): StoreDocument {
  const damaged = (what: string) =>
    new StoreError(
      "damaged",
      `the store file ${path} is damaged: ${what}. Restore it from a backup, or move it away to start with an empty store`,
    );
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    // The parser's message can quote the text, so it is not passed on.
    throw damaged("it is not valid JSON");
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc))
    throw damaged("it is not a store document");
  const { format, version, records, change } = doc as Record<string, unknown>;
  if (format !== FORMAT || !Number.isSafeInteger(version))
    throw damaged("it is not a store document");
  if (version !== FORMAT_VERSION)
    throw new StoreError(
      "unsupported-version",
      `the store file ${path} has format version ${String(version)}, and this version of instant-mcp reads version ${FORMAT_VERSION}`,
    );
  if (!Array.isArray(records)) throw damaged("it has no list of records");
  if (change !== undefined && !isTime(change))
    throw damaged("its change counter is not a number");
  const out = new Map<string, StoredRecord>();
  for (const [index, item] of records.entries()) {
    const bad = damaged(`record ${index + 1} is not a record`);
    if (typeof item !== "object" || item === null) throw bad;
    const r = item as Record<string, unknown>;
    let key: RecordKey;
    try {
      key = checkKey(r as unknown as RecordKey);
    } catch {
      throw bad;
    }
    const { keyId, nonce, data, createdAt, updatedAt, lastUsedAt, expiresAt } =
      r;
    const { keepUnused } = r;
    if (
      typeof keyId !== "string" ||
      !KEY_ID.test(keyId) ||
      typeof nonce !== "string" ||
      typeof data !== "string" ||
      !isTime(createdAt) ||
      !isTime(updatedAt) ||
      !isTime(lastUsedAt) ||
      (expiresAt !== undefined && !isTime(expiresAt)) ||
      (keepUnused !== undefined && keepUnused !== true)
    )
      throw bad;
    const id = idOf(key);
    if (out.has(id))
      throw damaged(
        `record ${index + 1} is there twice (${describeRecord(key)})`,
      );
    out.set(id, {
      ...key,
      keyId,
      nonce,
      data,
      createdAt,
      updatedAt,
      lastUsedAt,
      ...(expiresAt !== undefined && { expiresAt }),
      ...(keepUnused === true && { keepUnused }),
    });
  }
  return { records: out, change: change ?? 0 };
}

function renderDocument(records: Records, change: number): string {
  const sorted = byId(records.entries());
  return `${JSON.stringify(
    { format: FORMAT, version: FORMAT_VERSION, change, records: sorted },
    null,
    2,
  )}\n`;
}

/** Reads the file. `existed` is false, and there are no records, when there is none. */
async function readStoreFile(
  path: string,
  platform: NodeJS.Platform,
  maxBytes: number,
): Promise<StoreDocument & { readonly existed: boolean }> {
  // Not through a symbolic link: the checks below are about this file.
  const noFollow = (constants.O_NOFOLLOW as number | undefined) ?? 0;
  // Not waiting either: opening a named pipe would otherwise block until
  // something writes to it, before the check below can say it is no file.
  const noWait = (constants.O_NONBLOCK as number | undefined) ?? 0;
  let handle;
  try {
    handle = await whenNotBusy(
      () => open(path, constants.O_RDONLY | noFollow | noWait),
      platform,
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT")
      return { records: new Map(), change: 0, existed: false };
    if (code === "ELOOP")
      throw new StoreError(
        "not-a-file",
        `the store file ${path} is a symbolic link; store.path must name the file itself`,
      );
    throw new StoreError(
      "io",
      `cannot read the store file ${path}: ${ioReason(error)}`,
    );
  }
  let text: string;
  try {
    // The open file is checked, so it cannot be swapped after the check.
    const stat = await handle.stat();
    if (!stat.isFile())
      throw new StoreError(
        "not-a-file",
        `the store file ${path} is not a regular file`,
      );
    // Windows has no such permission bits: see docs/configuration.md.
    if (platform !== "win32" && (stat.mode & 0o077) !== 0)
      throw new StoreError(
        "unsafe-permissions",
        `the store file ${path} can be read or written by other users (mode ${(
          stat.mode & 0o777
        )
          .toString(8)
          .padStart(3, "0")}); run: chmod 600 ${path}`,
      );
    if (stat.size > maxBytes)
      throw new StoreError(
        "damaged",
        `the store file ${path} is larger than ${maxBytes} bytes, which no store is`,
      );
    text = await handle.readFile("utf8");
  } catch (error) {
    if (error instanceof StoreError) throw error;
    throw new StoreError(
      "io",
      `cannot read the store file ${path}: ${ioReason(error)}`,
    );
  } finally {
    await handle.close();
  }
  return { ...parseDocument(path, text), existed: true };
}

function checkValue(value: string): void {
  if (
    typeof value !== "string" ||
    value === "" ||
    // Half of a surrogate pair has no UTF-8 form: it would be stored as
    // another character, and read back as a value that was never written.
    Buffer.from(value, "utf8").toString("utf8") !== value ||
    Buffer.byteLength(value, "utf8") > MAX_VALUE_BYTES
  )
    throw new StoreError(
      "invalid-record",
      `a record's value must be a string of 1 to ${MAX_VALUE_BYTES} bytes of well-formed text`,
    );
}

function checkExpiry(expiresAt: number | undefined): void {
  if (expiresAt !== undefined && !isTime(expiresAt))
    throw new StoreError(
      "invalid-record",
      `a record's expiry must be a time in milliseconds since the epoch, at most ${MAX_TIME}`,
    );
}

function byId<T>(entries: Iterable<[string, T]>): T[] {
  return [...entries]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, record]) => record);
}

export interface FileSecretStoreOptions {
  /** Absolute path of the store file. */
  readonly path: string;
  /**
   * The keys. Without them the store lists and deletes records, and reads
   * and writes no value.
   */
  readonly keys?: StoreKeys;
  /**
   * Read the file as it is, take no lock and write nothing. For `store
   * list`, which may run while a server has the store open.
   */
  readonly readOnly?: boolean;
  /**
   * Several processes write this store: a server, and the commands run
   * beside it. The lock is then held for one change and not for as long as
   * the store is open, a change waits for another process's change to
   * finish, and every read and every change first compares the store's
   * change counter and reads the file again when another process moved it.
   * Without it one process holds the store, and a second is refused.
   */
  readonly shared?: boolean;
  /** `shared`: how long a change waits for the lock. For tests. */
  readonly lockWaitMs?: number;
  /**
   * A record whose value was not read or written for this long is gone,
   * unless it was written with `keepUnused`.
   * Absent: a record is kept until its expiry.
   */
  readonly unusedMs?: number;
  /** The time, for tests. */
  readonly now?: () => number;
  /** The operating system, for the permission check. Default: this one. */
  readonly platform?: NodeJS.Platform;
  /**
   * Largest file read, and largest file written. Default
   * {@link MAX_STORE_BYTES}; smaller in tests.
   */
  readonly maxBytes?: number;
}

/** A record that cannot be read, and why. */
export interface UnreadableRecord {
  readonly record: RecordInfo;
  readonly code: "unknown-key" | "authentication-failed";
}

export interface RotateResult {
  /** Records that are now encrypted with the first key. */
  readonly reencrypted: number;
  /** Records the first key had already encrypted. */
  readonly unchanged: number;
  /** Records past their expiry or unused, deleted on the way. */
  readonly removed: number;
}

/**
 * The store in one local file. Every value is encrypted on its own with
 * AES-256-GCM; what identifies a record is in the clear and bound to its
 * value. The file is owner-only, read whole when the store is opened, and
 * replaced whole and atomically on every change, by the one process that
 * holds its lock.
 */
export class FileSecretStore implements SecretStore {
  readonly path: string;
  /** False when there was no file when the store was opened. */
  readonly existed: boolean;
  readonly #keys: StoreKeys | undefined;
  readonly #readOnly: boolean;
  readonly #shared: boolean;
  readonly #lockWaitMs: number;
  readonly #platform: NodeJS.Platform;
  // The change counter as this process last read or wrote it. Undefined
  // when the counter file could not be read.
  #seen: number | undefined;
  // The number inside the file the records in memory came from. A writer
  // raises the counter first and then replaces the file with that number in
  // it, so the records in memory are the store's only while the two agree.
  #docChange: number;
  // Raised whenever the records in memory are replaced.
  #epoch = 0;
  readonly #unusedMs: number | undefined;
  readonly #now: () => number;
  readonly #maxBytes: number;
  #records: Records;
  #release: (() => void) | undefined;
  #closed = false;
  // Changes run one after another: each reads the records the one before
  // it wrote.
  #queue: Promise<unknown> = Promise.resolve();

  private constructor(
    options: FileSecretStoreOptions,
    records: Records,
    existed: boolean,
    release: (() => void) | undefined,
    seen: number | undefined,
    docChange: number,
  ) {
    this.path = options.path;
    this.existed = existed;
    this.#keys = options.keys;
    this.#readOnly = options.readOnly ?? false;
    this.#shared = options.shared ?? false;
    this.#lockWaitMs = options.lockWaitMs ?? LOCK_WAIT_MS;
    this.#platform = options.platform ?? process.platform;
    this.#seen = seen;
    this.#docChange = docChange;
    this.#unusedMs = options.unusedMs;
    this.#now = options.now ?? Date.now;
    this.#maxBytes = options.maxBytes ?? MAX_STORE_BYTES;
    this.#records = records;
    this.#release = release;
  }

  /**
   * Opens the store, creating its file when there is none. Throws a
   * {@link StoreError} when another process has it open, when the file can
   * be read by other users, or when it is not a store document.
   */
  static async open(options: FileSecretStoreOptions): Promise<FileSecretStore> {
    const shared = options.shared ?? false;
    const release = options.readOnly
      ? undefined
      : shared
        ? await acquireStoreLockWaiting(options.path, options.lockWaitMs)
        : acquireStoreLock(options.path);
    try {
      // Before the file: the file read is then at least as new as the
      // counter that is remembered with it.
      const seen = await readChangeCounter(options.path);
      const { records, existed, change } = await readStoreFile(
        options.path,
        options.platform ?? process.platform,
        options.maxBytes ?? MAX_STORE_BYTES,
      );
      const store = new FileSecretStore(
        options,
        records,
        existed,
        shared ? undefined : release,
        seen,
        change,
      );
      if (release !== undefined) {
        // Made now, so that a path that cannot be written stops the start
        // and not the first sign-in.
        if (!existed) await store.#commit(records);
        // A counter that was lost, or a write that raised it and did not
        // reach the file: written again, so that the two agree.
        else if (seen !== change) await store.#commit(records);
      }
      if (shared) release?.();
      return store;
    } catch (error) {
      release?.();
      throw error;
    }
  }

  async get(key: RecordKey): Promise<string | undefined> {
    this.#usable();
    const id = idOf(checkKey(key));
    await this.#refresh();
    const record = this.#records.get(id);
    const now = this.#now();
    if (record === undefined || this.#dead(record, now)) return undefined;
    const value = this.#decrypt(record);
    noteStoreRead(value);
    if (!this.#readOnly && now - record.lastUsedAt >= TOUCH_INTERVAL_MS) {
      try {
        await this.#change((draft) => {
          // Unless it was replaced or touched while this read waited. What
          // was written is compared, not the object: a shared store reads
          // the file before every change, which makes new objects of the
          // same records. A nonce is new with every write of a value.
          const kept = draft.get(id);
          if (
            kept === undefined ||
            kept.nonce !== record.nonce ||
            kept.data !== record.data ||
            kept.lastUsedAt !== record.lastUsedAt
          )
            return { changed: false, result: 0 };
          draft.set(id, { ...kept, lastUsedAt: now });
          return { changed: true, result: 0 };
        });
      } catch {
        // The value was read. That its last-used time could not be written
        // is no reason to refuse it: the next read tries again.
      }
    }
    return value;
  }

  async put(
    key: RecordKey,
    value: string,
    options: PutOptions = {},
  ): Promise<void> {
    const checked = checkKey(key);
    checkValue(value);
    checkExpiry(options.expiresAt);
    this.#requireKeys();
    await this.#change((draft) => {
      this.#seal(draft, checked, value, options);
      return { changed: true, result: 0 };
    });
  }

  async delete(key: RecordKey): Promise<boolean> {
    const id = idOf(checkKey(key));
    return this.#change((draft) => {
      const before = draft.get(id);
      const changed = draft.delete(id);
      return {
        changed,
        result: before !== undefined && !this.#dead(before, this.#now()),
      };
    });
  }

  async list(filter: ListFilter = {}): Promise<readonly RecordInfo[]> {
    this.#usable();
    await this.#refresh();
    return this.#listed(this.#records, filter);
  }

  /**
   * Runs `edit` as one change: everything it reads is what the file holds
   * at that moment, and everything it writes reaches the file together or
   * not at all. Between its reads and its writes no other change is made,
   * by this process or, in a shared store, by another. When `edit` throws,
   * nothing is written. `edit` must not wait for anything: the transaction
   * ends when it returns.
   */
  transact<T>(edit: (tx: StoreTransaction) => T): Promise<T> {
    return this.#change((draft) => {
      let changed = false;
      let ended = false;
      const live = () => {
        if (ended)
          throw new StoreError(
            "closed",
            `the change to the store ${this.path} has ended`,
          );
      };
      const tx: StoreTransaction = {
        get: (key) => {
          live();
          const id = idOf(checkKey(key));
          const record = draft.get(id);
          const now = this.#now();
          if (record === undefined || this.#dead(record, now)) return undefined;
          const value = this.#decrypt(record);
          noteStoreRead(value);
          if (now - record.lastUsedAt >= TOUCH_INTERVAL_MS) {
            draft.set(id, { ...record, lastUsedAt: now });
            changed = true;
          }
          return value;
        },
        put: (key, value, options = {}) => {
          live();
          const checked = checkKey(key);
          checkValue(value);
          checkExpiry(options.expiresAt);
          this.#seal(draft, checked, value, options);
          changed = true;
        },
        delete: (key) => {
          live();
          const id = idOf(checkKey(key));
          const before = draft.get(id);
          if (!draft.delete(id)) return false;
          changed = true;
          return before !== undefined && !this.#dead(before, this.#now());
        },
        list: (filter = {}) => {
          live();
          return this.#listed(draft, filter);
        },
      };
      try {
        return { result: edit(tx), changed };
      } finally {
        ended = true;
      }
    });
  }

  /**
   * In a shared store: reads the file again when another process changed it
   * since this one last looked, and says whether it did. `get`, `list` and
   * every change do this themselves; it is for what is derived from the
   * records and kept beside them.
   */
  async refresh(): Promise<boolean> {
    this.#usable();
    const before = this.#epoch;
    await this.#refresh();
    return this.#epoch !== before;
  }

  /** How many records are past their expiry or unused, and not yet deleted. */
  pending(): number {
    const now = this.#now();
    return byId(this.#records.entries()).filter((record) =>
      this.#dead(record, now),
    ).length;
  }

  /** Deletes the records past their expiry or unused. Returns how many. */
  sweep(): Promise<number> {
    return this.#change((draft) => {
      const removed = this.#removeDead(draft);
      return { changed: removed > 0, result: removed };
    });
  }

  /** Deletes every record of one owner. Returns how many. */
  deleteOwner(owner: string): Promise<number> {
    return this.#change((draft) => {
      let removed = 0;
      for (const [id, record] of draft) {
        if (record.owner !== owner) continue;
        draft.delete(id);
        removed += 1;
      }
      return { changed: removed > 0, result: removed };
    });
  }

  /**
   * The records `get` would answer for and cannot: tries every one, and
   * keeps no value.
   */
  unreadable(): readonly UnreadableRecord[] {
    this.#usable();
    const now = this.#now();
    const out: UnreadableRecord[] = [];
    for (const record of byId(this.#records.entries())) {
      if (this.#dead(record, now)) continue;
      try {
        this.#decrypt(record);
      } catch (error) {
        if (
          !(error instanceof StoreError) ||
          (error.code !== "unknown-key" &&
            error.code !== "authentication-failed")
        )
          throw error;
        out.push({ record: info(record), code: error.code });
      }
    }
    return out;
  }

  /**
   * Encrypts with the first key every record another key encrypted, so
   * that the other keys can be removed. All records or none: when one
   * cannot be read, nothing is written and the error names it.
   */
  rotate(): Promise<RotateResult> {
    const keys = this.#requireKeys();
    return this.#change((draft) => {
      const removed = this.#removeDead(draft);
      let reencrypted = 0;
      let unchanged = 0;
      const failed: string[] = [];
      let code: StoreError["code"] | undefined;
      for (const [id, record] of draft) {
        // Every record is read, also one the first key already encrypted:
        // "all records or none" is about every record that cannot be read.
        let value: string;
        try {
          value = this.#decrypt(record);
        } catch (error) {
          if (!(error instanceof StoreError)) throw error;
          code ??= error.code;
          failed.push(describeRecord(record));
          continue;
        }
        if (record.keyId === keys.primary.id) {
          unchanged += 1;
          continue;
        }
        draft.set(id, {
          ...record,
          ...seal(keys.primary, value, boundData(record)),
        });
        reencrypted += 1;
      }
      if (code !== undefined) {
        const shown = failed.slice(0, 5).join("; ");
        const more = failed.length > 5 ? `; and ${failed.length - 5} more` : "";
        throw new StoreError(
          code,
          `${failed.length} record(s) in the store ${this.path} cannot be read with the keys given, so nothing was changed: ${shown}${more}. ` +
            "Add the key that encrypted them to store.keyEnv, or delete them with `instant-mcp store delete --owner <owner>`",
        );
      }
      return {
        changed: removed + reencrypted > 0,
        result: { reencrypted, unchanged, removed },
      };
    });
  }

  /**
   * Refuses what is asked from now on, finishes every change that was
   * accepted before, and then releases the file.
   */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    // A change that was queued behind another is in this chain as well.
    await this.#queue;
    this.#release?.();
    this.#release = undefined;
  }

  #usable(): void {
    if (this.#closed)
      throw new StoreError("closed", `the store ${this.path} was closed`);
  }

  #requireKeys(): StoreKeys {
    if (this.#keys === undefined)
      throw new StoreError(
        "key-required",
        `the store ${this.path} was opened without a key, and reads and writes no value`,
      );
    return this.#keys;
  }

  #listed(records: Records, filter: ListFilter): readonly RecordInfo[] {
    const now = this.#now();
    return byId(records.entries())
      .filter(
        (record) =>
          !this.#dead(record, now) &&
          (filter.kind === undefined || record.kind === filter.kind) &&
          (filter.owner === undefined || record.owner === filter.owner),
      )
      .map(info);
  }

  /** Writes the record into `draft`, encrypted with the first key. */
  #seal(
    draft: Map<string, StoredRecord>,
    key: RecordKey,
    value: string,
    { expiresAt, keepUnused }: PutOptions,
  ): void {
    const keys = this.#requireKeys();
    const id = idOf(key);
    const now = this.#now();
    const before = draft.get(id);
    const bound = {
      ...key,
      createdAt:
        before === undefined || this.#dead(before, now)
          ? now
          : before.createdAt,
      updatedAt: now,
      ...(expiresAt !== undefined && { expiresAt }),
    };
    draft.set(id, {
      ...bound,
      ...seal(keys.primary, value, boundData(bound)),
      lastUsedAt: now,
      ...(keepUnused === true && { keepUnused }),
    });
  }

  /**
   * A shared store's copy in memory is not trusted past a change of the
   * counter. A writer raises the counter before it replaces the file, and
   * puts the same number in the file. So the copy is the store's while the
   * counter is the one it was read at and is the number in the file it was
   * read from; otherwise the file is read again. A writer that stopped
   * between the two leaves them apart, and every read then goes to the file
   * until the next change.
   *
   * `underLock`: before a change. The file is then read whatever the
   * counter says: what is written next replaces it, and must start from it.
   */
  async #refresh(underLock = false): Promise<void> {
    if (!this.#shared) return;
    for (;;) {
      const counter = await readChangeCounter(this.path);
      if (
        !underLock &&
        counter !== undefined &&
        counter === this.#seen &&
        counter === this.#docChange
      )
        return;
      const epoch = this.#epoch;
      const { records, change } = await readStoreFile(
        this.path,
        this.#platform,
        this.#maxBytes,
      );
      // A change of this process finished meanwhile: what it wrote is newer
      // than what was read here.
      if (epoch !== this.#epoch) continue;
      this.#records = records;
      this.#docChange = change;
      this.#seen = counter;
      this.#epoch += 1;
      return;
    }
  }

  /**
   * Raises the change counter, then replaces the file with `records` and
   * that number. In this order a process that holds a copy sees the counter
   * move before the file changes, also when this one stops in between.
   */
  async #commit(records: Records): Promise<void> {
    const change = Math.max(this.#seen ?? 0, this.#docChange) + 1;
    try {
      await writeChangeCounter(this.path, change);
    } catch (error) {
      throw new StoreError(
        "io",
        `cannot write the store file ${this.path}: its change counter could not be written (${ioReason(error)}), so nothing was changed`,
      );
    }
    this.#seen = change;
    await this.#write(records, change);
    this.#records = records;
    this.#docChange = change;
    this.#epoch += 1;
  }

  #dead(record: StoredRecord, now: number): boolean {
    return (
      (record.expiresAt !== undefined && record.expiresAt <= now) ||
      (this.#unusedMs !== undefined &&
        record.keepUnused !== true &&
        record.lastUsedAt + this.#unusedMs <= now)
    );
  }

  #removeDead(draft: Map<string, StoredRecord>): number {
    const now = this.#now();
    let removed = 0;
    for (const [id, record] of draft) {
      if (!this.#dead(record, now)) continue;
      draft.delete(id);
      removed += 1;
    }
    return removed;
  }

  /** The value. All of it, or a {@link StoreError} that names the record. */
  #decrypt(record: StoredRecord): string {
    const keys = this.#requireKeys();
    const cannot = `${describeRecord(record)} in the store ${this.path} cannot be read`;
    const key = keys.all.find((known) => known.id === record.keyId);
    if (key === undefined)
      throw new StoreError(
        "unknown-key",
        `${cannot}: it was encrypted with a key that is not in store.keyEnv (key id ${record.keyId})`,
      );
    const value = unseal(key, record, boundData(record));
    if (value === undefined)
      throw new StoreError(
        "authentication-failed",
        `${cannot}: it does not decrypt, so the file was changed or is damaged. Delete the record, or restore the file from a backup`,
      );
    return value;
  }

  /**
   * Runs one change after the ones before it: `edit` works on a copy, the
   * copy is written, and only then does it become what the store holds. So
   * the records in memory are always the records in the file.
   */
  #change<T>(
    edit: (draft: Map<string, StoredRecord>) => {
      readonly changed: boolean;
      readonly result: T;
    },
  ): Promise<T> {
    // Checked when the change is asked for, not when its turn comes: one
    // that was accepted before `close` is carried out, and one asked for
    // after it is refused.
    try {
      this.#usable();
      if (this.#readOnly)
        throw new StoreError(
          "read-only",
          `the store ${this.path} was opened for reading only`,
        );
    } catch (error) {
      return Promise.reject(error as Error);
    }
    const run = async (): Promise<T> => {
      const release = this.#shared
        ? await acquireStoreLockWaiting(this.path, this.#lockWaitMs)
        : undefined;
      try {
        // Under the lock, and from the file whatever the counter says, so
        // nothing another process wrote is undone.
        await this.#refresh(true);
        const draft = new Map(this.#records);
        const { changed, result } = edit(draft);
        // Also when the counter and the file do not agree: a counter that
        // was lost, or a write that did not reach the file.
        if (changed || (this.#shared && this.#seen !== this.#docChange))
          await this.#commit(draft);
        return result;
      } finally {
        release?.();
      }
    };
    const done = this.#queue.then(run);
    this.#queue = done.catch(() => undefined);
    return done;
  }

  /**
   * Replaces the file: the new content goes to a file beside it that only
   * the owner can read, and is renamed over it once it is on disk. A reader
   * sees the old file or the new one, never a part of either.
   */
  async #write(records: Records, change: number): Promise<void> {
    // A file larger than the store reads would be refused as damaged by the
    // next start, with everything in it. So it is not written: the change
    // fails, and the file and the store keep what they had.
    const text = renderDocument(records, change);
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > this.#maxBytes)
      throw new StoreError(
        "full",
        `the store ${this.path} is full: with this change its file would be ${bytes} bytes, and the limit is ${this.#maxBytes}. ` +
          "Delete records with `instant-mcp store delete --owner <owner>`",
      );
    const temporary = `${this.path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(text, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await whenNotBusy(() => rename(temporary, this.path), this.#platform);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw new StoreError(
        "io",
        `cannot write the store file ${this.path}: ${ioReason(error)}`,
      );
    }
    // So that the rename itself survives a power cut. Not every system
    // lets a directory be opened; the file is complete either way.
    try {
      const directory = await open(dirname(this.path), constants.O_RDONLY);
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } catch {
      // Windows.
    }
  }
}
