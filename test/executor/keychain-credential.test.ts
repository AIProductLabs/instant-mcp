// A credential read from the operating system's keychain
// (specs/049-os-keychain): read when a call needs it, kept for a short
// time, read again after a 401, and never part of a result.
import { afterEach, describe, expect, it } from "vitest";
import {
  ApiExecutor,
  credentialProviderFor,
  EnvCredentialProvider,
  KEYCHAIN_CACHE_MS,
  KEYCHAIN_REREAD_MS,
  KeychainCredentialProvider,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import { KeychainError } from "../../src/keychain/index.js";
import { MemoryKeychain } from "../helpers/keychain.js";
import {
  httpSettings,
  operation,
  startServer,
  textOf,
  type TestServer,
} from "./helpers.js";

const ENTRY = "instant-mcp/github";
const TOKEN = "ghp_first-token-1111";
const NEXT = "ghp_second-token-2222";
const signal = new AbortController().signal;

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

function provider(keychain: MemoryKeychain | undefined, start = 1_000) {
  const clock = { now: start };
  return {
    clock,
    provider: new KeychainCredentialProvider(
      { type: "bearer", keychain: ENTRY },
      keychain,
      { now: () => clock.now },
    ),
  };
}

describe("KeychainCredentialProvider", () => {
  it("sends the entry as a bearer token or in the named header", async () => {
    const keychain = new MemoryKeychain({ [ENTRY]: TOKEN });
    expect(await provider(keychain).provider.resolve()).toEqual({
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    const header = new KeychainCredentialProvider(
      { type: "header", header: "X-API-Key", keychain: ENTRY },
      keychain,
    );
    expect(await header.resolve()).toEqual({ headers: { "x-api-key": TOKEN } });
    expect(header.secrets()).toEqual([TOKEN]);
  });

  it("is what credentialProviderFor makes for a keychain section", () => {
    const keychain = new MemoryKeychain();
    expect(
      credentialProviderFor({ type: "bearer", keychain: ENTRY }, {}, keychain),
    ).toBeInstanceOf(KeychainCredentialProvider);
    expect(
      credentialProviderFor({ type: "bearer", env: "TOKEN" }, {}, keychain),
    ).toBeInstanceOf(EnvCredentialProvider);
  });

  it("reads the keychain once for calls close together, and again later", async () => {
    const keychain = new MemoryKeychain({ [ENTRY]: TOKEN });
    const { provider: p, clock } = provider(keychain);
    expect(p.secrets()).toEqual([]);
    await Promise.all([p.resolve(), p.resolve(), p.resolve()]);
    await p.resolve();
    expect(keychain.reads).toBe(1);

    keychain.entries.set(ENTRY, NEXT);
    clock.now += KEYCHAIN_CACHE_MS - 1;
    expect(await p.resolve()).toEqual({
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    clock.now += 1;
    expect(await p.resolve()).toEqual({
      headers: { authorization: `Bearer ${NEXT}` },
    });
    expect(keychain.reads).toBe(2);
    expect(p.secrets()).toEqual([NEXT]);
  });

  it("has no credential when the entry is absent or empty, and looks again", async () => {
    const keychain = new MemoryKeychain();
    const { provider: p } = provider(keychain);
    const missing = { unavailable: "keychain-missing", keychain: ENTRY };
    expect(await p.resolve()).toEqual(missing);
    keychain.entries.set(ENTRY, "");
    expect(await p.resolve()).toEqual(missing);
    expect(p.secrets()).toEqual([]);
    // Stored since: the next call has it, with no restart.
    keychain.entries.set(ENTRY, TOKEN);
    expect(await p.resolve()).toEqual({
      headers: { authorization: `Bearer ${TOKEN}` },
    });
  });

  it("has no credential when the keychain fails or none was given", async () => {
    const keychain = new MemoryKeychain({ [ENTRY]: TOKEN });
    keychain.failure = new KeychainError("failed", `locked ${TOKEN}`);
    const { provider: p } = provider(keychain);
    expect(await p.resolve()).toEqual({ unavailable: "not-obtained" });
    expect(await p.invalidate()).toBe(false);
    const none = provider(undefined).provider;
    expect(await none.resolve()).toEqual({ unavailable: "not-obtained" });
    expect(await none.invalidate()).toBe(false);
    // A name the schema would refuse reaches no keychain.
    const odd = new KeychainCredentialProvider(
      { type: "bearer", keychain: "not a name" },
      keychain,
    );
    expect(await odd.resolve()).toEqual({ unavailable: "not-obtained" });
  });

  it("after a 401 reads again, and says a retry may work only for a new value", async () => {
    const keychain = new MemoryKeychain({ [ENTRY]: TOKEN });
    const { provider: p, clock } = provider(keychain);
    await p.resolve();
    // Read a moment ago: the keychain is not asked again.
    expect(await p.invalidate()).toBe(false);
    expect(keychain.reads).toBe(1);

    clock.now += KEYCHAIN_REREAD_MS;
    expect(await p.invalidate()).toBe(false);
    expect(keychain.reads).toBe(2);

    clock.now += KEYCHAIN_REREAD_MS;
    keychain.entries.set(ENTRY, NEXT);
    expect(await p.invalidate()).toBe(true);
    expect(await p.resolve()).toEqual({
      headers: { authorization: `Bearer ${NEXT}` },
    });
    expect(keychain.reads).toBe(3);

    clock.now += KEYCHAIN_REREAD_MS;
    keychain.entries.delete(ENTRY);
    expect(await p.invalidate()).toBe(false);
  });
});

describe("KeychainCredentialProvider: told which value was refused", () => {
  const credential = (value: string) => ({
    headers: { Authorization: `Bearer ${value}` },
  });

  it("does not read again for a refused value it no longer holds", async () => {
    const keychain = new MemoryKeychain({ [ENTRY]: TOKEN });
    const { provider: p, clock } = provider(keychain);
    await p.resolve();
    clock.now += KEYCHAIN_CACHE_MS;
    keychain.entries.set(ENTRY, NEXT);
    await p.resolve();
    expect(keychain.reads).toBe(2);
    // A request sent with the first value is refused after the second was read.
    expect(await p.invalidate({ refused: credential(TOKEN) })).toBe(true);
    clock.now += KEYCHAIN_REREAD_MS;
    expect(await p.invalidate({ refused: credential(TOKEN) })).toBe(true);
    expect(keychain.reads).toBe(2);
  });

  it("reads again when the value it holds is the refused one", async () => {
    const keychain = new MemoryKeychain({ [ENTRY]: TOKEN });
    const { provider: p, clock } = provider(keychain);
    await p.resolve();
    expect(await p.invalidate({ refused: credential(TOKEN) })).toBe(false);
    expect(keychain.reads).toBe(1);
    clock.now += KEYCHAIN_REREAD_MS;
    keychain.entries.set(ENTRY, NEXT);
    expect(await p.invalidate({ refused: credential(TOKEN) })).toBe(true);
    expect(keychain.reads).toBe(2);
  });
});

describe("the executor with a keychain credential", () => {
  const read = operation({ operationId: "listItems" });

  it("sends a changed entry after a 401, and redacts both values", async () => {
    const keychain = new MemoryKeychain({ [ENTRY]: TOKEN });
    const upstream = await startServer((req, res) => {
      const sent = req.headers.authorization ?? "";
      res.writeHead(sent === `Bearer ${NEXT}` ? 200 : 401, {
        "content-type": "application/json",
      });
      res.end(JSON.stringify({ sent }));
    });
    servers.push(upstream);
    const clock = { now: 0 };
    const logs: ExecutionLogEntry[] = [];
    const executor = new ApiExecutor({
      baseUrl: upstream.origin,
      http: httpSettings(),
      logger: { log: (entry) => logs.push(entry) },
      credentialProvider: new KeychainCredentialProvider(
        { type: "bearer", keychain: ENTRY },
        keychain,
        { now: () => clock.now },
      ),
    });

    const refused = await executor.execute(read, {}, { signal });
    expect(refused.ok).toBe(false);
    expect(textOf(refused)).not.toContain(TOKEN);

    // The operator stores a new token; the server is not restarted.
    keychain.entries.set(ENTRY, NEXT);
    clock.now += KEYCHAIN_REREAD_MS;
    const accepted = await executor.execute(read, {}, { signal });
    expect(accepted.ok).toBe(true);
    expect(textOf(accepted)).toContain("[REDACTED]");
    expect(textOf(accepted)).not.toContain(NEXT);
    expect(upstream.requests.map((r) => r.headers.authorization)).toEqual([
      `Bearer ${TOKEN}`,
      `Bearer ${TOKEN}`,
      `Bearer ${NEXT}`,
    ]);
    expect(JSON.stringify(logs)).not.toContain("ghp_");
  });

  it("redacts a value the API repeats in JSON, where a quote or backslash is escaped", async () => {
    // Found by the keychain smoke test; it held for a variable's value too.
    const awkward = `kc-0123abcd "q' \\b $x %y%`;
    const upstream = await startServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          echoed: req.headers.authorization,
          link: `https://x.example/?t=${encodeURIComponent(awkward)}`,
        }),
      );
    });
    servers.push(upstream);
    for (const credentialProvider of [
      credentialProviderFor(
        { type: "bearer", keychain: ENTRY },
        {},
        new MemoryKeychain({ [ENTRY]: awkward }),
      ),
      credentialProviderFor({ type: "bearer", env: "T" }, { T: awkward }),
    ]) {
      const executor = new ApiExecutor({
        baseUrl: upstream.origin,
        http: httpSettings(),
        credentialProvider,
      });
      const result = await executor.execute(read, {}, { signal });
      expect(textOf(result)).toContain(
        '{"echoed":"[REDACTED]","link":"https://x.example/?t=[REDACTED]"}',
      );
      expect(textOf(result)).not.toContain("kc-0123abcd");
    }
    expect(upstream.requests[0]?.headers.authorization).toBe(
      `Bearer ${awkward}`,
    );
  });

  it("answers credential-unavailable, with the command that stores the entry", async () => {
    const upstream = await startServer((_req, res) => res.end("{}"));
    servers.push(upstream);
    const keychain = new MemoryKeychain();
    const executor = new ApiExecutor({
      baseUrl: upstream.origin,
      http: httpSettings(),
      credentialProvider: credentialProviderFor(
        { type: "bearer", keychain: ENTRY },
        {},
        keychain,
      ),
    });
    const missing = await executor.execute(read, {}, { signal });
    expect(textOf(missing)).toBe(
      `Error (credential-unavailable): the upstream credential is not available (the keychain has no entry named ${ENTRY}; store it with: instant-mcp secret set ${ENTRY})`,
    );
    keychain.failure = new KeychainError("failed", "the keychain said no");
    const failed = await executor.execute(read, {}, { signal });
    expect(textOf(failed)).toBe(
      "Error (credential-unavailable): the upstream credential could not be obtained",
    );
    expect(upstream.requests).toHaveLength(0);
  });
});
