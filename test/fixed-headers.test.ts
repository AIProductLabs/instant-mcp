// `api.headers`: fixed, non-secret headers sent with every API request
// (specs/214-fixed-headers).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run, type CliIo } from "../src/cli/run.js";
import { ConfigError, parseConfig } from "../src/config/index.js";
import {
  buildCatalog,
  createRuntime,
  loadApiDescription,
} from "../src/index.js";
import { startServer, textOf, type TestServer } from "./executor/helpers.js";

const TOKEN = "s3cr3t-token-value";
const CLIENT = "X-Client-Name";

let dir: string;
const servers: TestServer[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "instant-mcp-headers-"));
});
afterEach(async () => {
  rmSync(dir, { recursive: true, force: true });
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

type Handler = Parameters<typeof startServer>[0];
async function server(handler: Handler): Promise<TestServer> {
  const s = await startServer(handler);
  servers.push(s);
  return s;
}

/** An API that refuses a request without the token and the client's name. */
const strict: Handler = (req, res) => {
  const ok =
    req.headers.authorization === `Bearer ${TOKEN}` &&
    req.headers["x-client-name"] === "my-agent";
  res.writeHead(ok ? 200 : 403, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok }));
};

const clientParam = {
  name: "x-client-name",
  in: "header",
  required: true,
  schema: { type: "string" },
};
const DOCUMENT = {
  openapi: "3.1.0",
  info: { title: "Items", version: "1" },
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer" },
      clientHeader: { type: "apiKey", in: "header", name: CLIENT },
    },
  },
  security: [{ bearerAuth: [], clientHeader: [] }],
  paths: {
    "/items": {
      get: {
        operationId: "listItems",
        parameters: [
          clientParam,
          { name: "X-Trace", in: "header", schema: { type: "string" } },
        ],
        responses: { 200: { description: "ok" } },
      },
      post: {
        operationId: "createItem",
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object" } } },
        },
        responses: { 200: { description: "ok" } },
      },
    },
  },
};

const doc = (more: {
  baseUrl?: string;
  headers?: unknown;
  credentials?: unknown;
}) => ({
  version: 1,
  api: {
    openapi: "./openapi.json",
    baseUrl: more.baseUrl ?? "https://api.example.com",
    ...(more.headers !== undefined && { headers: more.headers }),
  },
  operations: { listItems: {}, createItem: { allowWrite: true } },
  ...(more.credentials !== null && {
    credentials: more.credentials ?? { type: "bearer", env: "API_TOKEN" },
  }),
  http: { allowPrivateNetwork: true },
});

const env = { API_TOKEN: TOKEN, ID: "id", SECRET: "client-secret" };
const parse = (raw: unknown) =>
  parseConfig(raw, { source: join(dir, "instant-mcp.json"), env });

function writeDocument(document: unknown = DOCUMENT) {
  writeFileSync(join(dir, "openapi.json"), JSON.stringify(document));
}

async function runtimeFor(more: Parameters<typeof doc>[0]) {
  writeDocument();
  return createRuntime(parse(doc(more)), { env });
}

describe("api.headers: requests", () => {
  it("reach an API that needs a token and a fixed header, for a read and a write", async () => {
    const api = await server(strict);
    const runtime = await runtimeFor({
      baseUrl: api.origin,
      headers: { [CLIENT]: "my-agent" },
    });
    const read = await runtime.callTool("listItems", {});
    expect(textOf(read)).toContain("HTTP 200");
    const write = await runtime.callTool("createItem", { body: { a: 1 } });
    expect(textOf(write)).toContain("HTTP 200");
    expect(api.requests.map((r) => r.method)).toEqual(["GET", "POST"]);
  });

  it("are not sent without the setting, and the parameter is then an argument", async () => {
    const api = await server(strict);
    const runtime = await runtimeFor({ baseUrl: api.origin });
    expect(textOf(await runtime.callTool("listItems", {}))).toContain(
      "invalid-arguments",
    );
    const write = await runtime.callTool("createItem", { body: {} });
    expect(textOf(write)).toContain("HTTP 403");
    expect(api.requests[0]?.headers).not.toHaveProperty("x-client-name");
  });

  it("take the place of a header parameter, which is no longer offered or accepted", async () => {
    const api = await server(strict);
    const more = { baseUrl: api.origin, headers: { [CLIENT]: "my-agent" } };
    const runtime = await runtimeFor(more);
    const description = await loadApiDescription(join(dir, "openapi.json"));
    for (const tools of [
      runtime.tools,
      buildCatalog(parse(doc(more)), description).tools,
    ]) {
      const schema = tools.find((t) => t.name === "listItems")?.inputSchema;
      expect(Object.keys(schema?.properties ?? {})).toEqual(["X-Trace"]);
      expect(schema?.required).toBeUndefined();
    }
    const refused = await runtime.callTool("listItems", {
      "x-client-name": "someone-else",
    });
    expect(textOf(refused)).toContain("invalid-arguments");
    expect(api.requests).toHaveLength(0);
  });

  it("are sent by a tool that has a name of its own, without the parameter", async () => {
    const api = await server(strict);
    writeDocument();
    const raw = {
      ...doc({ baseUrl: api.origin, headers: { [CLIENT]: "my-agent" } }),
      operations: { listItems: { name: "items" } },
    };
    const runtime = await createRuntime(parse(raw), { env });
    expect(runtime.tools.map((t) => t.name)).toEqual(["items"]);
    expect(runtime.tools[0]?.inputSchema.required).toBeUndefined();
    expect((await runtime.callTool("items", {})).ok).toBe(true);
  });

  it("follow a redirect within api.baseUrl and none that leaves it", async () => {
    const other = await server((_req, res) => res.end("{}"));
    let location = "/v1/moved";
    const api = await server((req, res) => {
      if (req.url === "/v1/moved") return res.end("{}");
      res.writeHead(302, { location });
      return res.end();
    });
    const runtime = await runtimeFor({
      baseUrl: `${api.origin}/v1`,
      headers: { [CLIENT]: "my-agent" },
    });
    expect((await runtime.callTool("listItems", {})).ok).toBe(true);
    expect(api.requests[1]?.headers["x-client-name"]).toBe("my-agent");

    for (location of [`${other.origin}/v1/items`, "/outside"]) {
      const before = api.requests.length;
      const left = await runtime.callTool("listItems", {});
      expect(textOf(left)).toContain("redirect-refused");
      expect(api.requests).toHaveLength(before + 1);
    }
    expect(other.requests).toHaveLength(0);
  });

  it("are not sent to credentials.tokenUrl", async () => {
    const auth = await server((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          access_token: TOKEN,
          token_type: "Bearer",
          expires_in: 600,
        }),
      );
    });
    const api = await server(strict);
    const runtime = await runtimeFor({
      baseUrl: api.origin,
      headers: { [CLIENT]: "my-agent" },
      credentials: {
        type: "oauth2-client-credentials",
        tokenUrl: `${auth.origin}/token`,
        clientIdEnv: "ID",
        clientSecretEnv: "SECRET",
      },
    });
    expect((await runtime.callTool("listItems", {})).ok).toBe(true);
    expect(auth.requests).toHaveLength(1);
    expect(auth.requests[0]?.headers).not.toHaveProperty("x-client-name");
  });
});

describe("api.headers: refused at startup", () => {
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
    ["Authorization", /credentials section/],
    ["authorization", /credentials section/],
    ["Host", /managed by the HTTP client/],
    ["Content-Length", /managed by the HTTP client/],
    ["Transfer-Encoding", /managed by the HTTP client/],
    ["Connection", /managed by the HTTP client/],
    ["Cookie", /managed by the HTTP client/],
    ["Proxy-Authorization", /managed by the HTTP client/],
    ["Content-Type", /managed by the HTTP client/],
    ["Accept", /managed by the HTTP client/],
    ["Accept-Encoding", /managed by the HTTP client/],
    ["Expect", /managed by the HTTP client/],
    ["USER-AGENT", /managed by the HTTP client/],
  ])("the header %s", (name, message) => {
    const issues = issuesOf(doc({ headers: { [name]: "v4lue" } }));
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toContain(name);
    expect(issues[0]?.message).toMatch(message);
  });

  it("the header credentials uses, whatever its case", () => {
    const issues = issuesOf(
      doc({
        headers: { "x-api-key": "v4lue" },
        credentials: { type: "header", header: "X-API-Key", env: "API_TOKEN" },
      }),
    );
    expect(issues).toEqual([
      {
        path: 'api.headers["x-api-key"]',
        message: expect.stringContaining("credentials.header") as string,
      },
    ]);
  });

  it.each([
    ["a line feed", "v4lue\nX-Other: 1"],
    ["a carriage return", "v4lue\r"],
    ["a trailing line break", "v4lue\n"],
    ["text that is not ASCII", "v4lué"],
    ["a space at the end", "v4lue "],
    ["nothing", ""],
    ["a number", 2],
  ])("a value with %s, without quoting it", (_what, value) => {
    const issues = issuesOf(doc({ headers: { [CLIENT]: value } }));
    expect(issues.map((i) => i.path)).toEqual([`api.headers["${CLIENT}"]`]);
    expect(issues[0]?.message).not.toContain("v4lu");
  });

  it("a name that is not a header name, one given twice, and __proto__", () => {
    expect(issuesOf(doc({ headers: { "X Client": "a" } }))[0]?.path).toBe(
      'api.headers["X Client"]',
    );
    expect(
      issuesOf(doc({ headers: { "X-A": "a", "x-a": "b" } })),
    ).toMatchObject([{ path: 'api.headers["x-a"]' }]);
    expect(
      issuesOf(doc({ headers: JSON.parse('{"__proto__":"a"}') })),
    ).toMatchObject([{ path: 'api.headers["__proto__"]' }]);
  });

  it("the section with api.mcp", () => {
    const raw = {
      version: 1,
      api: {
        mcp: {
          url: "https://mcp.example.com/mcp",
          tools: "./tools.json",
          sha256: "a".repeat(64),
        },
        headers: { [CLIENT]: "my-agent" },
      },
      operations: { search: {} },
    };
    expect(issuesOf(raw)).toMatchObject([{ path: "api.headers" }]);
  });

  it("keeps the names and values of one that is accepted", () => {
    const headers = { [CLIENT]: "my agent/1.0", "X-Api-Version": "2026-01-01" };
    expect(parse(doc({ headers })).api.headers).toEqual(headers);
    expect(parse(doc({})).api).not.toHaveProperty("headers");
  });
});

describe("validate and env", () => {
  async function cli(args: string[], raw: unknown, document?: unknown) {
    writeDocument(document);
    const path = join(dir, "instant-mcp.json");
    writeFileSync(path, JSON.stringify(raw));
    const io = { out: "", err: "" };
    const sink: CliIo = {
      stdout: (text) => void (io.out += text),
      stderr: (text) => void (io.err += text),
    };
    const code = await run([...args, "--config", path], sink, { env });
    return { code, ...io };
  }
  const warned = "header-not-configured";
  async function warnings(raw: unknown, document?: unknown) {
    const { code, out } = await cli(["validate", "--json"], raw, document);
    expect(code).toBe(0);
    const { warnings } = JSON.parse(out) as {
      warnings: { code: string; message: string }[];
    };
    return warnings.filter((w) => w.code === warned).map((w) => w.message);
  }
  const secured = (security: unknown, schemes: object = {}) => ({
    ...DOCUMENT,
    security,
    components: {
      securitySchemes: { ...DOCUMENT.components.securitySchemes, ...schemes },
    },
  });

  it("warns once about a second header the configuration does not send", async () => {
    const { code, err } = await cli(["validate"], doc({}));
    expect(code).toBe(0);
    expect(err).toBe(
      'instant-mcp validate: warning: operations "createItem", "listItems" need the headers Authorization and X-Client-Name together, as the OpenAPI document describes them, and the configuration does not send X-Client-Name: add X-Client-Name under api.headers if the value is not a secret (a secret goes in credentials, which can be a list)\n',
    );
    expect(await warnings(doc({}))).toHaveLength(1);
  });

  it("does not warn when the header is configured, whatever its case", async () => {
    const raw = doc({ headers: { "x-client-name": "my-agent" } });
    expect(await warnings(raw)).toEqual([]);
  });

  it("names Authorization when only the fixed header is configured", async () => {
    const raw = doc({ headers: { [CLIENT]: "a" }, credentials: null });
    const [message] = await warnings(raw);
    expect(message).toContain("does not send Authorization: Authorization is");
  });

  it.each<[string, unknown, object?]>([
    [
      "another alternative is met",
      [{ bearerAuth: [], clientHeader: [] }, { bearerAuth: [] }],
    ],
    ["no credential is required", [{ bearerAuth: [], clientHeader: [] }, {}]],
    ["one header is needed, and it is another one", [{ clientHeader: [] }]],
    ["the document has no security", undefined],
    [
      "the second header is User-Agent",
      [{ bearerAuth: [], agent: [] }],
      { agent: { type: "apiKey", in: "header", name: "User-Agent" } },
    ],
    [
      "what is missing is not a header",
      [{ bearerAuth: [], query: [] }],
      { query: { type: "apiKey", in: "query", name: "key" } },
    ],
  ])("does not warn when %s", async (_what, security, schemes) => {
    expect(await warnings(doc({}), secured(security, schemes))).toEqual([]);
  });

  it("reads an operation's own security, and only of exposed operations", async () => {
    const document = structuredClone(secured([{ bearerAuth: [] }]));
    Object.assign(document.paths["/items"].post, {
      security: [{ bearerAuth: [], clientHeader: [] }],
    });
    const [message, ...rest] = await warnings(doc({}), document);
    expect(message).toMatch(/^operation "createItem" needs /);
    expect(rest).toEqual([]);
    const reads = { ...doc({}), operations: { listItems: {}, createItem: {} } };
    expect(await warnings(reads, document)).toEqual([]);
  });

  it("reads the schemes of a Swagger 2.0 document", async () => {
    const document = {
      swagger: "2.0",
      info: { title: "Items", version: "1" },
      securityDefinitions: {
        login: { type: "basic" },
        client: { type: "apiKey", in: "header", name: CLIENT },
      },
      security: [{ login: [], client: [] }],
      paths: {
        "/items": {
          get: { operationId: "listItems", responses: {} },
          post: { operationId: "createItem", responses: {} },
        },
      },
    };
    expect(await warnings(doc({}), document)).toHaveLength(1);
  });

  it("env refuses a configuration with api.headers", async () => {
    const raw = {
      ...doc({ headers: { [CLIENT]: "my-agent" } }),
      operations: { listItems: {} },
    };
    const { code, out, err } = await cli(["env"], raw);
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("api.headers: no variable");
  });
});
