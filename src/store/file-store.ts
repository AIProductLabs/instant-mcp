import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { quote } from "../openapi/sanitize.js";
import { seal, unseal, type StoreKeys } from "./crypto.js";
import { acquireStoreLock } from "./lock.js";
import { noteStoreRead } from "./reads.js";
import {
  SERVER_OWNER,
  StoreError,
  type ListFilter,
  type PutOptions,
  type RecordInfo,
  type RecordKey,
  type SecretStore,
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
 * last-used time is left out, because a read changes it.
 */
function boundData(record: Omit<RecordInfo, "keyId" | "lastUsedAt">): Buffer {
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

/** The records of a store document. Throws when `text` is not one. */
function parseDocument(path: string, text: string): Map<string, StoredRecord> {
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
  const { format, version, records } = doc as Record<string, unknown>;
  if (format !== FORMAT || !Number.isSafeInteger(version))
    throw damaged("it is not a store document");
  if (version !== FORMAT_VERSION)
    throw new StoreError(
      "unsupported-version",
      `the store file ${path} has format version ${String(version)}, and this version of instant-mcp reads version ${FORMAT_VERSION}`,
    );
  if (!Array.isArray(records)) throw damaged("it has no list of records");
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
    if (
      typeof keyId !== "string" ||
      !KEY_ID.test(keyId) ||
      typeof nonce !== "string" ||
      typeof data !== "string" ||
      !isTime(createdAt) ||
      !isTime(updatedAt) ||
      !isTime(lastUsedAt) ||
      (expiresAt !== undefined && !isTime(expiresAt))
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
    });
  }
  return out;
}

function renderDocument(records: Records): string {
  const sorted = [...records.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, record]) => record);
  return `${JSON.stringify(
    { format: FORMAT, version: FORMAT_VERSION, records: sorted },
    null,
    2,
  )}\n`;
}

/** Reads the file. `existed` is false, and there are no records, when there is none. */
async function readStoreFile(
  path: string,
  platform: NodeJS.Platform,
  maxBytes: number,
): Promise<{ records: Map<string, StoredRecord>; existed: boolean }> {
  // Not through a symbolic link: the checks below are about this file.
  const noFollow = (constants.O_NOFOLLOW as number | undefined) ?? 0;
  // Not waiting either: opening a named pipe would otherwise block until
  // something writes to it, before the check below can say it is no file.
  const noWait = (constants.O_NONBLOCK as number | undefined) ?? 0;
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | noFollow | noWait);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { records: new Map(), existed: false };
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
  return { records: parseDocument(path, text), existed: true };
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
   * A record whose value was not read or written for this long is gone.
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
  ) {
    this.path = options.path;
    this.existed = existed;
    this.#keys = options.keys;
    this.#readOnly = options.readOnly ?? false;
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
    const release = options.readOnly
      ? undefined
      : acquireStoreLock(options.path);
    try {
      const { records, existed } = await readStoreFile(
        options.path,
        options.platform ?? process.platform,
        options.maxBytes ?? MAX_STORE_BYTES,
      );
      const store = new FileSecretStore(options, records, existed, release);
      // Made now, so that a path that cannot be written stops the start
      // and not the first sign-in.
      if (release !== undefined && !existed) await store.#write(records);
      return store;
    } catch (error) {
      release?.();
      throw error;
    }
  }

  async get(key: RecordKey): Promise<string | undefined> {
    this.#usable();
    const id = idOf(checkKey(key));
    const record = this.#records.get(id);
    const now = this.#now();
    if (record === undefined || this.#dead(record, now)) return undefined;
    const value = this.#decrypt(record);
    noteStoreRead(value);
    if (!this.#readOnly && now - record.lastUsedAt >= TOUCH_INTERVAL_MS) {
      try {
        await this.#change((draft) => {
          // Unless it was replaced or touched while this read waited.
          if (draft.get(id) !== record) return { changed: false, result: 0 };
          draft.set(id, { ...record, lastUsedAt: now });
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
    const { expiresAt } = options;
    if (expiresAt !== undefined && !isTime(expiresAt))
      throw new StoreError(
        "invalid-record",
        `a record's expiry must be a time in milliseconds since the epoch, at most ${MAX_TIME}`,
      );
    const keys = this.#requireKeys();
    const id = idOf(checked);
    await this.#change((draft) => {
      const now = this.#now();
      const before = draft.get(id);
      const bound = {
        ...checked,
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
      });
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

  list(filter: ListFilter = {}): Promise<readonly RecordInfo[]> {
    this.#usable();
    const now = this.#now();
    return Promise.resolve(
      this.#sorted()
        .filter(
          (record) =>
            !this.#dead(record, now) &&
            (filter.kind === undefined || record.kind === filter.kind) &&
            (filter.owner === undefined || record.owner === filter.owner),
        )
        .map(info),
    );
  }

  /** How many records are past their expiry or unused, and not yet deleted. */
  pending(): number {
    const now = this.#now();
    return this.#sorted().filter((record) => this.#dead(record, now)).length;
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
    for (const record of this.#sorted()) {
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

  #sorted(): StoredRecord[] {
    return [...this.#records.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, record]) => record);
  }

  #dead(record: StoredRecord, now: number): boolean {
    return (
      (record.expiresAt !== undefined && record.expiresAt <= now) ||
      (this.#unusedMs !== undefined &&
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
      const draft = new Map(this.#records);
      const { changed, result } = edit(draft);
      if (changed) {
        await this.#write(draft);
        this.#records = draft;
      }
      return result;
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
  async #write(records: Records): Promise<void> {
    // A file larger than the store reads would be refused as damaged by the
    // next start, with everything in it. So it is not written: the change
    // fails, and the file and the store keep what they had.
    const text = renderDocument(records);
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
      await rename(temporary, this.path);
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
