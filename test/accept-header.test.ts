// `api.accept` and `operations.<id>.accept`: the `Accept` header the operator
// sets (specs/368-accept-header).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import { ConfigError, parseConfig } from "../src/config/index.js";
import { createRuntime } from "../src/index.js";
import { startServer, type TestServer } from "./executor/helpers.js";

const DEFAULT = "application/json, */*;q=0.5";
const V2 = "application/vnd.example.v2+json";

let dir: string;
const servers: TestServer[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "instant-mcp-accept-"));
});
afterEach(async () => {
  rmSync(dir, { recursive: true, force: true });
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function server(): Promise<TestServer> {
  const s = await startServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"token":"t0ken"}');
  });
  servers.push(s);
  return s;
}

const DOCUMENT = {
  openapi: "3.1.0",
  info: { title: "Items", version: "1" },
  paths: {
    "/items": {
      get: {
        operationId: "listItems",
        parameters: [
          { name: "Accept", in: "header", schema: { type: "string" } },
        ],
        responses: { 200: { description: "ok" } },
      },
    },
    "/other": {
      get: {
        operationId: "other",
        responses: {
          200: { description: "ok", content: { "text/csv": {} } },
        },
      },
    },
  },
};

const env = { PASSWORD: "s3cr3t" };
const parse = (raw: unknown) =>
  parseConfig(raw, { source: join(dir, "instant-mcp.json"), env });

const doc = (
  api: object = {},
  listItems: object = {},
  more: object = {},
): Record<string, unknown> => ({
  version: 1,
  api: {
    openapi: "./openapi.json",
    baseUrl: "https://api.example.com",
    ...api,
  },
  operations: { listItems, other: {} },
  http: { allowPrivateNetwork: true },
  ...more,
});

/** The `Accept` header listItems and other are sent with. */
async function sent(accept?: string, listItems: object = {}) {
  writeFileSync(join(dir, "openapi.json"), JSON.stringify(DOCUMENT));
  const api = await server();
  const runtime = await createRuntime(
    parse(
      doc(
        { baseUrl: api.origin, ...(accept !== undefined && { accept }) },
        listItems,
      ),
    ),
  );
  await runtime.callTool("listItems", {});
  await runtime.callTool("other", {});
  return api.requests.map((r) => r.headers.accept);
}

describe("the Accept header of a call", () => {
  it("is the one of before without the setting, whatever the description says", async () => {
    expect(await sent()).toEqual([DEFAULT, DEFAULT]);
  });

  it("is the API's setting for every operation", async () => {
    expect(await sent("application/json")).toEqual([
      "application/json",
      "application/json",
    ]);
  });

  it("is the operation's setting for that operation only", async () => {
    expect(await sent(undefined, { accept: V2 })).toEqual([V2, DEFAULT]);
  });

  it("is the operation's setting where both are set", async () => {
    expect(await sent("application/json", { accept: V2 })).toEqual([
      V2,
      "application/json",
    ]);
  });

  it.each([
    [{ files: ["image/png"] }, /^image\/png, application\/json/],
    [{ stream: {} }, /^text\/event-stream/],
  ])(
    "names what response %j asks for before the API's setting, and after the operation's",
    async (response, derived) => {
      const [withApi, other] = await sent("application/json", { response });
      expect(withApi).toMatch(derived);
      expect(other).toBe("application/json");
      expect(
        (await sent("application/json", { response, accept: V2 }))[0],
      ).toBe(V2);
    },
  );

  it("is not shown to the agent, which cannot change it", async () => {
    writeFileSync(join(dir, "openapi.json"), JSON.stringify(DOCUMENT));
    const api = await server();
    const runtime = await createRuntime(
      parse(doc({ baseUrl: api.origin, accept: V2 }, { accept: V2 })),
    );
    expect(JSON.stringify(runtime.tools)).not.toMatch(/accept|vnd\.example/i);
    const refused = await runtime.callTool("listItems", { Accept: "a/b" });
    expect(refused.ok).toBe(false);
    expect(api.requests).toHaveLength(0);
  });

  it("is set for a call described by hand too", async () => {
    const api = await server();
    const request = { method: "GET", path: "/items" };
    const runtime = await createRuntime(
      parse({
        version: 1,
        api: { baseUrl: api.origin, accept: "application/json" },
        operations: { a: { request, accept: V2 }, b: { request } },
        http: { allowPrivateNetwork: true },
      }),
    );
    await runtime.callTool("a", {});
    await runtime.callTool("b", {});
    expect(api.requests.map((r) => r.headers.accept)).toEqual([
      V2,
      "application/json",
    ]);
  });
});

describe("api.accept and a login", () => {
  /** What the login, the call and the logout are sent with. */
  async function login(elsewhere: boolean) {
    writeFileSync(join(dir, "openapi.json"), JSON.stringify(DOCUMENT));
    const api = await server();
    const accounts = elsewhere ? await server() : api;
    const raw = doc(
      { baseUrl: api.origin, accept: "application/json" },
      {},
      {
        credentials: {
          type: "login",
          request: {
            ...(elsewhere
              ? { url: `${accounts.origin}/login` }
              : { path: "/login" }),
            body: { json: { password: "{password}" } },
          },
          secrets: { password: { env: "PASSWORD" } },
          tokens: [{ from: { json: "token" } }],
          logout: { path: "/logout" },
        },
      },
    );
    const runtime = await createRuntime(parse(raw), { env });
    expect((await runtime.callTool("other", {})).ok).toBe(true);
    await runtime.close();
    return [...new Set([accounts, api])].flatMap((s) =>
      s.requests.map((r) => [r.url, r.headers.accept]),
    );
  }

  it("is sent with the login and the logout at the API", async () => {
    expect(await login(false)).toEqual([
      ["/login", "application/json"],
      ["/other", "application/json"],
      ["/logout", "application/json"],
    ]);
  });

  it("is not sent with a login on another host", async () => {
    expect(await login(true)).toEqual([
      ["/login", DEFAULT],
      ["/other", "application/json"],
      ["/logout", "application/json"],
    ]);
  });
});

describe("accept in the configuration", () => {
  const issuesOf = (raw: unknown) => {
    try {
      parse(raw);
    } catch (error) {
      if (error instanceof ConfigError) return error.issues;
      throw error;
    }
    return [];
  };

  it.each([
    "*/*",
    "application/json",
    "text/csv;q=0.9, application/json ; q=0.5,*/*;q=0.1",
    'application/ld+json; profile="https://example.com/a, b"',
  ])("takes %s", (accept) => {
    const config = parse(doc({ accept }, { accept }));
    expect(config.api.accept).toBe(accept);
    expect(config.operations.get("listItems")?.accept).toBe(accept);
  });

  it.each([
    ["nothing", ""],
    ["a word", "v4lue"],
    ["a line break", "v4lue/json\r\nX-Other: 1"],
    ["a line break at the end", "v4lue/json\n"],
    ["a space at the end", "v4lue/json "],
    ["an empty member", "v4lue/json,,a/b"],
    ["text that is not ASCII", "v4lue/jsön"],
    ["a quote that does not end", 'v4lue/json;a="b'],
    ["too much text", `v4lue/${"a".repeat(2048)}`],
    ["a list", ["v4lue/json"]],
    ["null", null],
  ])("refuses %s, without quoting it", (_what, accept) => {
    const issues = issuesOf(doc({ accept }, { accept }));
    expect(new Set(issues.map((i) => i.path))).toEqual(
      new Set(["api.accept", "operations.listItems.accept"]),
    );
    expect(JSON.stringify(issues)).not.toContain("v4lue");
  });

  it("is what the message for api.headers.Accept names", () => {
    expect(issuesOf(doc({ headers: { Accept: "a/b" } }))).toEqual([
      {
        path: "api.headers.Accept",
        message:
          "must not be a header managed by the HTTP client; set api.accept, or accept of one operation",
      },
    ]);
  });

  const sha256 = "a".repeat(64);
  it.each([
    ["mcp", { url: "https://x.example.com/", tools: "./t.json", sha256 }],
    [
      "graphql",
      {
        url: "https://x.example.com/",
        schema: "./s.graphql",
        documents: "./d.graphql",
        sha256,
      },
    ],
    ["soap", { url: "https://x.example.com/", wsdl: "./w.json", sha256 }],
  ])("is refused with api.%s", (kind, upstream) => {
    const raw = (api: object, entry: object) => ({
      version: 1,
      api: { [kind]: upstream, ...api },
      operations: { search: entry },
    });
    expect(issuesOf(raw({}, {}))).toEqual([]);
    expect(issuesOf(raw({ accept: "a/b" }, {}))).toMatchObject([
      { path: "api.accept" },
    ]);
    expect(issuesOf(raw({}, { accept: "a/b" }))).toEqual([
      {
        path: "operations.search.accept",
        message: `is not used with api.${kind}: its protocol decides the Accept header`,
      },
    ]);
  });

  it("cannot be said in environment variables", async () => {
    writeFileSync(join(dir, "openapi.json"), JSON.stringify(DOCUMENT));
    const path = join(dir, "instant-mcp.json");
    writeFileSync(path, JSON.stringify(doc({ accept: V2 }, { accept: V2 })));
    let err = "";
    const code = await run(
      ["env", "--config", path],
      { stdout: () => undefined, stderr: (text) => void (err += text) },
      { env },
    );
    expect(code).toBe(1);
    expect(err).toContain("api.accept: no variable");
    expect(err).toContain('"listItems" has accept');
  });
});
