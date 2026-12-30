// A list under `credentials` in the executor (specs/275-two-credentials):
// every one is sent, none is shown, and a missing one sends nothing.
import { afterEach, describe, expect, it } from "vitest";
import type {
  CredentialsRef,
  ValueCredentialsRef,
} from "../../src/config/index.js";
import {
  ApiExecutor,
  credentialProviderFor,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import type { Keychain } from "../../src/keychain/index.js";
import { MemoryKeychain } from "../helpers/keychain.js";
import {
  httpSettings,
  operation,
  param,
  startServer,
  textOf,
  type TestServer,
} from "./helpers.js";

const FIRST = "first-275/a+b=c";
const SECOND = "second-275 'd'&e";
/** The second one where it is a cookie, which cannot carry a space. */
const TASTY = "second-275-'d'&e%3Df";
const ENV = { A: FIRST, B: SECOND, C: TASTY };

const bearer = { type: "bearer", env: "A" } as const;
const header = (name: string, env: string) =>
  ({ type: "header", header: name, env }) as const;
const cookie = (name: string, env: string) =>
  ({ type: "cookie", cookie: name, env }) as const;
const query = (parameter: string, env: string) =>
  ({ type: "query", parameter, env }) as const;

const PAIRS: [string, ValueCredentialsRef[]][] = [
  ["two headers", [header("X-App-Id", "A"), header("X-App-Key", "B")]],
  ["a bearer token and a header", [bearer, header("X-App-Key", "B")]],
  ["a bearer token and a query parameter", [bearer, query("key", "B")]],
  ["a header and a query parameter", [header("X-Id", "A"), query("key", "B")]],
  ["two query parameters", [query("app_id", "A"), query("app_key", "B")]],
  ["a bearer token and a cookie", [bearer, cookie("sid", "C")]],
  ["two cookies", [cookie("app_id", "A"), cookie("sid", "C")]],
  ["a query parameter and a cookie", [query("key", "A"), cookie("sid", "C")]],
];

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
async function server(...args: Parameters<typeof startServer>) {
  const s = await startServer(...args);
  servers.push(s);
  return s;
}

function setup(
  origin: string,
  all: readonly ValueCredentialsRef[],
  env: Record<string, string> = ENV,
  keychain?: Keychain,
) {
  const ref: CredentialsRef = { type: "together", all };
  const log: ExecutionLogEntry[] = [];
  const executor = new ApiExecutor({
    baseUrl: origin,
    http: httpSettings(),
    credentialParameters: all.flatMap((one) =>
      one.type === "query" ? [one.parameter] : [],
    ),
    credentialProvider: credentialProviderFor(ref, env, keychain),
    logger: { log: (entry) => void log.push(entry) },
  });
  return async (
    args: unknown = {},
    op: Parameters<typeof operation>[0] = {},
  ) => {
    const result = await executor.execute(operation(op), args);
    const seen = `${textOf(result)}\n${JSON.stringify(result)}\n${JSON.stringify(log)}`;
    return { result, seen };
  };
}

/** What the request carried in the place a credential is sent in. */
function carried(
  request: TestServer["requests"][number] | undefined,
  ref: ValueCredentialsRef,
): unknown {
  if (ref.type === "query")
    return new URL(request?.url ?? "", "http://x").searchParams.getAll(
      ref.parameter,
    );
  if (ref.type === "cookie")
    return request?.headers.cookie
      ?.split("; ")
      .find((pair) => pair.startsWith(`${ref.cookie}=`));
  if (ref.type === "soap-header") throw new Error("sent in the body, not here");
  const name = ref.type === "bearer" ? "authorization" : ref.header;
  return request?.headers[name.toLowerCase()];
}
function expected(ref: ValueCredentialsRef): unknown {
  const value = ENV[ref.env as keyof typeof ENV];
  if (ref.type === "cookie") return `${ref.cookie}=${value}`;
  return ref.type === "query"
    ? [value]
    : ref.type === "bearer"
      ? `Bearer ${value}`
      : value;
}

function expectNoSecret(seen: string) {
  for (const value of [FIRST, SECOND, TASTY])
    for (const form of [value, encodeURIComponent(value), value.slice(0, 9)])
      expect(seen).not.toContain(form);
}

describe.each(PAIRS)("%s", (_name, all) => {
  it("are both sent, and both redacted from an answer that repeats them", async () => {
    const s = await server((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          url: req.url,
          headers: req.headers,
          plain: all.map((ref) => ENV[ref.env as keyof typeof ENV]),
          decoded: all.map((ref) =>
            decodeURIComponent(ENV[ref.env as keyof typeof ENV]),
          ),
        }),
      );
    });
    const { result, seen } = await setup(s.origin, all)();
    expect(result.status).toBe(200);
    for (const ref of all)
      expect(carried(s.requests[0], ref)).toEqual(expected(ref));
    expectNoSecret(seen);
  });

  it("go to no other origin after a redirect", async () => {
    const other = await server((_req, res) => res.end("stolen"));
    const s = await server((req, res) => {
      res.writeHead(302, { location: `${other.origin}${req.url}` }).end();
    });
    const { result, seen } = await setup(s.origin, all)();
    expect(result.errorCode).toBe("redirect-refused");
    expect(other.requests).toHaveLength(0);
    expectNoSecret(seen);
  });

  it("are each sent once after a redirect within the API", async () => {
    const s = await server((req, res) => {
      if (req.url.startsWith("/items"))
        res
          .writeHead(307, { location: req.url.replace("/items", "/moved") })
          .end();
      else res.end("ok");
    });
    const { result, seen } = await setup(s.origin, all)();
    expect(result.status).toBe(200);
    for (const ref of all)
      expect(carried(s.requests[1], ref)).toEqual(expected(ref));
    expectNoSecret(seen);
  });

  it("send nothing when one is missing, and name it", async () => {
    const s = await server((_req, res) => res.end("ok"));
    const { result, seen } = await setup(s.origin, all, { A: FIRST })();
    expect(result.errorCode).toBe("credential-unavailable");
    expect(result.body).toContain(
      `environment variable ${all[1]?.env ?? ""} is unset`,
    );
    expect(s.requests).toHaveLength(0);
    expectNoSecret(seen);
  });

  it("are not in a connection failure", async () => {
    const s = await server((_req, res) => res.end());
    await s.close();
    const { result, seen } = await setup(s.origin, all)();
    expect(result.errorCode).toBe("network");
    expectNoSecret(seen);
  });
});

it("refuses an argument that would set either query parameter", async () => {
  const s = await server((_req, res) => res.end("ok"));
  const call = setup(s.origin, [query("app_id", "A"), query("app_key", "B")]);
  const filter = param("filter", "query", { schema: { type: "object" } });
  for (const name of ["app_id", "APP.KEY"]) {
    const { result } = await call(
      { query: { filter: { [name]: "mine" } } },
      { parameters: [filter] },
    );
    expect(result.errorCode, name).toBe("invalid-arguments");
  }
  expect(s.requests).toHaveLength(0);
});

describe("after a 401", () => {
  it("reads both keychain entries again, and repeats a read when one changed", async () => {
    const keychain = new MemoryKeychain({ "a/id": "id-1", "a/key": "old" });
    let now = 0;
    const { KeychainCredentialProvider } =
      await import("../../src/executor/index.js");
    const { TogetherCredentialProvider } =
      await import("../../src/executor/together-credentials.js");
    const s = await server((req, res) => {
      res.writeHead(req.headers["x-key"] === "new" ? 200 : 401).end();
    });
    const of = (name: string, entry: string) =>
      new KeychainCredentialProvider(
        { type: "header", header: name, keychain: entry },
        keychain,
        { now: () => now },
      );
    const executor = new ApiExecutor({
      baseUrl: s.origin,
      http: httpSettings(),
      credentialProvider: new TogetherCredentialProvider([
        of("X-Id", "a/id"),
        of("X-Key", "a/key"),
      ]),
    });
    expect((await executor.execute(operation({}), {})).status).toBe(401);
    // Neither had changed: the same request is not sent twice.
    expect(s.requests).toHaveLength(1);
    await keychain.set({ service: "a", account: "key" }, "new");
    now += 10_000;
    expect((await executor.execute(operation({}), {})).status).toBe(200);
    expect(
      s.requests.map((r) => [r.headers["x-id"], r.headers["x-key"]]),
    ).toEqual([
      ["id-1", "old"],
      ["id-1", "old"],
      ["id-1", "new"],
    ]);
  });

  it("does not repeat the request when both come from the environment", async () => {
    const s = await server((_req, res) => res.writeHead(401).end());
    const { result } = await setup(s.origin, PAIRS[0]?.[1] ?? [])();
    expect(result.status).toBe(401);
    expect(s.requests).toHaveLength(1);
  });
});
