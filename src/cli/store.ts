import {
  ConfigError,
  LocalFileConfigProvider,
  UPSTREAM_AUTH,
  type RuntimeConfig,
  type StoreSettings,
} from "../config/index.js";
import {
  describeRecord,
  FileSecretStore,
  generateStoreKey,
  readStoreKeys,
  SERVER_OWNER,
  StoreError,
  type RecordInfo,
  type StoreKeys,
} from "../store/index.js";
import type { CliDeps, CliIo } from "./run.js";

export const STORE_ACTIONS = ["key", "list", "rotate", "delete"] as const;
export type StoreAction = (typeof STORE_ACTIONS)[number];

export function isStoreAction(value: string): value is StoreAction {
  return (STORE_ACTIONS as readonly string[]).includes(value);
}

export interface StoreArgs {
  readonly action: StoreAction;
  /** Every action but `key` reads `store` from a configuration. */
  readonly config?: string;
  /** `delete`: whose records to remove. */
  readonly owner?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** How often a running server deletes records past their expiry or unused. */
export const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

export function unusedMs(settings: StoreSettings): number {
  return settings.deleteUnusedAfterDays * DAY_MS;
}

export function time(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

// What must not reach a terminal as it is: controls, and the characters that
// hide or reorder text (the set src/openapi/sanitize.ts removes).
const UNPRINTABLE =
  /[\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu;

/**
 * An owner or a name in full, as a JSON string: nothing is cut or dropped,
 * so two that differ print differently and what is printed says exactly
 * which one it is. Characters a terminal would act on are written as
 * \uXXXX escapes, which a JSON parser reads back.
 */
export function exact(text: string): string {
  return JSON.stringify(text).replace(
    UNPRINTABLE,
    // One escape for each UTF-16 unit: a tag character has two.
    (char) =>
      char
        .split("")
        .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
        .join(""),
  );
}

function ownerText(owner: string): string {
  return owner === SERVER_OWNER ? "(server)" : exact(owner);
}

/** The lines of `store list`: what is kept and when it was used. No value. */
function listLines(
  store: FileSecretStore,
  records: readonly RecordInfo[],
  keys: StoreKeys | undefined,
): string[] {
  const lines = [
    store.existed
      ? `Store ${store.path}: ${records.length} record(s)`
      : `Store ${store.path}: the file does not exist yet; it is made when the server starts`,
  ];
  if (records.length > 0) {
    const rows = [
      ["KIND", "OWNER", "NAME", "KEY", "CREATED", "LAST USED", "EXPIRES"],
      ...records.map((record) => [
        record.kind,
        ownerText(record.owner),
        exact(record.name),
        keys !== undefined && !keys.all.some((key) => key.id === record.keyId)
          ? `${record.keyId} (not set)`
          : record.keyId,
        time(record.createdAt),
        time(record.lastUsedAt),
        record.expiresAt === undefined ? "never" : time(record.expiresAt),
      ]),
    ];
    const widths = rows.reduce<number[]>(
      (acc, row) => row.map((cell, i) => Math.max(acc[i] ?? 0, cell.length)),
      [],
    );
    lines.push("");
    for (const row of rows)
      lines.push(
        row
          .map((cell, i) => cell.padEnd(widths[i] ?? 0))
          .join("  ")
          .trimEnd(),
      );
  }
  const pending = store.pending();
  if (pending > 0)
    lines.push(
      "",
      `${pending} more record(s) are past their expiry or were not used for the configured time. They are deleted when the server starts.`,
    );
  if (keys !== undefined)
    lines.push(
      "",
      `Keys set in the environment: ${keys.all
        .map(
          (key, i) =>
            `${key.env} (key id ${key.id}${i === 0 ? ", encrypts" : ""})`,
        )
        .join(", ")}`,
    );
  return lines;
}

/**
 * `instant-mcp store <action>`: make a key, and look after the store a
 * configuration names. No action prints a key that is in use, or a record's
 * value.
 */
export async function storeCommand(
  args: StoreArgs,
  io: CliIo,
  deps: CliDeps,
): Promise<number> {
  if (args.action === "key") {
    io.stdout(`${generateStoreKey()}\n`);
    return 0;
  }
  const fail = (message: string) => {
    io.stderr(`instant-mcp store ${args.action}: ${message}\n`);
    return 1;
  };
  const env = deps.env ?? process.env;
  let config: RuntimeConfig;
  try {
    config = await new LocalFileConfigProvider({
      path: args.config ?? "",
      env,
      ...(deps.cwd !== undefined && { cwd: deps.cwd }),
      // Nothing is called, and the credential's value is not needed.
      requireCredentialEnv: false,
    }).load();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return fail(error.message);
  }
  const settings = config.store;
  if (settings === undefined)
    return fail(`${config.source} has no store section`);
  const options = {
    path: settings.path,
    unusedMs: unusedMs(settings),
    // With per-person sign-in the server holds the lock for one change at a
    // time, so that a command can run beside it; this is such a command.
    shared: config.server.auth?.type === UPSTREAM_AUTH,
  };

  let store: FileSecretStore | undefined;
  try {
    if (args.action === "list") {
      // Listing needs no key. With the keys, it also says which records
      // they do not open.
      let keys: StoreKeys | undefined;
      try {
        keys = readStoreKeys(settings.keyEnv, env);
      } catch (error) {
        if (!(error instanceof StoreError)) throw error;
      }
      // Nothing is locked or written: a server may have the store open.
      store = await FileSecretStore.open({ ...options, readOnly: true });
      io.stdout(`${listLines(store, await store.list(), keys).join("\n")}\n`);
      return 0;
    }
    if (args.action === "delete") {
      const owner = args.owner ?? "";
      // Deleting needs no key either, so a record whose key is lost can go.
      store = await FileSecretStore.open(options);
      const removed = await store.deleteOwner(owner);
      io.stdout(
        removed === 0
          ? `No record of owner ${ownerText(owner)} in ${store.path}\n`
          : `Deleted ${removed} record(s) of owner ${ownerText(owner)} from ${store.path}\n`,
      );
      return 0;
    }
    const keys = readStoreKeys(settings.keyEnv, env);
    store = await FileSecretStore.open({ ...options, keys });
    const { reencrypted, unchanged, removed } = await store.rotate();
    io.stdout(
      `Re-encrypted ${reencrypted} record(s) with the key in ${keys.primary.env} (key id ${keys.primary.id}); ` +
        `${unchanged} already used it${
          removed > 0
            ? `; ${removed} past their expiry or unused were deleted`
            : ""
        }.\n` +
        `Every record in ${store.path} now uses that key: any other variable can be removed from store.keyEnv.\n`,
    );
    return 0;
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    return fail(error.message);
  } finally {
    await store?.close();
  }
}

/** The store a running server holds open. */
export interface ServeStore {
  readonly store: FileSecretStore;
  /** Stops the housekeeping and releases the file. */
  close(): Promise<void>;
}

/**
 * Opens the store for `serve`, before anything listens: reads the keys,
 * checks the file, and deletes what is past its expiry or unused. Undefined
 * when the server must not start; stderr then says why.
 */
export async function openServeStore(
  settings: StoreSettings,
  io: CliIo,
  deps: CliDeps,
  /**
   * With per-person sign-in: `instant-mcp auth` and `store` run beside the
   * server, on the same file.
   */
  shared = false,
): Promise<ServeStore | undefined> {
  let store: FileSecretStore | undefined;
  try {
    const keys = readStoreKeys(settings.keyEnv, deps.env ?? process.env);
    store = await FileSecretStore.open({
      path: settings.path,
      keys,
      unusedMs: unusedMs(settings),
      ...(shared && { shared }),
    });
    const removed = await store.sweep();
    const unreadable = store.unreadable();
    // A key that is not set is a mistake in the environment, and would
    // fail every read: stop now. A record that was changed fails alone.
    const lost = unreadable.filter((u) => u.code === "unknown-key");
    if (lost.length > 0) {
      const ids = [...new Set(lost.map((u) => u.record.keyId))].join(", ");
      throw new StoreError(
        "unknown-key",
        `${lost.length} record(s) in the store ${store.path} were encrypted with a key that is not in store.keyEnv (key id ${ids}). ` +
          "Set the variable that holds that key; `instant-mcp store list` shows the records, and `instant-mcp store delete` removes them",
      );
    }
    for (const { record } of unreadable.slice(0, 5))
      io.stderr(
        `instant-mcp serve: warning: ${describeRecord(record)} in the store does not decrypt: the file was changed or is damaged. Reading it will fail\n`,
      );
    if (unreadable.length > 5)
      io.stderr(
        `instant-mcp serve: warning: ${unreadable.length - 5} more record(s) in the store do not decrypt\n`,
      );
    const count = (await store.list()).length;
    io.stderr(
      `instant-mcp serve: store ${store.path}: ${count} record(s)${
        removed > 0 ? `, ${removed} past their expiry or unused deleted` : ""
      }\n`,
    );
  } catch (error) {
    await store?.close();
    if (!(error instanceof StoreError)) throw error;
    io.stderr(`instant-mcp serve: ${error.message}\n`);
    return undefined;
  }
  const opened = store;
  const timer = setInterval(() => {
    opened.sweep().catch((error: unknown) => {
      // A StoreError's message has no secret in it; nothing else is shown.
      io.stderr(
        `instant-mcp serve: warning: the store was not cleaned up: ${
          error instanceof StoreError ? error.message : "unexpected error"
        }\n`,
      );
    });
  }, SWEEP_INTERVAL_MS);
  // Housekeeping alone does not keep the process running.
  timer.unref();
  return {
    store: opened,
    close: async () => {
      clearInterval(timer);
      await opened.close();
    },
  };
}
