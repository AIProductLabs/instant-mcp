import { describe, expect, it } from "vitest";
import {
  OpenApiLoadError,
  normalizeOpenApiDocument,
} from "../../src/openapi/index.js";
import type { Json } from "../../src/openapi/refs.js";

function doc(
  paths: Record<string, Json>,
  extra: Record<string, Json> = {},
  openapi = "3.1.0",
): Json {
  return { openapi, info: { title: "Test", version: "1" }, paths, ...extra };
}

function loadError(document: Json): OpenApiLoadError {
  try {
    normalizeOpenApiDocument(document);
  } catch (error) {
    expect(error).toBeInstanceOf(OpenApiLoadError);
    return error as OpenApiLoadError;
  }
  throw new Error("expected an OpenApiLoadError");
}

const op = (operationId: string, more: Record<string, Json> = {}): Json => ({
  operationId,
  ...more,
});
const pathParam = (name: string): Json => ({
  name,
  in: "path",
  required: true,
  schema: { type: "string" },
});

describe("normalizeOpenApiDocument: document validation", () => {
  it.each<[string, Json, string]>([
    ["non-object", [], "invalid-document"],
    [
      "missing version",
      { info: { title: "t", version: "1" } },
      "unsupported-version",
    ],
    [
      "swagger 1.2",
      { swagger: "1.2", info: { title: "t", version: "1" } },
      "unsupported-version",
    ],
    [
      "openapi 3.2",
      { openapi: "3.2.0", info: { title: "t", version: "1" } },
      "unsupported-version",
    ],
    [
      "openapi 4",
      { openapi: "4.0.0", info: { title: "t", version: "1" } },
      "unsupported-version",
    ],
    ["missing info", { openapi: "3.1.0" }, "invalid-document"],
    [
      "empty title",
      { openapi: "3.1.0", info: { title: " ", version: "1" } },
      "invalid-document",
    ],
    [
      "paths not object",
      { openapi: "3.1.0", info: { title: "t", version: "1" }, paths: [] },
      "invalid-document",
    ],
    ["relative path", doc({ pets: {} }), "invalid-document"],
  ])("rejects %s", (_name, document, code) => {
    expect(loadError(document).code).toBe(code);
  });

  it("bounds the number of operations", () => {
    const paths: Record<string, Json> = {};
    for (let i = 0; i < 4; i++) paths[`/p${i}`] = { get: op(`op${i}`) };
    expect(() =>
      normalizeOpenApiDocument(doc(paths), { maxOperations: 3 }),
    ).toThrow(/more than 3 operations/);
    expect(
      normalizeOpenApiDocument(doc(paths), { maxOperations: 4 }).operations,
    ).toHaveLength(4);
  });
});

describe("normalizeOpenApiDocument: operations", () => {
  it("flags only GET, HEAD, and OPTIONS as reads", () => {
    const methods = [
      "get",
      "put",
      "post",
      "delete",
      "options",
      "head",
      "patch",
      "trace",
    ];
    const item = Object.fromEntries(methods.map((m) => [m, op(m)]));
    const api = normalizeOpenApiDocument(doc({ "/x": item }));
    expect(
      Object.fromEntries(api.operations.map((o) => [o.method, o.isWrite])),
    ).toEqual({
      GET: false,
      HEAD: false,
      OPTIONS: false,
      PUT: true,
      POST: true,
      DELETE: true,
      PATCH: true,
      TRACE: true,
    });
  });

  it("keeps at most 32 tags of an operation", () => {
    const tags = Array.from({ length: 40 }, (_, i) => `tag-${i}`);
    const { operations } = normalizeOpenApiDocument(
      doc({ "/a": { get: { operationId: "a", tags } } }),
    );
    expect(operations[0]?.tags).toEqual(tags.slice(0, 32));
  });

  it("keeps tags as single lines without duplicates", () => {
    const { operations } = normalizeOpenApiDocument({
      openapi: "3.1.0",
      info: { title: "T", version: "1" },
      paths: {
        "/a": {
          get: {
            operationId: "a",
            tags: ["pets", "pets", "two\nlines", 7, ""],
          },
          post: { operationId: "b", tags: "pets" },
          put: { operationId: "c" },
        },
      },
    });
    expect(operations.map((op) => [op.operationId, op.tags])).toEqual([
      ["a", ["pets", "two lines"]],
      ["c", undefined],
      ["b", undefined],
    ]);
  });

  it("ignores non-method path item keys", () => {
    const api = normalizeOpenApiDocument(
      doc({ "/x": { summary: "s", get: op("a"), "x-ext": op("b") } }),
    );
    expect(api.operations.map((o) => o.operationId)).toEqual(["a"]);
    expect(api.operations[0]?.summary).toBe("s");
  });

  it("accepts operationIds outside the MCP tool-name character set", () => {
    const api = normalizeOpenApiDocument(
      doc({
        "/a": { get: op("repos/list-for-org") },
        "/b": { get: op("has space") },
        "/c": { get: op("x".repeat(512)) },
      }),
    );
    expect(api.operations.map((o) => o.operationId)).toEqual([
      "repos/list-for-org",
      "has space",
      "x".repeat(512),
    ]);
    expect(api.warnings).toEqual([]);
  });

  it("skips operations with invalid operationIds", () => {
    const api = normalizeOpenApiDocument(
      doc({
        "/a": { get: op("") },
        "/b": { get: op("x".repeat(513)) },
        "/c": { get: { operationId: 7 } },
        "/d": { get: op("a\u200Bb") },
        "/e": { get: op("a\nb") },
        "/f": { get: op(" padded ") },
      }),
    );
    expect(api.operations).toEqual([]);
    expect(api.warnings.map((w) => w.code)).toEqual(
      Array(6).fill("invalid-operation-id"),
    );
  });

  it("skips every operation sharing a duplicate operationId", () => {
    const api = normalizeOpenApiDocument(
      doc({
        "/a": { get: op("same"), post: op("other") },
        "/b": { get: op("same") },
      }),
    );
    expect(api.operations.map((o) => o.operationId)).toEqual(["other"]);
    expect(
      api.warnings.filter((w) => w.code === "duplicate-operation-id"),
    ).toHaveLength(2);
  });

  it("lets operation parameters override path-level ones by name and location", () => {
    const api = normalizeOpenApiDocument(
      doc({
        "/x": {
          parameters: [
            { name: "q", in: "query", schema: { type: "string" } },
            { name: "keep", in: "query", schema: { type: "string" } },
          ],
          get: op("a", {
            parameters: [
              {
                name: "q",
                in: "query",
                required: true,
                schema: { type: "integer" },
              },
            ],
          }),
        },
      }),
    );
    expect(api.operations[0]?.parameters).toEqual([
      {
        name: "q",
        in: "query",
        required: true,
        style: "form",
        explode: true,
        schema: { type: "integer" },
      },
      {
        name: "keep",
        in: "query",
        required: false,
        style: "form",
        explode: true,
        schema: { type: "string" },
      },
    ]);
  });

  it.each<[string, Json, string]>([
    [
      "undeclared template variable",
      { "/a/{id}": { get: op("a") } },
      "invalid-operation",
    ],
    [
      "path param not in template",
      { "/a": { get: op("a", { parameters: [pathParam("id")] }) } },
      "invalid-operation",
    ],
    [
      "optional path param",
      {
        "/a/{id}": {
          get: op("a", {
            parameters: [{ name: "id", in: "path", schema: {} }],
          }),
        },
      },
      "invalid-operation",
    ],
    [
      "invalid cookie name",
      {
        "/a": {
          get: op("a", {
            parameters: [{ name: "c;d", in: "cookie", schema: {} }],
          }),
        },
      },
      "invalid-operation",
    ],
    [
      "param with both schema and content",
      {
        "/a": {
          get: op("a", {
            parameters: [
              {
                name: "c",
                in: "query",
                schema: {},
                content: { "application/json": {} },
              },
            ],
          }),
        },
      },
      "invalid-operation",
    ],
    [
      "param without schema",
      { "/a": { get: op("a", { parameters: [{ name: "c", in: "query" }] }) } },
      "invalid-operation",
    ],
    [
      "invalid header name",
      {
        "/a": {
          get: op("a", {
            parameters: [{ name: "Bad Header", in: "header", schema: {} }],
          }),
        },
      },
      "invalid-operation",
    ],
    [
      "control char in param name",
      {
        "/a": {
          get: op("a", {
            parameters: [{ name: "a\u0000b", in: "query", schema: {} }],
          }),
        },
      },
      "invalid-operation",
    ],
    [
      "bidi char in param name",
      {
        "/a": {
          get: op("a", {
            parameters: [{ name: "a\u202Eb", in: "query", schema: {} }],
          }),
        },
      },
      "invalid-operation",
    ],
    [
      "duplicate param",
      {
        "/a": {
          get: op("a", {
            parameters: [
              { name: "q", in: "query", schema: {} },
              { name: "q", in: "query", schema: {} },
            ],
          }),
        },
      },
      "invalid-operation",
    ],
    [
      "required XML body",
      {
        "/a": {
          post: op("a", {
            requestBody: {
              required: true,
              content: { "application/xml": { schema: {} } },
            },
          }),
        },
      },
      "unsupported-construct",
    ],
    [
      "query string in path",
      { "/a?x=1": { get: op("a") } },
      "invalid-operation",
    ],
    [
      "dot-dot segment",
      { "/a/../admin": { get: op("a") } },
      "invalid-operation",
    ],
    ["whitespace in path", { "/a b": { get: op("a") } }, "invalid-operation"],
  ])("skips an operation with %s", (_name, paths, code) => {
    const api = normalizeOpenApiDocument(doc(paths as Record<string, Json>));
    expect(api.operations).toEqual([]);
    expect(api.warnings).toHaveLength(1);
    expect(api.warnings[0]?.code).toBe(code);
  });

  it("ignores an optional non-JSON request body with a warning", () => {
    const api = normalizeOpenApiDocument(
      doc({
        "/a": {
          post: op("a", {
            requestBody: { content: { "multipart/form-data": { schema: {} } } },
          }),
        },
      }),
    );
    expect(api.operations[0]?.requestBody).toBeUndefined();
    expect(api.warnings.map((w) => w.code)).toEqual(["ignored-request-body"]);
  });

  it("drops reserved header parameters so tool arguments cannot set them", () => {
    const headers = [
      "Host",
      "authorization",
      "Content-Type",
      "Cookie",
      "X-Forwarded-For",
      "Proxy-Foo",
      "Transfer-Encoding",
    ];
    const api = normalizeOpenApiDocument(
      doc({
        "/a": {
          get: op("a", {
            parameters: [...headers, "X-Trace"].map((name) => ({
              name,
              in: "header",
              schema: { type: "string" },
            })),
          }),
        },
      }),
    );
    expect(api.operations[0]?.parameters.map((p) => p.name)).toEqual([
      "X-Trace",
    ]);
    expect(api.warnings.map((w) => w.code)).toEqual(
      Array(headers.length).fill("ignored-parameter"),
    );
  });
});

describe("normalizeOpenApiDocument: $ref handling", () => {
  it.each([
    "https://evil.example/schema.json",
    "other.yaml#/components/schemas/X",
    "#anchor",
    "file:///etc/passwd",
  ])("refuses non-local $ref %s", (ref) => {
    const api = normalizeOpenApiDocument(
      doc({
        "/a": {
          get: op("a", {
            parameters: [{ name: "q", in: "query", schema: { $ref: ref } }],
          }),
        },
      }),
    );
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]?.code).toBe("unsupported-construct");
  });

  it("refuses a $ref that walks the prototype chain", () => {
    const api = normalizeOpenApiDocument(
      doc(
        {
          "/a": {
            get: op("a", {
              parameters: [
                {
                  name: "q",
                  in: "query",
                  schema: { $ref: "#/components/constructor" },
                },
              ],
            }),
          },
        },
        { components: {} },
      ),
    );
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]?.message).toMatch(/does not resolve/);
  });

  it.each<[string, string, boolean]>([
    ["the first item", "#/components/x-list/0", true],
    ["the last item", "#/components/x-list/1", true],
    ["an index past the end", "#/components/x-list/2", false],
    ["an index with a leading zero", "#/components/x-list/01", false],
    ["a negative index", "#/components/x-list/-1", false],
    [
      "an array member that is not an index",
      "#/components/x-list/length",
      false,
    ],
  ])("resolves a $ref into an array: %s", (_name, $ref, resolves) => {
    const api = normalizeOpenApiDocument(
      doc(
        {
          "/a": {
            get: op("a", {
              parameters: [{ name: "q", in: "query", schema: { $ref } }],
            }),
          },
        },
        {
          components: { "x-list": [{ type: "string" }, { type: "integer" }] },
        },
      ),
    );
    if (resolves) {
      expect(api.warnings).toEqual([]);
      expect(api.operations).toHaveLength(1);
    } else {
      expect(api.operations).toEqual([]);
      expect(api.warnings[0]?.message).toMatch(/does not resolve/);
    }
  });

  it.each<[string, Json, RegExp]>([
    ["is not an object", "nope", /path item must be an object/],
    [
      "has a $ref that is not a string",
      { $ref: 7 },
      /"\$ref" must be a string/,
    ],
  ])("skips a path item that %s", (_name, pathItem, message) => {
    const api = normalizeOpenApiDocument(
      doc({ "/a": pathItem, "/b": { get: op("b") } }),
    );
    expect(api.operations.map((o) => o.operationId)).toEqual(["b"]);
    expect(api.warnings[0]?.code).toBe("unsupported-construct");
    expect(api.warnings[0]?.message).toMatch(message);
  });

  it("refuses an unresolvable path item $ref", () => {
    const api = normalizeOpenApiDocument(
      doc({ "/a": { $ref: "#/nope" }, "/b": { get: op("b") } }),
    );
    expect(api.operations.map((o) => o.operationId)).toEqual(["b"]);
    expect(api.warnings[0]?.code).toBe("unsupported-construct");
  });

  it("keeps operations defined next to a path item $ref", () => {
    const api = normalizeOpenApiDocument(
      doc(
        {
          "/a": { $ref: "#/components/pathItems/A", get: op("getA") },
        },
        { components: { pathItems: { A: { post: op("postA") } } } },
      ),
    );
    expect(api.operations.map((o) => `${o.method} ${o.operationId}`)).toEqual([
      "GET getA",
      "POST postA",
    ]);
    expect(api.warnings).toEqual([]);
  });

  it("merges path item $ref chains and path-level parameters", () => {
    const api = normalizeOpenApiDocument(
      doc(
        {
          "/a/{id}": {
            $ref: "#/components/pathItems/A",
            parameters: [pathParam("id")],
            delete: op("deleteA"),
          },
        },
        {
          components: {
            pathItems: {
              A: { $ref: "#/components/pathItems/B", put: op("putA") },
              B: { get: op("getA") },
            },
          },
        },
      ),
    );
    expect(api.operations.map((o) => o.operationId)).toEqual([
      "getA",
      "putA",
      "deleteA",
    ]);
    for (const operation of api.operations)
      expect(operation.parameters.map((p) => p.name)).toEqual(["id"]);
    expect(api.warnings).toEqual([]);
  });

  it("warns on operations defined both next to a path item $ref and in its target", () => {
    const api = normalizeOpenApiDocument(
      doc(
        {
          "/a": { $ref: "#/components/pathItems/A", get: op("localGet") },
        },
        {
          components: {
            pathItems: { A: { get: op("refGet"), post: op("postA") } },
          },
        },
      ),
    );
    expect(api.operations.map((o) => o.operationId)).toEqual([
      "localGet",
      "postA",
    ]);
    expect(api.warnings).toHaveLength(1);
    expect(api.warnings[0]?.code).toBe("unsupported-construct");
    expect(api.warnings[0]?.message).toMatch(/"get" is defined both/);
  });

  it("refuses a circular path item $ref chain", () => {
    const api = normalizeOpenApiDocument(
      doc(
        { "/a": { $ref: "#/components/pathItems/A" }, "/b": { get: op("b") } },
        {
          components: {
            pathItems: {
              A: { $ref: "#/components/pathItems/B", get: op("x") },
              B: { $ref: "#/components/pathItems/A" },
            },
          },
        },
      ),
    );
    expect(api.operations.map((o) => o.operationId)).toEqual(["b"]);
    expect(api.warnings[0]?.message).toMatch(/circular/);
  });

  it("resolves JSON Pointer escapes", () => {
    const api = normalizeOpenApiDocument(
      doc(
        {
          "/a": {
            get: op("a", {
              parameters: [
                {
                  name: "q",
                  in: "query",
                  schema: { $ref: "#/components/schemas/a~1b~0c%20d" },
                },
              ],
            }),
          },
        },
        { components: { schemas: { "a/b~c d": { type: "boolean" } } } },
      ),
    );
    expect(api.operations[0]?.parameters[0]?.schema).toEqual({
      type: "boolean",
    });
  });

  it("rejects recursive schemas", () => {
    const api = normalizeOpenApiDocument(
      doc(
        {
          "/a": {
            post: op("a", {
              requestBody: {
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/Node" },
                  },
                },
              },
            }),
          },
        },
        {
          components: {
            schemas: {
              Node: {
                type: "object",
                properties: { next: { $ref: "#/components/schemas/Node" } },
              },
            },
          },
        },
      ),
    );
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]?.message).toMatch(/recursive schema/);
  });

  it("rejects circular reference-object chains", () => {
    const api = normalizeOpenApiDocument(
      doc(
        {
          "/a": {
            get: op("a", {
              parameters: [{ $ref: "#/components/parameters/A" }],
            }),
          },
        },
        {
          components: {
            parameters: {
              A: { $ref: "#/components/parameters/B" },
              B: { $ref: "#/components/parameters/A" },
            },
          },
        },
      ),
    );
    expect(api.warnings[0]?.message).toMatch(/circular/);
  });

  it("bounds exponential schema expansion", () => {
    const schemas: Record<string, Json> = { S0: { type: "string" } };
    for (let i = 1; i <= 20; i++) {
      schemas[`S${i}`] = {
        type: "object",
        properties: {
          a: { $ref: `#/components/schemas/S${i - 1}` },
          b: { $ref: `#/components/schemas/S${i - 1}` },
        },
      };
    }
    const api = normalizeOpenApiDocument(
      doc(
        {
          "/a": {
            post: op("a", {
              requestBody: {
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/S20" },
                  },
                },
              },
            }),
          },
        },
        { components: { schemas } },
      ),
    );
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]?.message).toMatch(/more than 10000 nodes/);
  });

  it("bounds schema depth", () => {
    let schema: Json = { type: "string" };
    for (let i = 0; i < 100; i++) schema = { type: "array", items: schema };
    const api = normalizeOpenApiDocument(
      doc({
        "/a": {
          get: op("a", { parameters: [{ name: "q", in: "query", schema }] }),
        },
      }),
    );
    expect(api.warnings[0]?.message).toMatch(/nesting exceeds/);
  });

  it.each(["$id", "$dynamicRef", "$anchor"])(
    "rejects schemas using %s",
    (keyword) => {
      const api = normalizeOpenApiDocument(
        doc({
          "/a": {
            get: op("a", {
              parameters: [
                { name: "q", in: "query", schema: { [keyword]: "x" } },
              ],
            }),
          },
        }),
      );
      expect(api.warnings[0]?.code).toBe("unsupported-construct");
    },
  );

  it("treats $ref-shaped data inside enum and example as data", () => {
    const schema = {
      type: "object",
      enum: [{ $ref: "#/nope" }],
      example: { $ref: "#/nope" },
    };
    const api = normalizeOpenApiDocument(
      doc({
        "/a": {
          get: op("a", { parameters: [{ name: "q", in: "query", schema }] }),
        },
      }),
    );
    expect(api.operations[0]?.parameters[0]?.schema).toEqual(schema);
  });

  it("keeps $ref siblings in 3.1 and drops them in 3.0", () => {
    const components = { components: { schemas: { S: { type: "string" } } } };
    const paths = (): Record<string, Json> => ({
      "/a": {
        get: op("a", {
          parameters: [
            {
              name: "q",
              in: "query",
              schema: { $ref: "#/components/schemas/S", maxLength: 3 },
            },
          ],
        }),
      },
    });
    expect(
      normalizeOpenApiDocument(doc(paths(), components)).operations[0]
        ?.parameters[0]?.schema,
    ).toEqual({
      maxLength: 3,
      allOf: [{ type: "string" }],
    });
    expect(
      normalizeOpenApiDocument(doc(paths(), components, "3.0.3")).operations[0]
        ?.parameters[0]?.schema,
    ).toEqual({
      type: "string",
    });
  });

  it("converts 3.0 nullable to a JSON Schema type union", () => {
    const schema = { type: "string", enum: ["a"], nullable: true };
    const api = normalizeOpenApiDocument(
      doc(
        {
          "/a": {
            get: op("a", { parameters: [{ name: "q", in: "query", schema }] }),
          },
        },
        {},
        "3.0.0",
      ),
    );
    expect(api.operations[0]?.parameters[0]?.schema).toEqual({
      type: ["string", "null"],
      enum: ["a"],
    });
  });

  it.each<[string, Json, Json]>([
    [
      "typed enum without null",
      { type: "string", enum: ["a"], nullable: true },
      { type: ["string", "null"], enum: ["a"] },
    ],
    [
      "untyped enum without null",
      { enum: ["a"], nullable: true },
      { enum: ["a"] },
    ],
    [
      "enum that already lists null",
      { type: "string", enum: ["a", null], nullable: true },
      { type: ["string", "null"], enum: ["a", null] },
    ],
  ])("keeps enum unchanged for 3.0 nullable: %s", (_, schema, expected) => {
    const api = normalizeOpenApiDocument(
      doc(
        {
          "/a": {
            get: op("a", { parameters: [{ name: "q", in: "query", schema }] }),
          },
        },
        {},
        "3.0.3",
      ),
    );
    expect(api.operations[0]?.parameters[0]?.schema).toEqual(expected);
  });

  it("does not let __proto__ keys change object prototypes", () => {
    const document = JSON.parse(
      JSON.stringify(
        doc({
          "/a": {
            get: op("a", {
              parameters: [
                { name: "q", in: "query", schema: { properties: {} } },
              ],
            }),
          },
        }),
      ).replace(
        '"properties":{}',
        '"properties":{"__proto__":{"type":"string"}}',
      ),
    ) as Json;
    const schema = normalizeOpenApiDocument(document).operations[0]
      ?.parameters[0]?.schema as { properties: object };
    expect(Object.getPrototypeOf(schema.properties)).toBe(Object.prototype);
    expect(Object.hasOwn(schema.properties, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>)["type"]).toBeUndefined();
  });
});

describe("normalizeOpenApiDocument: metadata sanitization", () => {
  it("strips control and bidi characters and bounds length", () => {
    const api = normalizeOpenApiDocument(
      doc({
        "/a": {
          get: op("a", {
            summary: "List\u0007 pets\u202E evil\nsecond line",
            description: `ok\u0000\r\n\r\n\r\n\r\nmore\u200B${"x".repeat(5000)}`,
          }),
        },
      }),
    );
    const operation = api.operations[0];
    expect(operation?.summary).toBe("List pets evil second line");
    expect(operation?.description?.startsWith("ok\n\nmore")).toBe(true);
    expect(Array.from(operation?.description ?? "")).toHaveLength(4096);
    expect(operation?.description?.endsWith("\u2026")).toBe(true);
  });

  it("strips Unicode tag characters from every text and refuses them in names", () => {
    const tag = "\u{E0041}";
    const query = (name: string) => ({
      name,
      in: "query",
      description: `Page${tag} size`,
      schema: {
        type: "object",
        title: `T${tag}itle`,
        properties: { a: { type: "string", description: `in${tag}ner` } },
      },
    });
    const api = normalizeOpenApiDocument(
      doc({
        "/a": {
          get: op("a", {
            summary: `List${tag} pets`,
            description: `All${tag} pets`,
            parameters: [query("size")],
          }),
        },
        "/b": { get: op(`b${tag}`) },
        "/c": { get: op("c", { parameters: [query(`size${tag}`)] }) },
      }),
    );
    expect(api.operations.map((o) => o.operationId)).toEqual(["a"]);
    expect(api.operations[0]).toMatchObject({
      summary: "List pets",
      description: "All pets",
    });
    expect(JSON.stringify(api)).toContain("inner");
    expect(JSON.stringify(api)).not.toContain(tag);
  });

  it("drops blank and non-string descriptions", () => {
    const api = normalizeOpenApiDocument(
      doc({ "/a": { get: op("a", { summary: " \u200B ", description: 42 }) } }),
    );
    expect(api.operations[0]).not.toHaveProperty("summary");
    expect(api.operations[0]).not.toHaveProperty("description");
  });

  it("sanitizes untrusted text echoed into warnings", () => {
    const api = normalizeOpenApiDocument(
      doc({ "/a": { get: op("bad\u202Eid") } }),
    );
    expect(api.warnings[0]?.message).not.toMatch(/\u202E/);
  });
});

const querySchema = (schema: Json, openapi = "3.1.0") =>
  normalizeOpenApiDocument(
    doc(
      {
        "/a": {
          get: op("a", { parameters: [{ name: "q", in: "query", schema }] }),
        },
      },
      {},
      openapi,
    ),
  );

describe("normalizeOpenApiDocument: malformed operations", () => {
  const body = (requestBody: Json): Json =>
    ({ operationId: "bad", requestBody }) as Json;

  it.each<[string, Json, RegExp]>([
    ["is not an object", "nope", /operation must be an object/],
    [
      "has parameters that are not a list",
      op("bad", { parameters: { name: "q", in: "query" } }),
      /"parameters" must be an array/,
    ],
    [
      "has a parameter that is not an object",
      op("bad", { parameters: ["q"] }),
      /each parameter needs string "name" and "in"/,
    ],
    [
      "has a parameter without a string name",
      op("bad", { parameters: [{ name: 7, in: "query" }] }),
      /each parameter needs string "name" and "in"/,
    ],
    [
      "has a parameter in an unknown location",
      op("bad", { parameters: [{ name: "q", in: "body", schema: {} }] }),
      /unknown location/,
    ],
    [
      "has a request body without content",
      body({ required: true }),
      /requestBody needs a "content" object/,
    ],
    [
      "has a request body that is not an object",
      body("nope"),
      /requestBody needs a "content" object/,
    ],
    [
      "has a JSON media type that is not an object",
      body({ content: { "application/json": "nope" } }),
      /media type must be an object/,
    ],
  ])("skips an operation that %s", (_name, operation, message) => {
    const api = normalizeOpenApiDocument(
      doc({ "/a": { post: operation, get: op("good") } }),
    );
    expect(api.operations.map((o) => o.operationId)).toEqual(["good"]);
    expect(api.warnings).toHaveLength(1);
    expect(api.warnings[0]?.code).toBe("invalid-operation");
    expect(api.warnings[0]?.message).toMatch(message);
  });
});

describe("normalizeOpenApiDocument: review fixes", () => {
  it.each(["3.0.3", "3.1.0"])(
    "keeps boolean additionalProperties in %s",
    (openapi) => {
      const schema = { type: "object", additionalProperties: false };
      const api = querySchema(schema, openapi);
      expect(api.warnings).toEqual([]);
      expect(api.operations[0]?.parameters[0]?.schema).toEqual(schema);
    },
  );

  it("keeps standalone boolean schemas in 3.1", () => {
    const schema = { type: "array", items: true };
    const api = querySchema(schema);
    expect(api.warnings).toEqual([]);
    expect(api.operations[0]?.parameters[0]?.schema).toEqual(schema);
  });

  it.each<[string, Json, string, RegExp]>([
    ["a schema that is not an object", "string", "3.1.0", /schema must be/],
    [
      "a subschema that is not an object",
      { type: "array", items: 3 },
      "3.1.0",
      /schema must be an object/,
    ],
    [
      "3.0 nullable next to a type list",
      { type: ["string", "integer"], nullable: true },
      "3.0.3",
      /"nullable" with non-string "type"/,
    ],
  ])("rejects %s", (_name, schema, openapi, message) => {
    const api = querySchema(schema, openapi);
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]?.message).toMatch(message);
  });

  it("still rejects standalone boolean schemas in 3.0", () => {
    const api = querySchema({ type: "array", items: true }, "3.0.3");
    expect(api.warnings[0]?.message).toMatch(/boolean schemas/);
  });

  it("converts 3.0 boolean exclusive bounds to JSON Schema bounds", () => {
    const api = querySchema(
      {
        type: "number",
        minimum: 0,
        exclusiveMinimum: true,
        maximum: 10,
        exclusiveMaximum: false,
      },
      "3.0.3",
    );
    expect(api.operations[0]?.parameters[0]?.schema).toEqual({
      type: "number",
      exclusiveMinimum: 0,
      maximum: 10,
    });
  });

  it("keeps numeric exclusive bounds in 3.1", () => {
    const schema = { type: "number", exclusiveMinimum: 0 };
    expect(querySchema(schema).operations[0]?.parameters[0]?.schema).toEqual(
      schema,
    );
  });

  it("charges copied enum data to the per-schema node budget", () => {
    const api = querySchema({
      type: "string",
      enum: Array.from({ length: 20_000 }, (_, i) => `v${i}`),
    });
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]?.message).toMatch(/more than 10000 nodes/);
  });

  it("bounds total schema expansion across the document", () => {
    const enumValues = Array.from({ length: 900 }, (_, i) => i);
    // Each operation stays under the per-schema limit; together they do not.
    const parameters = [{ $ref: "#/components/parameters/P" }];
    const paths: Record<string, Json> = {};
    for (let i = 0; i < 2000; i++)
      paths[`/p${i}`] = { get: op(`op${i}`, { parameters }) };
    const error = loadError(
      doc(paths, {
        components: {
          parameters: {
            P: {
              name: "q",
              in: "query",
              schema: { type: "integer", enum: enumValues },
            },
          },
        },
      }),
    );
    expect(error.code).toBe("limit-exceeded");
  });

  it("sanitizes schema titles and descriptions at every level", () => {
    const api = querySchema({
      type: "object",
      title: "T‮itle\nx",
      description: "d\u0007esc",
      $comment: "​",
      properties: { a: { type: "string", description: "in‮ner" } },
      default: { description: "lit‮eral" },
    });
    expect(api.operations[0]?.parameters[0]?.schema).toEqual({
      type: "object",
      title: "Title x",
      description: "desc",
      properties: { a: { type: "string", description: "inner" } },
      default: { description: "lit‮eral" },
    });
  });

  it("skips operations whose schema property names have control characters", () => {
    const api = querySchema({
      type: "object",
      properties: { "a‮b": { type: "string" } },
    });
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]?.code).toBe("unsupported-construct");
  });

  it("ignores specification extensions in the Paths Object", () => {
    const api = normalizeOpenApiDocument(
      doc({ "x-owner": "team", "/a": { get: op("a") } }),
    );
    expect(api.operations.map((o) => o.operationId)).toEqual(["a"]);
  });

  it("counts duplicate operationIds on operations skipped for other reasons", () => {
    const api = normalizeOpenApiDocument(
      doc({
        "/a": {
          get: op("same"),
          post: op("same", {
            parameters: [{ name: "c", in: "nowhere", schema: {} }],
          }),
        },
      }),
    );
    expect(api.operations).toEqual([]);
    expect(api.warnings.map((w) => w.code).sort()).toEqual([
      "duplicate-operation-id",
      "invalid-operation",
    ]);
  });

  it.each<[string, Json]>([
    ["allOf", {}],
    ["anyOf", "x"],
    ["properties", []],
  ])("skips the operation when %s is malformed", (keyword, value) => {
    const api = normalizeOpenApiDocument(
      doc(
        {
          "/a": {
            get: op("a", {
              parameters: [
                {
                  name: "q",
                  in: "query",
                  schema: { $ref: "#/components/schemas/S", [keyword]: value },
                },
              ],
            }),
          },
          "/b": { get: op("b") },
        },
        { components: { schemas: { S: { type: "string" } } } },
      ),
    );
    expect(api.operations.map((o) => o.operationId)).toEqual(["b"]);
    expect(api.warnings[0]?.code).toBe("unsupported-construct");
  });
});

describe("normalizeOpenApiDocument: warning formatting", () => {
  it.each<[string, Json]>([
    ["object without coercion methods", { toString: null, valueOf: null }],
    ["array", [{ toString: null }]],
    ["number", 42],
    ["null", null],
  ])("reports a %s operationId as a warning", (_, operationId) => {
    const api = normalizeOpenApiDocument(
      doc({ "/a": { get: { operationId } }, "/b": { get: op("b") } }),
    );
    expect(api.operations.map((o) => o.operationId)).toEqual(["b"]);
    expect(api.warnings[0]?.code).toBe("invalid-operation-id");
  });
});

describe("normalizeOpenApiDocument: parameter style and explode", () => {
  const withParams = (parameters: Json[]): Json =>
    doc({ "/items/{id}": { get: op("getItem", { parameters }) } });
  const idParam: Json = { ...(pathParam("id") as object) };

  it("fills in the OpenAPI defaults per location", () => {
    const api = normalizeOpenApiDocument(
      withParams([
        idParam,
        { name: "tags", in: "query", schema: { type: "array" } },
        { name: "X-Trace", in: "header", schema: { type: "string" } },
      ]),
    );
    expect(
      api.operations[0]?.parameters.map((p) => [p.name, p.style, p.explode]),
    ).toEqual([
      ["id", "simple", false],
      ["tags", "form", true],
      ["X-Trace", "simple", false],
    ]);
  });

  it("keeps an explicit explode setting", () => {
    const api = normalizeOpenApiDocument(
      withParams([
        { ...(idParam as object), explode: true },
        {
          name: "tags",
          in: "query",
          style: "form",
          explode: false,
          schema: { type: "array" },
        },
      ]),
    );
    expect(
      api.operations[0]?.parameters.map((p) => [p.name, p.style, p.explode]),
    ).toEqual([
      ["id", "simple", true],
      ["tags", "form", false],
    ]);
  });

  const list: Json = { type: "array", items: { type: "string" } };
  const object: Json = {
    type: "object",
    properties: { a: { type: "string" } },
  };
  const text: Json = { type: "string" };

  it.each<[string, string, Json, Json, boolean]>([
    ["query", "deepObject", {}, object, true],
    ["query", "deepObject", { explode: true }, object, true],
    ["query", "spaceDelimited", {}, list, false],
    ["query", "pipeDelimited", { explode: false }, list, false],
    ["query", "pipeDelimited", {}, object, false],
    ["query", "pipeDelimited", {}, {}, false],
    ["cookie", "form", {}, text, true],
    ["cookie", "form", { explode: false }, list, false],
  ])(
    "reads a %s parameter with style %s, %j",
    (where, style, more, schema, explode) => {
      const api = normalizeOpenApiDocument(
        withParams([
          idParam,
          { name: "p", in: where, style, schema, ...(more as object) },
        ]),
      );
      expect(api.warnings).toEqual([]);
      expect(api.operations[0]?.parameters[1]).toEqual({
        name: "p",
        in: where,
        required: false,
        style,
        explode,
        schema,
      });
    },
  );

  it.each(["label", "matrix"])(
    "reads a path parameter with style %s",
    (style) => {
      const api = normalizeOpenApiDocument(
        withParams([{ ...(idParam as object), style }]),
      );
      expect(api.warnings).toEqual([]);
      expect(api.operations[0]?.parameters[0]).toMatchObject({
        style,
        explode: false,
      });
    },
  );

  it.each<[string, string, Json]>([
    [
      "query",
      'only "form", "spaceDelimited"',
      { style: "made-up", schema: list },
    ],
    ["query", "uses style", { style: "matrix", schema: list }],
    // The name the conversion from Swagger 2.0 uses is not one of OpenAPI's.
    ["query", "uses style", { style: "tabDelimited", schema: list }],
    ["header", 'only "simple" is', { style: "form", schema: list }],
    ["cookie", 'only "form" is', { style: "simple", schema: text }],
    [
      "query",
      "not defined",
      { style: "deepObject", explode: false, schema: object },
    ],
    ["query", "an object of plain", { style: "deepObject", schema: list }],
    ["query", "an object of plain", { style: "deepObject", schema: text }],
    [
      "query",
      "an object of plain",
      {
        style: "deepObject",
        schema: { type: "object", properties: { a: list } },
      },
    ],
    [
      "query",
      "not defined",
      { style: "pipeDelimited", explode: true, schema: list },
    ],
    ["query", "a list or an object", { style: "spaceDelimited", schema: text }],
    [
      "query",
      "a list or an object",
      { style: "spaceDelimited", schema: { type: "array", items: list } },
    ],
    ["cookie", "no defined form in a cookie", { schema: list }],
    ["cookie", "no defined form in a cookie", { schema: object }],
    [
      "cookie",
      "no defined form",
      { explode: false, schema: { type: "array", items: object } },
    ],
    ["query", "only JSON", { content: { "text/plain": { schema: text } } }],
    ["query", "exactly one media type", { content: {} }],
    [
      "query",
      "exactly one media type",
      { content: { "application/json": {}, "text/plain": {} } },
    ],
  ])(
    "leaves out an optional %s parameter: %s, and skips an operation that requires it",
    (where, reason, more) => {
      const read = (required: boolean) =>
        normalizeOpenApiDocument(
          withParams([
            idParam,
            { name: "p", in: where, required, ...(more as object) },
          ]),
        );
      const left = read(false);
      expect(left.operations[0]?.parameters.map((p) => p.name)).toEqual(["id"]);
      const skipped = read(true);
      expect(skipped.operations).toEqual([]);
      for (const { warnings } of [left, skipped]) {
        expect(warnings).toEqual([
          expect.objectContaining({
            code: "unsupported-parameter-style",
            operation: "GET /items/{id}",
          }),
        ]);
        expect(warnings[0]?.message).toContain(reason);
      }
    },
  );

  it("offers only the kinds of value a style defines, and says so", () => {
    const api = normalizeOpenApiDocument(
      withParams([
        idParam,
        {
          name: "created",
          in: "query",
          style: "deepObject",
          schema: { anyOf: [object, { type: "integer" }] },
        },
      ]),
    );
    expect(api.operations[0]?.parameters[1]?.schema).toEqual({
      anyOf: [object],
    });
    expect(api.warnings).toEqual([
      expect.objectContaining({ code: "unsupported-parameter-style" }),
    ]);
    expect(api.warnings[0]?.message).toContain("offered without");
  });

  it.each([
    "application/json",
    "application/json; charset=utf-8",
    "application/vnd.api+json",
  ])("reads a parameter described with content %s", (type) => {
    const api = normalizeOpenApiDocument(
      withParams([
        idParam,
        {
          name: "filter",
          in: "query",
          content: { [type]: { schema: object } },
        },
        { name: "any", in: "query", content: { [type]: {} } },
      ]),
    );
    expect(api.warnings).toEqual([]);
    expect(api.operations[0]?.parameters.slice(1)).toMatchObject([
      { name: "filter", content: type, schema: object },
      { name: "any", content: type, schema: {} },
    ]);
  });

  it.each(["a/b", "a..b", "a b"])(
    "skips an operation whose matrix parameter is named %s",
    (name) => {
      const api = normalizeOpenApiDocument(
        doc({
          [`/items/{${name}}`]: {
            get: op("a", {
              parameters: [{ ...(pathParam(name) as object), style: "matrix" }],
            }),
          },
        }),
      );
      expect(api.operations).toEqual([]);
    },
  );

  it.each([
    ["style", 5],
    ["explode", "yes"],
  ])("skips the operation when %s has the wrong type", (key, value) => {
    const api = normalizeOpenApiDocument(
      withParams([{ ...(idParam as object), [key]: value }]),
    );
    expect(api.operations).toEqual([]);
    expect(api.warnings).toEqual([
      expect.objectContaining({ code: "invalid-operation" }),
    ]);
  });
});
