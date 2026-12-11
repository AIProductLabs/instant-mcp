// The encrypted store (specs/135-encrypted-store): a record written by one
// process is read by the next with the same key and by no other key; a
// changed file fails for the record that was changed, with an error that
// names the record and not its value; the file is the owner's alone and is
// replaced atomically; one process has it open.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  collectStoreReads,
  FileSecretStore,
  generateStoreKey,
  keyId,
  lockPath,
  MAX_TIME,
  MAX_VALUE_BYTES,
  takeoverPath,
  readStoreKeys,
  SERVER_OWNER,
  StoreError,
  TOUCH_INTERVAL_MS,
  type FileSecretStoreOptions,
  type RecordKey,
  type StoreErrorCode,
  type StoreKeys,
} from "../../src/store/index.js";

const posix = process.platform !== "win32";
const root = process.getuid?.() === 0;

const dirs: string[] = [];
const stores: FileSecretStore[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-store-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(stores.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0)) {
    if (posix) chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

function keysOf(...values: string[]): StoreKeys {
  const names = values.map((_, i) => `KEY_${i}`);
  return readStoreKeys(
    names,
    Object.fromEntries(values.map((v, i) => [`KEY_${i}`, v])),
  );
}

async function open(options: FileSecretStoreOptions): Promise<FileSecretStore> {
  const store = await FileSecretStore.open(options);
  stores.push(store);
  return store;
}

async function failure(
  action: () => unknown,
  code: StoreErrorCode,
): Promise<StoreError> {
  let caught: unknown;
  try {
    await action();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(StoreError);
  const error = caught as StoreError;
  expect(error.code).toBe(code);
  return error;
}

interface FileRecord extends Record<string, unknown> {
  kind: string;
  owner: string;
  name: string;
  data: string;
  nonce: string;
}

function readDoc(path: string): { records: FileRecord[] } {
  return JSON.parse(readFileSync(path, "utf8")) as { records: FileRecord[] };
}

/** Rewrites the file as another program could, keeping its permissions. */
function editDoc(path: string, edit: (records: FileRecord[]) => void): void {
  const doc = readDoc(path);
  edit(doc.records);
  writeFileSync(path, JSON.stringify(doc));
}

/** Another character of the same alphabet in place of the first one. */
function flipFirst(text: string): string {
  return (text.startsWith("A") ? "B" : "A") + text.slice(1);
}

const ALICE: RecordKey = {
  kind: "oauth-refresh-token",
  owner: "alice",
  name: "upstream",
};
const BOB: RecordKey = { ...ALICE, owner: "bob" };
const VALUE_A = "refresh-token-of-alice-aaaa1111";
const VALUE_B = "refresh-token-of-bob-bbbb2222";

/** A store file with one record for alice and one for bob, closed. */
async function seeded(key = generateStoreKey()) {
  const path = join(tempDir(), "store.db");
  const keys = keysOf(key);
  const store = await FileSecretStore.open({ path, keys });
  await store.put(ALICE, VALUE_A);
  await store.put(BOB, VALUE_B);
  await store.close();
  return { path, key, keys };
}

describe("keys", () => {
  it("makes a key of 32 random bytes in base64url", () => {
    const a = generateStoreKey();
    const b = generateStoreKey();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(a, "base64url")).toHaveLength(32);
    expect(a).not.toBe(b);
  });

  it("reads the keys in order: the first encrypts, every one decrypts", () => {
    const [first, second] = [generateStoreKey(), generateStoreKey()];
    const keys = readStoreKeys(["NEW", "OLD", "GONE"], {
      NEW: first,
      OLD: second,
    });
    expect(keys.primary.env).toBe("NEW");
    expect(keys.all.map((k) => k.env)).toEqual(["NEW", "OLD"]);
    expect(keys.primary.id).toBe(keyId(Buffer.from(first, "base64url")));
    expect(keys.primary.id).toMatch(/^[0-9a-f]{16}$/);
    // The id says which key, and nothing about it.
    expect(first).not.toContain(keys.primary.id);
  });

  it("takes the same key under two names as one key", () => {
    const key = generateStoreKey();
    expect(readStoreKeys(["A", "B"], { A: key, B: key }).all).toHaveLength(1);
  });

  it("refuses to start without the first key, set or inherited", async () => {
    for (const env of [{}, { NEW: "" }, { OLD: generateStoreKey() }]) {
      const error = await failure(
        () => readStoreKeys(["NEW", "OLD"], env),
        "key-missing",
      );
      expect(error.message).toContain("environment variable NEW is not set");
    }
    await failure(() => readStoreKeys(["toString"], {}), "key-missing");
    await failure(() => readStoreKeys([], {}), "key-missing");
  });

  it("refuses a value that is not a key, without quoting it", async () => {
    const good = generateStoreKey();
    for (const bad of [
      "short",
      `${good}A`,
      good.slice(0, 42) + "=",
      "correct horse battery staple, forty-three!!",
    ]) {
      for (const env of [{ NEW: bad }, { NEW: good, OLD: bad }]) {
        const error = await failure(
          () => readStoreKeys(["NEW", "OLD"], env),
          "key-invalid",
        );
        expect(error.message).not.toContain(bad);
        expect(error.message).toContain("instant-mcp store key");
      }
    }
  });
});

describe("a record is read back with the same key only", () => {
  it("reads in the next process what the last one wrote", async () => {
    const { path, keys } = await seeded();
    const next = await open({ path, keys });
    expect(await next.get(ALICE)).toBe(VALUE_A);
    expect(await next.get(BOB)).toBe(VALUE_B);
    expect(await next.get({ ...ALICE, name: "other" })).toBeUndefined();
  });

  it("keeps no value, and no key, in the file", async () => {
    const { path, key } = await seeded();
    const text = readFileSync(path, "utf8");
    for (const secret of [VALUE_A, VALUE_B, key]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(Buffer.from(secret).toString("base64url"));
    }
    // What identifies a record is readable, which is what `list` shows.
    expect(text).toContain('"owner": "alice"');
  });

  it("cannot be read with another key, and says which record", async () => {
    const { path } = await seeded();
    const other = await open({ path, keys: keysOf(generateStoreKey()) });
    const error = await failure(() => other.get(ALICE), "unknown-key");
    expect(error.message).toContain(
      'record "oauth-refresh-token" "upstream" of owner "alice"',
    );
    expect(error.message).toContain("key that is not in store.keyEnv");
    expect(error.message).not.toContain(VALUE_A);
    expect(other.unreadable().map((u) => u.code)).toEqual([
      "unknown-key",
      "unknown-key",
    ]);
  });

  it("uses a new nonce for every write", async () => {
    const { path, keys } = await seeded();
    const before = readDoc(path).records[0];
    const store = await open({ path, keys });
    await store.put(ALICE, VALUE_A);
    const after = readDoc(path).records[0];
    expect(after?.nonce).not.toBe(before?.nonce);
    expect(after?.data).not.toBe(before?.data);
  });

  it("replaces a record, and keeps when it was first written", async () => {
    let now = 1_000_000;
    const path = join(tempDir(), "store.db");
    const store = await open({
      path,
      keys: keysOf(generateStoreKey()),
      now: () => now,
    });
    await store.put(ALICE, "first");
    now += 5_000;
    await store.put(ALICE, "second", { expiresAt: now + 60_000 });
    expect(await store.get(ALICE)).toBe("second");
    expect(await store.list()).toEqual([
      {
        ...ALICE,
        keyId: expect.stringMatching(/^[0-9a-f]{16}$/) as string,
        createdAt: 1_000_000,
        updatedAt: 1_005_000,
        lastUsedAt: 1_005_000,
        expiresAt: 1_065_000,
      },
    ]);
  });

  it("keeps a record of the server itself, and any text as owner and name", async () => {
    const path = join(tempDir(), "store.db");
    const keys = keysOf(generateStoreKey());
    const odd: RecordKey = {
      kind: "k",
      owner: 'auth0|"quoted"\\ é\n',
      name: '["a","b"]',
    };
    const mine: RecordKey = { kind: "k", owner: SERVER_OWNER, name: "n" };
    const store = await FileSecretStore.open({ path, keys });
    await store.put(odd, "odd value ☃");
    await store.put(mine, "server value");
    await store.close();
    const next = await open({ path, keys });
    expect(await next.get(odd)).toBe("odd value ☃");
    expect(await next.get(mine)).toBe("server value");
    // A record is named cleaned, and the server's as the server's.
    const other = await open({
      path: join(tempDir(), "copy.db"),
      keys: keysOf(generateStoreKey()),
    });
    writeFileSync(other.path, readFileSync(path));
    await other.close();
    const wrong = await open({
      path: other.path,
      keys: keysOf(generateStoreKey()),
    });
    expect(
      (await failure(() => wrong.get(mine), "unknown-key")).message,
    ).toContain('record "k" "n" of the server');
    const named = (await failure(() => wrong.get(odd), "unknown-key")).message;
    expect(named).not.toContain("\n");
  });
});

describe("a changed file", () => {
  const changes: [string, (record: FileRecord) => void][] = [
    ["a byte of the ciphertext", (r) => (r.data = flipFirst(r.data))],
    [
      "the last byte of the tag",
      (r) => (r.data = r.data.slice(0, -2) + flipFirst(r.data.slice(-2))),
    ],
    ["the nonce", (r) => (r.nonce = flipFirst(r.nonce))],
    ["the expiry", (r) => (r["expiresAt"] = 9_999_999_999_999)],
    ["the time it was written", (r) => (r["updatedAt"] = 1)],
    ["the time it was created", (r) => (r["createdAt"] = 1)],
    ["a truncated ciphertext", (r) => (r.data = r.data.slice(0, 8))],
    ["a ciphertext that is not base64url", (r) => (r.data = `${r.data}*`)],
    ["a nonce of another length", (r) => (r.nonce = `${r.nonce}AAAA`)],
  ];
  for (const [what, change] of changes) {
    it(`fails for the record that was changed: ${what}`, async () => {
      const { path, keys } = await seeded();
      editDoc(path, (records) => {
        const alice = records.find((r) => r.owner === "alice");
        if (alice !== undefined) change(alice);
      });
      const store = await open({ path, keys });
      const error = await failure(
        () => store.get(ALICE),
        "authentication-failed",
      );
      expect(error.message).toContain(
        'record "oauth-refresh-token" "upstream" of owner "alice"',
      );
      expect(error.message).not.toContain(VALUE_A);
      for (const record of readDoc(path).records)
        expect(error.message).not.toContain(record.data);
      // The record beside it is untouched, and reads.
      expect(await store.get(BOB)).toBe(VALUE_B);
      expect(store.unreadable()).toEqual([
        {
          record: expect.objectContaining({ owner: "alice" }) as unknown,
          code: "authentication-failed",
        },
      ]);
    });
  }

  it("does not let a record be moved to another owner, name or kind", async () => {
    const { path, keys } = await seeded();
    editDoc(path, (records) => {
      const [a, b] = records;
      if (a === undefined || b === undefined) return;
      // Bob's file entry now carries alice's token.
      [a.data, b.data] = [b.data, a.data];
      [a.nonce, b.nonce] = [b.nonce, a.nonce];
    });
    const store = await open({ path, keys });
    await failure(() => store.get(ALICE), "authentication-failed");
    await failure(() => store.get(BOB), "authentication-failed");

    for (const field of ["owner", "name", "kind"] as const) {
      const again = await seeded();
      editDoc(again.path, (records) => {
        const alice = records.find((r) => r.owner === "alice");
        if (alice !== undefined) alice[field] = "mallory";
      });
      const moved = await open({ path: again.path, keys: again.keys });
      expect(await moved.get(ALICE)).toBeUndefined();
      const error = await failure(
        () => moved.get({ ...ALICE, [field]: "mallory" }),
        "authentication-failed",
      );
      expect(error.message).toContain('"mallory"');
    }
  });

  it("is refused whole when it is no longer a store document", async () => {
    const documents: [string, string][] = [
      [
        "not valid JSON",
        '{"format": "instant-mcp-store", "records": [ secret-text',
      ],
      ["not a store document", "[]"],
      ["not a store document", '"text"'],
      ["not a store document", '{"format":"other","version":1,"records":[]}'],
      [
        "not a store document",
        '{"format":"instant-mcp-store","version":"1","records":[]}',
      ],
      [
        "no list of records",
        '{"format":"instant-mcp-store","version":1,"records":{}}',
      ],
      [
        "record 1 is not a record",
        '{"format":"instant-mcp-store","version":1,"records":[null]}',
      ],
      [
        "record 1 is not a record",
        '{"format":"instant-mcp-store","version":1,"records":[{"kind":"BAD KIND"}]}',
      ],
    ];
    for (const [what, text] of documents) {
      const path = join(tempDir(), "store.db");
      writeFileSync(path, text, { mode: 0o600 });
      const error = await failure(
        () => FileSecretStore.open({ path }),
        "damaged",
      );
      expect(error.message).toContain(`${path} is damaged: `);
      expect(error.message).toContain(what);
      expect(error.message).not.toContain("secret-text");
      // Nothing is left locked, and the file is left as it was.
      expect(existsSync(lockPath(path))).toBe(false);
      expect(readFileSync(path, "utf8")).toBe(text);
    }
  });

  it("is refused when a record misses a field, or is there twice", async () => {
    const { path } = await seeded();
    const original = readFileSync(path, "utf8");
    for (const field of [
      "keyId",
      "nonce",
      "data",
      "createdAt",
      "updatedAt",
      "lastUsedAt",
    ]) {
      writeFileSync(path, original);
      editDoc(path, (records) => delete records[0]?.[field]);
      await failure(() => FileSecretStore.open({ path }), "damaged");
    }
    writeFileSync(path, original);
    editDoc(path, (records) => {
      if (records[0] !== undefined) records[0]["expiresAt"] = "tomorrow";
    });
    await failure(() => FileSecretStore.open({ path }), "damaged");

    writeFileSync(path, original);
    editDoc(path, (records) => {
      if (records[0] !== undefined) records.push({ ...records[0] });
    });
    const twice = await failure(
      () => FileSecretStore.open({ path }),
      "damaged",
    );
    expect(twice.message).toContain("is there twice");
  });

  it("is refused when a newer version wrote it", async () => {
    const path = join(tempDir(), "store.db");
    writeFileSync(
      path,
      '{"format":"instant-mcp-store","version":2,"records":[]}',
      { mode: 0o600 },
    );
    const error = await failure(
      () => FileSecretStore.open({ path }),
      "unsupported-version",
    );
    expect(error.message).toContain("format version 2");
  });
});

describe("the file", () => {
  it.skipIf(!posix)("is made for its owner only, and stays so", async () => {
    const path = join(tempDir(), "store.db");
    const store = await open({ path, keys: keysOf(generateStoreKey()) });
    // Made when the store is opened, before anything is written to it.
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(lockPath(path)).mode & 0o777).toBe(0o600);
    await store.put(ALICE, VALUE_A);
    await store.put(BOB, VALUE_B);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it.skipIf(!posix)(
    "is refused when other users can read or write it",
    async () => {
      for (const mode of [0o644, 0o640, 0o604, 0o620, 0o660]) {
        const { path, keys } = await seeded();
        chmodSync(path, mode);
        const error = await failure(
          () => FileSecretStore.open({ path, keys }),
          "unsafe-permissions",
        );
        expect(error.message).toContain(`(mode ${mode.toString(8)})`);
        expect(error.message).toContain(`chmod 600 ${path}`);
        await failure(
          () => FileSecretStore.open({ path, readOnly: true }),
          "unsafe-permissions",
        );
        expect(existsSync(lockPath(path))).toBe(false);
      }
    },
  );

  it.skipIf(!posix)(
    "is not checked for permission bits where there are none",
    async () => {
      const { path, keys } = await seeded();
      chmodSync(path, 0o644);
      const store = await open({ path, keys, platform: "win32" });
      expect(await store.get(ALICE)).toBe(VALUE_A);
    },
  );

  it.skipIf(!posix)(
    "is refused when it is a symbolic link or not a file",
    async () => {
      const { path, keys } = await seeded();
      const link = join(tempDir(), "link.db");
      symlinkSync(path, link);
      const error = await failure(
        () => FileSecretStore.open({ path: link, keys }),
        "not-a-file",
      );
      expect(error.message).toContain("symbolic link");

      const dir = join(tempDir(), "dir.db");
      mkdirSync(dir);
      await failure(
        () => FileSecretStore.open({ path: dir, keys }),
        "not-a-file",
      );
    },
  );

  it("is replaced whole, and nothing is left beside it", async () => {
    const dir = tempDir();
    const path = join(dir, "store.db");
    const store = await FileSecretStore.open({
      path,
      keys: keysOf(generateStoreKey()),
    });
    await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        store.put({ ...ALICE, name: `n${i}` }, `value-${i}`),
      ),
    );
    // The file, its change counter (specs/183-per-person-store) and, while
    // it is open, its lock.
    expect(readdirSync(dir).sort()).toEqual([
      "store.db",
      "store.db.change",
      "store.db.lock",
    ]);
    await store.close();
    expect(readdirSync(dir).sort()).toEqual(["store.db", "store.db.change"]);
    // Every one of the writes that ran together is there.
    expect(readDoc(path).records).toHaveLength(40);
  });

  it("says so when its directory does not exist", async () => {
    const path = join(tempDir(), "missing", "store.db");
    const error = await failure(
      () => FileSecretStore.open({ path, keys: keysOf(generateStoreKey()) }),
      "io",
    );
    expect(error.message).toContain("its directory does not exist");
  });

  it.skipIf(!posix || root)(
    "keeps what it had when a write fails",
    async () => {
      const { path, keys } = await seeded();
      const store = await open({ path, keys });
      const dir = join(path, "..");
      chmodSync(dir, 0o500);
      const error = await failure(() => store.put(ALICE, "new value"), "io");
      expect(error.message).toContain("cannot write the store file");
      expect(error.message).toContain("permission denied");
      expect(error.message).not.toContain("new value");
      // Neither the file nor the store in memory has the value that failed.
      expect(await store.get(ALICE)).toBe(VALUE_A);
      chmodSync(dir, 0o700);
      await store.put(ALICE, "new value");
      expect(await store.get(ALICE)).toBe("new value");
    },
  );

  it.skipIf(!posix || root)("says so when it cannot be read", async () => {
    const { path, keys } = await seeded();
    chmodSync(path, 0o000);
    const error = await failure(
      () => FileSecretStore.open({ path, keys }),
      "io",
    );
    expect(error.message).toContain("permission denied");
  });
});

describe("one process has it open", () => {
  it("refuses a second open while the first holds it", async () => {
    const { path, keys } = await seeded();
    const first = await open({ path, keys });
    const error = await failure(
      () => FileSecretStore.open({ path, keys }),
      "in-use",
    );
    expect(error.message).toContain("already open in this process");
    await first.close();
    await first.close();
    const second = await open({ path, keys });
    expect(await second.get(ALICE)).toBe(VALUE_A);
  });

  it("refuses while another running process holds it, and names it", async () => {
    const { path, keys } = await seeded();
    // The process that runs the tests is running, and is not this one.
    writeFileSync(lockPath(path), `${process.ppid}\n`);
    const error = await failure(
      () => FileSecretStore.open({ path, keys }),
      "in-use",
    );
    expect(error.message).toContain(`(pid ${process.ppid})`);
    expect(error.message).toContain(`delete ${lockPath(path)}`);
    // The other process's lock is left alone.
    expect(readFileSync(lockPath(path), "utf8")).toBe(`${process.ppid}\n`);
  });

  it("refuses when the lock does not say who holds it", async () => {
    const { path, keys } = await seeded();
    writeFileSync(lockPath(path), "");
    const error = await failure(
      () => FileSecretStore.open({ path, keys }),
      "in-use",
    );
    expect(error.message).not.toContain("pid");
  });

  it("takes over the lock of a process that no longer runs", async () => {
    const { path, keys } = await seeded();
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    writeFileSync(lockPath(path), `${gone}\n`);
    const store = await open({ path, keys });
    expect(readFileSync(lockPath(path), "utf8")).toBe(`${process.pid}\n`);
    await store.close();
    // In a container the server has the same process id on every start.
    writeFileSync(lockPath(path), `${process.pid}\n`);
    const again = await open({ path, keys });
    expect(await again.get(ALICE)).toBe(VALUE_A);
  });

  it("reads without the lock, and writes nothing, when opened for reading", async () => {
    const { path, keys } = await seeded();
    const writer = await open({ path, keys });
    const reader = await open({ path, keys, readOnly: true });
    expect(reader.existed).toBe(true);
    expect(await reader.get(ALICE)).toBe(VALUE_A);
    await failure(() => reader.put(ALICE, "x"), "read-only");
    await failure(() => reader.sweep(), "read-only");
    await reader.close();
    // Closing the reader did not release the writer's lock.
    expect(existsSync(lockPath(path))).toBe(true);
    await writer.put(ALICE, "still writable");

    const nowhere = join(tempDir(), "none.db");
    const empty = await open({ path: nowhere, readOnly: true });
    expect(empty.existed).toBe(false);
    expect(await empty.list()).toEqual([]);
    expect(existsSync(nowhere)).toBe(false);
  });

  it("answers nothing once it is closed", async () => {
    const { path, keys } = await seeded();
    const store = await FileSecretStore.open({ path, keys });
    await store.close();
    await failure(() => store.get(ALICE), "closed");
    await failure(() => store.list(), "closed");
    await failure(() => store.put(ALICE, "x"), "closed");
    await failure(() => store.unreadable(), "closed");
  });
});

describe("housekeeping", () => {
  const DAY = 24 * 60 * 60 * 1000;

  it("does not answer for a record past its expiry, and deletes it", async () => {
    let now = 10 * DAY;
    const path = join(tempDir(), "store.db");
    const keys = keysOf(generateStoreKey());
    const store = await open({ path, keys, now: () => now });
    await store.put(ALICE, VALUE_A, { expiresAt: now + 1_000 });
    await store.put(BOB, VALUE_B);
    now += 999;
    expect(await store.get(ALICE)).toBe(VALUE_A);
    expect(store.pending()).toBe(0);
    now += 1;
    expect(await store.get(ALICE)).toBeUndefined();
    expect((await store.list()).map((r) => r.owner)).toEqual(["bob"]);
    expect(store.pending()).toBe(1);
    // Still in the file until it is swept.
    expect(readDoc(path).records).toHaveLength(2);
    expect(await store.sweep()).toBe(1);
    expect(await store.sweep()).toBe(0);
    expect(readDoc(path).records.map((r) => r.owner)).toEqual(["bob"]);
    expect(await store.delete(ALICE)).toBe(false);
  });

  it("deletes a record that was not used for the configured time", async () => {
    let now = 100 * DAY;
    const path = join(tempDir(), "store.db");
    const keys = keysOf(generateStoreKey());
    const store = await open({
      path,
      keys,
      now: () => now,
      unusedMs: 30 * DAY,
    });
    await store.put(ALICE, VALUE_A);
    await store.put(BOB, VALUE_B);
    now += 20 * DAY;
    // Reading it is using it.
    expect(await store.get(ALICE)).toBe(VALUE_A);
    now += 20 * DAY;
    expect(await store.get(BOB)).toBeUndefined();
    expect(await store.get(ALICE)).toBe(VALUE_A);
    expect(await store.sweep()).toBe(1);
    expect(readDoc(path).records.map((r) => r.owner)).toEqual(["alice"]);
    // Written again after it lapsed, a record is a new record.
    now += 40 * DAY;
    await store.put(ALICE, "again");
    expect((await store.list())[0]?.createdAt).toBe(now);
  });

  it("writes the last-used time at most once a minute", async () => {
    let now = Date.now() + 1_000;
    const { path, keys } = await seeded();
    const store = await open({ path, keys, now: () => now });
    const written = () => readDoc(path).records[0]?.["lastUsedAt"];
    const first = written();
    now += TOUCH_INTERVAL_MS + 5;
    const before = readFileSync(path, "utf8");
    // Two reads at once move it once.
    await Promise.all([store.get(ALICE), store.get(ALICE)]);
    expect(written()).toBe(now);
    expect(written()).not.toBe(first);
    const after = readFileSync(path, "utf8");
    expect(after).not.toBe(before);
    now += TOUCH_INTERVAL_MS - 1;
    await store.get(ALICE);
    expect(readFileSync(path, "utf8")).toBe(after);
    // The value still decrypts: the last-used time is not bound to it.
    expect(await store.get(ALICE)).toBe(VALUE_A);
  });

  it.skipIf(!posix || root)(
    "still reads when the last-used time cannot be written",
    async () => {
      let now = Date.now() + 1_000;
      const { path, keys } = await seeded();
      const store = await open({ path, keys, now: () => now });
      now += TOUCH_INTERVAL_MS;
      chmodSync(join(path, ".."), 0o500);
      expect(await store.get(ALICE)).toBe(VALUE_A);
      chmodSync(join(path, ".."), 0o700);
    },
  );

  it("deletes one record, and every record of one owner", async () => {
    const { path, keys } = await seeded();
    const store = await open({ path, keys });
    await store.put({ ...ALICE, name: "second" }, "v");
    await store.put({ ...ALICE, kind: "other" }, "v");
    expect(await store.list({ owner: "alice" })).toHaveLength(3);
    expect(await store.list({ kind: "other" })).toHaveLength(1);
    expect(await store.list({ kind: "other", owner: "bob" })).toHaveLength(0);
    expect(await store.delete(ALICE)).toBe(true);
    expect(await store.delete(ALICE)).toBe(false);
    expect(await store.deleteOwner("alice")).toBe(2);
    expect(await store.deleteOwner("alice")).toBe(0);
    expect((await store.list()).map((r) => r.owner)).toEqual(["bob"]);
    expect(readDoc(path).records.map((r) => r.owner)).toEqual(["bob"]);
  });

  it("lists and deletes without a key, and reads and writes no value", async () => {
    const { path } = await seeded();
    const store = await open({ path });
    expect((await store.list()).map((r) => r.owner)).toEqual(["alice", "bob"]);
    await failure(() => store.get(ALICE), "key-required");
    await failure(() => store.put(ALICE, "x"), "key-required");
    await failure(() => store.rotate(), "key-required");
    expect(await store.deleteOwner("alice")).toBe(1);
  });
});

describe("replacing the key", () => {
  it("encrypts every record with the first key, so the old one can go", async () => {
    const oldKey = generateStoreKey();
    const newKey = generateStoreKey();
    const { path } = await seeded(oldKey);
    // Both keys: the new one encrypts, the old one still reads.
    const both = await FileSecretStore.open({
      path,
      keys: keysOf(newKey, oldKey),
    });
    expect(await both.get(ALICE)).toBe(VALUE_A);
    await both.put({ ...ALICE, name: "fresh" }, "written with the new key");
    expect(await both.rotate()).toEqual({
      reencrypted: 2,
      unchanged: 1,
      removed: 0,
    });
    expect(await both.rotate()).toEqual({
      reencrypted: 0,
      unchanged: 3,
      removed: 0,
    });
    await both.close();

    const newOnly = await open({ path, keys: keysOf(newKey) });
    expect(await newOnly.get(ALICE)).toBe(VALUE_A);
    expect(await newOnly.get(BOB)).toBe(VALUE_B);
    expect(newOnly.unreadable()).toEqual([]);
    expect(new Set((await newOnly.list()).map((r) => r.keyId))).toEqual(
      new Set([keysOf(newKey).primary.id]),
    );
    await newOnly.close();
    // And the old key reads nothing any more.
    const oldOnly = await open({ path, keys: keysOf(oldKey) });
    await failure(() => oldOnly.get(ALICE), "unknown-key");
  });

  it("changes nothing when a record cannot be read", async () => {
    const oldKey = generateStoreKey();
    const { path } = await seeded(oldKey);
    const before = readFileSync(path, "utf8");
    const store = await open({ path, keys: keysOf(generateStoreKey()) });
    const lost = await failure(() => store.rotate(), "unknown-key");
    expect(lost.message).toContain("2 record(s)");
    expect(lost.message).toContain("nothing was changed");
    expect(lost.message).toContain('of owner "alice"');
    expect(readFileSync(path, "utf8")).toBe(before);
    await store.close();

    editDoc(path, (records) => {
      if (records[0] !== undefined)
        records[0].data = flipFirst(records[0].data);
    });
    const changed = readFileSync(path, "utf8");
    const damaged = await open({
      path,
      keys: keysOf(generateStoreKey(), oldKey),
    });
    await failure(() => damaged.rotate(), "authentication-failed");
    expect(readFileSync(path, "utf8")).toBe(changed);
  });

  it("names five of the records it cannot read, and counts the rest", async () => {
    const path = join(tempDir(), "store.db");
    const first = await FileSecretStore.open({
      path,
      keys: keysOf(generateStoreKey()),
    });
    for (let i = 0; i < 7; i++)
      await first.put({ ...ALICE, name: `n${i}` }, "v");
    await first.close();
    const store = await open({ path, keys: keysOf(generateStoreKey()) });
    const error = await failure(() => store.rotate(), "unknown-key");
    expect(error.message).toContain("7 record(s)");
    expect(error.message).toContain("and 2 more");
  });

  it("deletes what is past its expiry on the way", async () => {
    let now = 1_000;
    const path = join(tempDir(), "store.db");
    const oldKey = generateStoreKey();
    const first = await FileSecretStore.open({
      path,
      keys: keysOf(oldKey),
      now: () => now,
    });
    await first.put(ALICE, VALUE_A, { expiresAt: 2_000 });
    await first.put(BOB, VALUE_B);
    await first.close();
    now = 3_000;
    const store = await open({
      path,
      keys: keysOf(generateStoreKey(), oldKey),
      now: () => now,
    });
    expect(await store.rotate()).toEqual({
      reencrypted: 1,
      unchanged: 0,
      removed: 1,
    });
  });
});

describe("what can be stored", () => {
  it("refuses a record it cannot keep, without quoting the value", async () => {
    const path = join(tempDir(), "store.db");
    const store = await open({ path, keys: keysOf(generateStoreKey()) });
    const bad: RecordKey[] = [
      { ...ALICE, kind: "" },
      { ...ALICE, kind: "Has Space" },
      { ...ALICE, kind: "k".repeat(65) },
      { ...ALICE, owner: "o".repeat(1025) },
      { ...ALICE, name: "" },
      { ...ALICE, name: "n".repeat(257) },
      { ...ALICE, owner: 7 as unknown as string },
      { ...ALICE, name: undefined as unknown as string },
    ];
    for (const key of bad) {
      const error = await failure(
        () => store.put(key, "secret-value"),
        "invalid-record",
      );
      expect(error.message).not.toContain("secret-value");
      await failure(() => store.get(key), "invalid-record");
      await failure(() => store.delete(key), "invalid-record");
    }
    await failure(() => store.put(ALICE, ""), "invalid-record");
    await failure(
      () => store.put(ALICE, 5 as unknown as string),
      "invalid-record",
    );
    await failure(
      () => store.put(ALICE, "x".repeat(MAX_VALUE_BYTES + 1)),
      "invalid-record",
    );
    for (const expiresAt of [-1, 1.5, Number.NaN])
      await failure(
        () => store.put(ALICE, "v", { expiresAt }),
        "invalid-record",
      );
    await store.put(ALICE, "x".repeat(MAX_VALUE_BYTES));
    expect(await store.get(ALICE)).toHaveLength(MAX_VALUE_BYTES);
    expect(readDoc(path).records).toHaveLength(1);
  });
});

describe("review findings (PR #143)", () => {
  it("refuses a change that would make the file larger than a store may be", async () => {
    const path = join(tempDir(), "store.db");
    const keys = keysOf(generateStoreKey());
    const maxBytes = 2_000;
    const store = await FileSecretStore.open({ path, keys, maxBytes });
    let stored = 0;
    let full: StoreError | undefined;
    for (let i = 0; i < 20 && full === undefined; i++) {
      try {
        await store.put({ ...ALICE, name: `n${i}` }, "v".repeat(200));
        stored += 1;
      } catch (error) {
        full = error as StoreError;
      }
    }
    expect(stored).toBeGreaterThan(0);
    expect(full).toBeInstanceOf(StoreError);
    expect(full?.code).toBe("full");
    expect(full?.message).toContain(`the limit is ${maxBytes}`);
    // The file is the one before the refused change, and within the limit.
    expect(statSync(path).size).toBeLessThanOrEqual(maxBytes);
    expect(readDoc(path).records).toHaveLength(stored);
    expect(await store.list()).toHaveLength(stored);
    await store.close();
    // So the next start reads it, every record is there, and room can be made.
    const next = await open({ path, keys, maxBytes });
    expect(await next.get({ ...ALICE, name: "n0" })).toBe("v".repeat(200));
    expect(await next.deleteOwner("alice")).toBe(stored);
    await next.put(ALICE, VALUE_A);
  });

  it("finishes the changes it accepted before it closes, and refuses later ones", async () => {
    const path = join(tempDir(), "store.db");
    const keys = keysOf(generateStoreKey());
    const store = await FileSecretStore.open({ path, keys });
    const accepted = [
      store.put(ALICE, VALUE_A),
      store.put(BOB, VALUE_B),
      store.delete(BOB),
    ];
    const closing = store.close();
    // Caught at once: it is refused before the accepted ones finish.
    const late: unknown = await store
      .put({ ...ALICE, name: "late" }, "too late")
      .catch((error: unknown) => error);
    await expect(Promise.all(accepted)).resolves.toEqual([
      undefined,
      undefined,
      true,
    ]);
    expect(late).toBeInstanceOf(StoreError);
    expect((late as StoreError).code).toBe("closed");
    await closing;
    // The lock went only after the last accepted change was on disk.
    expect(existsSync(lockPath(path))).toBe(false);
    expect(readDoc(path).records.map((r) => r.owner)).toEqual(["alice"]);
    const next = await open({ path, keys });
    expect(await next.get(ALICE)).toBe(VALUE_A);
  });

  it("does not rotate when a record the first key encrypted does not decrypt", async () => {
    const oldKey = generateStoreKey();
    const newKey = generateStoreKey();
    const { path } = await seeded(oldKey);
    const both = await FileSecretStore.open({
      path,
      keys: keysOf(newKey, oldKey),
    });
    await both.put({ ...ALICE, name: "fresh" }, "written with the new key");
    await both.close();
    // Damage the one record that already carries the new key's id.
    editDoc(path, (records) => {
      const fresh = records.find((r) => r.name === "fresh");
      if (fresh !== undefined) fresh.data = flipFirst(fresh.data);
    });
    const before = readFileSync(path, "utf8");
    const store = await open({ path, keys: keysOf(newKey, oldKey) });
    const error = await failure(() => store.rotate(), "authentication-failed");
    expect(error.message).toContain("1 record(s)");
    expect(error.message).toContain('"fresh"');
    expect(error.message).toContain("nothing was changed");
    expect(readFileSync(path, "utf8")).toBe(before);
    // The records under the old key were not re-encrypted either.
    expect(new Set((await store.list()).map((r) => r.keyId)).size).toBe(2);
  });

  it("removes a stale lock only while it holds the takeover file", async () => {
    const { path, keys } = await seeded();
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    writeFileSync(lockPath(path), `${gone}\n`);
    // Another process is in the middle of taking the stale lock over.
    writeFileSync(takeoverPath(path), `${process.ppid}\n`);
    const error = await failure(
      () => FileSecretStore.open({ path, keys }),
      "in-use",
    );
    expect(error.message).toContain(
      "is being opened by another instant-mcp process",
    );
    expect(error.message).toContain(`delete ${takeoverPath(path)}`);
    // Neither file was touched: the lock is the other process's to remove.
    expect(readFileSync(lockPath(path), "utf8")).toBe(`${gone}\n`);
    expect(existsSync(takeoverPath(path))).toBe(true);

    rmSync(takeoverPath(path));
    const store = await open({ path, keys });
    expect(readFileSync(lockPath(path), "utf8")).toBe(`${process.pid}\n`);
    expect(existsSync(takeoverPath(path))).toBe(false);
    expect(await store.get(ALICE)).toBe(VALUE_A);
  });

  it.skipIf(!posix)(
    "does not wait on a named pipe, as the store file or as its lock",
    async () => {
      const keys = keysOf(generateStoreKey());
      const pipe = join(tempDir(), "pipe.db");
      expect(spawnSync("mkfifo", ["-m", "600", pipe]).status).toBe(0);
      await failure(
        () => FileSecretStore.open({ path: pipe, keys }),
        "not-a-file",
      );
      await failure(
        () => FileSecretStore.open({ path: pipe, readOnly: true }),
        "not-a-file",
      );
      expect(existsSync(lockPath(pipe))).toBe(false);

      const { path } = await seeded();
      expect(spawnSync("mkfifo", [lockPath(path)]).status).toBe(0);
      const error = await failure(
        () => FileSecretStore.open({ path, keys }),
        "in-use",
      );
      expect(error.message).not.toContain("pid");
    },
  );
});

describe("review findings, round 2 (PR #143)", () => {
  it.skipIf(!posix)(
    "refuses a second open of the same file through another path",
    async () => {
      const { path, keys } = await seeded();
      const alias = join(tempDir(), "alias");
      symlinkSync(join(path, ".."), alias);
      const viaAlias = join(alias, "store.db");
      const first = await open({ path, keys });
      await first.put(
        { ...ALICE, name: "first" },
        "written through the real path",
      );
      // The lock there names this process, and is this process's lock.
      const error = await failure(
        () => FileSecretStore.open({ path: viaAlias, keys }),
        "in-use",
      );
      expect(error.message).toContain("already open in this process");
      await failure(
        () =>
          FileSecretStore.open({
            path: `${join(path, "..")}/./store.db`,
            keys,
          }),
        "in-use",
      );
      // The first writer still holds its lock and its records.
      expect(readFileSync(lockPath(path), "utf8")).toBe(`${process.pid}\n`);
      await first.put({ ...ALICE, name: "second" }, "still the only writer");
      expect(readDoc(path).records).toHaveLength(4);
      await first.close();
      // Released, the alias opens; and the real path is then refused in turn.
      const second = await open({ path: viaAlias, keys });
      expect(await second.get({ ...ALICE, name: "first" })).toBe(
        "written through the real path",
      );
      await failure(() => FileSecretStore.open({ path, keys }), "in-use");
    },
  );

  it.skipIf(!posix)(
    "still takes over its own process id on a lock it does not hold",
    async () => {
      // While it holds another store: the lock of this one is a different file.
      const held = await seeded();
      const other = await seeded();
      const first = await open({ path: held.path, keys: held.keys });
      writeFileSync(lockPath(other.path), `${process.pid}\n`);
      const second = await open({ path: other.path, keys: other.keys });
      expect(await second.get(ALICE)).toBe(VALUE_A);
      expect(await first.get(ALICE)).toBe(VALUE_A);
    },
  );

  it("takes no time a date cannot hold, from a caller or from the file", async () => {
    const { path, keys } = await seeded();
    const store = await FileSecretStore.open({ path, keys });
    for (const expiresAt of [MAX_TIME + 1, Number.MAX_SAFE_INTEGER]) {
      const error = await failure(
        () => store.put(ALICE, "v", { expiresAt }),
        "invalid-record",
      );
      expect(error.message).toContain(`at most ${MAX_TIME}`);
    }
    await store.put(ALICE, VALUE_A, { expiresAt: MAX_TIME });
    expect((await store.list({ owner: "alice" }))[0]?.expiresAt).toBe(MAX_TIME);
    expect(new Date(MAX_TIME).toISOString()).toBe(
      "+275760-09-13T00:00:00.000Z",
    );
    await store.close();

    const original = readFileSync(path, "utf8");
    for (const field of ["createdAt", "updatedAt", "lastUsedAt", "expiresAt"]) {
      writeFileSync(path, original);
      editDoc(path, (records) => {
        if (records[0] !== undefined)
          records[0][field] = Number.MAX_SAFE_INTEGER;
      });
      await failure(() => FileSecretStore.open({ path, keys }), "damaged");
    }
  });

  it("takes no value that would read back as another one", async () => {
    const path = join(tempDir(), "store.db");
    const store = await open({ path, keys: keysOf(generateStoreKey()) });
    for (const value of ["half \ud83d of a pair", "\udc00"]) {
      const error = await failure(
        () => store.put(ALICE, value),
        "invalid-record",
      );
      expect(error.message).toContain("well-formed text");
    }
    await store.put(ALICE, "whole pair \ud83d\ude00");
    expect(await store.get(ALICE)).toBe("whole pair \ud83d\ude00");
  });
});

describe("values that were read", () => {
  it("are given to the request that read them, and to no other", async () => {
    const { path, keys } = await seeded();
    const store = await open({ path, keys });
    const mine: string[] = [];
    const theirs: string[] = [];
    await Promise.all([
      collectStoreReads(
        (v) => mine.push(v),
        async () => {
          await store.get(ALICE);
          await store.get({ ...ALICE, name: "none" });
        },
      ),
      collectStoreReads(
        (v) => theirs.push(v),
        () => store.get(BOB),
      ),
    ]);
    expect(mine).toEqual([VALUE_A]);
    expect(theirs).toEqual([VALUE_B]);
    // Outside a request there is no one to give it to, and nothing fails.
    expect(await store.get(ALICE)).toBe(VALUE_A);
    // Checking that records decrypt is not reading them for a request.
    const checked: string[] = [];
    collectStoreReads(
      (v) => checked.push(v),
      () => store.unreadable(),
    );
    expect(checked).toEqual([]);
  });
});
