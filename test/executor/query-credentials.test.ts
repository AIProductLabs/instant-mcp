// `credentials.type: query` in the executor (specs/266-query-credentials):
// what is sent, and that the key is in no log line, error or result.
import { afterEach, describe, expect, it } from "vitest";
import type { ValueCredentialsRef } from "../../src/config/index.js";
import {
  ApiExecutor,
  credentialProviderFor,
  sameCredential,
  type ApiExecutorOptions,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import { MemoryKeychain } from "../helpers/keychain.js";
import {
  httpSettings,
  operation,
  param,
  startServer,
  textOf,
  type TestServer,
} from "./helpers.js";

// Every character that a URL, a form or JSON writes in another way.
const KEY = "k-266/a+b=c&d 'e\"(f)*";
const FORMS = [
  KEY,
  encodeURIComponent(KEY),
  encodeURIComponent(KEY).replaceAll("'", "%27"),
  "k-266",
];
const REF: ValueCredentialsRef = {
  type: "query",
  parameter: "api_key",
  env: "K",
};

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
async function server(...args: Parameters<typeof startServer>) {
  const s = await startServer(...args);
  servers.push(s);
  return s;
}

function setup(origin: string, more: Partial<ApiExecutorOptions> = {}) {
  const log: ExecutionLogEntry[] = [];
  const executor = new ApiExecutor({
    baseUrl: origin,
    http: httpSettings(),
    credentialParameters: ["api_key"],
    credentialProvider: credentialProviderFor(REF, { K: KEY }),
    logger: { log: (entry) => void log.push(entry) },
    ...more,
  });
  const call = async (
    args: unknown = {},
    op: Parameters<typeof operation>[0] = {
      parameters: [param("q", "query")],
    },
  ) => {
    const result = await executor.execute(operation(op), args);
    const seen = `${textOf(result)}\n${JSON.stringify(result)}\n${JSON.stringify(log)}`;
    return { result, seen };
  };
  return { call, log };
}

function expectNoKey(seen: string) {
  for (const form of FORMS) expect(seen).not.toContain(form);
}
const keysOf = (url: string | undefined) =>
  new URL(url ?? "", "http://x").searchParams.getAll("api_key");

describe("what a query credential sends", () => {
  it("adds the key once, after the arguments, and in no header", async () => {
    const s = await server((_req, res) => res.end("ok"));
    const { call } = setup(s.origin);
    await call({ query: { q: "a b'c" } });
    await call();
    expect(s.requests[0]?.url).toBe(
      `/items?q=a%20b%27c&api_key=${encodeURIComponent(KEY).replaceAll("'", "%27")}`,
    );
    expect(keysOf(s.requests[1]?.url)).toEqual([KEY]);
    expect(JSON.stringify(s.requests[0]?.headers)).not.toContain("k-266");
  });

  it("refuses an argument that would set it, before anything is sent", async () => {
    const s = await server((_req, res) => res.end("ok"));
    const { call } = setup(s.origin);
    const filter = param("filter", "query", { schema: { type: "object" } });
    for (const name of ["api_key", "API_KEY", "api.key", "api_key[]"]) {
      const { result } = await call(
        { query: { filter: { [name]: "mine" } } },
        { parameters: [filter] },
      );
      expect(result.errorCode, name).toBe("invalid-arguments");
      expect(result.body).toContain("carries the credential");
    }
    expect(s.requests).toHaveLength(0);
    // Not exploded, the keys are part of one value and name nothing.
    await call(
      { query: { filter: { api_key: "mine" } } },
      { parameters: [{ ...filter, explode: false }] },
    );
    expect(keysOf(s.requests[0]?.url)).toEqual([KEY]);
  });

  it("reads a changed keychain entry again after a 401", async () => {
    const keychain = new MemoryKeychain({ "a/key": "old-266" });
    const s = await server((req, res) => {
      const ok = keysOf(req.url)[0] === "new-266";
      res.writeHead(ok ? 200 : 401).end();
    });
    let now = 0;
    const { KeychainCredentialProvider } =
      await import("../../src/executor/index.js");
    const { call } = setup(s.origin, {
      credentialProvider: new KeychainCredentialProvider(
        { type: "query", parameter: "api_key", keychain: "a/key" },
        keychain,
        { now: () => now },
      ),
    });
    expect((await call()).result.status).toBe(401);
    await keychain.set({ service: "a", account: "key" }, "new-266");
    now += 10_000;
    expect((await call()).result.status).toBe(200);
    expect(s.requests.map((r) => keysOf(r.url)[0])).toEqual([
      "old-266",
      "old-266",
      "new-266",
    ]);
  });

  it("tells two keys, and a key from a header, apart", () => {
    const query = (value: string) => ({ headers: {}, query: { k: value } });
    expect(sameCredential(query("a"), query("a"))).toBe(true);
    expect(sameCredential(query("a"), query("b"))).toBe(false);
    expect(sameCredential(query("a"), { headers: { k: "a" } })).toBe(false);
  });
});

describe("where the key does not appear", () => {
  it("is not in a result that echoes the URL, nor in the log", async () => {
    const s = await server((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          url: req.url,
          key: keysOf(req.url)[0],
          lower: (req.url ?? "").replace(/%[0-9A-F]{2}/g, (e) =>
            e.toLowerCase(),
          ),
          form: new URLSearchParams({ api_key: KEY }).toString(),
          nested: encodeURIComponent(req.url ?? ""),
        }),
      );
    });
    const { call, log } = setup(s.origin);
    const { result, seen } = await call({ query: { q: "x" } });
    expect(result.body.split("[REDACTED]").length).toBeGreaterThan(5);
    expectNoKey(seen);
    expect(log[0]?.path).toBe("/items");
  });

  it("is not in an error response, its status text or its type", async () => {
    const s = await server((_req, res) => {
      res.writeHead(403, "no k-266", {
        "content-type": "text/plain; k=k-266",
      });
      res.end(`bad key k-266`);
    });
    const { call } = setup(s.origin, {
      credentialProvider: credentialProviderFor(REF, { K: "k-266" }),
    });
    expectNoKey((await call()).seen);
  });

  it("is not in a connection failure", async () => {
    const s = await server((_req, res) => res.end());
    await s.close();
    const { result, seen } = await setup(s.origin).call();
    expect(result.errorCode).toBe("network");
    expectNoKey(seen);
  });

  it("is not in a timeout", async () => {
    const s = await server(() => {});
    const { result, seen } = await setup(s.origin, {
      http: httpSettings({ timeoutMs: 100 }),
    }).call();
    expect(result.errorCode).toBe("timeout");
    expect(s.requests).toHaveLength(1);
    expectNoKey(seen);
  });

  it("is not in a refused redirect, and goes to no other origin", async () => {
    const other = await server((_req, res) => res.end("stolen"));
    const s = await server((req, res) => {
      res.writeHead(302, { location: `${other.origin}${req.url}` }).end();
    });
    const { result, seen } = await setup(s.origin).call();
    expect(result.errorCode).toBe("redirect-refused");
    expect(other.requests).toHaveLength(0);
    expectNoKey(seen);
  });

  it("is not in the log when a redirect puts it in the path", async () => {
    const s = await server((req, res) => {
      if (req.url.startsWith("/items"))
        res
          .writeHead(302, { location: `/moved/${encodeURIComponent(KEY)}` })
          .end();
      else res.end("ok");
    });
    const { result, seen } = await setup(s.origin).call();
    expect(result.status).toBe(200);
    expectNoKey(seen);
  });
});

describe("a redirect that is followed", () => {
  it.each([
    ["drops the query", () => "/moved"],
    ["repeats the query", (url: string) => url.replace("/items", "/moved")],
    ["sets another key", () => "/moved?a=%2b&API_KEY=other&api_key=other"],
  ])("sends the key once when the upstream %s", async (_what, location) => {
    const s = await server((req, res) => {
      if (req.url.startsWith("/items"))
        res.writeHead(307, { location: location(req.url) }).end();
      else res.end("ok");
    });
    const { result, seen } = await setup(s.origin).call();
    expect(result.status).toBe(200);
    const url = s.requests[1]?.url ?? "";
    expect(keysOf(url)).toEqual([KEY]);
    expect(url).not.toContain("other");
    // What is kept is not encoded again.
    if (url.includes("a=")) expect(url).toContain("a=%2b&");
    expectNoKey(seen);
  });
});
