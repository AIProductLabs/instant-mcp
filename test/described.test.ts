// HTTP calls described by hand in the configuration
// (specs/289-describe-http-call): what the configuration accepts, the tools
// an agent is given, and the requests a local server receives.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv } from "ajv";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { run } from "../src/cli/run.js";
import {
  ConfigError,
  configJsonSchema,
  parseConfig,
  type RuntimeConfig,
} from "../src/config/index.js";
import { describeConfiguration } from "../src/described/source.js";
import type { ExecutionLogEntry } from "../src/executor/index.js";
import {
  buildCatalog,
  loadDescribedOperations,
  createRuntime as createLibraryRuntime,
} from "../src/index.js";
import { normalizeOpenApiDocument } from "../src/openapi/index.js";
import type { Json } from "../src/openapi/refs.js";
import { createRuntime } from "../src/runtime/index.js";
import {
  startServer,
  type Recorded,
  type TestServer,
} from "./executor/helpers.js";

const servers: TestServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function upstream(
  answer: { status?: number; headers?: Record<string, string> } = {},
): Promise<TestServer> {
  const server = await startServer((_req, res) => {
    res.writeHead(answer.status ?? 200, {
      "content-type": "application/json",
      ...answer.headers,
    });
    res.end('{"ok":true,"more":1}');
  });
  servers.push(server);
  return server;
}

type Doc = Record<string, unknown>;

function parse(doc: unknown, env: Record<string, string> = {}): RuntimeConfig {
  return parseConfig(doc, { source: "/tmp/instant-mcp.yaml", env });
}

function issuesOf(doc: unknown): string[] {
  try {
    parse(doc, { KEY: "k" });
  } catch (error) {
    if (error instanceof ConfigError)
      return error.issues.map(({ path, message }) => `${path}: ${message}`);
    throw error;
  }
  return [];
}

/** A document whose entries are described by hand. */
const doc = (
  operations: Doc,
  api: Doc = { baseUrl: "https://api.example.com/v1" },
  more: Doc = {},
): Doc => ({ version: 1, api, operations, ...more });

/** A document with one entry, `op`. */
const one = (request: Doc, entry: Doc = { allowWrite: true }): Doc =>
  doc({ op: { ...entry, request } });

const text = { type: "string" };

const EXAMPLE = `
version: 1
api:
  baseUrl: https://billing.example.com/api
operations:
  listInvoices:
    description: Invoices of one customer, newest first.
    request:
      method: GET
      path: /invoices
      query:
        customer: "{customer}"
        limit: "{limit}"
        format: json # always sent; the agent does not see it
      inputs:
        customer: { type: string }
        limit: { type: integer, maximum: 100, optional: true }
  addNote:
    description: Adds a note to an invoice.
    allowWrite: true
    request:
      method: POST
      path: /invoices/{number}/notes
      body:
        json:
          note: { text: "{text}" }
          source: agent
      inputs:
        number: { type: string }
        text: { type: string }
credentials:
  type: bearer
  env: BILLING_TOKEN
`;

/** Runs a document against a server that records what it receives. */
async function serve(
  document: Doc,
  answer?: Parameters<typeof upstream>[0],
  env: Record<string, string> = {},
) {
  const server = await upstream(answer);
  const api = document["api"] as Doc;
  const base = new URL(api["baseUrl"] as string).pathname.replace(/\/$/, "");
  const config = parse(
    {
      ...document,
      api: { ...api, baseUrl: `${server.origin}${base}` },
      http: { allowPrivateNetwork: true },
    },
    env,
  );
  const log: ExecutionLogEntry[] = [];
  const runtime = await createLibraryRuntime(config, {
    env,
    logger: { log: (entry) => void log.push(entry as ExecutionLogEntry) },
  });
  const tool = (name: string) => runtime.tools.find((t) => t.name === name);
  /** The one request a call sends, or the message it is refused with. */
  const call = async (name: string, args: unknown = {}) => {
    const before = server.requests.length;
    const result = await runtime.callTool(name, args);
    const sent = server.requests.slice(before);
    return { result, sent, request: sent[0] as Recorded };
  };
  return { runtime, server, call, tool, log };
}

describe("the example of the specification", () => {
  const example = parseYaml(EXAMPLE) as Doc;
  const env = { BILLING_TOKEN: "t0ken" };

  it("gives two tools, and sends the fixed values the agent does not see", async () => {
    const { runtime, call, tool } = await serve(example, {}, env);
    expect(runtime.tools.map((t) => t.name)).toEqual([
      "addNote",
      "listInvoices",
    ]);
    expect(tool("listInvoices")?.inputSchema).toEqual({
      type: "object",
      properties: {
        customer: { type: "string" },
        limit: { type: "integer", maximum: 100 },
      },
      required: ["customer"],
      additionalProperties: false,
    });
    expect(tool("addNote")?.inputSchema).toEqual({
      type: "object",
      properties: {
        number: { type: "string" },
        body: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
          additionalProperties: false,
        },
      },
      required: ["number", "body"],
      additionalProperties: false,
    });
    expect(tool("listInvoices")?.annotations.readOnlyHint).toBe(true);
    const seen = runtime.tools.map((t) => [t.description, t.inputSchema]);
    expect(JSON.stringify(seen)).not.toMatch(/format|source/);

    const read = await call("listInvoices", { customer: "a&b", limit: 5 });
    expect(read.request.method).toBe("GET");
    expect(read.request.url).toBe(
      "/api/invoices?customer=a%26b&limit=5&format=json",
    );
    expect(read.request.headers["authorization"]).toBe("Bearer t0ken");
    const short = await call("listInvoices", { customer: "a" });
    expect(short.request.url).toBe("/api/invoices?customer=a&format=json");

    const write = await call("addNote", { number: "7", body: { text: "hi" } });
    expect(write.request.method).toBe("POST");
    expect(write.request.url).toBe("/api/invoices/7/notes");
    expect(write.request.headers["content-type"]).toBe("application/json");
    expect(write.request.body).toBe('{"note":{"text":"hi"},"source":"agent"}');
  });

  it("does not make a write a tool without allowWrite", () => {
    const operations = example["operations"] as Record<string, Doc>;
    const config = parse(
      {
        ...example,
        operations: {
          ...operations,
          addNote: { ...operations["addNote"], allowWrite: false },
        },
      },
      env,
    );
    return loadDescribedOperations(config).then((description) => {
      const catalog = buildCatalog(config, description);
      expect(catalog.tools.map((t) => t.name)).toEqual(["listInvoices"]);
      expect(catalog.excluded).toEqual([
        { operationId: "addNote", reason: "write-not-allowed" },
      ]);
    });
  });

  it.each(["../admin", "%2e%2e%2fadmin", "a/b", "a\\b", ""])(
    "sends nothing for the path value %j",
    async (number) => {
      const { call } = await serve(example, {}, env);
      const { result, sent } = await call("addNote", {
        number,
        body: { text: "x" },
      });
      expect(result.errorCode).toBe("invalid-arguments");
      expect(sent).toEqual([]);
    },
  );

  it("keeps a value that looks like JSON inside its place", async () => {
    const { call } = await serve(example, {}, env);
    const hostile = '","source":"x';
    const { request } = await call("addNote", {
      number: "7",
      body: { text: hostile },
    });
    expect(JSON.parse(request.body)).toEqual({
      note: { text: hostile },
      source: "agent",
    });
  });

  it("refuses an argument that names a fixed value", async () => {
    const { call } = await serve(example, {}, env);
    for (const [name, args] of [
      ["listInvoices", { customer: "a", format: "xml" }],
      ["addNote", { number: "7", body: { text: "a", source: "x" } }],
      ["addNote", { number: "7", body: { text: "a", note: {} } }],
      ["addNote", { number: "7" }],
    ] as const) {
      const { result, sent } = await call(name, args);
      expect(result.errorCode).toBe("invalid-arguments");
      expect(sent).toEqual([]);
    }
  });
});

describe("the tool is the one an OpenAPI file gives", () => {
  it("has the same operation, but for what only the configuration can say", () => {
    const limits = { type: "string", minLength: 1, pattern: "^a" };
    const config = parse(
      one({
        method: "PUT",
        path: "/a/{id}.pdf",
        query: { "page[size]": "{size}" },
        headers: { "X-Trace": "{trace}" },
        body: { json: "{payload}" },
        inputs: {
          id: { ...limits, description: "The id." },
          size: { type: "integer", optional: true },
          trace: text,
          payload: { type: "object" },
        },
      }),
    );
    const [described] = describeConfiguration({
      ...config,
      api: { baseUrl: "https://a.example" },
    }).operations;
    const written = normalizeOpenApiDocument({
      openapi: "3.1.0",
      info: { title: "t", version: "1" },
      paths: {
        "/a/{id}.pdf": {
          put: {
            operationId: "op",
            parameters: [
              {
                name: "id",
                in: "path",
                required: true,
                description: "The id.",
                schema: limits,
              },
              {
                name: "page[size]",
                in: "query",
                schema: { type: "integer" },
              },
              { name: "X-Trace", in: "header", required: true, schema: text },
            ],
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { payload: { type: "object" } },
                    required: ["payload"],
                    additionalProperties: false,
                  },
                },
              },
            },
          },
        },
      },
    } as Json).operations[0];
    const { described: template, ...rest } = described ?? {};
    expect(template).toBeDefined();
    expect(rest).toEqual(written);
  });

  it("cannot be asked for by an API description", () => {
    const { operations } = normalizeOpenApiDocument({
      openapi: "3.1.0",
      info: { title: "t", version: "1" },
      paths: {
        "/a": {
          get: {
            operationId: "a",
            described: { query: [{ name: "x", value: "y" }], headers: [] },
            "x-described": { query: [], headers: [["x", "y"]] },
            parameters: [
              { name: "q", in: "query", schema: { type: "string" } },
            ],
          },
        },
      },
    } as Json);
    expect(operations[0]).toBeDefined();
    expect(operations[0]?.described).toBeUndefined();
  });
});

describe("JSON bodies", () => {
  it("replaces an input by its value, of any type", async () => {
    const { call } = await serve(
      one({
        method: "POST",
        path: "/x",
        body: {
          contentType: "application/merge-patch+json",
          json: {
            s: "{s}",
            n: "{n}",
            b: "{b}",
            list: ["{first}", "fixed", "{second}"],
            whole: "{whole}",
            nested: { deep: [{ v: "{v}" }] },
            text: "{{s}}",
            braces: "{}",
            one: 1,
            half: 0.5,
            yes: true,
            nothing: [null],
          },
        },
        inputs: {
          s: text,
          n: { type: "number" },
          b: { type: "boolean", optional: true },
          first: { ...text, optional: true },
          second: { ...text, optional: true },
          whole: { type: "array", items: { type: "object" } },
          v: { schema: { type: ["string", "null"] }, optional: true },
        },
      }),
    );
    const fixed = {
      text: "{s}",
      braces: "{}",
      one: 1,
      half: 0.5,
      yes: true,
      nothing: [null],
    };
    const all = await call("op", {
      body: {
        s: "{n}",
        n: 1.5,
        b: false,
        first: "1",
        second: "2",
        whole: [{ a: { b: 1 } }],
        v: null,
      },
    });
    expect(all.request.headers["content-type"]).toBe(
      "application/merge-patch+json",
    );
    expect(JSON.parse(all.request.body)).toEqual({
      s: "{n}",
      n: 1.5,
      b: false,
      list: ["1", "fixed", "2"],
      whole: [{ a: { b: 1 } }],
      nested: { deep: [{ v: null }] },
      ...fixed,
    });
    const few = await call("op", { body: { s: "", n: 0, whole: [] } });
    expect(JSON.parse(few.request.body)).toEqual({
      s: "",
      n: 0,
      list: ["fixed"],
      whole: [],
      nested: { deep: [{}] },
      ...fixed,
    });
  });

  it("sends a body without inputs, and has no body argument then", async () => {
    const { call, tool } = await serve(
      one({ method: "POST", path: "/rpc", body: { json: { method: "ping" } } }),
    );
    expect(tool("op")?.inputSchema).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });
    expect((await call("op")).request.body).toBe('{"method":"ping"}');
    expect((await call("op", { body: {} })).sent).toEqual([]);
  });

  it("sends the template when every input is left out", async () => {
    const { call, tool } = await serve(
      one({
        method: "POST",
        path: "/x",
        body: { json: { a: "{a}", b: "b" } },
        inputs: { a: { ...text, optional: true } },
      }),
    );
    expect(tool("op")?.inputSchema).not.toHaveProperty("required");
    expect((await call("op")).request.body).toBe('{"b":"b"}');
    expect((await call("op", { body: {} })).request.body).toBe('{"b":"b"}');
  });

  it("refuses an input that is missing under an inherited name", async () => {
    const { call } = await serve(
      one({
        method: "POST",
        path: "/x",
        body: { json: { a: "{constructor}" } },
        inputs: { constructor: { schema: {} } },
      }),
    );
    const { result, sent } = await call("op", { body: {} });
    expect(result.errorCode).toBe("invalid-arguments");
    expect(sent).toEqual([]);
    const given = await call("op", { body: { constructor: 1 } });
    expect(given.request.body).toBe('{"a":1}');
  });

  it("sends no body when there is none", async () => {
    const { call } = await serve(one({ method: "DELETE", path: "/x" }));
    const { request } = await call("op");
    expect(request.method).toBe("DELETE");
    expect(request.body).toBe("");
    expect(request.headers["content-type"]).toBeUndefined();
  });
});

describe("form bodies", () => {
  const form = one({
    method: "POST",
    path: "/x",
    body: {
      form: {
        action: "add",
        name: "{name}",
        tags: "{tags}",
        both: ["fixed", "{extra}"],
        maybe: ["{maybe}"],
      },
    },
    inputs: {
      name: text,
      tags: { type: "array", items: text, optional: true },
      extra: { type: "integer", optional: true },
      maybe: { schema: {}, optional: true },
    },
  });

  it("encodes every value, and repeats a field for a list", async () => {
    const { call } = await serve(form);
    const all = await call("op", {
      body: { name: "a&action=x", tags: ["1", "2"], extra: 3, maybe: true },
    });
    expect(all.request.headers["content-type"]).toBe(
      "application/x-www-form-urlencoded",
    );
    expect(all.request.body).toBe(
      "action=add&name=a%26action%3Dx&tags=1&tags=2&both=fixed&both=3&maybe=true",
    );
    const few = await call("op", { body: { name: "é ü" } });
    expect(few.request.body).toBe("action=add&name=%C3%A9+%C3%BC&both=fixed");
  });

  it.each([
    ["an object", { action: "x" }],
    ["a null", null],
    ["a list in a list", ["a"]],
  ])("refuses %s", async (_name, maybe) => {
    const { call } = await serve(form);
    const { result, sent } = await call("op", { body: { name: "a", maybe } });
    expect(result.errorCode).toBe("invalid-arguments");
    expect(sent).toEqual([]);
  });

  it("refuses an object and an empty list as a whole field", async () => {
    const { call } = await serve(
      one({
        method: "POST",
        path: "/x",
        body: { form: { a: "{a}", action: "add" } },
        inputs: { a: { schema: {} } },
      }),
    );
    for (const a of [{ action: "x" }, []]) {
      const { result, sent } = await call("op", { body: { a } });
      expect(result.errorCode).toBe("invalid-arguments");
      expect(sent).toEqual([]);
    }
  });
});

describe("query and headers", () => {
  it("does not let an object set another parameter", async () => {
    const { call } = await serve(
      one(
        {
          method: "GET",
          path: "/x",
          query: { action: "list", filter: "{filter}", page: "{page}" },
          inputs: {
            filter: { type: "object" },
            page: { ...text, optional: true },
          },
        },
        {},
      ),
    );
    expect((await call("op", { filter: { a: "1" } })).request.url).toBe(
      "/v1/x?action=list&a=1",
    );
    for (const key of ["action", "Action", "action[]", " action", "page"]) {
      const { result, sent } = await call("op", { filter: { [key]: "x" } });
      expect(result.errorCode, key).toBe("invalid-arguments");
      expect(sent).toEqual([]);
    }
  });

  it("percent-encodes a fixed name and value", async () => {
    const { call } = await serve(
      one({ method: "GET", path: "/x", query: { "a b": "it's & é", e: "" } }),
    );
    expect((await call("op")).request.url).toBe(
      "/v1/x?a%20b=it%27s%20%26%20%C3%A9&e=",
    );
  });

  it("lets a header of the call win over the one in api.headers", async () => {
    const { call, tool } = await serve(
      doc(
        {
          fixed: {
            request: {
              method: "GET",
              path: "/x",
              headers: { "x-version": "2", Trace: "{t}" },
              inputs: { t: { ...text, optional: true } },
            },
          },
          plain: { request: { method: "GET", path: "/y" } },
        },
        {
          baseUrl: "https://api.example.com",
          headers: { "X-Version": "1", trace: "default" },
        },
      ),
    );
    expect(tool("fixed")?.inputSchema).toHaveProperty("properties.Trace");
    const given = (await call("fixed", { Trace: "mine" })).request.headers;
    expect(given).toMatchObject({ "x-version": "2", trace: "mine" });
    const left = (await call("fixed")).request.headers;
    expect(left).toMatchObject({ "x-version": "2", trace: "default" });
    const plain = (await call("plain")).request.headers;
    expect(plain).toMatchObject({ "x-version": "1", trace: "default" });
    const broken = await call("fixed", { Trace: "a\r\nX-Injected: 1" });
    expect(broken.result.errorCode).toBe("invalid-arguments");
    expect(broken.sent).toEqual([]);
  });
});

describe("several calls at one path", () => {
  it("makes each a tool of its own", async () => {
    const rpc = (method: string) => ({
      allowWrite: true,
      request: { method: "POST", path: "/rpc", body: { json: { method } } },
    });
    const { runtime, call } = await serve(
      doc({ start: rpc("start"), stop: rpc("stop") }),
    );
    expect(runtime.tools).toHaveLength(2);
    expect((await call("start")).request.body).toBe('{"method":"start"}');
    expect((await call("stop")).request.body).toBe('{"method":"stop"}');
  });
});

describe("reads and writes", () => {
  const remove = (entry: Doc) =>
    one(
      {
        method: "GET",
        path: "/delete",
        query: { id: "{id}" },
        inputs: { id: text },
      },
      entry,
    );

  it("makes a GET with access: write a write in every respect", async () => {
    expect(
      describeConfiguration({
        ...parse(remove({ access: "write" })),
        api: { baseUrl: "https://a.example" },
      }).operations[0]?.isWrite,
    ).toBe(true);
    const hidden = await createRuntime({
      config: parse(remove({ access: "write" })),
    });
    expect(hidden.tools).toEqual([]);

    const { call, tool } = await serve(
      remove({ access: "write", allowWrite: true }),
    );
    expect(tool("op")?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
    expect((await call("op", { id: "1" })).request.url).toBe("/v1/delete?id=1");
  });

  it("does not send such a GET twice after a 401", async () => {
    const send = async (entry: Doc) => {
      const server = await upstream({ status: 401 });
      const config = parse({
        ...remove(entry),
        api: { baseUrl: server.origin },
        http: { allowPrivateNetwork: true },
      });
      const runtime = await createRuntime({
        config,
        credentialProvider: {
          resolve: () => Promise.resolve({ headers: { authorization: "a" } }),
          invalidate: () => Promise.resolve(true),
          secrets: () => [],
        },
      });
      await runtime.callTool("op", { id: "1" });
      return server.requests.length;
    };
    expect(await send({})).toBe(2);
    expect(await send({ access: "write", allowWrite: true })).toBe(1);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE"])(
    "refuses access: read for %s",
    (method) => {
      expect(issuesOf(one({ method, path: "/x" }, { access: "read" }))).toEqual(
        [
          expect.stringMatching(
            /^operations\.op\.access: must not be read with the method/,
          ),
        ],
      );
    },
  );

  it("accepts access: read where it says nothing new", () => {
    expect(
      issuesOf(one({ method: "HEAD", path: "/x" }, { access: "read" })),
    ).toEqual([]);
  });
});

describe("a mistake is named, with its place", () => {
  const get = (more: Doc) => one({ method: "GET", path: "/x", ...more }, {});
  const post = (body: unknown, inputs?: Doc) =>
    one({ method: "POST", path: "/x", body, ...(inputs && { inputs }) });
  const a = { a: text };
  const quotes = /must be written in quotes, as "\{name\}"/;
  const cases: Record<string, [Doc, string, RegExp]> = {
    "no quotes in the query": [
      get({ query: { a: { a: null } }, inputs: a }),
      "query.a",
      quotes,
    ],
    "no quotes in a header": [
      get({ headers: { A: { a: null } }, inputs: a }),
      "headers.A",
      quotes,
    ],
    "no quotes in a JSON body": [
      post({ json: { b: [{ a: null }] } }, a),
      "body.json.b[0]",
      quotes,
    ],
    "no quotes in a form": [
      post({ form: { b: { a: null } } }, a),
      "body.form.b",
      quotes,
    ],
    "text around an input in the query": [
      get({ query: { a: "Hello {a}" }, inputs: a }),
      "query.a",
      /the input \{a\} must be the whole value/,
    ],
    "text around an input in a header": [
      get({ headers: { A: "Bearer {a}" }, inputs: a }),
      "headers.A",
      /the input \{a\} must be the whole value/,
    ],
    "text around an input in a body": [
      post({ json: ["{a} {{b}}"] }, a),
      "body.json[0]",
      /the input \{a\} must be the whole value/,
    ],
    "spaces inside the braces": [
      get({ query: { a: "{ a }" }, inputs: a }),
      "query.a",
      /the input \{a\} must be the whole value/,
    ],
    "an input that is not declared": [
      get({ query: { a: "{b}" } }),
      "query.a",
      /the input \{b\} is not declared/,
    ],
    "a path input that is not declared": [
      get({ path: "/x/{b}" }),
      "path",
      /the input \{b\} is not declared/,
    ],
    "an input that is not used": [get({ inputs: a }), "inputs.a", /not used/],
    "an input used twice": [
      get({ path: "/x/{a}", query: { a: "{a}" }, inputs: a }),
      "inputs.a",
      /is used 2 times/,
    ],
    "an optional path input": [
      get({ path: "/x/{a}", inputs: { a: { ...text, optional: true } } }),
      "inputs.a.optional",
      /always required/,
    ],
    "an optional whole body": [
      post({ json: "{a}" }, { a: { ...text, optional: true } }),
      "body.json",
      /must not be optional/,
    ],
    "a body with GET": [
      get({ body: { json: 1 } }),
      "body",
      /is not sent with GET/,
    ],
    "two bodies": [
      post({ json: 1, form: { a: "b" } }),
      "body",
      /must have only one of json, form, xml and raw/,
    ],
    "no body in body": [post({}), "body", /must have json, form, xml or raw/],
    "an empty JSON body": [
      post({ json: null }),
      "body.json",
      /must have a value/,
    ],
    "an empty form": [post({ form: {} }), "body.form", /at least one field/],
    "an object in a form": [
      post({ form: { a: ["{a}"] } }, { a: { type: "object" } }),
      "body.form.a[0]",
      /cannot carry/,
    ],
    "a media type that is not JSON": [
      post({ json: 1, contentType: "text/plain" }),
      "body.contentType",
      /must be application\/json/,
    ],
    "a media type that is not a form": [
      post({ form: { a: "b" }, contentType: "application/json" }),
      "body.contentType",
      /with form/,
    ],
    "a number JSON cannot carry": [
      post({ json: 2 ** 60 }),
      "body.json",
      /would not be sent as it is written/,
    ],
    "a value that is not JSON": [
      post({ json: [new Date(0)] }),
      "body.json[0]",
      /JSON can hold/,
    ],
    "half a surrogate pair": [
      post({ json: "\ud800" }),
      "body.json",
      /not valid Unicode/,
    ],
    "half a surrogate pair in a name": [
      post({ json: { "\ud800": 1 } }),
      'body.json["\\ud800"]',
      /not valid Unicode/,
    ],
    "half a surrogate pair in the query": [
      get({ query: { a: "\ud800" } }),
      "query.a",
      /not valid Unicode/,
    ],
    "a number in the query": [
      get({ query: { a: 1.1 } }),
      "query.a",
      /write a number, true or false in quotes/,
    ],
    "a number in a form": [
      post({ form: { a: 1 } }),
      "body.form.a",
      /write a number, true or false in quotes/,
    ],
    "a hidden character in a parameter's name": [
      get({ query: { "a\u200b": "b" } }),
      'query["a\u200b"]',
      /not a valid parameter name/,
    ],
    "a header with a line break": [
      get({ headers: { A: "a\nb" } }),
      "headers.A",
      /printable ASCII/,
    ],
    Authorization: [
      get({ headers: { authorization: "x" } }),
      "headers.authorization",
      /credentials section/,
    ],
    "a header of the client": [
      get({ headers: { Host: "x" } }),
      "headers.Host",
      /managed by the HTTP client/,
    ],
    "a header twice": [
      get({ headers: { A: "x", a: "y" } }),
      "headers.a",
      /given twice/,
    ],
    "a header no argument may set": [
      get({ headers: { "X-Forwarded-For": "{a}" }, inputs: a }),
      "",
      /"X-Forwarded-For" is reserved$/,
    ],
    "a path that is not one": [
      get({ path: "https://a.example/x" }),
      "path",
      /must start with one/,
    ],
    "a host in the path": [
      get({ path: "//a.example/x" }),
      "path",
      /must start with one/,
    ],
    "a query in the path": [get({ path: "/x?a=b" }), "path", /under query/],
    "a fragment in the path": [get({ path: "/x#a" }), "path", /fragment/],
    "a dot segment": [get({ path: "/a/%2e%2e/b" }), "", /"\.\." segment/],
    "a space in the path": [get({ path: "/a b" }), "", /RFC 3986/],
    "a brace on its own": [get({ path: "/a{b" }), "", /not part of/],
    "a method there is not": [
      one({ method: "get", path: "/x" }),
      "method",
      /must be one of GET/,
    ],
    "no method": [one({ path: "/x" }), "method", /is required|must be one of/],
    "an input without a type": [
      get({ query: { a: "{a}" }, inputs: { a: {} } }),
      "inputs.a.type",
      /is required, unless schema/,
    ],
    "a type and a schema": [
      get({
        query: { a: "{a}" },
        inputs: { a: { type: "string", schema: {} } },
      }),
      "inputs.a.type",
      /not used with schema/,
    ],
    "a limit of another type": [
      get({ query: { a: "{a}" }, inputs: { a: { ...text, minimum: 1 } } }),
      "inputs.a.minimum",
      /only used with type integer or number/,
    ],
    "an enum of another type": [
      get({ query: { a: "{a}" }, inputs: { a: { ...text, enum: [1] } } }),
      "inputs.a",
      /under enum/,
    ],
    "a pattern that is not one": [
      get({ query: { a: "{a}" }, inputs: { a: { ...text, pattern: "(" } } }),
      "inputs.a",
      /pattern is a regular expression/,
    ],
    "a schema that is not one": [
      get({ query: { a: "{a}" }, inputs: { a: { schema: { type: "text" } } } }),
      "inputs.a.schema",
      /is not a valid JSON Schema/,
    ],
    "a reference in a schema": [
      get({
        query: { a: "{a}" },
        inputs: { a: { schema: { items: { $ref: "#/info" } } } },
      }),
      "inputs.a.schema",
      /must not have a \$ref/,
    ],
    "an input's name": [
      get({ query: { a: "{a b}" }, inputs: { "a b": text } }),
      'inputs["a b"]',
      /must be 1 to 64 letters/,
    ],
  };

  it.each(Object.entries(cases))("%s", (_name, [document, place, message]) => {
    const issues = issuesOf(document);
    expect(issues).toHaveLength(1);
    const at = `operations.op.request${place.startsWith("[") || place === "" ? "" : "."}${place}: `;
    expect(issues[0]).toContain(at);
    expect(issues[0]).toMatch(message);
  });

  it("a body kind there is not", () => {
    expect(issuesOf(post({ multipart: {} }))).toEqual([
      "operations.op.request.body: unknown field 'multipart'",
      "operations.op.request.body: must have json, form, xml or raw",
    ]);
  });

  it("reports a __proto__ key wherever it is", () => {
    const own = (value: unknown) =>
      JSON.parse(`{"__proto__":${JSON.stringify(value)}}`) as Doc;
    for (const document of [
      get({ query: own("a") }),
      get({ headers: own("a") }),
      get({ inputs: own(text) }),
      post({ form: own("a") }),
      post({ json: { a: own(1) } }),
    ]) {
      expect(issuesOf(document).join("\n")).toMatch(
        /__proto__.*is not a valid name/,
      );
    }
  });

  it("stops at a body that is too deep, too large, or contains itself", () => {
    const self: unknown[] = [];
    self.push(self);
    expect(issuesOf(post({ json: self })).join()).toMatch(/nested deeper/);
    expect(
      issuesOf(post({ json: Array.from({ length: 10_001 }, () => 1) })),
    ).toEqual([expect.stringMatching(/more than 10000 values/)]);
  });

  it("never quotes a fixed value", () => {
    const secret = "s3cr3t-value";
    for (const document of [
      get({ headers: { Authorization: secret, A: `${secret}\n` } }),
      get({ query: { a: `${secret}\ud800` } }),
      post({ json: 1, contentType: secret }),
      get({ path: secret }),
      one({ method: secret, path: "/x" }),
    ]) {
      const issues = issuesOf(document);
      expect(issues.length).toBeGreaterThan(0);
      expect(issues.join("\n")).not.toContain(secret);
    }
  });
});

describe("with the rest of the configuration", () => {
  const request = { method: "GET", path: "/x" };

  it.each([
    ["openapi", { openapi: "a.yaml", baseUrl: "https://a.example" }],
    ["mcp", { mcp: { url: "https://a.example", tools: "t", sha256: "a" } }],
    ["graphql", { graphql: { url: "https://a.example/graphql" } }],
  ])("is not used beside api.%s", (key, api) => {
    expect(issuesOf(doc({ op: { request } }, api))).toContainEqual(
      expect.stringMatching(
        `^operations.op.request: is not used with api.${key}: choose one`,
      ),
    );
  });

  it("needs a base URL, a request on every entry, and no document", () => {
    expect(
      issuesOf(
        doc(
          { op: { request }, other: null },
          {
            maxDocumentBytes: 1,
            source: { url: "https://a.example/openapi.json" },
          },
        ),
      ),
    ).toEqual([
      "api.baseUrl: is required",
      expect.stringMatching(/^api\.source: is not used/),
      expect.stringMatching(/^api\.maxDocumentBytes: is not used/),
      expect.stringMatching(/^operations\.other\.request: is required/),
    ]);
  });

  it("keeps the message of a configuration with no request at all", () => {
    expect(
      issuesOf(doc({ a: null }, { baseUrl: "https://a.example" })),
    ).toEqual(["api.openapi: is required"]);
  });

  it("keeps the credential's own header and parameter out of a call", () => {
    const both = (query: string, header: string) => ({
      ...request,
      query: { [query]: "{q}" },
      headers: { [header]: "fixed" },
      inputs: { q: text },
    });
    const api = { baseUrl: "https://a.example" };
    const header = {
      credentials: { type: "header", header: "X-Key", env: "KEY" },
    };
    expect(
      issuesOf(doc({ op: { request: both("q", "x-key") } }, api, header)),
    ).toEqual([
      expect.stringMatching(
        /request\.headers\["x-key"\]: must not be the header named by credentials\.header/,
      ),
    ]);
    const query = {
      credentials: { type: "query", parameter: "api_key", env: "KEY" },
    };
    expect(
      issuesOf(doc({ op: { request: both("Api.Key", "A") } }, api, query)),
    ).toEqual([
      expect.stringMatching(
        /request\.query\["Api\.Key"\]: must not be the query parameter named by/,
      ),
    ]);
  });

  it("moves with INSTANT_MCP_BASE_URL", () => {
    const { api } = parse(doc({ op: { request } }), {
      INSTANT_MCP_BASE_URL: "https://other.example/",
    });
    expect(api).toEqual({ baseUrl: "https://other.example" });
  });

  it("checks a configuration that did not come from the loader", async () => {
    const config = parse(doc({ op: { request } }));
    const operations = new Map([
      ["none", { allowWrite: false }],
      [
        "wrong",
        {
          allowWrite: false,
          request: { method: "GET" as const, path: "/{x}" },
        },
      ],
    ]);
    await expect(
      loadDescribedOperations({ ...config, operations }),
    ).rejects.toMatchObject({
      code: "invalid-catalog",
      issues: [
        'operation "none" has no request',
        'operation "wrong": request.path: the input {x} is not declared under inputs',
      ],
    });
    await expect(
      loadDescribedOperations(
        parse(
          doc({ a: null }, { baseUrl: "https://a.example", openapi: "a.yaml" }),
        ),
      ),
    ).rejects.toThrow(TypeError);
  });

  it("works in search mode and shapes the result", async () => {
    const { runtime } = await serve({
      ...doc({
        op: { description: "Finds.", request, response: { select: ["ok"] } },
      }),
      tools: { mode: "search" },
    });
    const result = await runtime.callTool("call_operation", {
      operation: "op",
    });
    expect(result.body).toMatch(/^\{"ok":true\}\n/);
  });
});

describe("the JSON Schema", () => {
  const matches = new Ajv({ strict: true }).compile(configJsonSchema());

  it("accepts what the loader accepts", () => {
    expect(matches(parseYaml(EXAMPLE)), JSON.stringify(matches.errors)).toBe(
      true,
    );
    const form = one({
      method: "POST",
      path: "/x",
      body: { form: { a: ["{a}", "b"] } },
      inputs: { a: { schema: { type: "string" }, optional: true } },
    });
    expect(matches(form), JSON.stringify(matches.errors)).toBe(true);
    expect(issuesOf(form)).toEqual([]);
  });

  it.each([
    ["an unknown key", { method: "GET", path: "/x", url: "x" }],
    ["another method", { method: "TRACE", path: "/x" }],
    ["a path without a slash", { method: "GET", path: "x" }],
    ["two bodies", { method: "PUT", path: "/", body: { json: 1, form: {} } }],
    [
      "an input without a type",
      { method: "GET", path: "/", inputs: { a: {} } },
    ],
  ])("refuses %s, as the loader does", (_name, request) => {
    expect(matches(one(request))).toBe(false);
    expect(issuesOf(one(request))).not.toEqual([]);
  });
});

describe("the commands", () => {
  const file = (content: string) => {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-described-"));
    dirs.push(dir);
    const path = join(dir, "instant-mcp.yaml");
    writeFileSync(path, content);
    return path;
  };
  const cli = async (...argv: string[]) => {
    let out = "";
    let err = "";
    const code = await run(
      argv,
      { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
      { env: { BILLING_TOKEN: "t" } },
    );
    return { code, out, err };
  };

  it("validate lists the calls", async () => {
    const { code, out, err } = await cli("validate", "-c", file(EXAMPLE));
    expect(err).toBe("");
    expect(code).toBe(0);
    expect(out).toContain("API: HTTP API billing.example.com");
    expect(out).toContain("Description format: Configuration");
    expect(out).toMatch(/addNote +write +POST \/invoices\/\{number\}\/notes/);
    expect(out).toMatch(/listInvoices +read +GET \/invoices /);
  });

  it("validate warns of what it cannot check", async () => {
    const config = file(
      EXAMPLE.replace(
        "description: Adds a note to an invoice.",
        "response: { omit: [a] }",
      ),
    );
    const { code, out } = await cli("validate", "-c", config, "--json");
    expect(code).toBe(0);
    const json = JSON.parse(out) as { warnings: { code: string }[] };
    expect(json.warnings.map((w) => w.code)).toEqual([
      "operation-not-described",
      "response-path-unchecked",
    ]);
    const schema = JSON.parse(
      readFileSync(
        join(__dirname, "../schema/cli-output.v1.schema.json"),
        "utf8",
      ),
    ) as object;
    const valid = new Ajv({ strict: false }).compile(schema);
    expect(valid(json), JSON.stringify(valid.errors)).toBe(true);
  });

  it("refresh, env and serve --manage say what they do not do", async () => {
    const config = file(EXAMPLE);
    const refresh = await cli("refresh", "-c", config);
    expect(refresh.code).toBe(1);
    expect(refresh.err).toContain("there is no description to download");
    const env = await cli("env", "-c", config);
    expect(env.code).toBe(1);
    expect(env.err).toContain("cannot be run from environment variables alone");
    const manage = await cli("serve", "--manage", "-c", config);
    expect(manage.code).toBe(1);
    expect(manage.err).toContain("cannot be served with --manage");
  });
});
