// A body that is one text or one file, from the description or the
// configuration to the bytes the API receives (specs/308-single-body).
import { describe, expect, it } from "vitest";
import {
  ConfigError,
  parseConfig,
  type HttpSettings,
} from "../src/config/index.js";
import { describeConfiguration } from "../src/described/source.js";
import {
  ArgumentError,
  buildInputSchema,
  type HttpClient,
  type HttpRequest,
} from "../src/executor/index.js";
import { buildRequest } from "../src/executor/request.js";
import {
  normalizeOpenApiDocument,
  type NormalizedOperation,
} from "../src/openapi/index.js";
import type { Json } from "../src/openapi/refs.js";
import { createRuntime } from "../src/runtime/index.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x00, 0xff]);
const png = { content: PNG.toString("base64"), encoding: "base64" };
const text = (content: string) => ({ content, encoding: "text" });
const FILE: Json = { type: "string", format: "binary" };

const load = (content: Json, more: Record<string, Json> = {}) =>
  normalizeOpenApiDocument({
    openapi: "3.1.0",
    info: { title: "t", version: "1" },
    paths: {
      "/a": {
        post: {
          operationId: "a",
          requestBody: { required: true, content, ...more },
        },
      },
    },
  });

/** The one operation of a description whose body has these media types. */
function operation(...types: string[]): NormalizedOperation {
  const api = load(
    Object.fromEntries(types.map((type) => [type, { schema: FILE }])),
  );
  const [found] = api.operations;
  if (found === undefined) throw new Error(api.warnings[0]?.message);
  expect(api.warnings).toEqual([]);
  return found;
}

const send = (
  op: NormalizedOperation,
  body: unknown,
  limits: Pick<HttpSettings, "maxUploadBytes"> = {},
) => {
  const request = buildRequest("https://api.example.com", op, { body }, limits);
  return {
    type: request.contentType,
    data: Buffer.from(request.body ?? []),
  };
};

const bodySchema = (op: NormalizedOperation) =>
  buildInputSchema(op)["properties"] as {
    body: { properties: Record<string, unknown>; required: string[] };
  };

describe("a single body: what the description gives", () => {
  it.each([
    "application/octet-stream",
    "image/png",
    "image/svg+xml",
    "text/plain",
    "text/csv; charset=utf-8",
    "application/x-ndjson",
  ])("offers %s as content and encoding, and sends that type", (type) => {
    const op = operation(type);
    expect(op.requestBody).toMatchObject({
      required: true,
      contentType: type,
      raw: { contentTypes: [type] },
    });
    const { body } = bodySchema(op);
    expect(Object.keys(body.properties)).toEqual(["content", "encoding"]);
    expect(body.required).toEqual(["content", "encoding"]);
    expect(send(op, text("a,é\r\n"))).toEqual({
      type,
      data: Buffer.from("a,é\r\n"),
    });
    expect(send(op, png)).toEqual({ type, data: PNG });
  });

  it("asks for the type when there are several, or a range", () => {
    const several = bodySchema(operation("image/png", "image/jpeg")).body;
    expect(several.properties["contentType"]).toEqual({
      type: "string",
      enum: ["image/png", "image/jpeg"],
    });
    const range = bodySchema(operation("image/*")).body;
    expect(range.required).toContain("contentType");
    expect(range.properties["contentType"]).toMatchObject({
      description: "The body's media type, one of: image/*",
    });
  });

  it("keeps the description of the schema", () => {
    const api = load({
      "text/plain": { schema: { type: "string", description: "The note" } },
    });
    expect(api.warnings).toEqual([]);
    expect(api.operations[0]?.requestBody?.schema).toMatchObject({
      type: "object",
      description: "The note",
    });
  });

  it("takes a media type with no schema", () => {
    expect(load({ "text/plain": {} }).operations).toHaveLength(1);
  });

  it("says that the rules of a schema are not checked", () => {
    const api = load({
      "text/plain": { schema: { type: "string", maxLength: 3 } },
    });
    expect(api.operations).toHaveLength(1);
    expect(api.warnings).toEqual([
      expect.objectContaining({
        code: "ignored-request-body",
        message: expect.stringContaining("not checked before the call"),
      }),
    ]);
  });

  it.each<[string, Json]>([
    ["XML", { "application/xml": {} }],
    ["XML in another charset", { "text/xml; charset=iso-8859-1": {} }],
    ["a +xml type", { "application/soap+xml": {} }],
    ["a type with parts", { "multipart/mixed": {} }],
    ["a type that is not one", { "text/plain\r\nX: 1": {} }],
    [
      "base64 on the wire",
      {
        "image/png": { schema: { type: "string", contentEncoding: "base64" } },
      },
    ],
    [
      "format: byte",
      { "image/png": { schema: { allOf: [{ format: "byte" }] } } },
    ],
    ...(
      [
        ["anyOf", { anyOf: [{ type: "string", format: "byte" }] }],
        ["oneOf beside a file", { oneOf: [FILE, { format: "base64" }] }],
        [
          "nested alternatives",
          { allOf: [{ anyOf: [{ oneOf: [{ contentEncoding: "base64" }] }] }] },
        ],
        ["then", { if: {}, then: { format: "byte" } }],
        ["else", { if: {}, else: { format: "byte" } }],
      ] as [string, Json][]
    ).map(([where, schema]): [string, Json] => [
      `encoded text in ${where}`,
      { "image/png": { schema } },
    ]),
  ])("does not guess %s", (_name, content) => {
    const required = load(content);
    expect(required.operations).toEqual([]);
    expect(required.warnings[0]?.code).toBe("unsupported-construct");
    const optional = load(content, { required: false });
    expect(optional.operations[0]?.requestBody).toBeUndefined();
    expect(optional.warnings.map((w) => w.code)).toEqual([
      "ignored-request-body",
    ]);
  });

  it("leaves out only the type that is encoded text", () => {
    const api = load({
      "image/png": { schema: { type: "string", format: "byte" } },
      "image/gif": { schema: FILE },
    });
    expect(api.operations[0]?.requestBody?.raw?.contentTypes).toEqual([
      "image/gif",
    ]);
    expect(api.warnings[0]?.message).toContain("was left out");
  });

  it("still prefers a body with a structure", () => {
    const api = load({
      "application/octet-stream": { schema: FILE },
      "application/json": { schema: { type: "object" } },
    });
    expect(api.operations[0]?.requestBody).toMatchObject({
      contentType: "application/json",
    });
    expect(api.operations[0]?.requestBody?.raw).toBeUndefined();
  });

  it("reads an `in: body` parameter of Swagger 2.0", () => {
    const api = normalizeOpenApiDocument({
      swagger: "2.0",
      info: { title: "t", version: "1" },
      paths: {
        "/a": {
          post: {
            operationId: "a",
            consumes: ["application/xml", "text/csv", "image/*"],
            parameters: [
              { name: "f", in: "body", required: true, schema: FILE },
            ],
          },
        },
      },
    });
    expect(api.warnings).toEqual([]);
    const [op] = api.operations;
    if (op === undefined) throw new Error("skipped");
    expect(op.requestBody?.raw?.contentTypes).toEqual(["text/csv", "image/*"]);
    expect(send(op, { ...png, contentType: "image/png" })).toEqual({
      type: "image/png",
      data: PNG,
    });
  });
});

describe("a single body: what a call may give", () => {
  const any = operation("application/octet-stream");
  const image = operation("image/*");

  it("sends an empty body with its type", () => {
    expect(send(any, text("")).data).toHaveLength(0);
  });

  it("sends text in another charset only as base64", () => {
    const latin = operation("text/plain; charset=iso-8859-1");
    expect(() => send(latin, text("é"))).toThrow("give the content as base64");
    const data = Buffer.from("é", "latin1");
    expect(
      send(latin, { content: data.toString("base64"), encoding: "base64" })
        .data,
    ).toEqual(data);
  });

  it.each<[string, NormalizedOperation, unknown, string]>([
    ["a string", any, "/etc/passwd", "body must be an object"],
    ["null", any, null, "body must be an object"],
    ["a path", any, { path: "/etc/passwd" }, "body must be an object"],
    ["no encoding", any, { content: "x" }, "body must be an object"],
    [
      "base64 in the URL alphabet",
      any,
      { content: "_-__", encoding: "base64" },
      "not valid base64",
    ],
    [
      "base64 with no padding",
      any,
      { content: "AA", encoding: "base64" },
      "not valid base64",
    ],
    [
      "a data: URL",
      any,
      { content: "data:image/png;base64,AAAA", encoding: "base64" },
      "not valid base64",
    ],
    ["half a surrogate pair", any, text("\ud800"), "not valid Unicode"],
    [
      "a type outside the range",
      image,
      { ...png, contentType: "text/html" },
      "that the API accepts: image/*",
    ],
    ["no type for a range", image, png, "contentType must be one media type"],
    [
      "the range itself",
      image,
      { ...png, contentType: "image/*" },
      "contentType must be one media type",
    ],
    [
      "a line break in the type",
      image,
      { ...png, contentType: "image/png\r\nX: 1" },
      "contentType must be one media type",
    ],
  ])("refuses %s", (_name, op, body, message) => {
    expect(() => send(op, body)).toThrow(ArgumentError);
    expect(() => send(op, body)).toThrow(message);
  });

  it.each(["text", "base64"] as const)(
    "applies http.maxUploadBytes to the byte: %s",
    (encoding) => {
      const body = (bytes: number) => ({
        encoding,
        content: Buffer.alloc(bytes, "a").toString(
          encoding === "text" ? "utf8" : "base64",
        ),
      });
      for (const size of [10, 11, 12]) {
        const limits = { maxUploadBytes: size };
        expect(send(any, body(size), limits).data).toHaveLength(size);
        expect(() => send(any, body(size + 1), limits)).toThrow(
          `the limit of ${size} bytes (http.maxUploadBytes)`,
        );
      }
      expect(() => send(any, body(1024 * 1024 + 1))).toThrow("1048576 bytes");
    },
  );
});

describe("a single body: described in the configuration", () => {
  const config = (
    body: Record<string, unknown>,
    entry: Record<string, unknown> = { allowWrite: true },
  ) =>
    parseConfig(
      {
        version: 1,
        api: { baseUrl: "https://api.example.com" },
        operations: {
          upload: {
            ...entry,
            request: {
              method: "PUT",
              path: "/files/{name}",
              headers: { "X-Kind": "raw" },
              body,
              inputs: { name: { type: "string" } },
            },
          },
        },
        http: { maxUploadBytes: 8 },
      },
      { source: "/tmp/instant-mcp.yaml", env: {} },
    );

  async function serve(body: Record<string, unknown>) {
    const requests: HttpRequest[] = [];
    const httpClient: HttpClient = {
      send(request) {
        requests.push(request);
        return Promise.resolve({
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
          body: new TextEncoder().encode("{}"),
          truncated: false,
        });
      },
    };
    const runtime = await createRuntime({ config: config(body), httpClient });
    return { runtime, requests };
  }

  it("sends the content with the fixed headers, within the limit", async () => {
    const { runtime, requests } = await serve({
      raw: true,
      contentType: "image/*",
    });
    const result = await runtime.callTool("upload", {
      name: "a.png",
      body: { ...png, contentType: "image/png" },
    });
    expect(result.ok, result.body).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers).toMatchObject({
      "content-type": "image/png",
      "x-kind": "raw",
    });
    expect(Buffer.from(requests[0]?.body ?? [])).toEqual(PNG);

    for (const body of [
      { ...png, contentType: "text/plain" },
      { ...text("123456789"), contentType: "image/png" },
      png,
      undefined,
    ]) {
      const refused = await runtime.callTool("upload", { name: "a", body });
      expect(refused).toMatchObject({
        ok: false,
        errorCode: "invalid-arguments",
      });
    }
    expect(requests).toHaveLength(1);
  });

  it("is application/octet-stream by default", async () => {
    const { runtime, requests } = await serve({ raw: true });
    await runtime.callTool("upload", { name: "a", body: text("x") });
    expect(requests[0]?.headers["content-type"]).toBe(
      "application/octet-stream",
    );
  });

  it("is a write like any other", async () => {
    const names = await createRuntime({
      config: config({ raw: true }, {}),
    }).then(
      (runtime) => runtime.tools.map((tool) => tool.name),
      () => [],
    );
    expect(names).toEqual([]);
  });

  const issue = (body: Record<string, unknown>): string => {
    try {
      const { api, operations } = config(body);
      describeConfiguration({
        api: { baseUrl: api.baseUrl ?? "" },
        operations,
      });
    } catch (error) {
      if (error instanceof ConfigError)
        return error.issues.map((i) => `${i.path}: ${i.message}`).join("\n");
      throw error;
    }
    return "";
  };

  it.each<[string, Record<string, unknown>, RegExp]>([
    ["raw: false", { raw: false }, /body\.raw: must be true/],
    ["two kinds", { raw: true, json: 1 }, /must have only one of/],
    ...[
      "application/json",
      "text/xml",
      "application/x-www-form-urlencoded",
      "multipart/form-data",
      "image/png, image/gif",
      "png",
    ].map((contentType): [string, Record<string, unknown>, RegExp] => [
      contentType,
      { raw: true, contentType },
      /body\.contentType: must be one media type/,
    ]),
  ])("names a mistake: %s", (_name, body, message) => {
    expect(issue(body)).toMatch(message);
  });
});
