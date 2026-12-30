import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { RuntimeConfig } from "../../src/config/index.js";
import {
  chooseCredentialScheme,
  firstAbsoluteServer,
  readSecuritySchemes,
} from "../../src/init/index.js";
import {
  OpenApiFileSource,
  OpenApiLoadError,
  detectFormat,
  normalizeOpenApiDocument,
  openApi3View,
  parseDocumentText,
} from "../../src/openapi/index.js";
import type { Json } from "../../src/openapi/refs.js";
import { createRuntime } from "../../src/runtime/index.js";
import { httpSettings, startServer } from "../executor/helpers.js";

const fixture = (name: string) => resolve(__dirname, "fixtures", name);
const SMALL = fixture("swagger2-small.yaml");
const SMALL_AS_3 = fixture("swagger2-small.openapi3.yaml");
const PUBLISHED = fixture("swagger2-petstore-published.json");

function doc(paths: Record<string, Json>, extra: Record<string, Json> = {}) {
  return {
    swagger: "2.0",
    info: { title: "Test", version: "1" },
    paths,
    ...extra,
  };
}

const load = (paths: Record<string, Json>, extra?: Record<string, Json>) =>
  normalizeOpenApiDocument(doc(paths, extra));

describe("Swagger 2.0: detection", () => {
  it("reports the format of each kind of document", () => {
    expect(load({}).format).toBe("Swagger 2.0");
    expect(
      normalizeOpenApiDocument({
        openapi: "3.0.3",
        info: { title: "t", version: "1" },
      }).format,
    ).toBe("OpenAPI 3.0");
    expect(
      normalizeOpenApiDocument({
        openapi: "3.1.0",
        info: { title: "t", version: "1" },
      }).format,
    ).toBe("OpenAPI 3.1");
  });

  it("accepts the unquoted YAML form, which is the number 2", () => {
    const document = parseDocumentText(
      "swagger: 2.0\ninfo: {title: t, version: '1'}\npaths: {}\n",
      "yaml",
    );
    expect(detectFormat(document)).toBe("Swagger 2.0");
    expect(normalizeOpenApiDocument(document).format).toBe("Swagger 2.0");
  });

  it("rejects other Swagger versions", () => {
    for (const swagger of ["1.2", "2.1", 3, true]) {
      let error: unknown;
      try {
        normalizeOpenApiDocument({
          swagger,
          info: { title: "t", version: "1" },
        });
      } catch (e) {
        error = e;
      }
      expect(error).toBeInstanceOf(OpenApiLoadError);
      expect((error as OpenApiLoadError).code).toBe("unsupported-version");
      expect((error as OpenApiLoadError).message).toContain("Swagger version");
    }
  });

  it("reads a document with an openapi version as OpenAPI", () => {
    expect(detectFormat({ openapi: "3.1.0", swagger: "2.0" } as Json)).toBe(
      "OpenAPI 3.1",
    );
  });
});

describe("Swagger 2.0: the same operations as the OpenAPI 3 form", () => {
  it("normalizes the small fixture to what its 3.0 twin gives", async () => {
    const two = await new OpenApiFileSource(SMALL).load();
    const three = await new OpenApiFileSource(SMALL_AS_3).load();
    expect(two.format).toBe("Swagger 2.0");
    expect(two.warnings).toEqual([]);
    expect(three.warnings).toEqual([]);
    expect(two.operations.map((op) => op.operationId)).toEqual([
      "listOrders",
      "createOrder",
      "getOrder",
      "updateOrder",
    ]);
    expect(two.operations).toEqual(three.operations);
    expect({ ...two, format: three.format }).toEqual(three);
  });

  it("sends the same requests as its 3.0 twin", async () => {
    const upstream = await startServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end("{}");
    });
    try {
      const requestsFor = async (openapi: string) => {
        const config: RuntimeConfig = {
          version: 1,
          source: "/test/config.yaml",
          api: { openapi, baseUrl: `${upstream.origin}/v2` },
          operations: new Map([
            ["listOrders", { allowWrite: false }],
            ["getOrder", { allowWrite: false }],
            ["createOrder", { allowWrite: true }],
            ["updateOrder", { allowWrite: true }],
          ]),
          http: httpSettings({ allowPrivateNetwork: true }),
          server: { transport: "stdio", host: "127.0.0.1", port: 3000 },
        };
        const runtime = await createRuntime({ config });
        const start = upstream.requests.length;
        const calls: [string, Record<string, unknown>][] = [
          [
            "listOrders",
            {
              status: ["open", "shipped"],
              fields: ["id", "note"],
              limit: 5,
              "X-Request-Id": "r-1",
            },
          ],
          ["getOrder", { orderId: 7 }],
          [
            "createOrder",
            { body: { items: [{ sku: "a b", quantity: 2 }], note: "n" } },
          ],
          ["updateOrder", { orderId: 7, body: { note: "later" } }],
        ];
        for (const [name, args] of calls) {
          const result = await runtime.callTool(name, args);
          expect(result.ok, result.body).toBe(true);
        }
        return {
          tools: runtime.tools,
          requests: upstream.requests.slice(start).map((r) => ({
            method: r.method,
            url: r.url,
            body: r.body,
            contentType: r.headers["content-type"],
            requestId: r.headers["x-request-id"],
          })),
        };
      };
      const two = await requestsFor(SMALL);
      const three = await requestsFor(SMALL_AS_3);
      expect(two.tools).toEqual(three.tools);
      expect(two.requests).toEqual(three.requests);
      expect(two.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
        "GET /v2/orders?status=open&status=shipped&fields=id,note&limit=5",
        "GET /v2/orders/7",
        "POST /v2/orders",
        "PATCH /v2/orders/7",
      ]);
      expect(two.requests[2]?.contentType).toBe("application/json");
      expect(JSON.parse(two.requests[2]?.body ?? "")).toEqual({
        items: [{ sku: "a b", quantity: 2 }],
        note: "n",
      });
    } finally {
      await upstream.close();
    }
  });

  it("loads a published Swagger 2.0 document", async () => {
    const api = await new OpenApiFileSource(PUBLISHED).load();
    expect(api.format).toBe("Swagger 2.0");
    expect(api.title).toBe("Swagger Petstore");
    expect(api.operations).toHaveLength(20);
    const byId = new Map(api.operations.map((op) => [op.operationId, op]));
    // `collectionFormat: multi` repeats the name.
    expect(byId.get("findPetsByStatus")?.parameters[0]).toMatchObject({
      name: "status",
      in: "query",
      required: true,
      explode: true,
      schema: { type: "array", items: { type: "string" } },
    });
    // A `body` parameter with `$ref` into `definitions`, inlined.
    expect(byId.get("addPet")?.requestBody).toMatchObject({
      required: true,
      contentType: "application/json",
      schema: { type: "object", required: ["name", "photoUrls"] },
    });
    expect(byId.get("deletePet")?.parameters.map((p) => p.name)).toEqual([
      "api_key",
      "petId",
    ]);
    expect(byId.get("uploadFile")?.requestBody).toMatchObject({
      required: false,
      contentType: "multipart/form-data",
      form: [
        { name: "additionalMetadata", part: { text: {} } },
        { name: "file", part: { file: { contentTypes: [] } } },
      ],
    });
    expect(byId.get("updatePetWithForm")?.requestBody).toMatchObject({
      required: false,
      contentType: "application/x-www-form-urlencoded",
      form: [{ name: "name" }, { name: "status" }],
    });
    expect(api.warnings).toEqual([]);
  });
});

describe("Swagger 2.0: parameters", () => {
  const arrayParam = (more: Record<string, Json>): Json => ({
    name: "ids",
    in: "query",
    type: "array",
    items: { type: "integer" },
    ...more,
  });
  const get = (parameters: Json[]): Record<string, Json> => ({
    "/x": { get: { operationId: "x", parameters } },
  });

  it("moves the inline schema keywords into a schema", () => {
    const api = load(
      get([
        {
          name: "q",
          in: "query",
          required: true,
          description: "Search text",
          type: "string",
          minLength: 1,
          maxLength: 40,
          pattern: "^\\w+$",
          enum: ["a", "b"],
          default: "a",
          allowEmptyValue: true,
        },
      ]),
    );
    expect(api.operations[0]?.parameters).toEqual([
      {
        name: "q",
        in: "query",
        required: true,
        description: "Search text",
        style: "form",
        explode: true,
        schema: {
          type: "string",
          minLength: 1,
          maxLength: 40,
          pattern: "^\\w+$",
          enum: ["a", "b"],
          default: "a",
        },
      },
    ]);
  });

  it.each<[string | undefined, boolean]>([
    [undefined, false],
    ["csv", false],
    ["multi", true],
  ])("maps collectionFormat %s to explode %s", (collectionFormat, explode) => {
    const api = load(
      get([
        arrayParam(collectionFormat === undefined ? {} : { collectionFormat }),
      ]),
    );
    expect(api.warnings).toEqual([]);
    expect(api.operations[0]?.parameters[0]).toMatchObject({
      style: "form",
      explode,
      schema: { type: "array", items: { type: "integer" } },
    });
  });

  it.each([
    ["ssv", "spaceDelimited"],
    ["tsv", "tabDelimited"],
    ["pipes", "pipeDelimited"],
  ])("maps collectionFormat %s to style %s", (collectionFormat, style) => {
    const api = load(get([arrayParam({ collectionFormat, required: true })]));
    expect(api.warnings).toEqual([]);
    expect(api.operations[0]?.parameters[0]).toMatchObject({
      style,
      explode: false,
      schema: { type: "array", items: { type: "integer" } },
    });
  });

  it.each(["ssv", "tsv", "pipes", "multi"])(
    "refuses collectionFormat %s in a header",
    (collectionFormat) => {
      const api = load(get([arrayParam({ collectionFormat, in: "header" })]));
      expect(api.operations[0]?.parameters).toEqual([]);
      expect(api.warnings[0]?.message).toContain('only "csv" is supported');
    },
  );

  it("has no cookie parameters", () => {
    const api = load(get([arrayParam({ in: "cookie", required: true })]));
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]?.message).toContain('unknown location "cookie"');
  });

  it.each(["other", "PIPES"])(
    "drops an optional parameter with collectionFormat %s, with a warning",
    (collectionFormat) => {
      const api = load(get([arrayParam({ collectionFormat })]));
      expect(api.operations[0]?.parameters).toEqual([]);
      expect(api.warnings).toHaveLength(1);
      expect(api.warnings[0]).toMatchObject({
        code: "unsupported-parameter-style",
        operation: "GET /x",
      });
      expect(api.warnings[0]?.message).toContain(
        `collectionFormat "${collectionFormat}"`,
      );
    },
  );

  it("skips the operation when such a parameter is required", () => {
    const api = load(
      get([arrayParam({ collectionFormat: "other", required: true })]),
    );
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]).toMatchObject({
      code: "unsupported-parameter-style",
      operation: "GET /x",
    });
  });

  it("allows only csv in a path or header", () => {
    const api = load({
      "/a/{ids}": {
        get: {
          operationId: "a",
          parameters: [arrayParam({ in: "path", required: true })],
        },
      },
      "/b/{ids}": {
        get: {
          operationId: "b",
          parameters: [
            arrayParam({
              in: "path",
              required: true,
              collectionFormat: "multi",
            }),
          ],
        },
      },
    });
    expect(api.operations.map((op) => op.operationId)).toEqual(["a"]);
    expect(api.operations[0]?.parameters[0]).toMatchObject({
      style: "simple",
      explode: false,
    });
    expect(api.warnings[0]?.code).toBe("unsupported-parameter-style");
  });

  it("skips an operation whose parameter has no type", () => {
    const api = load(get([{ name: "q", in: "query" }]));
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]).toMatchObject({ code: "invalid-operation" });
    expect(api.warnings[0]?.message).toContain('has no "type"');
  });

  it("resolves a parameter reference and path-level parameters", () => {
    const api = load(
      {
        "/items/{id}": {
          parameters: [{ $ref: "#/parameters/Id" }],
          get: { operationId: "getItem" },
        },
      },
      {
        parameters: {
          Id: { name: "id", in: "path", required: true, type: "string" },
        },
      },
    );
    expect(api.operations[0]?.parameters).toEqual([
      {
        name: "id",
        in: "path",
        required: true,
        style: "simple",
        explode: false,
        schema: { type: "string" },
      },
    ]);
  });
});

describe("Swagger 2.0: request body", () => {
  const post = (
    parameters: Json[],
    more: Record<string, Json> = {},
  ): Record<string, Json> => ({
    "/x": { post: { operationId: "x", parameters, ...more } },
  });
  const body = (more: Record<string, Json> = {}): Json => ({
    name: "payload",
    in: "body",
    schema: { type: "object" },
    ...more,
  });

  it("treats a body with no consumes as JSON", () => {
    const api = load(post([body({ required: true, description: "The x" })]));
    expect(api.warnings).toEqual([]);
    expect(api.operations[0]?.requestBody).toEqual({
      required: true,
      contentType: "application/json",
      description: "The x",
      schema: { type: "object" },
    });
  });

  it("lets an operation's consumes replace the document's", () => {
    const api = load(
      {
        "/json": {
          post: {
            operationId: "json",
            consumes: ["application/json"],
            parameters: [body({ required: true })],
          },
        },
        "/xml": {
          post: { operationId: "xml", parameters: [body({ required: true })] },
        },
      },
      { consumes: ["application/xml"] },
    );
    expect(api.operations.map((op) => op.operationId)).toEqual(["json"]);
    expect(api.warnings).toHaveLength(1);
    expect(api.warnings[0]).toMatchObject({
      code: "unsupported-construct",
      operation: "POST /xml",
    });
    expect(api.warnings[0]?.message).toContain('"application/xml"');
  });

  it("ignores an optional XML body, with a warning", () => {
    const api = load(post([body()], { consumes: ["application/xml"] }));
    expect(api.operations[0]?.requestBody).toBeUndefined();
    expect(api.warnings[0]).toMatchObject({
      code: "ignored-request-body",
      operation: "POST /x",
    });
  });

  it("skips a file upload the operation does not take as multipart", () => {
    const api = load(
      post([{ name: "file", in: "formData", type: "file", required: true }], {
        consumes: ["application/x-www-form-urlencoded"],
      }),
    );
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]).toMatchObject({
      code: "unsupported-construct",
      operation: "POST /x",
    });
    expect(api.warnings[0]?.message).toContain("file upload");
  });

  it("skips an operation that needs a form of another type", () => {
    const api = load(
      post([{ name: "name", in: "formData", type: "string", required: true }], {
        consumes: ["text/plain"],
      }),
    );
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]?.code).toBe("unsupported-construct");
    expect(api.warnings[0]?.message).toContain("form body");
  });

  it("skips an operation with two bodies, or a body and form fields", () => {
    const api = load({
      "/two": {
        post: {
          operationId: "two",
          parameters: [body(), body({ name: "other" })],
        },
      },
      "/mixed": {
        post: {
          operationId: "mixed",
          parameters: [body(), { name: "f", in: "formData", type: "string" }],
        },
      },
    });
    expect(api.operations).toEqual([]);
    expect(api.warnings.map((w) => w.code)).toEqual([
      "invalid-operation",
      "invalid-operation",
    ]);
  });

  it("takes a path-level body parameter", () => {
    const api = load({
      "/x": {
        parameters: [body({ required: true })],
        put: { operationId: "putX" },
      },
    });
    expect(api.operations[0]?.requestBody?.required).toBe(true);
  });
});

describe("Swagger 2.0: the limits and sanitizing of 3.x documents", () => {
  it("makes an id for an operation without an operationId", () => {
    const api = load({ "/x": { get: {} } });
    expect(api.operations[0]).toMatchObject({
      operationId: "get_x",
      madeId: true,
    });
    expect(api.warnings).toEqual([]);
  });

  it("enforces the operation cap", () => {
    const paths: Record<string, Json> = {};
    for (let i = 0; i < 4; i++)
      paths[`/p${i}`] = { get: { operationId: `o${i}` } };
    expect(() =>
      normalizeOpenApiDocument(doc(paths), { maxOperations: 3 }),
    ).toThrowError(/more than 3 operations/);
  });

  it("enforces the size cap", async () => {
    const error = await new OpenApiFileSource(PUBLISHED, { maxBytes: 100 })
      .load()
      .catch((e: unknown) => e);
    expect((error as OpenApiLoadError).code).toBe("too-large");
  });

  it("refers to a recursive definition and bounds schema size", () => {
    const paths = {
      "/x": {
        post: {
          operationId: "x",
          parameters: [
            { name: "b", in: "body", schema: { $ref: "#/definitions/Node" } },
          ],
        },
      },
    };
    const definitions = {
      Node: {
        type: "object",
        properties: { next: { $ref: "#/definitions/Node" } },
      },
    };
    const api = load(paths, { definitions });
    const next = { $ref: "#/$defs/Node" };
    expect(api.operations[0]?.requestBody?.schema).toEqual({
      type: "object",
      properties: { next },
      $defs: { Node: { type: "object", properties: { next } } },
    });

    expect(() =>
      normalizeOpenApiDocument(
        doc(paths, {
          definitions: {
            Node: { type: "object", enum: [[1, 2, 3, 4, 5, 6, 7, 8]] },
          },
        }),
        { limits: { maxTotalSchemaNodes: 5 } },
      ),
    ).toThrowError(OpenApiLoadError);
  });

  it("does not follow a reference outside the document", () => {
    const api = load({
      "/x": {
        get: {
          operationId: "x",
          parameters: [{ $ref: "https://example.com/params.json#/Id" }],
        },
      },
    });
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]?.code).toBe("unsupported-construct");
  });

  it("sanitizes text", () => {
    const api = load({
      "/x": {
        get: {
          operationId: "x",
          summary: "List‮ things\n now",
          parameters: [
            {
              name: "q",
              in: "query",
              type: "string",
              description: "a​b\u0007",
            },
          ],
        },
      },
    });
    expect(api.operations[0]?.summary).toBe("List things now");
    expect(api.operations[0]?.parameters[0]?.description).toBe("ab");
  });
});

describe("Swagger 2.0: what init reads", () => {
  const view = (extra: Record<string, Json>) => openApi3View(doc({}, extra));

  it.each<[Record<string, Json>, string | undefined]>([
    [{ host: "api.example.com" }, "https://api.example.com"],
    [
      { host: "api.example.com", basePath: "/v1", schemes: ["http", "https"] },
      "https://api.example.com/v1",
    ],
    [
      { host: "api.example.com:8080", basePath: "/", schemes: ["http"] },
      "http://api.example.com:8080",
    ],
    [{ host: "api.example.com", schemes: ["ws"] }, undefined],
    [{ basePath: "/v1" }, undefined],
    [{ host: "user:pw@api.example.com" }, undefined],
    [{ host: 3 }, undefined],
  ])("derives the server URL from %j", (extra, expected) => {
    expect(firstAbsoluteServer(view(extra))).toBe(expected);
  });

  it.each<[Record<string, Json>, string | undefined, string | undefined]>([
    // No host: the document is served where it was downloaded from.
    [
      { basePath: "/v2" },
      "https://example.com/docs/swagger.json?x=1",
      "https://example.com/v2",
    ],
    // No schemes either: the scheme it was downloaded with.
    [
      { basePath: "/v2" },
      "http://127.0.0.1:8080/swagger.json",
      "http://127.0.0.1:8080/v2",
    ],
    // Declared schemes still decide.
    [
      { basePath: "/v2", schemes: ["http"] },
      "https://example.com/swagger.json",
      "http://example.com/v2",
    ],
    [
      { basePath: "/v2", schemes: ["ws"] },
      "https://example.com/swagger.json",
      undefined,
    ],
    // A declared host is never replaced.
    [
      { host: "api.example.com", basePath: "/v2" },
      "https://docs.example.com/swagger.json",
      "https://api.example.com/v2",
    ],
    // Declared schemes decide without a basePath too.
    [
      { schemes: ["http"] },
      "https://example.com/swagger.json",
      "http://example.com",
    ],
    [
      { schemes: ["https"] },
      "http://127.0.0.1:8080/swagger.json",
      "https://127.0.0.1:8080",
    ],
    [
      { schemes: ["http", "https"] },
      "http://127.0.0.1:8080/swagger.json",
      "https://127.0.0.1:8080",
    ],
    // The declared scheme is the one it was downloaded with.
    [
      { schemes: ["https"] },
      "https://example.com/swagger.json",
      "https://example.com",
    ],
    [
      { schemes: ["http", "https"] },
      "https://example.com/a.json",
      "https://example.com",
    ],
    [{ schemes: ["ws"] }, "https://example.com/swagger.json", undefined],
    [{ schemes: ["http"] }, undefined, undefined],
    [{ host: "", schemes: ["http"] }, "https://example.com/a.json", undefined],
    // A declared host with no schemes: the scheme it was downloaded with.
    [
      { host: "api.example.com:8080", basePath: "/v2" },
      "http://docs.example.com/swagger.json",
      "http://api.example.com:8080/v2",
    ],
    [
      { host: "api.example.com" },
      "http://docs.example.com/swagger.json",
      "http://api.example.com",
    ],
    // Declared schemes win over the source's, with a host as without one.
    [
      { host: "api.example.com", schemes: ["https"] },
      "http://docs.example.com/swagger.json",
      "https://api.example.com",
    ],
    [
      { host: "api.example.com", schemes: ["http"] },
      "https://docs.example.com/swagger.json",
      "http://api.example.com",
    ],
    // A source that is not an HTTP URL lends no scheme.
    [
      { host: "api.example.com" },
      "file:///tmp/swagger.json",
      "https://api.example.com",
    ],
    // No basePath is the root of the host, wherever the document sits.
    [{}, "https://example.com/swagger.json", "https://example.com"],
    [{}, "https://example.com/api/swagger.json", "https://example.com"],
    [{}, "http://127.0.0.1:8080/api/swagger.json", "http://127.0.0.1:8080"],
    [
      { basePath: "/" },
      "https://example.com/swagger.json",
      "https://example.com",
    ],
    // A basePath that is not a path is no basePath.
    [
      { basePath: "v2" },
      "https://example.com/swagger.json",
      "https://example.com",
    ],
    // Only the origin of the source is read.
    [{ basePath: "/v2" }, "https://example.com", "https://example.com/v2"],
    [
      { host: 3, basePath: "/v2" },
      "https://example.com/swagger.json",
      undefined,
    ],
    [{ basePath: "/v2" }, "file:///tmp/swagger.json", undefined],
    [{ basePath: "/v2" }, "not a url", undefined],
    [{ basePath: "/v2" }, undefined, undefined],
  ])(
    "without a host, %j downloaded from %s is served at %s",
    (extra, sourceUrl, expected) => {
      expect(firstAbsoluteServer(openApi3View(doc({}, extra), sourceUrl))).toBe(
        expected,
      );
    },
  );

  it("reads the security definitions as credential hints", () => {
    const document = openApi3View(
      parseDocumentText(readFileSync(SMALL, "utf8"), "yaml"),
    );
    expect(firstAbsoluteServer(document)).toBe("https://orders.example.com/v2");
    expect(readSecuritySchemes(document)).toEqual([
      {
        name: "key",
        kind: "API key in the X-Api-Key header",
        proposal: { type: "header", header: "X-Api-Key" },
      },
      { name: "login", kind: "HTTP basic", proposal: { type: "basic" } },
      {
        name: "oauth",
        kind: "OAuth 2.0",
        proposal: { type: "bearer" },
        authorizationCode: {
          authorizationUrl: "https://orders.example.com/oauth/authorize",
          tokenUrl: "https://orders.example.com/oauth/token",
        },
      },
    ]);
    const choice = chooseCredentialScheme(document, [
      { operationId: "listOrders", method: "GET", pathTemplate: "/orders" },
    ]);
    expect(choice).toMatchObject({
      ok: true,
      required: true,
      scheme: { name: "key" },
    });
  });

  it("reads the same hints as the OpenAPI 3 form", () => {
    const two = openApi3View(
      parseDocumentText(readFileSync(SMALL, "utf8"), "yaml"),
    );
    const three = parseDocumentText(readFileSync(SMALL_AS_3, "utf8"), "yaml");
    expect((two as { components: Json }).components).toEqual({
      securitySchemes: (three as { components: { securitySchemes: Json } })
        .components.securitySchemes,
    });
    expect(firstAbsoluteServer(two)).toBe(firstAbsoluteServer(three));
  });

  it("returns an OpenAPI 3 document as it is", () => {
    const three: Json = { openapi: "3.0.3", host: "ignored.example.com" };
    expect(openApi3View(three)).toBe(three);
    expect(openApi3View([])).toEqual([]);
  });
});
