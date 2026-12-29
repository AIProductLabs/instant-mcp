// `credentials.type: cookie` (specs/309-parameter-styles): what is sent, what
// the agent is offered, that the secret is shown nowhere, and when init and
// serve --api propose it. Beside another credential:
// test/executor/together-credentials.test.ts.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Ajv } from "ajv";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { run, type CliDeps } from "../src/cli/run.js";
import {
  ConfigError,
  configJsonSchema,
  parseConfig,
  type ValueCredentialsRef,
} from "../src/config/index.js";
import {
  ApiExecutor,
  credentialProviderFor,
  sameCredential,
  type ExecutionLogEntry,
} from "../src/executor/index.js";
import { chooseCredentialScheme } from "../src/init/index.js";
import type { Json } from "../src/openapi/refs.js";
import type { TransportAdapter } from "../src/transport/index.js";
import {
  httpSettings,
  operation,
  param,
  startServer,
  textOf,
  type TestServer,
} from "./executor/helpers.js";
import { MemoryKeychain } from "./helpers/keychain.js";

// As an Express session cookie is: percent-encoded, and read decoded.
const KEY = "s%3Acookie-309.a+b/c=";
const FORMS = [KEY, decodeURIComponent(KEY), encodeURIComponent(KEY)];
const REF = { type: "cookie", cookie: "sid", env: "K" } as const;

const dirs: string[] = [];
const servers: TestServer[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-cookie-"));
  dirs.push(dir);
  return dir;
}
async function server(...args: Parameters<typeof startServer>) {
  const s = await startServer(...args);
  servers.push(s);
  return s;
}
/** Answers with the cookies it was sent, as they are and decoded. */
const echoing = () =>
  server((req, res) => {
    const cookie = req.headers.cookie ?? "";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ cookie, decoded: decodeURIComponent(cookie) }));
  });
async function cli(argv: string[], deps: CliDeps = { env: {} }) {
  let out = "";
  let err = "";
  const code = await run(
    argv,
    { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
    deps,
  );
  return { code, out, err };
}
function expectNoKey(seen: string) {
  for (const form of FORMS) expect(seen).not.toContain(form);
}

function setup(
  origin: string,
  ref: ValueCredentialsRef = REF,
  env: Record<string, string> = { K: KEY },
  keychain?: MemoryKeychain,
) {
  const log: ExecutionLogEntry[] = [];
  const executor = new ApiExecutor({
    baseUrl: origin,
    http: httpSettings(),
    credentialCookies: ["sid"],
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
const cookieParam = (name: string) =>
  param(name, "cookie", { style: "form", explode: true });

describe("what a cookie credential sends", () => {
  it("is the value as it is, after the cookies of the call, and is redacted", async () => {
    const s = await echoing();
    const call = setup(s.origin);
    const { result, seen } = await call(
      { cookie: { theme: "a; sid=mine" } },
      { parameters: [cookieParam("theme")] },
    );
    expect(result.status).toBe(200);
    expect(s.requests[0]?.headers.cookie).toBe(
      `theme=a%3B%20sid%3Dmine; sid=${KEY}`,
    );
    expect(seen).toContain("[REDACTED]");
    expectNoKey(seen);
    await call();
    expect(s.requests[1]?.headers.cookie).toBe(`sid=${KEY}`);
  });

  it.each(["sid", "SID", "s%69d"])(
    "refuses an argument for the cookie %s, before anything is sent",
    async (name) => {
      const s = await echoing();
      const { result } = await setup(s.origin)(
        { cookie: { [name]: "mine" } },
        { parameters: [cookieParam(name)] },
      );
      expect(result.errorCode).toBe("invalid-arguments");
      expect(result.body).toContain("carries the credential");
      expect(s.requests).toHaveLength(0);
    },
  );

  it.each([`${KEY}; admin=1`, `${KEY}\r\nX-A: 1`, `${KEY} `, `${KEY}é`])(
    "sends nothing when the value has become %j, and does not show it",
    async (value) => {
      const s = await echoing();
      const entry: ValueCredentialsRef = {
        type: "cookie",
        cookie: "sid",
        keychain: "a/b",
      };
      for (const call of [
        setup(s.origin, REF, { K: value }),
        setup(s.origin, entry, {}, new MemoryKeychain({ "a/b": value })),
      ]) {
        const { result, seen } = await call();
        expect(result.errorCode).toBe("credential-unavailable");
        expect(result.body).toContain("a cookie cannot carry");
        expectNoKey(seen);
      }
      expect(s.requests).toHaveLength(0);
    },
  );

  it("goes to no other origin after a redirect", async () => {
    const other = await echoing();
    const s = await server((_req, res) =>
      res.writeHead(302, { location: `${other.origin}/items` }).end(),
    );
    const { result } = await setup(s.origin)();
    expect(result.errorCode).toBe("redirect-refused");
    expect(other.requests).toHaveLength(0);
  });

  it("is not replaced by a cookie the API sets, and none is kept", async () => {
    const s = await server((req, res) => {
      res.setHeader("set-cookie", ["sid=theirs; Path=/", "track=1; Path=/"]);
      if (req.url === "/items") res.writeHead(307, { location: "/moved" });
      res.end("ok");
    });
    const call = setup(s.origin);
    const { result, seen } = await call();
    expect(result.status).toBe(200);
    expect(seen).not.toContain("theirs");
    await call();
    expect(s.requests.map((r) => [r.url, r.headers.cookie])).toEqual([
      ["/items", `sid=${KEY}`],
      ["/moved", `sid=${KEY}`],
      ["/items", `sid=${KEY}`],
      ["/moved", `sid=${KEY}`],
    ]);
  });

  it("tells two cookies apart", () => {
    const of = (value: string) => ({ headers: {}, cookies: { sid: value } });
    expect(sameCredential(of("a"), of("a"))).toBe(true);
    expect(sameCredential(of("a"), of("b"))).toBe(false);
    expect(sameCredential(of("a"), { headers: { sid: "a" } })).toBe(false);
  });
});

const IN_COOKIE: Json = { type: "apiKey", in: "cookie", name: "sid" };
const api = (
  origin = "https://api.example.com",
  schemes: Json = { session: IN_COOKIE },
) => ({
  openapi: "3.1.0",
  info: { title: "Items", version: "1.0.0" },
  servers: [{ url: origin }],
  security: [{ session: [] }],
  components: { securitySchemes: schemes },
  paths: {
    "/items": {
      get: {
        operationId: "listItems",
        parameters: [
          {
            name: "sid",
            in: "cookie",
            required: true,
            schema: { type: "string" },
          },
          { name: "theme", in: "cookie", schema: { type: "string" } },
        ],
        responses: { "200": { description: "ok" } },
      },
    },
  },
});
function write(value: unknown): string {
  const path = join(tempDir(), "api.json");
  writeFileSync(path, JSON.stringify(value));
  return path;
}
const document = (credentials: unknown) => ({
  version: 1,
  api: { openapi: "./api.json", baseUrl: "https://api.example.com" },
  operations: { listItems: null },
  credentials,
});
function configFile(credentials: unknown, origin: string): string {
  const path = write(api(origin));
  const config = join(path, "../instant-mcp.json");
  writeFileSync(
    config,
    JSON.stringify({
      ...document(credentials),
      api: { openapi: path, baseUrl: origin },
      http: { allowPrivateNetwork: true },
    }),
  );
  return config;
}
function issues(doc: unknown, env = { K: KEY }) {
  try {
    parseConfig(doc, { source: "/etc/x.yaml", env });
  } catch (error) {
    if (error instanceof ConfigError) return error.issues;
    throw error;
  }
  throw new Error("expected ConfigError");
}
const SHA = "0".repeat(64);

describe("configuration: credentials of type cookie", () => {
  const matches = new Ajv({ strict: true }).compile(configJsonSchema());

  it.each([
    REF,
    { type: "cookie", cookie: "__Host-session", keychain: "api/key" },
  ])("accepts %j", (credentials) => {
    expect(
      parseConfig(document(credentials), {
        source: "/etc/x.yaml",
        env: { K: KEY },
      }).credentials,
    ).toEqual(credentials);
    expect(matches(document(credentials))).toBe(true);
  });

  it.each([
    [{ type: "cookie", env: "K" }, "credentials.cookie"],
    [{ ...REF, cookie: "" }, "credentials.cookie"],
    [{ ...REF, cookie: `sid=${KEY}` }, "credentials.cookie"],
    [{ ...REF, cookie: "a;b" }, "credentials.cookie"],
    [{ ...REF, keychain: "a/b" }, "credentials"],
    [{ type: "cookie", cookie: "sid" }, "credentials.env"],
    [{ ...REF, parameter: "sid" }, "credentials"],
  ])("rejects %j, as the JSON Schema does", (credentials, path) => {
    const found = issues(document(credentials));
    expect(found[0]?.path).toContain(path);
    expect(JSON.stringify(found)).not.toContain(KEY);
    expect(matches(document(credentials))).toBe(false);
  });

  it("refuses a value a cookie cannot carry, without printing it", () => {
    const found = issues(document(REF), { K: `${KEY}; a=b` });
    expect(found).toHaveLength(1);
    expect(found[0]?.path).toBe("credentials.env");
    expect(found[0]?.message).toContain("which a cookie cannot carry");
    expect(JSON.stringify(found)).not.toContain(KEY);
  });

  it("refuses the same cookie twice in a list", () => {
    const list = [REF, { ...REF, cookie: "SID" }];
    expect(issues(document(list))).toEqual([
      {
        path: "credentials[1]",
        message:
          "is sent in the cookie SID, as credentials[0] is: a request carries one of them",
      },
    ]);
  });

  it.each([
    { mcp: { url: "https://m.example.com", tools: "./t.json", sha256: SHA } },
    {
      graphql: {
        url: "https://api.example.com/graphql",
        schema: "./s.graphql",
        documents: "./d.graphql",
        sha256: SHA,
      },
    },
  ])("is for an API only, not for %j", (upstream) => {
    const found = issues({ ...document(REF), api: upstream });
    expect(JSON.stringify(found)).toContain("cookie is not supported with");
  });
});

/** Runs a server in memory; gives its tools and the result of one call. */
async function callOnce(
  argv: string[],
  deps: CliDeps,
  args: Record<string, unknown> = { theme: "x" },
) {
  let text = "";
  let tools: unknown;
  const client = new Client({ name: "test", version: "0" });
  const transport: TransportAdapter = {
    serve: async (mcp) => {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await mcp.connect(serverSide);
      await client.connect(clientSide);
      tools = (await client.listTools()).tools[0]?.inputSchema;
      text = JSON.stringify(
        await client.callTool({ name: "listItems", arguments: args }),
      );
      await client.close();
    },
    close: () => Promise.resolve(),
  };
  const result = await cli(argv, { ...deps, transport: () => transport });
  return { ...result, text, tools };
}

describe("serve with a cookie", () => {
  it("sends it, and neither offers nor shows it", async () => {
    const s = await echoing();
    const argv = ["serve", "--config", configFile(REF, s.origin)];
    const deps = { env: { K: KEY } };
    const { code, text, tools, out, err } = await callOnce(argv, deps);
    expect(code).toBe(0);
    expect(tools).toMatchObject({ properties: { theme: {} } });
    expect(JSON.stringify(tools)).not.toContain("sid");
    expect(s.requests[0]?.headers.cookie).toBe(`theme=x; sid=${KEY}`);
    expect(text).toContain("[REDACTED]");
    expectNoKey(text + out + err);

    const own = await callOnce(argv, deps, { sid: "mine" });
    expect(own.text).toContain('"isError":true');
    expect(s.requests).toHaveLength(1);
  });

  it("serve --api sends it when nothing else is offered", async () => {
    const s = await echoing();
    const { code, text, err } = await callOnce(
      ["serve", "--api", write(api(s.origin)), "--allow-private-network"],
      { env: { INSTANT_MCP_CACHE_DIR: tempDir(), INSTANT_MCP_TOKEN: KEY } },
    );
    expect(code).toBe(0);
    expect(s.requests[0]?.headers.cookie).toBe(`theme=x; sid=${KEY}`);
    expectNoKey(text + err);
  });
});

describe("the scheme init and serve --api choose", () => {
  const all: Record<string, Json> = {
    c: IN_COOKIE,
    q: { type: "apiKey", in: "query", name: "key" },
    h: { type: "apiKey", in: "header", name: "X-Key" },
    b: { type: "http", scheme: "bearer" },
    basic: { type: "http", scheme: "basic" },
  };
  const pick = (...securities: Json[]) => {
    const choice = chooseCredentialScheme(
      {
        openapi: "3.1.0",
        paths: Object.fromEntries(
          securities.map((security, i) => [`/${i}`, { get: { security } }]),
        ),
        components: { securitySchemes: all },
      },
      securities.map((_, i) => ({ method: "GET", pathTemplate: `/${i}` })),
    );
    return choice.ok ? choice.scheme?.name : "refused";
  };

  it("is the cookie only when the operations take nothing else", () => {
    expect(pick([{ c: [] }], [{ c: [] }])).toBe("c");
    for (const name of ["q", "h", "b", "basic"]) {
      expect(pick([{ c: [] }, { [name]: [] }])).toBe(name);
      // An operation that takes only the cookie does not stop the others.
      expect(pick([{ c: [] }], [{ [name]: [] }])).toBe(name);
    }
  });
});

describe("init with a cookie", () => {
  const init = async (...args: string[]) => {
    const dir = tempDir();
    const argv = ["init", write(api()), "--out", dir, ...args];
    const json = await cli([...argv, "--dry-run", "--json"]);
    const { code } = await cli(argv);
    expect(code).toBe(0);
    const path = join(dir, "instant-mcp.yaml");
    const text = readFileSync(path, "utf8");
    const output = JSON.parse(json.out) as { credential: unknown };
    const valid = new Ajv({ strict: false }).compile(
      JSON.parse(
        readFileSync(
          join(__dirname, "../schema/cli-output.v1.schema.json"),
          "utf8",
        ),
      ) as object,
    );
    expect(valid(output), JSON.stringify(valid.errors)).toBe(true);
    return { path, text, credential: output.credential };
  };
  const sectionOf = (text: string) =>
    (parseYaml(text) as { credentials?: unknown }).credentials;

  it("proposes it as a comment, which works uncommented", async () => {
    const { text, credential } = await init();
    expect(sectionOf(text)).toBeUndefined();
    expect(credential).toMatchObject({ state: "commented", cookie: "sid" });
    const at = text.indexOf("# credentials:");
    expect(
      sectionOf(text.slice(0, at) + text.slice(at).replace(/^# /gm, "")),
    ).toEqual({ type: "cookie", cookie: "sid", env: "YOUR_TOKEN_VARIABLE" });
  });

  it("writes it with --token-env, and it validates", async () => {
    const { path, text } = await init("--token-env", "K");
    expect(sectionOf(text)).toEqual(REF);
    const checked = await cli(["validate", "--config", path], {
      env: { K: KEY },
    });
    expect(checked.code).toBe(0);
    expectNoKey(checked.out + checked.err);
  });

  it("operations says how the API takes it", async () => {
    const path = write(api());
    expect((await cli(["operations", path])).out).toContain("sid cookie");
    const { out } = await cli(["operations", path, "--json"]);
    expect(JSON.parse(out)).toMatchObject({
      credential: { type: "cookie", cookie: "sid" },
    });
  });
});
