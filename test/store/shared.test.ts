// A store several processes write (specs/183-per-person-store): the lock is
// held for one change, every write raises the change counter, and a process
// reads the file again before it answers from a copy the counter has moved
// past. So a server sees what a command beside it did, and neither undoes
// the other's change.
import { execFile } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  changePath,
  FileSecretStore,
  generateStoreKey,
  lockPath,
  readStoreKeys,
  StoreError,
  TOUCH_INTERVAL_MS,
  type FileSecretStoreOptions,
  type RecordKey,
  type StoreKeys,
} from "../../src/store/index.js";
import { whenNotBusy } from "../../src/store/change.js";
import { acquireStoreLockWaiting, lockFailure } from "../../src/store/lock.js";

const ROOT = resolve(__dirname, "../..");
const LIBRARY = pathToFileURL(join(ROOT, "dist/store/index.js")).href;
const CHILD = join(ROOT, "test/helpers/store-child.mjs");
const run = promisify(execFile);
const posix = process.platform !== "win32";

const dirs: string[] = [];
const stores: FileSecretStore[] = [];

afterEach(async () => {
  await Promise.all(stores.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0)) {
    if (posix) chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

function fresh(): { path: string; key: string; keys: StoreKeys } {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-shared-"));
  dirs.push(dir);
  const key = generateStoreKey();
  return {
    path: join(dir, "store.db"),
    key,
    keys: readStoreKeys(["STORE_KEY"], { STORE_KEY: key }),
  };
}

async function open(options: FileSecretStoreOptions): Promise<FileSecretStore> {
  const store = await FileSecretStore.open({ shared: true, ...options });
  stores.push(store);
  return store;
}

function docChange(path: string): number {
  return (JSON.parse(readFileSync(path, "utf8")) as { change: number }).change;
}

function counter(path: string): number {
  return Number(readFileSync(changePath(path), "utf8"));
}

const ALICE: RecordKey = { kind: "token", owner: "alice", name: "upstream" };
const BOB: RecordKey = { ...ALICE, owner: "bob" };
const COUNT: RecordKey = { kind: "counter", owner: "", name: "n" };

describe("a shared store", () => {
  it("is open in two places at once, and holds the lock only for a change", async () => {
    const { path, keys } = fresh();
    const server = await open({ path, keys });
    const command = await open({ path, keys });
    expect(existsSync(lockPath(path))).toBe(false);
    await server.put(ALICE, "a-1");
    await command.put(BOB, "b-1");
    expect(existsSync(lockPath(path))).toBe(false);
    // Neither undid the other's write.
    expect(await server.get(BOB)).toBe("b-1");
    expect(await command.get(ALICE)).toBe("a-1");
  });

  it("answers from the file once another writer has changed it", async () => {
    const { path, keys } = fresh();
    const server = await open({ path, keys });
    await server.put(ALICE, "a-1");
    expect(await server.get(ALICE)).toBe("a-1");
    expect(await server.refresh()).toBe(false);

    const command = await open({ path, keys });
    expect(await command.delete(ALICE)).toBe(true);

    // No restart, no signal: the next read finds it gone.
    expect(await server.get(ALICE)).toBeUndefined();
    expect(await server.list()).toEqual([]);
    await command.put(BOB, "b-1");
    expect(await server.refresh()).toBe(true);
    expect(await server.refresh()).toBe(false);
  });

  it("does not put back what another writer removed", async () => {
    const { path, keys } = fresh();
    const server = await open({ path, keys });
    await server.put(ALICE, "a-1");
    await server.put(BOB, "b-1");
    const command = await open({ path, keys });
    await command.delete(ALICE);
    // The server has not read since. Its next change starts from the file.
    await server.put(BOB, "b-2");
    expect(await command.get(ALICE)).toBeUndefined();
    expect(await command.get(BOB)).toBe("b-2");
  });

  it("raises the change counter with every write, and with none that changes nothing", async () => {
    const { path, keys } = fresh();
    const store = await open({ path, keys });
    const start = counter(path);
    await store.put(ALICE, "a-1");
    expect(counter(path)).toBe(start + 1);
    const other = await open({ path, keys });
    await other.put(BOB, "b-1");
    expect(counter(path)).toBe(start + 2);
    expect(await store.delete({ ...ALICE, name: "none" })).toBe(false);
    expect(counter(path)).toBe(start + 2);
    // The file carries the same number, which outlives the counter file.
    const doc = JSON.parse(readFileSync(path, "utf8")) as { change: number };
    expect(doc.change).toBe(start + 2);
  });

  it("raises the counter in a store one process holds, too", async () => {
    const { path, keys } = fresh();
    const store = await open({ path, keys, shared: false });
    const start = counter(path);
    await store.put(ALICE, "a-1");
    expect(counter(path)).toBe(start + 1);
  });

  it("reads the file again when the counter is lost, and makes it again", async () => {
    const { path, keys } = fresh();
    const server = await open({ path, keys });
    await server.put(ALICE, "a-1");
    const before = counter(path);
    rmSync(changePath(path));
    const command = await open({ path, keys });
    // Opening wrote the counter and the file again, with one number.
    expect(counter(path)).toBe(before + 1);
    expect(docChange(path)).toBe(before + 1);
    await command.delete(ALICE);
    expect(counter(path)).toBe(before + 2);
    expect(await server.get(ALICE)).toBeUndefined();

    // Lost while only the server has it open, or holding something else.
    for (const damage of [
      () => rmSync(changePath(path)),
      () => writeFileSync(changePath(path), "not a number"),
    ]) {
      await server.put(BOB, "b-1");
      const at = counter(path);
      damage();
      expect(await server.get(BOB)).toBe("b-1");
      // The next change, also one that changes nothing, makes it again.
      expect(await server.delete({ ...ALICE, name: "none" })).toBe(false);
      expect(counter(path)).toBe(at + 1);
      expect(docChange(path)).toBe(at + 1);
    }
  });

  it("changes nothing when the counter cannot be written", async () => {
    const { path, keys } = fresh();
    const server = await open({ path, keys });
    await server.put(ALICE, "a-1");
    const command = await open({ path, keys });
    const at = counter(path);
    const file = readFileSync(path, "utf8");
    // Something that cannot be renamed over.
    rmSync(changePath(path));
    mkdirSync(join(changePath(path), "in-the-way"), { recursive: true });
    const error = await command.delete(ALICE).then(
      () => undefined,
      (e: unknown) => e as StoreError,
    );
    expect(error).toBeInstanceOf(StoreError);
    expect(error?.code).toBe("io");
    expect(error?.message).toContain("its change counter could not be written");
    expect(error?.message).toContain("so nothing was changed");
    // The counter goes first, so the file is as it was. Nothing is left over.
    expect(readFileSync(path, "utf8")).toBe(file);
    expect(readdirSync(join(path, "..")).sort()).toEqual([
      "store.db",
      "store.db.change",
    ]);
    expect(await server.get(ALICE)).toBe("a-1");
    expect(await command.get(ALICE)).toBe("a-1");
    await expect(
      FileSecretStore.open({ path, keys, shared: true }),
    ).rejects.toMatchObject({ code: "io" });

    rmSync(changePath(path), { recursive: true });
    expect(await command.delete(ALICE)).toBe(true);
    expect(counter(path)).toBe(at + 1);
    expect(await server.get(ALICE)).toBeUndefined();
  });

  it("does not let an older counter file take the number back", async () => {
    const { path, keys } = fresh();
    const store = await open({ path, keys });
    await store.put(ALICE, "a-1");
    await store.put(ALICE, "a-2");
    const at = counter(path);
    writeFileSync(changePath(path), "0\n");
    const next = await open({ path, keys });
    expect(counter(path)).toBe(at + 1);
    await next.put(BOB, "b-1");
    expect(counter(path)).toBe(at + 2);
  });

  // PR #194, review: a writer that stops between its two renames must not
  // leave another process with a copy it takes for the store's.
  describe("a writer that stopped half way", () => {
    /** The store as a writer leaves it that is killed after its first rename. */
    async function stopped(path: string, keys: StoreKeys): Promise<void> {
      const file = readFileSync(path, "utf8");
      const writer = await open({ path, keys });
      await writer.delete(ALICE);
      // The counter was raised; the file never arrived.
      writeFileSync(path, file);
    }

    it("has raised the counter before the file changes", async () => {
      const { path, keys } = fresh();
      const server = await open({ path, keys });
      await server.put(ALICE, "a-1");
      await server.put(BOB, "b-1");
      const at = counter(path);
      await stopped(path, keys);
      expect(counter(path)).toBe(at + 1);
      expect(docChange(path)).toBe(at);
      // The removal did not happen, and the server says what the file says.
      expect(await server.get(ALICE)).toBe("a-1");
      // It does not keep a copy while the two disagree: a change made to the
      // file alone is seen at the next read.
      const doc = JSON.parse(readFileSync(path, "utf8")) as {
        records: { owner: string }[];
      };
      doc.records = doc.records.filter((r) => r.owner !== "alice");
      writeFileSync(path, JSON.stringify(doc));
      expect(await server.get(ALICE)).toBeUndefined();
      // The next change puts them together again, past both.
      await server.put(BOB, "b-2");
      expect(counter(path)).toBe(at + 2);
      expect(docChange(path)).toBe(at + 2);
      expect(await server.refresh()).toBe(false);
    });

    it("does not have a removal undone by the next write, whatever the counter says", async () => {
      const { path, keys } = fresh();
      const server = await open({ path, keys });
      await server.put(ALICE, "a-1");
      await server.put(BOB, "b-1");
      expect(await server.get(ALICE)).toBe("a-1");
      // The state the review describes: the file was replaced, without
      // Alice, and the counter is the one the server's copy was read at.
      const doc = JSON.parse(readFileSync(path, "utf8")) as {
        change: number;
        records: { owner: string }[];
      };
      doc.records = doc.records.filter((r) => r.owner !== "alice");
      doc.change += 1;
      writeFileSync(path, JSON.stringify(doc));
      // An unrelated write by the server starts from the file.
      await server.put(BOB, "b-2");
      const after = await open({ path, keys });
      expect(await after.get(ALICE)).toBeUndefined();
      expect(await after.get(BOB)).toBe("b-2");
      expect(await server.get(ALICE)).toBeUndefined();
    });
  });

  // PR #194, review: a shared store reads the file before every change,
  // so the record a read holds is never the object the change finds.
  it("writes the last-used time of a record that is read, so that it is not deleted as unused", async () => {
    const { path, keys } = fresh();
    const DAY = 24 * 60 * 60 * 1000;
    let now = Date.UTC(2026, 11, 10);
    const options = { path, keys, now: () => now, unusedMs: 2 * DAY };
    const server = await open(options);
    await server.put(ALICE, "a-1");
    await server.put(BOB, "b-1");
    const start = now;
    const lastUsed = async (owner: string) =>
      (await server.list()).find((r) => r.owner === owner)?.lastUsedAt;

    // Under a minute: not written.
    now += TOUCH_INTERVAL_MS - 1;
    const at = counter(path);
    expect(await server.get(ALICE)).toBe("a-1");
    expect(counter(path)).toBe(at);
    now += 1;
    expect(await server.get(ALICE)).toBe("a-1");
    expect(await lastUsed("alice")).toBe(now);
    expect(counter(path)).toBe(at + 1);

    // Read every four hours for three days; the other record is not read.
    // Each read is a change (lock, write, rename), which takes some 65 ms
    // on a Windows runner: a read for every hour came to the 5 s a test
    // is given by default (#196).
    for (let hour = 0; hour < 72; hour += 4) {
      now += 4 * 60 * 60 * 1000;
      expect(await server.get(ALICE)).toBe("a-1");
    }
    expect(await lastUsed("alice")).toBe(now);
    expect(await lastUsed("bob")).toBeUndefined();
    expect(await server.get(BOB)).toBeUndefined();
    // Another process sees the time, as `auth list` does.
    const reader = await open({ ...options, readOnly: true });
    expect((await reader.list())[0]?.lastUsedAt).toBe(now);
    expect(start).toBeLessThan(now);
    // Tens of changes one after another: more time than the default, for
    // a Windows runner that is busy with other test files (#196).
  }, 30_000);

  it("does not write a last-used time over a record that was replaced or removed meanwhile", async () => {
    const { path, keys } = fresh();
    let now = Date.UTC(2026, 11, 10);
    const server = await open({ path, keys, now: () => now });
    const command = await open({ path, keys, now: () => now });
    await server.put(ALICE, "a-1");
    await server.put(BOB, "b-1");
    now += TOUCH_INTERVAL_MS;
    // The reads and the command's changes are under way together.
    const [a, b] = await Promise.all([
      server.get(ALICE),
      server.get(BOB),
      command.put(ALICE, "a-2"),
      command.delete(BOB),
    ]);
    expect([a, b]).toEqual(["a-1", "b-1"]);
    expect(await server.get(ALICE)).toBe("a-2");
    expect(await server.get(BOB)).toBeUndefined();
  });

  it("waits for a lock another holds, and gives up with the same error", async () => {
    const { path, keys } = fresh();
    const store = await open({ path, keys, lockWaitMs: 150 });
    // The process that runs the tests is running, and is not this one.
    writeFileSync(lockPath(path), `${process.ppid}\n`);
    const started = Date.now();
    await expect(store.put(ALICE, "a-1")).rejects.toMatchObject({
      code: "in-use",
    });
    expect(Date.now() - started).toBeGreaterThanOrEqual(140);

    const waiting = store.put(ALICE, "a-2");
    setTimeout(() => rmSync(lockPath(path)), 30);
    await waiting;
    expect(await store.get(ALICE)).toBe("a-2");
  });

  it("refuses a file that was damaged while it was open, and keeps nothing of the old copy", async () => {
    const { path, keys } = fresh();
    const server = await open({ path, keys });
    await server.put(ALICE, "a-1");
    const command = await open({ path, keys });
    await command.put(BOB, "b-1");
    writeFileSync(path, "{}");
    await expect(server.get(ALICE)).rejects.toBeInstanceOf(StoreError);
    await expect(server.put(ALICE, "a-2")).rejects.toMatchObject({
      code: "damaged",
    });
    expect(readFileSync(path, "utf8")).toBe("{}");
  });

  it("answers for nobody when the file is gone", async () => {
    const { path, keys } = fresh();
    const server = await open({ path, keys });
    await server.put(ALICE, "a-1");
    rmSync(path);
    rmSync(changePath(path));
    expect(await server.get(ALICE)).toBeUndefined();
  });

  it("reads once, without the lock, when opened for reading", async () => {
    const { path, keys } = fresh();
    const server = await open({ path, keys });
    await server.put(ALICE, "a-1");
    writeFileSync(lockPath(path), `${process.ppid}\n`);
    const reader = await open({ path, keys, readOnly: true });
    expect(await reader.get(ALICE)).toBe("a-1");
    await expect(reader.put(BOB, "b")).rejects.toMatchObject({
      code: "read-only",
    });
    rmSync(lockPath(path));
  });
});

describe("a file that is busy", () => {
  const busy = () => Object.assign(new Error("busy"), { code: "EBUSY" });

  it("is tried again on Windows, and not elsewhere", async () => {
    let calls = 0;
    const twice = () => {
      calls += 1;
      return calls < 3 ? Promise.reject(busy()) : Promise.resolve("done");
    };
    expect(await whenNotBusy(twice, "win32")).toBe("done");
    expect(calls).toBe(3);
    calls = 0;
    await expect(whenNotBusy(twice, "linux")).rejects.toThrow("busy");
    expect(calls).toBe(1);
  });

  it("is waited for when it is the lock, on Windows, and only for a moment", async () => {
    const denied = Object.assign(new Error("denied"), { code: "EPERM" });
    let calls = 0;
    const release = () => undefined;
    // Another process is removing the lock: making it is refused twice.
    const acquire = (platform: NodeJS.Platform) => (path: string) => {
      calls += 1;
      if (calls < 3) throw lockFailure(path, denied, platform);
      return release;
    };
    expect(await acquireStoreLockWaiting("x", 1000, acquire("win32"))).toBe(
      release,
    );
    expect(calls).toBe(3);
    // Elsewhere "permission denied" means that, and is said at once.
    calls = 0;
    await expect(
      acquireStoreLockWaiting("x", 1000, acquire("linux")),
    ).rejects.toMatchObject({
      code: "io",
      message: "cannot lock the store x: permission denied",
    });
    expect(calls).toBe(1);
    // A directory that cannot be written is not waited for long.
    const started = Date.now();
    await expect(
      acquireStoreLockWaiting("x", 120, (path) => {
        throw lockFailure(path, denied, "win32");
      }),
    ).rejects.toMatchObject({ code: "io" });
    expect(Date.now() - started).toBeGreaterThanOrEqual(110);
    expect(Date.now() - started).toBeLessThan(1000);
    // Another kind of failure is not waited for at all.
    await expect(
      acquireStoreLockWaiting("x", 1000, () => {
        throw new Error("other");
      }),
    ).rejects.toThrow("other");
  });

  it("is given up on after a few tries, and at once for another error", async () => {
    let calls = 0;
    await expect(
      whenNotBusy(() => {
        calls += 1;
        return Promise.reject(busy());
      }, "win32"),
    ).rejects.toThrow("busy");
    expect(calls).toBe(8);
    calls = 0;
    await expect(
      whenNotBusy(() => {
        calls += 1;
        return Promise.reject(
          Object.assign(new Error("gone"), { code: "ENOENT" }),
        );
      }, "win32"),
    ).rejects.toThrow("gone");
    expect(calls).toBe(1);
  });
});

describe("one change", () => {
  it("reads and writes together, and sees its own writes", async () => {
    const { path, keys } = fresh();
    const store = await open({ path, keys });
    await store.put(ALICE, "a-1");
    const before = counter(path);
    const result = await store.transact((tx) => {
      expect(tx.get(ALICE)).toBe("a-1");
      tx.put(BOB, "b-1", { expiresAt: Date.now() + 60_000 });
      expect(tx.get(BOB)).toBe("b-1");
      expect(tx.delete(ALICE)).toBe(true);
      expect(tx.delete(ALICE)).toBe(false);
      expect(tx.get(ALICE)).toBeUndefined();
      return tx.list().map((record) => record.owner);
    });
    expect(result).toEqual(["bob"]);
    // One write for all of it.
    expect(counter(path)).toBe(before + 1);
    expect(await store.get(ALICE)).toBeUndefined();
    expect(await store.get(BOB)).toBe("b-1");
  });

  it("writes nothing when it throws, and nothing when it changes nothing", async () => {
    const { path, keys } = fresh();
    const store = await open({ path, keys });
    await store.put(ALICE, "a-1");
    const before = readFileSync(path, "utf8");
    await expect(
      store.transact((tx) => {
        tx.delete(ALICE);
        tx.put(BOB, "b-1");
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");
    await store.transact((tx) => tx.get(ALICE));
    await expect(
      store.transact((tx) => tx.put(ALICE, "")),
    ).rejects.toMatchObject({ code: "invalid-record" });
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(await store.get(ALICE)).toBe("a-1");
  });

  it("ends when it returns", async () => {
    const { path, keys } = fresh();
    const store = await open({ path, keys });
    let kept: { get(key: RecordKey): string | undefined } | undefined;
    await store.transact((tx) => void (kept = tx));
    expect(() => kept?.get(ALICE)).toThrow(StoreError);
  });

  it("starts from what another writer left, under the lock", async () => {
    const { path, keys } = fresh();
    const a = await open({ path, keys });
    const b = await open({ path, keys });
    const add = (store: FileSecretStore) =>
      store.transact((tx) =>
        tx.put(COUNT, String(Number(tx.get(COUNT) ?? "0") + 1)),
      );
    await Promise.all(
      Array.from({ length: 40 }, (_, i) => add(i % 2 === 0 ? a : b)),
    );
    expect(await a.get(COUNT)).toBe("40");
    // Forty changes: over a second on a Windows runner (#196).
  }, 30_000);

  it("loses no change when several processes make them at once", async () => {
    const { path, key, keys } = fresh();
    const store = await open({ path, keys });
    const each = 25;
    const children = Array.from({ length: 4 }, () =>
      run(process.execPath, [CHILD, LIBRARY, path, String(each)], {
        env: { PATH: process.env["PATH"] ?? "", STORE_KEY: key },
      }),
    );
    // This process changes it meanwhile, as a server would.
    for (let i = 0; i < each; i += 1)
      await store.transact((tx) =>
        tx.put(COUNT, String(Number(tx.get(COUNT) ?? "0") + 1)),
      );
    await Promise.all(children);
    expect(await store.get(COUNT)).toBe(String(5 * each));
    expect(existsSync(lockPath(path))).toBe(false);
  }, 60_000);
});

describe("a record kept however long it is not used", () => {
  it("outlives the others, a rewrite, a new key and a sweep, and is listed as such", async () => {
    const { path, key, keys } = fresh();
    let now = 1_000;
    const options = { path, unusedMs: 100, now: () => now };
    const store = await open({ ...options, keys });
    await store.put(ALICE, "a-1", { keepUnused: true });
    await store.put(BOB, "b-1");
    now += 1_000_000;
    const later = generateStoreKey();
    const rotated = await open({
      ...options,
      keys: readStoreKeys(["NEW", "OLD"], { NEW: later, OLD: key }),
    });
    expect(await rotated.rotate()).toEqual({
      reencrypted: 1,
      unchanged: 0,
      removed: 1,
    });
    now += 1_000_000;
    expect(await rotated.sweep()).toBe(0);
    expect(await rotated.get(BOB)).toBeUndefined();
    expect(await rotated.list()).toMatchObject([
      { owner: "alice", keepUnused: true },
    ]);
    expect(await rotated.get(ALICE)).toBe("a-1");
    // Written again without it, the record is like any other.
    await rotated.put(ALICE, "a-2");
    now += 100;
    expect(await rotated.get(ALICE)).toBeUndefined();

    await rotated.put(COUNT, "1", { keepUnused: true });
    writeFileSync(
      path,
      readFileSync(path, "utf8").replace(
        '"keepUnused": true',
        '"keepUnused": 1',
      ),
    );
    await expect(open({ ...options, keys })).rejects.toThrow(/damaged/);
  });
});
