// The `store` section of a configuration, the `instant-mcp store` command,
// and what `serve` does with a store (specs/135-encrypted-store). Nothing
// here needs outside network access.
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigError, parseConfig } from "../src/config/index.js";
import { run, type CliIo } from "../src/cli/run.js";
import {
  FileSecretStore,
  generateStoreKey,
  lockPath,
  MAX_TIME,
  readStoreKeys,
  SERVER_OWNER,
} from "../src/store/index.js";
import type { TransportAdapter } from "../src/transport/index.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");
const posix = process.platform !== "win32";

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (t: string) => void (io.out += t),
    stderr: (t: string) => void (io.err += t),
  };
  return io;
}

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-store-cli-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** A configuration with a store beside it. Returns both paths. */
function writeConfig(store: string[] | null = ["  keyEnv: STORE_KEY"]) {
  const dir = tempDir();
  const config = join(dir, "instant-mcp.yaml");
  writeFileSync(
    config,
    [
      "version: 1",
      "api:",
      `  openapi: ${JSON.stringify(PETSTORE)}`,
      "  baseUrl: https://api.example.com",
      "operations:",
      "  listPets: {}",
      ...(store === null ? [] : ["store:", "  path: ./tokens.db", ...store]),
      "",
    ].join("\n"),
  );
  return { dir, config, path: join(dir, "tokens.db") };
}

async function cli(args: string[], env: Record<string, string> = {}) {
  const io = capture();
  const code = await run(args, io, { env, cwd: tempDir() });
  return { code, io };
}

/** `serve` over stdio; `during` runs while the server is up. */
async function serve(
  config: string,
  env: Record<string, string>,
  during: () => Promise<void> = () => Promise.resolve(),
) {
  const io = capture();
  let served = false;
  const transport: TransportAdapter = {
    serve: async () => {
      served = true;
      await during();
    },
    close: () => Promise.resolve(),
  };
  const code = await run(["serve", "--config", config], io, {
    env,
    cwd: tempDir(),
    transport: () => transport,
  });
  return { code, io, served };
}

const VALUE_A = "refresh-token-of-alice-aaaa1111";
const VALUE_S = "client-secret-of-the-server-9999";

/** Writes two records to the store, as a feature of the server would. */
async function seed(path: string, key: string, now?: () => number) {
  const store = await FileSecretStore.open({
    path,
    keys: readStoreKeys(["K"], { K: key }),
    ...(now !== undefined && { now }),
  });
  await store.put(
    { kind: "oauth-refresh-token", owner: "auth0|alice", name: "upstream" },
    VALUE_A,
    { expiresAt: Date.UTC(2099, 0, 2, 3, 4, 5) },
  );
  await store.put(
    { kind: "oauth-client", owner: SERVER_OWNER, name: "registration" },
    VALUE_S,
  );
  await store.close();
}

describe("the store section", () => {
  const SOURCE = "/etc/instant-mcp/config.yaml";
  const parse = (store: unknown) =>
    parseConfig(
      {
        version: 1,
        api: { openapi: "./a.yaml", baseUrl: "https://api.example.com" },
        operations: { listPets: null },
        store,
      },
      { source: SOURCE, env: {} },
    );
  const issues = (store: unknown) => {
    try {
      parse(store);
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      return (error as ConfigError).issues;
    }
    throw new Error("expected ConfigError");
  };

  it("is absent by default, and needs no key to be read", () => {
    expect(parse(undefined).store).toBeUndefined();
    // The key is read when the store is opened, not when the file is checked.
    // resolve: on Windows a path that starts with "/" is on the current drive.
    expect(parse({ path: "./s.db", keyEnv: "STORE_KEY" }).store).toEqual({
      path: resolve("/etc/instant-mcp/s.db"),
      keyEnv: ["STORE_KEY"],
      deleteUnusedAfterDays: 90,
    });
    expect(
      parse({
        path: "/var/s.db",
        keyEnv: ["NEW", "OLD"],
        deleteUnusedAfterDays: 7,
      }).store,
    ).toEqual({
      path: resolve("/var/s.db"),
      keyEnv: ["NEW", "OLD"],
      deleteUnusedAfterDays: 7,
    });
  });

  it("rejects a key in the file, a URL, and anything it does not know", () => {
    const key = generateStoreKey();
    const bad: [unknown, string, string][] = [
      [{ path: "./s.db" }, "store.keyEnv", "environment variable name"],
      [{ keyEnv: "K" }, "store.path", "is required"],
      [{ path: "", keyEnv: "K" }, "store.path", "must not be empty"],
      [
        { path: "https://example.com/s.db", keyEnv: "K" },
        "store.path",
        "not a URL",
      ],
      [{ path: "./s.db", keyEnv: [] }, "store.keyEnv", "at least one"],
      [{ path: "./s.db", keyEnv: ["K", "K"] }, "store.keyEnv", "twice"],
      [{ path: "./s.db", keyEnv: "K", key }, "store", "unknown field 'key'"],
      [
        { path: "./s.db", keyEnv: "K", deleteUnusedAfterDays: 0 },
        "store.deleteUnusedAfterDays",
        "greater than 0",
      ],
      [
        { path: "./s.db", keyEnv: "K", deleteUnusedAfterDays: 4000 },
        "store.deleteUnusedAfterDays",
        "at most 3650 days",
      ],
      ["./s.db", "store", "mapping with path and keyEnv"],
    ];
    for (const [store, path, message] of bad) {
      const found = issues(store);
      expect(found.map((i) => i.path)).toContain(path);
      expect(found.map((i) => i.message).join("\n")).toContain(message);
    }
    // A key written where the variable's name belongs is not echoed.
    const misplaced = issues({ path: "./s.db", keyEnv: `${key}=` });
    expect(JSON.stringify(misplaced)).not.toContain(key);
  });
});

describe("instant-mcp store key", () => {
  it("prints a new key each time, and nothing else", async () => {
    const first = await cli(["store", "key"]);
    const second = await cli(["store", "key"]);
    expect(first.code).toBe(0);
    expect(first.io.err).toBe("");
    expect(first.io.out).toMatch(/^[A-Za-z0-9_-]{43}\n$/);
    expect(second.io.out).not.toBe(first.io.out);
    // What it prints is what store.keyEnv takes.
    expect(() =>
      readStoreKeys(["K"], { K: first.io.out.trim() }),
    ).not.toThrow();
  });

  it("says how the command is used", async () => {
    const cases: [string[], string][] = [
      [["store"], "<action> is required: one of key, list, rotate, delete"],
      [["store", "open"], "unknown action 'open'"],
      [["store", "key", "--config", "x.yaml"], "store key takes no --config"],
      [["store", "list"], "--config is required"],
      [["store", "rotate", "--config", ""], "--config is required"],
      [["store", "delete", "--config", "x.yaml"], "--owner is required"],
      [
        ["store", "list", "--config", "x.yaml", "--owner", "a"],
        "--owner is only used with store delete",
      ],
      [
        ["store", "list", "extra", "--config", "x.yaml"],
        "unexpected argument 'extra'",
      ],
      [
        ["store", "list", "--config", "x.yaml", "--json"],
        "option --json is not valid here",
      ],
      [
        ["validate", "--config", "x.yaml", "--owner", "a"],
        "option --owner is not valid here",
      ],
    ];
    for (const [args, message] of cases) {
      const { code, io } = await cli(args);
      expect(code).toBe(2);
      expect(io.err).toContain(message);
      expect(io.out).toBe("");
    }
    const help = await cli(["store", "--help"]);
    expect(help.code).toBe(0);
    expect(help.io.out).toContain("instant-mcp store rotate --config <path>");
    expect((await cli(["--help"])).io.out).toContain("  store  ");
  });

  it("needs a configuration with a store section", async () => {
    const none = writeConfig(null);
    for (const args of [
      ["store", "list"],
      ["store", "rotate"],
      ["store", "delete", "--owner", "a"],
    ]) {
      const { code, io } = await cli([...args, "--config", none.config]);
      expect(code).toBe(1);
      expect(io.err).toContain(`${none.config} has no store section`);
    }
    const missing = await cli(["store", "list", "--config", "nowhere.yaml"]);
    expect(missing.code).toBe(1);
    expect(missing.io.err).toContain(
      "instant-mcp store list: Invalid configuration",
    );
    expect(missing.io.err).toContain("file not found");
  });
});

describe("instant-mcp store list", () => {
  it("shows kinds, owners and times, and no value or key", async () => {
    const { config, path } = writeConfig();
    const key = generateStoreKey();
    await seed(path, key);
    const before = readFileSync(path, "utf8");
    // No key in the environment: listing needs none.
    const { code, io } = await cli(["store", "list", "--config", config]);
    expect(code).toBe(0);
    expect(io.err).toBe("");
    expect(io.out).toContain(`Store ${path}: 2 record(s)`);
    expect(io.out).toMatch(
      /KIND\s+OWNER\s+NAME\s+KEY\s+CREATED\s+LAST USED\s+EXPIRES/,
    );
    expect(io.out).toMatch(
      /oauth-client\s+\(server\)\s+"registration"\s+[0-9a-f]{16}\s+\S+Z\s+\S+Z\s+never/,
    );
    expect(io.out).toMatch(
      /oauth-refresh-token\s+"auth0\|alice"\s+"upstream"\s+[0-9a-f]{16}\s+\S+Z\s+\S+Z\s+2099-01-02T03:04:05Z/,
    );
    for (const secret of [VALUE_A, VALUE_S, key]) {
      expect(io.out).not.toContain(secret);
      expect(io.out).not.toContain(Buffer.from(secret).toString("base64url"));
    }
    // The ciphertext is not shown either.
    const doc = JSON.parse(before) as {
      records: { data: string; nonce: string }[];
    };
    for (const record of doc.records) {
      expect(io.out).not.toContain(record.data);
      expect(io.out).not.toContain(record.nonce);
    }
    // Nothing was written or locked.
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(existsSync(lockPath(path))).toBe(false);
  });

  it("says which keys are set, and which records they do not open", async () => {
    const { config, path } = writeConfig(["  keyEnv: [NEW_KEY, OLD_KEY]"]);
    const oldKey = generateStoreKey();
    const newKey = generateStoreKey();
    await seed(path, oldKey);
    const id = (key: string) => readStoreKeys(["K"], { K: key }).primary.id;

    const both = await cli(["store", "list", "--config", config], {
      NEW_KEY: newKey,
      OLD_KEY: oldKey,
    });
    expect(both.io.out).toContain(
      `Keys set in the environment: NEW_KEY (key id ${id(newKey)}, encrypts), OLD_KEY (key id ${id(oldKey)})`,
    );
    expect(both.io.out).not.toContain("(not set)");
    expect(both.io.out).not.toContain(newKey);
    expect(both.io.out).not.toContain(oldKey);

    const newOnly = await cli(["store", "list", "--config", config], {
      NEW_KEY: newKey,
    });
    expect(newOnly.code).toBe(0);
    expect(
      newOnly.io.out.match(new RegExp(`${id(oldKey)} \\(not set\\)`, "g")),
    ).toHaveLength(2);

    // A variable that holds no key does not stop the listing, or get quoted.
    const broken = await cli(["store", "list", "--config", config], {
      NEW_KEY: "not-a-key-but-a-secret",
    });
    expect(broken.code).toBe(0);
    expect(broken.io.out).not.toContain("not-a-key-but-a-secret");
    expect(broken.io.out).not.toContain("Keys set");
  });

  it("works while a server has the store open", async () => {
    const { config, path } = writeConfig();
    const key = generateStoreKey();
    await seed(path, key);
    let listed = "";
    const { code } = await serve(config, { STORE_KEY: key }, async () => {
      listed = (await cli(["store", "list", "--config", config])).io.out;
    });
    expect(code).toBe(0);
    expect(listed).toContain("2 record(s)");
  });

  it("counts what is past its expiry, and says when there is no file yet", async () => {
    const { config, path } = writeConfig([
      "  keyEnv: STORE_KEY",
      "  deleteUnusedAfterDays: 30",
    ]);
    const none = await cli(["store", "list", "--config", config]);
    expect(none.code).toBe(0);
    expect(none.io.out).toContain(`${path}: the file does not exist yet`);
    expect(existsSync(path)).toBe(false);

    // Written 40 days ago and not used since.
    const then = Date.now() - 40 * 24 * 60 * 60 * 1000;
    await seed(path, generateStoreKey(), () => then);
    const { io } = await cli(["store", "list", "--config", config]);
    expect(io.out).toContain("0 record(s)");
    expect(io.out).toContain(
      "2 more record(s) are past their expiry or were not used",
    );
    expect(io.out).not.toContain("KIND");
  });

  it("cleans an owner that carries control characters", async () => {
    const { config, path } = writeConfig();
    const store = await FileSecretStore.open({
      path,
      keys: readStoreKeys(["K"], { K: generateStoreKey() }),
    });
    await store.put(
      { kind: "k", owner: "eve\u001b[2J‮\nKIND", name: "n" },
      "v",
    );
    await store.close();
    const { io } = await cli(["store", "list", "--config", config]);
    expect(io.out).not.toContain("\u001b");
    expect(io.out).not.toContain("‮");
    expect(
      io.out.split("\n").filter((line) => line.includes("eve")),
    ).toHaveLength(1);
  });
});

describe("instant-mcp store list (review findings, PR #143)", () => {
  it("prints an owner and a name in full, so what it prints can be deleted", async () => {
    const { config, path } = writeConfig();
    const prefix = `https://idp.example.com/tenants/${"t".repeat(180)}/users/`;
    const [first, second] = [`${prefix}one`, `${prefix}two`];
    const name = `n-${"x".repeat(200)}`;
    const store = await FileSecretStore.open({
      path,
      keys: readStoreKeys(["K"], { K: generateStoreKey() }),
    });
    await store.put({ kind: "k", owner: first, name }, "v");
    await store.put({ kind: "k", owner: second, name: "n" }, "v");
    await store.put(
      { kind: "k", owner: 'back\\slash "quoted"', name: "n" },
      "v",
    );
    await store.close();

    const { io } = await cli(["store", "list", "--config", config]);
    // Each in full: two owners with a long common start are told apart.
    expect(io.out).toContain(JSON.stringify(first));
    expect(io.out).toContain(JSON.stringify(second));
    expect(io.out).toContain(JSON.stringify(name));
    expect(io.out).toContain(JSON.stringify('back\\slash "quoted"'));
    expect(io.out).not.toContain("\u2026");

    // What is between the quotes names exactly one owner.
    const printed = /"(https:[^"]*one)"/.exec(io.out)?.[1] ?? "";
    const gone = await cli([
      "store",
      "delete",
      "--config",
      config,
      "--owner",
      printed,
    ]);
    expect(gone.io.out).toContain("Deleted 1 record(s) of owner");
    expect(gone.io.out).toContain(JSON.stringify(first));
    const left = await cli(["store", "list", "--config", config]);
    expect(left.io.out).toContain("2 record(s)");
    expect(left.io.out).toContain(JSON.stringify(second));
  });

  it("writes what a terminal would act on as an escape that reads back", async () => {
    const { config, path } = writeConfig();
    const owner = "eve\u001b[2J\u202e\u009b\u200b\u{E0041}\nKIND";
    const store = await FileSecretStore.open({
      path,
      keys: readStoreKeys(["K"], { K: generateStoreKey() }),
    });
    await store.put({ kind: "k", owner, name: "n" }, "v");
    await store.close();
    const { io } = await cli(["store", "list", "--config", config]);
    const line = io.out.split("\n").find((l) => l.includes("eve")) ?? "";
    // Printable ASCII only, and the owner is exactly recoverable from it.
    expect(line).toMatch(/^[\x20-\x7e]+$/);
    const printed = /("eve[^ ]*")/.exec(line)?.[1] ?? "";
    expect(JSON.parse(printed)).toBe(owner);
  });
});

describe("instant-mcp store list (review findings, round 2, PR #143)", () => {
  it("lists a record with the latest expiry the store accepts", async () => {
    const { config, path } = writeConfig();
    const store = await FileSecretStore.open({
      path,
      keys: readStoreKeys(["K"], { K: generateStoreKey() }),
    });
    await store.put({ kind: "k", owner: "a", name: "n" }, "v", {
      expiresAt: MAX_TIME,
    });
    await store.put({ kind: "k", owner: "b", name: "n" }, "v");
    await store.close();
    const { code, io } = await cli(["store", "list", "--config", config]);
    expect(code).toBe(0);
    expect(io.out).toContain("2 record(s)");
    expect(io.out).toContain("+275760-09-13T00:00:00Z");
  });
});

describe("instant-mcp store rotate", () => {
  it("re-encrypts every record, after which the old key can be removed", async () => {
    const { config, path } = writeConfig(["  keyEnv: [NEW_KEY, OLD_KEY]"]);
    const oldKey = generateStoreKey();
    const newKey = generateStoreKey();
    await seed(path, oldKey);
    const newId = readStoreKeys(["K"], { K: newKey }).primary.id;

    const { code, io } = await cli(["store", "rotate", "--config", config], {
      NEW_KEY: newKey,
      OLD_KEY: oldKey,
    });
    expect(code).toBe(0);
    expect(io.out).toContain(
      `Re-encrypted 2 record(s) with the key in NEW_KEY (key id ${newId}); 0 already used it.`,
    );
    expect(io.out).toContain(
      "any other variable can be removed from store.keyEnv",
    );
    expect(io.out).not.toContain(newKey);
    expect(io.out).not.toContain(oldKey);
    expect(existsSync(lockPath(path))).toBe(false);

    // The old key is gone from the environment: the server starts, and
    // the records read.
    const served = await serve(config, { NEW_KEY: newKey });
    expect(served.code).toBe(0);
    expect(served.io.err).toContain(`store ${path}: 2 record(s)`);
    const store = await FileSecretStore.open({
      path,
      keys: readStoreKeys(["NEW_KEY"], { NEW_KEY: newKey }),
    });
    expect(
      await store.get({
        kind: "oauth-refresh-token",
        owner: "auth0|alice",
        name: "upstream",
      }),
    ).toBe(VALUE_A);
    await store.close();

    const again = await cli(["store", "rotate", "--config", config], {
      NEW_KEY: newKey,
    });
    expect(again.io.out).toContain("Re-encrypted 0 record(s)");
    expect(again.io.out).toContain("2 already used it");
  });

  it("changes nothing without the key that encrypted the records", async () => {
    const { config, path } = writeConfig(["  keyEnv: [NEW_KEY, OLD_KEY]"]);
    await seed(path, generateStoreKey());
    const before = readFileSync(path, "utf8");
    const { code, io } = await cli(["store", "rotate", "--config", config], {
      NEW_KEY: generateStoreKey(),
    });
    expect(code).toBe(1);
    expect(io.err).toContain("instant-mcp store rotate: 2 record(s)");
    expect(io.err).toContain("nothing was changed");
    expect(io.out).toBe("");
    expect(readFileSync(path, "utf8")).toBe(before);

    const noKey = await cli(["store", "rotate", "--config", config]);
    expect(noKey.code).toBe(1);
    expect(noKey.io.err).toContain("environment variable NEW_KEY is not set");
  });

  it("is refused while a server has the store open, and reports deleted records", async () => {
    const { config, path } = writeConfig([
      "  keyEnv: STORE_KEY",
      "  deleteUnusedAfterDays: 30",
    ]);
    const key = generateStoreKey();
    await seed(path, key);
    let during = { code: 0, err: "" };
    await serve(config, { STORE_KEY: key }, async () => {
      const { code, io } = await cli(["store", "rotate", "--config", config], {
        STORE_KEY: key,
      });
      during = { code, err: io.err };
    });
    expect(during.code).toBe(1);
    expect(during.err).toContain("is already open in this process");

    rmSync(path);
    const then = Date.now() - 40 * 24 * 60 * 60 * 1000;
    await seed(path, key, () => then);
    const { io } = await cli(["store", "rotate", "--config", config], {
      STORE_KEY: key,
    });
    expect(io.out).toContain(
      "0 already used it; 2 past their expiry or unused were deleted.",
    );
  });
});

describe("instant-mcp store delete", () => {
  it("removes one owner's records, with no key", async () => {
    const { config, path } = writeConfig();
    await seed(path, generateStoreKey());
    const gone = await cli([
      "store",
      "delete",
      "--config",
      config,
      "--owner",
      "auth0|alice",
    ]);
    expect(gone.code).toBe(0);
    expect(gone.io.out).toBe(
      `Deleted 1 record(s) of owner "auth0|alice" from ${path}\n`,
    );
    const again = await cli([
      "store",
      "delete",
      "--config",
      config,
      "--owner",
      "auth0|alice",
    ]);
    expect(again.code).toBe(0);
    expect(again.io.out).toBe(`No record of owner "auth0|alice" in ${path}\n`);
    expect((await cli(["store", "list", "--config", config])).io.out).toContain(
      "1 record(s)",
    );

    // The server's own records are the owner "".
    const server = await cli([
      "store",
      "delete",
      "--config",
      config,
      "--owner",
      "",
    ]);
    expect(server.io.out).toBe(
      `Deleted 1 record(s) of owner (server) from ${path}\n`,
    );
    expect((await cli(["store", "list", "--config", config])).io.out).toContain(
      "0 record(s)",
    );
    expect(existsSync(lockPath(path))).toBe(false);
  });

  it.skipIf(!posix)("is refused for a file other users can read", async () => {
    const { config, path } = writeConfig();
    await seed(path, generateStoreKey());
    chmodSync(path, 0o644);
    for (const args of [
      ["store", "delete", "--owner", "auth0|alice"],
      ["store", "list"],
    ]) {
      const { code, io } = await cli([...args, "--config", config]);
      expect(code).toBe(1);
      expect(io.err).toContain(
        "can be read or written by other users (mode 644)",
      );
    }
  });
});

describe("serve with a store", () => {
  it.skipIf(!posix)(
    "makes the file for its owner only, and releases it when it stops",
    async () => {
      const { config, path } = writeConfig();
      let lockedWhileServing = false;
      const { code, io, served } = await serve(
        config,
        { STORE_KEY: generateStoreKey() },
        () => {
          lockedWhileServing = existsSync(lockPath(path));
          return Promise.resolve();
        },
      );
      expect(code).toBe(0);
      expect(served).toBe(true);
      expect(io.err).toContain(
        `instant-mcp serve: store ${path}: 0 record(s)\n`,
      );
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(lockedWhileServing).toBe(true);
      expect(existsSync(lockPath(path))).toBe(false);
    },
  );

  it("does not start without the key, or with something that is not one", async () => {
    const { config, path } = writeConfig();
    const unset = await serve(config, {});
    expect(unset.code).toBe(1);
    expect(unset.served).toBe(false);
    expect(unset.io.err).toContain(
      "instant-mcp serve: store.keyEnv: environment variable STORE_KEY is not set; run `instant-mcp store key` to make a key",
    );
    const bad = await serve(config, { STORE_KEY: "hunter2-is-not-a-key" });
    expect(bad.code).toBe(1);
    expect(bad.served).toBe(false);
    expect(bad.io.err).toContain("STORE_KEY does not hold a store key");
    expect(bad.io.err).not.toContain("hunter2");
    expect(existsSync(path)).toBe(false);
  });

  it("does not start with another key than the one that wrote the records", async () => {
    const { config, path } = writeConfig();
    const key = generateStoreKey();
    await seed(path, key);
    const wrong = await serve(config, { STORE_KEY: generateStoreKey() });
    expect(wrong.code).toBe(1);
    expect(wrong.served).toBe(false);
    expect(wrong.io.err).toContain(
      `2 record(s) in the store ${path} were encrypted with a key that is not in store.keyEnv (key id ${readStoreKeys(["K"], { K: key }).primary.id})`,
    );
    expect(existsSync(lockPath(path))).toBe(false);
    // With the right key it starts.
    const right = await serve(config, { STORE_KEY: key });
    expect(right.code).toBe(0);
    expect(right.io.err).toContain("2 record(s)");
  });

  it.skipIf(!posix)(
    "does not start when other users can read the file",
    async () => {
      const { config, path } = writeConfig();
      const key = generateStoreKey();
      await seed(path, key);
      chmodSync(path, 0o640);
      const { code, io, served } = await serve(config, { STORE_KEY: key });
      expect(code).toBe(1);
      expect(served).toBe(false);
      expect(io.err).toContain(
        `instant-mcp serve: the store file ${path} can be read or written by other users (mode 640); run: chmod 600 ${path}`,
      );
    },
  );

  it("does not start on a damaged file, and says nothing of what is in it", async () => {
    const { config, path } = writeConfig();
    writeFileSync(path, '{"format":"instant-mcp-store", leaked-text', {
      mode: 0o600,
    });
    const { code, io } = await serve(config, { STORE_KEY: generateStoreKey() });
    expect(code).toBe(1);
    expect(io.err).toContain(
      `the store file ${path} is damaged: it is not valid JSON`,
    );
    expect(io.err).not.toContain("leaked-text");
  });

  it("starts with a record that was changed, names it, and deletes what lapsed", async () => {
    const { config, path } = writeConfig([
      "  keyEnv: STORE_KEY",
      "  deleteUnusedAfterDays: 30",
    ]);
    const key = generateStoreKey();
    const store = await FileSecretStore.open({
      path,
      keys: readStoreKeys(["K"], { K: key }),
    });
    for (let i = 0; i < 7; i++)
      await store.put(
        { kind: "k", owner: `user-${i}`, name: "n" },
        `value-${i}`,
      );
    await store.put({ kind: "k", owner: "lapsed", name: "n" }, "old", {
      expiresAt: Date.now() - 1,
    });
    await store.close();
    const doc = JSON.parse(readFileSync(path, "utf8")) as {
      records: { owner: string; data: string }[];
    };
    for (const record of doc.records)
      if (record.owner.startsWith("user-") && record.owner !== "user-6")
        record.data =
          (record.data.startsWith("A") ? "B" : "A") + record.data.slice(1);
    writeFileSync(path, JSON.stringify(doc));

    const { code, io } = await serve(config, { STORE_KEY: key });
    expect(code).toBe(0);
    expect(io.err).toContain(
      'warning: record "k" "n" of owner "user-0" in the store does not decrypt',
    );
    expect(io.err).toContain(
      "warning: 1 more record(s) in the store do not decrypt",
    );
    expect(io.err).toContain(
      "7 record(s), 1 past their expiry or unused deleted",
    );
    for (let i = 0; i < 7; i++) expect(io.err).not.toContain(`value-${i}`);
  });

  it("has no store unless the configuration names one", async () => {
    const { config, dir } = writeConfig(null);
    const { code, io } = await serve(config, {});
    expect(code).toBe(0);
    expect(io.err).not.toContain("store");
    expect(existsSync(join(dir, "tokens.db"))).toBe(false);
  });

  it("is not something environment variables can say", async () => {
    const { config } = writeConfig();
    const { code, io } = await cli(["env", "--config", config]);
    expect(code).toBe(1);
    expect(io.err).toContain("store: no variable names a store");
    expect(io.out).toBe("");
  });

  it("is checked by validate without the key or the file", async () => {
    const { config, path } = writeConfig();
    const { code } = await cli(["validate", "--config", config]);
    expect(code).toBe(0);
    expect(existsSync(path)).toBe(false);
  });
});
