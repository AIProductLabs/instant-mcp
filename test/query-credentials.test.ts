// `credentials.type: query` outside the executor
// (specs/266-query-credentials): what the configuration accepts, what
// validate says, what the agent is offered, and when init and serve --api
// propose it.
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
} from "../src/config/index.js";
import { chooseCredentialScheme } from "../src/init/index.js";
import type { Json } from "../src/openapi/refs.js";
import type { TransportAdapter } from "../src/transport/index.js";
import { startServer, type TestServer } from "./executor/helpers.js";
import { MemoryKeychain } from "./helpers/keychain.js";

const KEY = "query-key-266+/Q";
const OUTPUT_SCHEMA = JSON.parse(
  readFileSync(join(__dirname, "../schema/cli-output.v1.schema.json"), "utf8"),
) as object;

const dirs: string[] = [];
const servers: TestServer[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-query-"));
  dirs.push(dir);
  return dir;
}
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

const IN_QUERY: Json = {
  type: "apiKey",
  in: "query",
  name: "api_key",
};
const IN_HEADER: Json = { type: "apiKey", in: "header", name: "X-Key" };

/** A description whose operation also lists the key as a parameter. */
const api = (
  origin = "https://api.example.com",
  schemes: Json = { inQuery: IN_QUERY },
  security: Json = [{ inQuery: [] }],
) => ({
  openapi: "3.1.0",
  info: { title: "Items", version: "1.0.0" },
  servers: [{ url: origin }],
  security,
  components: { securitySchemes: schemes },
  paths: {
    "/items": {
      get: {
        operationId: "listItems",
        parameters: [
          {
            name: "API_Key",
            in: "query",
            required: true,
            schema: { type: "string" },
          },
          { name: "q", in: "query", schema: { type: "string" } },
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
const REF = { type: "query", parameter: "api_key", env: "K" };
const document = (credentials: Record<string, unknown>) => ({
  version: 1,
  api: { openapi: "./api.json", baseUrl: "https://api.example.com" },
  operations: { listItems: null },
  credentials,
});
function configFile(
  credentials: Record<string, unknown> = REF,
  origin = "https://api.example.com",
): string {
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

describe("configuration: credentials of type query", () => {
  const matches = new Ajv({ strict: true }).compile(configJsonSchema());

  it.each([
    REF,
    { type: "query", parameter: "$key", keychain: "api/key" },
    { type: "query", parameter: "auth[key]", env: "K" },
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
    [{ type: "query", env: "K" }, "credentials.parameter"],
    [{ ...REF, parameter: "" }, "credentials.parameter"],
    [{ ...REF, parameter: `?api_key=${KEY}` }, "credentials.parameter"],
    [{ ...REF, keychain: "a/b" }, "credentials"],
    [{ type: "query", parameter: "k" }, "credentials.env"],
    [{ ...REF, header: "X-Key" }, "credentials"],
  ])("rejects %j, as the JSON Schema does", (credentials, path) => {
    const found = issues(document(credentials));
    expect(found[0]?.path).toContain(path);
    expect(JSON.stringify(found)).not.toContain(KEY);
    expect(matches(document(credentials))).toBe(false);
  });

  it("refuses a value with a line break, without printing it", () => {
    const found = issues(document(REF), { K: `${KEY}\n` });
    expect(found).toEqual([
      {
        path: "credentials.env",
        message:
          "environment variable K must not contain a line break or other control character",
      },
    ]);
  });

  it.each([
    {
      mcp: {
        url: "https://mcp.example.com/mcp",
        tools: "./tools.json",
        sha256: SHA,
      },
    },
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
    expect(JSON.stringify(found)).toContain("query is not supported with api.");
  });
});

describe("validate with a key in the query", () => {
  it("says that the key is in the URL and may be logged", async () => {
    const config = configFile();
    const { code, err } = await cli(["validate", "--config", config], {
      env: { K: KEY },
    });
    expect(code).toBe(0);
    expect(err).toContain("the key is in the URL of every request");
    expect(err).toContain("any proxy in between may write it to their logs");
    const json = await cli(["validate", "--config", config, "--json"], {
      env: { K: KEY },
    });
    expect(JSON.parse(json.out)).toMatchObject({
      ok: true,
      warnings: [{ code: "credential-in-url" }],
    });
    expect(err + json.out + json.err).not.toContain(KEY);
  });

  it("does not say it of a header", async () => {
    const { err } = await cli(
      [
        "validate",
        "--config",
        configFile({ type: "header", header: "X-Key", env: "K" }),
      ],
      { env: { K: KEY } },
    );
    expect(err).not.toContain("in the URL");
  });
});

/** Runs a server in memory; gives its tools and the result of one call. */
async function callOnce(
  argv: string[],
  deps: CliDeps,
  args: Record<string, unknown> = { q: "x" },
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
async function echoing(): Promise<TestServer> {
  const s = await startServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ got: req.url }));
  });
  servers.push(s);
  return s;
}
const sent = `/items?q=x&api_key=${encodeURIComponent(KEY)}`;

describe("serve with a key in the query", () => {
  it.each([
    [REF, { env: { K: KEY } }],
    [
      { type: "query", parameter: "api_key", keychain: "api/key" },
      { env: {}, keychain: new MemoryKeychain({ "api/key": KEY }) },
    ],
  ])("sends it, and neither offers nor shows it: %j", async (ref, deps) => {
    const upstream = await echoing();
    const argv = ["serve", "--config", configFile(ref, upstream.origin)];
    const { code, text, tools, out, err } = await callOnce(argv, deps);
    expect(code).toBe(0);
    expect(tools).toMatchObject({ properties: { q: {} } });
    expect(JSON.stringify(tools).toLowerCase()).not.toContain("api_key");
    expect(upstream.requests.map((r) => r.url)).toEqual([sent]);
    expect(text).toContain("[REDACTED]");
    for (const form of [KEY, encodeURIComponent(KEY)])
      expect(text + out + err).not.toContain(form);

    const own = await callOnce(argv, deps, { API_Key: "mine" });
    expect(own.text).toContain('"isError":true');
    expect(upstream.requests).toHaveLength(1);
  });

  it("serve --api sends it when nothing else is offered, and says so", async () => {
    const upstream = await echoing();
    const argv = [
      "serve",
      "--api",
      write(api(upstream.origin)),
      "--allow-private-network",
    ];
    const env = { INSTANT_MCP_CACHE_DIR: tempDir(), INSTANT_MCP_TOKEN: KEY };
    const { code, text, err } = await callOnce(argv, { env });
    expect(code).toBe(0);
    expect(upstream.requests.map((r) => r.url)).toEqual([sent]);
    expect(err).toContain("the credential is sent in the URL");
    expect(text + err).not.toContain(KEY);
  });

  it("serve --api uses the header when there is one, and says why", async () => {
    const upstream = await echoing();
    const description = api(
      upstream.origin,
      { inQuery: IN_QUERY, inHeader: IN_HEADER },
      [{ inQuery: [] }, { inHeader: [] }],
    );
    // Without the parameter, which is then an ordinary required one.
    description.paths["/items"].get.parameters.shift();
    const { code, err } = await callOnce(
      ["serve", "--api", write(description), "--allow-private-network"],
      {
        env: { INSTANT_MCP_CACHE_DIR: tempDir(), INSTANT_MCP_TOKEN: KEY },
      },
    );
    expect(code).toBe(0);
    expect(upstream.requests[0]?.url).toBe("/items?q=x");
    expect(upstream.requests[0]?.headers["x-key"]).toBe(KEY);
    expect(err).toContain("A header is better");
  });
});

describe("the scheme init and serve --api choose", () => {
  const pick = (schemes: Record<string, Json>, ...securities: Json[]) => {
    const paths = Object.fromEntries(
      securities.map((security, i) => [`/${i}`, { get: { security } }]),
    );
    const choice = chooseCredentialScheme(
      { openapi: "3.1.0", paths, components: { securitySchemes: schemes } },
      securities.map((_, i) => ({ method: "GET", pathTemplate: `/${i}` })),
    );
    return choice.ok
      ? [choice.scheme?.name, choice.insteadOfQuery?.name]
      : "refused";
  };
  const all = {
    q: IN_QUERY,
    other: { type: "apiKey", in: "query", name: "token" },
    h: IN_HEADER,
    b: { type: "http", scheme: "bearer" },
    basic: { type: "http", scheme: "basic" },
    oauth: { type: "oauth2", flows: {} },
  } satisfies Record<string, Json>;

  it("is the query only when the operations take nothing else", () => {
    expect(pick(all, [{ q: [] }], [{ q: [] }])).toEqual(["q", undefined]);
    expect(pick({ q: IN_QUERY }, [])).toEqual(["q", undefined]);
  });

  it.each(["h", "b", "basic", "oauth"] as const)(
    "is %s when that is offered too",
    (name) => {
      expect(pick(all, [{ q: [] }, { [name]: [] }])).toEqual([name, "q"]);
      expect(pick({ q: all.q, [name]: all[name] }, [])).toEqual([name, "q"]);
      // One operation that takes only the query does not put it in the URL.
      expect(pick(all, [{ q: [] }], [{ q: [] }, { [name]: [] }])).toEqual([
        name,
        "q",
      ]);
    },
  );

  it("is refused when the operations need two parameters", () => {
    expect(pick(all, [{ q: [] }], [{ other: [] }])).toBe("refused");
  });
});

describe("init with a key in the query", () => {
  const init = async (doc: unknown, ...args: string[]) => {
    const dir = tempDir();
    const path = join(dir, "instant-mcp.yaml");
    const result = await cli(["init", write(doc), "--out", dir, ...args]);
    const text = readFileSync(path, "utf8");
    const { credentials } = parseYaml(text) as { credentials?: unknown };
    return { ...result, path, text, credentials };
  };

  it("proposes it as a comment, with the risk, which works uncommented", async () => {
    const { code, out, text, path, credentials } = await init(api());
    expect(code).toBe(0);
    expect(credentials).toBeUndefined();
    expect(out).toContain("any proxy in between may write it to their logs");
    expect(text).toContain("any proxy in between may write it to their logs");
    const at = text.indexOf("# credentials:");
    writeFileSync(
      path,
      text.slice(0, at) + text.slice(at).replace(/^# /gm, ""),
    );
    expect(
      (parseYaml(readFileSync(path, "utf8")) as { credentials: unknown })
        .credentials,
    ).toEqual({
      type: "query",
      parameter: "api_key",
      env: "YOUR_TOKEN_VARIABLE",
    });
  });

  it("writes it with --token-env, and it validates", async () => {
    const { credentials, path } = await init(api(), "--token-env", "K");
    expect(credentials).toEqual(REF);
    const checked = await cli(["validate", "--config", path], {
      env: { K: KEY },
    });
    expect(checked.code).toBe(0);
  });

  it("writes the header when there is one, and says why it is better", async () => {
    const { credentials, text, out } = await init(
      api(undefined, { inQuery: IN_QUERY, inHeader: IN_HEADER }, [
        { inQuery: [] },
        { inHeader: [] },
      ]),
      "--token-env",
      "K",
    );
    expect(credentials).toEqual({ type: "header", header: "X-Key", env: "K" });
    for (const said of [text, out])
      expect(said).toContain("A header is better");
  });

  it("does the same for Swagger 2.0", async () => {
    const { credentials } = await init(
      {
        swagger: "2.0",
        info: { title: "Items", version: "1" },
        host: "api.example.com",
        schemes: ["https"],
        securityDefinitions: { k: IN_QUERY },
        security: [{ k: [] }],
        paths: {
          "/items": { get: { operationId: "listItems", responses: {} } },
        },
      },
      "--token-env",
      "K",
    );
    expect(credentials).toEqual(REF);
  });

  it("says in --json, and operations too, what the published schema describes", async () => {
    const matches = new Ajv({ strict: false }).compile(OUTPUT_SCHEMA);
    const made = await init(api(), "--token-env", "K", "--json");
    const listed = await cli(["operations", write(api()), "--json"]);
    for (const [text, credential] of [
      [made.out, { state: "written", ...REF }],
      [listed.out, { type: "query", parameter: "api_key", required: true }],
    ] as const) {
      const doc = JSON.parse(text) as unknown;
      expect(doc).toMatchObject({ credential });
      expect(matches(doc), JSON.stringify(matches.errors)).toBe(true);
    }
    const shown = await cli(["operations", write(api())]);
    expect(shown.out).toContain("api_key query parameter (in the URL");
  });

  it("env accepts a configuration the description leads to", async () => {
    const { code, out, err } = await cli(["env", "--config", configFile()]);
    expect(err).toContain("Set INSTANT_MCP_TOKEN");
    expect(code).toBe(0);
    expect(out).toContain("INSTANT_MCP_API=");
  });
});
