/**
 * The store for secrets Instant MCP obtains while it runs (for example an
 * OAuth refresh token), so that they survive a restart without being written
 * to disk in plain text. See specs/135-encrypted-store.
 */

/** What identifies a record. */
export interface RecordKey {
  /** What the record is, chosen by the feature that keeps it: `oauth-refresh-token`. */
  readonly kind: string;
  /**
   * Whom the record belongs to: the subject inbound OAuth established, or
   * {@link SERVER_OWNER} for a record of the server itself.
   */
  readonly owner: string;
  /** Which record of that kind and owner. */
  readonly name: string;
}

/** The owner of a record that belongs to the server and to no caller. */
export const SERVER_OWNER = "";

/** A record as `list` gives it: everything except its value. */
export interface RecordInfo extends RecordKey {
  /** The id of the key the value is encrypted with. */
  readonly keyId: string;
  /** Milliseconds since the epoch, like every time here. */
  readonly createdAt: number;
  readonly updatedAt: number;
  /** When the value was last read or written. Kept to the minute. */
  readonly lastUsedAt: number;
  /** After this time the record is gone. Absent: it does not expire. */
  readonly expiresAt?: number;
  /** Set on a record that is kept however long it is not used. */
  readonly keepUnused?: true;
}

export interface PutOptions {
  /** Milliseconds since the epoch after which the record is gone. */
  readonly expiresAt?: number;
  /**
   * Keep the record however long it is not used, also in a store that
   * deletes unused records. For one that says something must not happen
   * again: nothing reads it until it is needed.
   */
  readonly keepUnused?: boolean;
}

export interface ListFilter {
  readonly kind?: string;
  readonly owner?: string;
}

/**
 * What a feature that keeps a secret uses. One implementation, a local file
 * ({@link FileSecretStore}); a database can implement the same interface.
 */
export interface SecretStore {
  /**
   * The value, or undefined when there is no such record, it is past its
   * expiry, or it has not been used for the configured time. A record that
   * is there and cannot be decrypted is a {@link StoreError}, never a part
   * of a value.
   */
  get(key: RecordKey): Promise<string | undefined>;
  /** Writes the record, replacing one with the same key. */
  put(key: RecordKey, value: string, options?: PutOptions): Promise<void>;
  /** True when there was such a record. */
  delete(key: RecordKey): Promise<boolean>;
  /** The records that `get` would answer for, without their values. */
  list(filter?: ListFilter): Promise<readonly RecordInfo[]>;
}

/**
 * What one change to a store may do, given to `transact`. Everything it
 * reads and writes is one change: no other is made in between, by this
 * process or by another, and its writes reach the store together or not at
 * all.
 */
export interface StoreTransaction {
  /** As {@link SecretStore.get}. */
  get(key: RecordKey): string | undefined;
  /** As {@link SecretStore.put}. */
  put(key: RecordKey, value: string, options?: PutOptions): void;
  /** As {@link SecretStore.delete}. */
  delete(key: RecordKey): boolean;
  /** As {@link SecretStore.list}. */
  list(filter?: ListFilter): readonly RecordInfo[];
}

export type StoreErrorCode =
  /** No key variable is set. */
  | "key-missing"
  /** A key variable does not hold a key. */
  | "key-invalid"
  /** The operation needs a key and the store was opened without one. */
  | "key-required"
  /** The file can be read or written by other users. */
  | "unsafe-permissions"
  /** The path is not a regular file. */
  | "not-a-file"
  /** Another process, or this one, has the store open. */
  | "in-use"
  /** The file is not a store document. */
  | "damaged"
  /** The file was written by a newer version. */
  | "unsupported-version"
  /** A record was encrypted with a key that is not configured. */
  | "unknown-key"
  /** A record does not decrypt: it, or what identifies it, was changed. */
  | "authentication-failed"
  /** What was given to `put` or as a key cannot be stored. */
  | "invalid-record"
  /** The change would make the file larger than a store may be. */
  | "full"
  /** The store was opened for reading only. */
  | "read-only"
  /** The store was closed. */
  | "closed"
  /** The file or its directory cannot be read or written. */
  | "io";

/**
 * Raised by the store. A message names the file, a variable, or a record
 * (kind, owner and name); it never contains a key or a record's value.
 */
export class StoreError extends Error {
  override readonly name = "StoreError";
  constructor(
    readonly code: StoreErrorCode,
    message: string,
  ) {
    super(message);
  }
}
