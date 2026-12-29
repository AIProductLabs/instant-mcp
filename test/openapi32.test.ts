// OpenAPI 3.2 (specs/311-openapi-32): one fixture for each addition.
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildToolCatalog, CatalogError } from "../src/catalog/index.js";
import type { OperationPolicy } from "../src/config/index.js";
import { ArgumentValidator } from "../src/executor/arguments.js";
import { ArgumentError, buildRequest } from "../src/executor/request.js";
import { NodeHttpClient } from "../src/executor/node-http-client.js";
import { chooseCredentialScheme } from "../src/init/document.js";
import {
  loadOpenApiBytes,
  normalizeOpenApiDocument,
  parseDocumentText,
  type ApiDescription,
  type NormalizedOperation,
} from "../src/openapi/index.js";
import type { Json } from "../src/openapi/refs.js";

const file = (name: string) =>
  resolve(__dirname, "openapi/fixtures", `${name}.yaml`);
const text = (name: string) => readFileSync(file(name), "utf8");
const load = (name: string, version = "3.2.0") =>
  loadOpenApiBytes(
    Buffer.from(text(name).replace("openapi: 3.2.0", `openapi: ${version}`)),
    "yaml",
  );
const find = (description: ApiDescription, id: string): NormalizedOperation => {
  const found = description.operations.find((op) => op.operationId === id);
  if (found === undefined) throw new Error(`no operation ${id}`);
  return found;
};
const messages = (description: ApiDescription) =>
  description.warnings.map(({ message }) => message);
const catalog = (
  description: ApiDescription,
  operations: Record<string, Partial<OperationPolicy>>,
  credentialParameters: string[] = [],
) =>
  buildToolCatalog({
    description,
    operations: new Map(
      Object.entries(operations).map(([id, policy]) => [
        id,
        { allowWrite: false, ...policy },
      ]),
    ),
    credentialParameters,
  });

describe("a 3.1 document marked 3.2", () => {
  it.each(["form-openapi31", "multipart-openapi31"])(
    "gives the same tools: %s",
    (name) => {
      const source = text(name);
      expect(source).toMatch(/^openapi: "?3\.1\.\d+"?$/m);
      const read = (marked: string) =>
        loadOpenApiBytes(Buffer.from(marked), "yaml");
      const before = read(source);
      const after = read(source.replace(/^openapi: .*$/m, "openapi: 3.2.0"));
      expect(after.format).toBe("OpenAPI 3.2");
      expect(after.operations).toEqual(before.operations);
      expect(after.warnings).toEqual(before.warnings);
      const all = Object.fromEntries(
        before.operations.map((op) => [op.operationId, { allowWrite: true }]),
      );
      expect(Object.keys(all).length).toBeGreaterThan(0);
      expect(catalog(after, all).tools).toEqual(catalog(before, all).tools);
    },
  );
});

describe("QUERY and additionalOperations", () => {
  const description = load("openapi32-methods");

  it("reads QUERY as a read, and every additional method as a write", () => {
    expect(
      description.operations.map((op) => [
        op.method,
        op.operationId,
        op.isWrite,
      ]),
    ).toEqual([
      ["GET", "getFile", false],
      ["QUERY", "searchFile", false],
      ["COPY", "copyFile", true],
      ["PROPFIND", "propfind_files__id", true],
    ]);
    expect(find(description, "searchFile").requestBody?.required).toBe(true);
  });

  it("names each additional method it does not read", () => {
    const shown = messages(description);
    expect(shown).toHaveLength(5);
    for (const [method, why] of [
      ["copy", "upper case"],
      ["POST", 'a field of its own, "post"'],
      ["Query", 'a field of its own, "query"'],
      ["CONNECT", "tunnel"],
      ["BAD METHOD", "upper case"],
    ])
      expect(
        shown.some((m) => m.includes(`"${method}"`) && m.includes(why ?? "")),
        method,
      ).toBe(true);
  });

  it("warns of additionalOperations that is not an object", () => {
    const { operations, warnings } = normalizeOpenApiDocument({
      openapi: "3.2.0",
      info: { title: "t", version: "1" },
      paths: { "/a": { additionalOperations: [] } },
    });
    expect(operations).toEqual([]);
    expect(warnings[0]?.message).toMatch(/"additionalOperations" skipped/);
  });

  it("does not read either field before 3.2", () => {
    expect(
      load("openapi32-methods", "3.1.0").operations.map((op) => op.method),
    ).toEqual(["GET"]);
  });

  it("makes different ids for a method with an underscore and a path", () => {
    const { operations } = normalizeOpenApiDocument({
      openapi: "3.2.0",
      info: { title: "t", version: "1" },
      paths: {
        "/b": { additionalOperations: { X_A: {} } },
        "/a/b": { additionalOperations: { X: {} } },
      },
    });
    expect(new Set(operations.map((op) => op.operationId)).size).toBe(2);
  });

  it("leaves an additional method out without allowWrite", () => {
    const { tools, excluded } = catalog(description, {
      searchFile: {},
      copyFile: {},
    });
    expect(tools.map((tool) => tool.name)).toEqual(["searchFile"]);
    expect(tools[0]?.annotations.readOnlyHint).toBe(true);
    expect(excluded).toEqual([
      { operationId: "copyFile", reason: "write-not-allowed" },
    ]);
  });

  it("offers one as a write that may destroy, or as a read when the operator says so", () => {
    const [write] = catalog(description, {
      copyFile: { allowWrite: true },
    }).tools;
    expect(write?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
    const [read] = catalog(description, {
      propfind_files__id: { access: "read" },
    }).tools;
    expect(read?.annotations.readOnlyHint).toBe(true);
    // What the executor is given: a read may be sent again after a 401.
    expect(read?.operation.isWrite).toBe(false);
  });

  it("refuses access for a method OpenAPI names", () => {
    const post = normalizeOpenApiDocument({
      openapi: "3.2.0",
      info: { title: "t", version: "1" },
      paths: { "/a": { post: { operationId: "create" } } },
    });
    expect(() => catalog(post, { create: { access: "read" } })).toThrow(
      CatalogError,
    );
    expect(() => catalog(post, { create: { access: "read" } })).toThrow(
      /operations\.create\.access is not used for POST/,
    );
  });
});

describe("a method on the wire", () => {
  const servers: ReturnType<typeof createServer>[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
  });

  it.each(["QUERY", "COPY"])("sends %s with its body", async (method) => {
    let seen: { method: string | undefined; body: string } | undefined;
    const server = createServer((req: IncomingMessage, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        seen = { method: req.method, body: Buffer.concat(chunks).toString() };
        res.end("ok");
      });
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    const response = await new NodeHttpClient({
      allowPrivateNetwork: true,
    }).send({
      method,
      url: new URL(`http://127.0.0.1:${port}/a`),
      headers: { "content-type": "application/json" },
      body: new TextEncoder().encode("{}"),
      timeoutMs: 5_000,
      maxResponseBytes: 1_000,
    });
    expect(response.status).toBe(200);
    expect(seen).toEqual({ method, body: "{}" });
  });
});

describe("in: querystring", () => {
  const description = load("openapi32-querystring");
  const url = (
    id: string,
    filter: unknown,
    credentialParameters: string[] = [],
  ) =>
    buildRequest(
      "https://api.example.com",
      find(description, id),
      { query: { filter } },
      {},
      credentialParameters,
    ).url.href;

  it("sends a form of plain values as the whole query", () => {
    expect(url("form", { text: "a b&c", limit: 2 })).toBe(
      "https://api.example.com/form?text=a%20b%26c&limit=2",
    );
  });

  it("does not let a key set the credential", () => {
    expect(() => url("untyped", { API_KEY: "x" }, ["api_key"])).toThrow(
      ArgumentError,
    );
  });

  it("keeps the argument when its name is that of the credential", () => {
    const [tool] = catalog(description, { form: {} }, ["filter"]).tools;
    expect(tool?.inputSchema.required).toEqual(["filter"]);
  });

  const whole = (schema: Json) => {
    const read = normalizeOpenApiDocument({
      openapi: "3.2.0",
      info: { title: "t", version: "1" },
      paths: {
        "/a": {
          get: {
            operationId: "a",
            parameters: [
              {
                name: "filter",
                in: "querystring",
                required: true,
                content: { "application/x-www-form-urlencoded": { schema } },
              },
            ],
          },
        },
      },
    });
    const [tool] = catalog(read, { a: {} }, ["api_key"]).tools;
    if (tool === undefined) throw new Error("no tool");
    return tool;
  };

  it("does not ask for the credential, which the server sends", () => {
    const text = { type: "string" };
    const tool = whole({
      type: "object",
      properties: { api_key: text, q: text },
      required: ["api_key", "q"],
      minProperties: 2,
      dependentRequired: { q: ["api_key"] },
      dependentSchemas: { q: { required: ["api_key"] } },
      allOf: [{ required: ["API_KEY"] }],
      if: { required: ["api_key"] },
      then: { required: ["q"] },
    });
    const filter = tool.inputSchema.properties["filter"];
    expect(JSON.stringify(filter)).not.toMatch(/api_key/i);
    expect(filter).toMatchObject({
      properties: { q: text },
      required: ["q"],
    });
    // The operation the executor checks the arguments with says the same.
    const check = (query: Record<string, unknown>) =>
      new ArgumentValidator().check(tool.operation, { query });
    expect(check({ filter: { q: "x" } }).ok).toBe(true);
    expect(check({ filter: {} }).ok).toBe(false);
    expect(
      buildRequest(
        "https://api.example.com",
        tool.operation,
        { query: { filter: { q: "x" } } },
        {},
        ["api_key"],
      ).url.search,
    ).toBe("?q=x");
  });

  const accepts = (rules: Record<string, Json>, filter: object) =>
    new ArgumentValidator().check(
      whole({
        type: "object",
        properties: { q: { type: "string" } },
        ...rules,
      }).operation,
      { query: { filter } },
    ).ok;

  it("applies what depends on the credential's key, which is always sent", () => {
    for (const rules of [
      { dependentRequired: { api_key: ["q"] } },
      { dependentSchemas: { api_key: { required: ["q"] } } },
      { allOf: [{ dependentRequired: { api_key: ["q"] } }] },
    ]) {
      expect(accepts(rules, {}), JSON.stringify(rules)).toBe(false);
      expect(accepts(rules, { q: "x" }), JSON.stringify(rules)).toBe(true);
    }
  });

  it("does not refuse alternatives that differ only in the credential's value", () => {
    const branch = (value: string): Json => ({
      properties: { api_key: { const: value } },
      required: ["api_key", "q"],
    });
    const rules = { oneOf: [branch("x"), branch("y")] };
    expect(accepts(rules, { q: "x" })).toBe(true);
    expect(accepts(rules, {})).toBe(false);
    const both = { ...rules, anyOf: [{ required: ["q"] }] };
    expect(accepts(both, { q: "x" })).toBe(true);
    expect(accepts(both, {})).toBe(false);
  });

  it("does not count keys, also when no rule names the credential", () => {
    expect(accepts({ minProperties: 2 }, { q: "x" })).toBe(true);
    expect(accepts({ maxProperties: 1 }, { q: "x" })).toBe(true);
  });

  it("leaves to the API what it cannot decide without the credential", () => {
    const key = { properties: { api_key: { const: "x" } } };
    for (const rules of [
      { not: { required: ["api_key"] } },
      { not: key },
      { if: key, then: { required: ["other"] } },
      { enum: [{ api_key: "x", q: "x" }] },
      { if: { required: ["api_key"] }, unevaluatedProperties: false },
    ] as Record<string, Json>[])
      expect(accepts(rules, { q: "x" }), JSON.stringify(rules)).toBe(true);
  });

  it("still checks each key that is given", () => {
    expect(accepts({ additionalProperties: false }, { other: "x" })).toBe(
      false,
    );
    expect(accepts({}, { q: 1 })).toBe(false);
  });

  it("keeps the whole schema when no credential is in the query", () => {
    const filter = find(description, "form").parameters[0]?.schema;
    const [tool] = catalog(description, { form: {} }).tools;
    expect(tool?.operation.parameters[0]?.schema).toEqual(filter);
  });

  it("accepts only an object when the description gives no schema", () => {
    expect(find(description, "untyped").parameters[0]?.schema).toEqual({
      type: "object",
    });
  });

  it("names what it cannot send, and skips an operation that needs it", () => {
    for (const id of ["jsonOptional", "nested", "encoding"])
      expect(find(description, id).parameters, id).toEqual([]);
    const ids = description.operations.map((op) => op.operationId);
    for (const id of ["jsonRequired", "withSchema", "besideQuery"])
      expect(ids).not.toContain(id);
    const shown = messages(description);
    expect(shown).toHaveLength(6);
    for (const [path, why] of [
      ["/json-optional", "optional parameter was ignored"],
      ["/json-required", "skipped"],
      ["/nested", "not an object of plain values"],
      ["/encoding", '"encoding"'],
      ["/with-schema", 'needs "content"'],
      ["/beside-query", "the whole query"],
    ])
      expect(
        shown.some((m) => m.includes(path ?? "") && m.includes(why ?? "")),
        path,
      ).toBe(true);
  });

  it("is an unknown location before 3.2", () => {
    expect(load("openapi32-querystring", "3.1.0").operations).toEqual([]);
  });
});

describe("a sequence of items", () => {
  it("offers the operations and names what is not read", () => {
    const description = load("openapi32-sequences");
    expect(find(description, "sendEvents").requestBody?.raw).toEqual({
      contentTypes: ["application/jsonl"],
    });
    expect(messages(description)).toEqual([
      expect.stringMatching(
        /^GET \/events: "itemSchema" of the answer "text\/event-stream" is not read/,
      ),
      expect.stringMatching(
        /^POST \/events: "itemSchema" of the requestBody "application\/jsonl" is not read/,
      ),
    ]);
  });
});

describe("$self", () => {
  const description = load("openapi32-self");

  it("follows a reference to the document's own address", () => {
    const pet = { type: "object", properties: { name: { type: "string" } } };
    expect(find(description, "absolute").requestBody?.schema).toEqual(pet);
    expect(find(description, "relative").requestBody?.schema).toEqual(pet);
    expect(find(description, "tree").requestBody?.schema).toHaveProperty(
      "$defs.Node",
    );
  });

  it("refuses a reference to any other document", () => {
    expect(description.operations).toHaveLength(3);
    expect(messages(description)).toEqual([
      expect.stringMatching(/^POST \/other skipped: only local "\$ref"/),
    ]);
  });

  it("follows one with a relative $self, and none without it", () => {
    const marked = (self: Json) =>
      normalizeOpenApiDocument({
        ...(parseDocumentText(text("openapi32-self"), "yaml") as object),
        $self: self,
      } as Json).operations.map((op) => op.operationId);
    expect(marked("/v1/openapi.yaml")).toEqual(["relative"]);
    expect(marked(1)).toEqual([]);
    expect(marked("https://[")).toEqual([]);
  });

  it("means nothing before 3.2", () => {
    expect(load("openapi32-self", "3.1.0").operations).toEqual([]);
  });
});

describe("the new security fields", () => {
  const description = load("openapi32-security");

  it("names those that nothing acts on", () => {
    expect(messages(description)).toEqual([
      expect.stringMatching(/^security scheme "old": it is deprecated/),
      expect.stringMatching(
        /^security scheme "device": "oauth2MetadataUrl" is not read/,
      ),
      expect.stringMatching(
        /^security scheme "device": the flow "deviceAuthorization" is not supported/,
      ),
    ]);
  });

  it("reads a scheme named by its address, and the security of an additional method", () => {
    expect(find(description, "listFiles").documentedSecurity).toEqual([
      { headers: ["Authorization"], other: false },
    ]);
    const document = parseDocumentText(text("openapi32-security"), "yaml");
    const choose = (id: string) =>
      chooseCredentialScheme(document, [find(description, id)]);
    expect(choose("listFiles")).toMatchObject({
      ok: true,
      required: true,
      scheme: { name: "device" },
      clientCredentials: { scopes: ["files.read"] },
    });
    expect(choose("copyFiles")).toMatchObject({
      ok: true,
      scheme: { proposal: { type: "header", header: "X-Old-Key" } },
    });
  });
});
