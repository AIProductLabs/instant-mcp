// File uploads, from the description to the bytes the API receives
// (specs/268-file-uploads).
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { HttpSettings, RuntimeConfig } from "../src/config/index.js";
import {
  ArgumentValidator,
  type HttpClient,
  type HttpRequest,
} from "../src/executor/index.js";
import { encodeForm } from "../src/executor/form.js";
import { encodeMultipart } from "../src/executor/multipart.js";
import {
  normalizeOpenApiDocument,
  OpenApiFileSource,
  type FormField,
} from "../src/openapi/index.js";
import type { Json } from "../src/openapi/refs.js";
import { createRuntime } from "../src/runtime/index.js";
import { httpSettings } from "./executor/helpers.js";
import { readMultipart } from "./helpers/multipart.js";

const MULTIPART = "multipart/form-data";
const FORM = "application/x-www-form-urlencoded";
const fixture = (name: string) =>
  fileURLToPath(new URL(`./openapi/fixtures/${name}`, import.meta.url));

async function setup(
  file: string,
  { allowWrite = true, http = {} as Partial<HttpSettings> } = {},
) {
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
  const config: RuntimeConfig = {
    version: 1,
    source: "/test/config.yaml",
    api: { openapi: fixture(file), baseUrl: "https://api.example.com" },
    operations: new Map([["createDocument", { allowWrite }]]),
    http: httpSettings(http),
    server: { transport: "stdio", host: "127.0.0.1", port: 3000 },
  };
  const runtime = await createRuntime({ config, httpClient });
  const sent = () => {
    const request = requests.at(-1);
    if (request?.body === undefined) throw new Error("nothing was sent");
    return readMultipart(request.headers["content-type"] ?? "", request.body)
      .parts;
  };
  return { runtime, requests, sent };
}

const text = (filename: string, content = "x") => ({
  filename,
  content,
  encoding: "text",
});
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x00, 0xff]);
const png = {
  filename: "é 1.png",
  content: PNG.toString("base64"),
  encoding: "base64",
};

describe.each(["multipart-openapi30.yaml", "multipart-openapi31.yaml"])(
  "file uploads: %s",
  (file) => {
    it("offers a file as a name and content, and names what cannot be sent", async () => {
      const api = await new OpenApiFileSource(fixture(file)).load();
      expect(api.operations.map((op) => op.operationId)).toEqual([
        "createDocument",
      ]);
      const operation = api.operations[0];
      expect(operation?.isWrite).toBe(true);
      const body = operation?.requestBody;
      expect(body?.contentType).toBe(MULTIPART);
      const parts = Object.fromEntries(
        (body?.form ?? []).map((field) => [field.name, field.part]),
      );
      expect(parts).toEqual({
        file: { file: { contentTypes: [] } },
        title: { text: {} },
        pages: { text: {} },
        tags: { text: {} },
        extra: { file: { contentTypes: [] } },
        meta: { json: { contentType: "application/json" } },
        logo: { file: { contentTypes: ["image/png"] } },
        avatar: { file: { contentTypes: ["image/png", "image/jpeg"] } },
      });
      expect(body?.omittedFormFields).toEqual(["layout", "grid"]);
      expect(body?.schema).toMatchObject({
        required: ["file", "title"],
        additionalProperties: false,
        properties: {
          file: {
            type: "object",
            description: "The scan",
            required: ["filename", "content", "encoding"],
            additionalProperties: false,
          },
          avatar: {
            required: ["filename", "content", "encoding", "contentType"],
            properties: {
              contentType: { enum: ["image/png", "image/jpeg"] },
            },
          },
        },
      });
      const logo = (body?.schema as { properties: Record<string, object> })
        .properties["logo"];
      expect(JSON.stringify(logo)).not.toContain("contentType");
      const messages = api.warnings.map((w) => `${w.code} ${w.message}`);
      expect(messages).toHaveLength(3);
      expect(messages[0]).toContain('optional form field "layout"');
      expect(messages[1]).toContain('optional form field "grid"');
      expect(messages[2]).toContain(
        "unsupported-construct POST /signed skipped",
      );
    });

    it("sends each field as a part of its own", async () => {
      const { runtime, sent } = await setup(file);
      const result = await runtime.callTool("createDocument", {
        body: {
          file: png,
          title: 'a "quoted"\r\ntitle',
          pages: 3,
          tags: ["x", "y"],
          extra: [
            { ...text("a.csv", "a,b\n"), contentType: "text/csv" },
            text("b"),
          ],
          meta: { by: null },
          logo: png,
          avatar: { ...png, contentType: "image/jpeg" },
        },
      });
      expect(result.ok, result.body).toBe(true);
      const field = (name: string, value: string, contentType?: string) => ({
        name,
        ...(contentType !== undefined && { contentType }),
        data: Buffer.from(value),
      });
      const upload = (name: string, contentType: string) => ({
        name,
        filename: "é 1.png",
        contentType,
        data: PNG,
      });
      expect(sent()).toEqual([
        upload("file", "application/octet-stream"),
        field("title", 'a "quoted"\r\ntitle'),
        field("pages", "3"),
        field("tags", "x"),
        field("tags", "y"),
        { ...field("extra", "a,b\n", "text/csv"), filename: "a.csv" },
        {
          ...field("extra", "x", "application/octet-stream"),
          filename: "b",
        },
        field("meta", '{"by":null}', "application/json"),
        upload("logo", "image/png"),
        upload("avatar", "image/jpeg"),
      ]);
    });

    it.each<[string, Record<string, unknown>, string]>([
      ["a path in place of a file", { file: "/etc/passwd" }, "/body/file"],
      ["a file with only a path", { file: { path: "/etc/passwd" } }, "path"],
      ["a directory in the name", { file: text("../a") }, "filename"],
      ["a backslash in the name", { file: text("..\\a") }, "filename"],
      ["a dot name", { file: text("..") }, "filename"],
      ["a quote in the name", { file: text('a"; x="b') }, "filename"],
      ["a line break in the name", { file: text("a\r\nX: 1") }, "filename"],
      ["a long name", { file: text("é".repeat(128)) }, "filename"],
      [
        "a line break in the type",
        { file: { ...text("a"), contentType: "text/plain\r\nX: 1" } },
        "contentType",
      ],
      [
        "a type range",
        { file: { ...text("a"), contentType: "image/*" } },
        "contentType",
      ],
      [
        "a type with parts of its own",
        { file: { ...text("a"), contentType: "multipart/mixed; boundary=a" } },
        "contentType",
      ],
      [
        "a type the API does not take",
        { avatar: { ...png, contentType: "image/gif" } },
        "/body/avatar/contentType",
      ],
      ["no type where there is a choice", { avatar: png }, "contentType"],
      [
        "content that is not base64",
        { file: { ...png, content: "data:image/png;base64,AAAA" } },
        "not valid base64",
      ],
      [
        "base64 with a line break",
        { file: { ...png, content: "AAAA\nAAAA" } },
        "not valid base64",
      ],
      ["text that is not Unicode", { file: text("a", "\ud800") }, "Unicode"],
      [
        "an unknown encoding",
        { file: { ...png, encoding: "hex" } },
        "encoding",
      ],
      ["an empty list", { extra: [] }, "is empty"],
      ["a null", { title: null }, "/body/title"],
      ["a field that was left out", { layout: { a: 1 } }, "layout"],
    ])("refuses %s before anything is sent", async (_name, more, message) => {
      const { runtime, requests } = await setup(file);
      const result = await runtime.callTool("createDocument", {
        body: { file: png, title: "t", ...more },
      });
      expect(result).toMatchObject({
        ok: false,
        errorCode: "invalid-arguments",
      });
      expect(result.body).toContain(message);
      expect(requests).toEqual([]);
    });

    it("is a write like any other: not a tool without allowWrite", async () => {
      const names = await setup(file, { allowWrite: false }).then(
        ({ runtime }) => runtime.tools.map((tool) => tool.name),
        () => [],
      );
      expect(names).toEqual([]);
    });
  },
);

describe("file uploads: Swagger 2.0", () => {
  it("reads type: file, and a form that is only multipart", async () => {
    const file = "multipart-swagger2.yaml";
    const api = await new OpenApiFileSource(fixture(file)).load();
    expect(api.warnings).toEqual([]);
    expect(
      api.operations.map((op) => [
        op.operationId,
        op.requestBody?.contentType,
        op.isWrite,
      ]),
    ).toEqual([
      ["createDocument", MULTIPART, true],
      ["createNote", MULTIPART, true],
    ]);
    const { runtime, sent } = await setup(file);
    const result = await runtime.callTool("createDocument", {
      body: { file: png, title: "t", codes: [1, 2], tags: ["a", "b"] },
    });
    expect(result.ok, result.body).toBe(true);
    expect(sent().map((p) => [p.name, p.filename, p.data.length])).toEqual([
      ["file", "é 1.png", 8],
      ["title", undefined, 1],
      ["codes", undefined, 3],
      ["tags", undefined, 1],
      ["tags", undefined, 1],
    ]);
  });
});

describe("file uploads: the size limit", () => {
  const upload = (bytes: number, encoding: "text" | "base64") => ({
    body: {
      title: "t",
      file: {
        filename: "a",
        encoding,
        content:
          encoding === "text"
            ? "a".repeat(bytes)
            : Buffer.alloc(bytes).toString("base64"),
      },
    },
  });

  it.each(["text", "base64"] as const)(
    "counts the whole body, to the byte: %s",
    async (encoding) => {
      const file = "multipart-openapi30.yaml";
      const free = await setup(file);
      await free.runtime.callTool("createDocument", upload(500, encoding));
      const size = free.requests[0]?.body?.byteLength ?? 0;
      const exact = await setup(file, { http: { maxUploadBytes: size } });
      const fits = await exact.runtime.callTool(
        "createDocument",
        upload(500, encoding),
      );
      expect(fits.ok, fits.body).toBe(true);
      const over = await exact.runtime.callTool(
        "createDocument",
        upload(501, encoding),
      );
      expect(over).toMatchObject({ errorCode: "invalid-arguments" });
      expect(over.body).toContain(
        `the limit of ${size} bytes (http.maxUploadBytes)`,
      );
      expect(exact.requests).toHaveLength(1);
    },
  );

  it("is 1 MiB when the configuration does not say", async () => {
    const { runtime, requests } = await setup("multipart-openapi30.yaml");
    const fits = await runtime.callTool(
      "createDocument",
      upload(1024 * 1024 - 1024, "base64"),
    );
    expect(fits.ok, fits.body).toBe(true);
    for (const encoding of ["text", "base64"] as const) {
      const over = await runtime.callTool(
        "createDocument",
        upload(1024 * 1024 + 1, encoding),
      );
      expect(over.body).toContain("1048576 bytes");
    }
    expect(requests).toHaveLength(1);
  });

  it("counts several files, and long text, together", async () => {
    const { runtime, requests } = await setup("multipart-openapi30.yaml", {
      http: { maxUploadBytes: 2000 },
    });
    const body = { file: text("a"), title: "t" };
    for (const more of [
      { extra: [text("a", "a".repeat(900)), text("b", "b".repeat(900))] },
      { title: "t".repeat(2000) },
      { tags: Array.from({ length: 50 }, () => "") },
    ]) {
      const result = await runtime.callTool("createDocument", {
        body: { ...body, ...more },
      });
      expect(result.body).toContain("http.maxUploadBytes");
    }
    expect(requests).toEqual([]);
  });
});

describe("file uploads: what the description says", () => {
  const binary: Json = { type: "string", format: "binary" };
  const load = (
    content: Record<string, Json>,
    version = "3.1.0",
    required = true,
  ) =>
    normalizeOpenApiDocument({
      openapi: version,
      info: { title: "t", version: "1" },
      components: {
        headers: {
          Optional: { schema: { type: "string" } },
          Signature: { $ref: "#/components/headers/Target" },
          Target: { required: true, schema: { type: "string" } },
        },
      },
      paths: {
        "/x": {
          post: {
            operationId: "x",
            requestBody: { required, content },
            responses: {},
          },
        },
      },
    });
  const field = (schema: Json, encoding?: Json, version?: string) => {
    const api = load(
      {
        [MULTIPART]: {
          schema: {
            type: "object",
            properties: { f: schema, ok: { type: "string" } },
          },
          ...(encoding !== undefined && { encoding: { f: encoding } }),
        },
      },
      version,
    );
    return {
      field: api.operations[0]?.requestBody?.form?.find((f) => f.name === "f"),
      warnings: api.warnings.map((w) => w.message),
    };
  };
  const object: Json = { type: "object", properties: { a: binary } };
  const part = (of: FormField["part"], more: Partial<FormField> = {}) => ({
    name: "f",
    style: "form",
    explode: true,
    ...more,
    ...(of !== undefined && { part: of }),
  });
  const json = (contentType = "application/json") => ({
    json: { contentType },
  });
  const files = (...contentTypes: string[]) => ({ file: { contentTypes } });

  it.each<[string, Json, Json | undefined, object, number]>([
    ["any value", true, undefined, part({ text: {} }), 0],
    [
      "text with a type",
      { type: "string" },
      { contentType: "text/csv; charset=utf-8" },
      part({ text: { contentType: "text/csv; charset=utf-8" } }),
      0,
    ],
    ["an untyped object", { properties: {} }, undefined, part(json()), 0],
    ["an untyped list", { items: object }, undefined, part(json()), 0],
    ["a list of anything", { type: "array" }, undefined, part({ text: {} }), 0],
    [
      "a tuple",
      { type: "array", prefixItems: [{ type: "string" }, object] },
      undefined,
      part({ text: {}, ...json() }),
      0,
    ],
    [
      "a +json type",
      object,
      { contentType: "application/ld+json" },
      part(json("application/ld+json")),
      0,
    ],
    [
      "one file or several",
      { anyOf: [binary, { type: "array", items: binary }, { type: "null" }] },
      undefined,
      part(files()),
      0,
    ],
    [
      "a file or its URL",
      { oneOf: [binary, { type: "string" }] },
      undefined,
      part({ text: {}, ...files() }),
      0,
    ],
    [
      "a file or an object: the first",
      { oneOf: [binary, object] },
      undefined,
      part(files()),
      1,
    ],
    [
      "an object or a file: the first",
      { oneOf: [object, binary] },
      undefined,
      part(json()),
      1,
    ],
    [
      "text or an object",
      { type: ["string", "object"] },
      { contentType: "application/json" },
      part(json()),
      1,
    ],
    [
      "files of different types: the first",
      {
        oneOf: [
          { type: "string", contentMediaType: "image/png" },
          { type: "string", contentMediaType: "image/gif" },
        ],
      },
      undefined,
      part(files("image/png")),
      1,
    ],
    [
      "a file through allOf",
      { allOf: [binary, { description: "d" }] },
      undefined,
      part(files()),
      0,
    ],
    [
      "a file inside a string",
      { type: "string", maxLength: 5, allOf: [binary] },
      { contentType: "image/png" },
      part(files("image/png")),
      0,
    ],
    [
      "a string and a file that both apply",
      { allOf: [{ type: "string" }, { format: "binary" }] },
      undefined,
      part(files()),
      0,
    ],
    [
      "an annotated reference to a file that says nothing",
      { description: "d", allOf: [{ title: "t" }] },
      undefined,
      part(files()),
      0,
    ],
    [
      "a UTF-8 charset",
      { type: "string" },
      { contentType: 'text/plain; charset="UTF-8"' },
      part({ text: { contentType: 'text/plain; charset="UTF-8"' } }),
      0,
    ],
    [
      "a file with another charset",
      binary,
      { contentType: "text/csv; charset=iso-8859-1" },
      part(files("text/csv; charset=iso-8859-1")),
      0,
    ],
    [
      "an optional header by reference",
      binary,
      { headers: { "X-A": { $ref: "#/components/headers/Optional" } } },
      part(files()),
      0,
    ],
    [
      "a type with a comma in quotes",
      binary,
      { contentType: 'text/csv; delimiter=","' },
      part(files('text/csv; delimiter=","')),
      0,
    ],
    [
      "a list of types with a comma in quotes",
      binary,
      { contentType: 'text/csv; delimiter=",", text/plain' },
      part(files('text/csv; delimiter=","', "text/plain")),
      0,
    ],
    [
      "text that quotes the word charset",
      { type: "string" },
      { contentType: 'text/plain; note="; charset=x"' },
      part({ text: { contentType: 'text/plain; note="; charset=x"' } }),
      0,
    ],
    [
      "a composite type the encoding replaces",
      { type: "string", contentMediaType: "message/rfc822" },
      { contentType: "text/plain" },
      part(files("text/plain")),
      0,
    ],
    [
      "the general type, which limits nothing",
      { type: "string", contentMediaType: "Application/octet-stream" },
      undefined,
      part(files()),
      0,
    ],
    [
      "the general type with a parameter",
      {
        type: "string",
        contentMediaType: "application/octet-stream; version=2",
      },
      undefined,
      part(files("application/octet-stream; version=2")),
      0,
    ],
    [
      "the general type in the encoding",
      binary,
      { contentType: "application/octet-stream" },
      part(files("application/octet-stream")),
      0,
    ],
    [
      "a range in the schema",
      { type: "string", contentMediaType: "image/*" },
      undefined,
      part(files("image/*")),
      0,
    ],
    [
      "text, beside a list that is only half readable",
      {
        oneOf: [
          {
            type: ["string", "array"],
            prefixItems: [object],
            items: { type: "array" },
          },
          binary,
        ],
      },
      undefined,
      part({ text: {}, ...files() }),
      1,
    ],
    [
      "a type range",
      binary,
      { contentType: "image/*" },
      part(files("image/*")),
      0,
    ],
    [
      "JSON text",
      { type: "string", contentMediaType: "application/json" },
      undefined,
      part({ text: {} }),
      0,
    ],
    [
      "an optional part header",
      binary,
      { headers: { "X-A": {} } },
      part(files()),
      0,
    ],
    [
      "a style, for a list",
      { type: "array", items: { type: "string" } },
      { style: "form", explode: false },
      part(undefined, { explode: false }),
      0,
    ],
    [
      "a style, for an object",
      { type: "object", properties: { a: { type: "string" } } },
      { style: "deepObject" },
      part(undefined, { style: "deepObject" }),
      0,
    ],
    ["a style, for a file", binary, { style: "form" }, part(files()), 0],
  ])("takes %s", (_name, schema, encoding, expected, warnings) => {
    const result = field(schema, encoding);
    expect(result.field).toEqual(expected);
    expect(result.warnings).toHaveLength(warnings);
  });

  it.each<[string, Json, Json | undefined]>([
    ["nothing", false, undefined],
    ["only null", { type: "null" }, undefined],
    ["encoded text", { type: "string", contentEncoding: "base64" }, undefined],
    [
      "contains in a tuple with files",
      { type: "array", prefixItems: [binary], contains: binary },
      undefined,
    ],
    [
      "a list of files that must contain an object",
      { type: "array", items: binary, contains: object },
      undefined,
    ],
    ["a list of lists", { items: { type: "array" } }, undefined],
    [
      "a tuple with a list",
      { type: "array", prefixItems: [{ type: "array" }] },
      undefined,
    ],
    ["text as JSON", { type: "string" }, { contentType: "application/json" }],
    ["anything as JSON", true, { contentType: "application/json" }],
    [
      "an untyped object as text",
      { properties: {} },
      { contentType: "text/a" },
    ],
    ["one bad part of allOf", { allOf: [binary, object] }, undefined],
    ["no alternative", { anyOf: [{ type: "null" }] }, undefined],
    ["a type that is not text", binary, { contentType: 5 }],
    ["an empty type", binary, { contentType: "" }],
    ["a type with a line break", binary, { contentType: "a/b\r\nX: 1" }],
    ["an open quote", binary, { contentType: 'text/csv; a=",b/c' }],
    ...["message/rfc822", "multipart/mixed", "a/b\r\nX: 1", "png", 5].map(
      (contentMediaType): [string, Json, undefined] => [
        `a file described as ${JSON.stringify(contentMediaType)}`,
        { type: "string", format: "binary", contentMediaType },
        undefined,
      ],
    ),
    [
      "a file that says only a composite type",
      { contentMediaType: "message/rfc822" },
      undefined,
    ],
    ["a composite type", binary, { contentType: "message/*" }],
    [
      "a required part header",
      binary,
      { headers: { "X-A": { required: true } } },
    ],
    [
      "a required header by reference",
      binary,
      { headers: { "X-A": { $ref: "#/components/headers/Signature" } } },
    ],
    [
      "a header reference to nothing",
      binary,
      { headers: { "X-A": { $ref: "#/components/headers/None" } } },
    ],
    [
      "text in another charset",
      { type: "string" },
      { contentType: "text/plain; charset=iso-8859-1" },
    ],
    [
      "JSON in another charset",
      { type: "object" },
      { contentType: "application/json; charset=utf-16" },
    ],
    [
      "a file that is encoded text",
      { allOf: [binary, { contentEncoding: "base64" }] },
      undefined,
    ],
    ["an unknown style", { type: "string" }, { style: "pipeDelimited" }],
  ])("leaves out %s", (_name, schema, encoding) => {
    const result = field(schema, encoding);
    expect(result.field).toBeUndefined();
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('"f"');
  });

  // The schema the agent is given, and not only the kind of part, must take
  // the file: a constraint on the original string must not remain around it.
  const accepts = (body: Json, values: Record<string, unknown>[]) => {
    const operation = load({ [MULTIPART]: { schema: body } }).operations[0];
    if (operation === undefined) throw new Error("not loaded");
    const validator = new ArgumentValidator();
    return values.map(
      (value) => validator.check(operation, { body: value }).ok,
    );
  };
  const str: Json = { type: "string" };
  it.each<[string, Json, boolean, boolean]>([
    ["string around a file", { ...str, allOf: [binary] }, false, false],
    ["string beside a file", { allOf: [str, binary] }, false, false],
    ["nested allOf", { ...str, allOf: [{ allOf: [binary] }] }, false, false],
    [
      "an enum beside a file",
      { allOf: [binary, { enum: ["a"] }] },
      false,
      false,
    ],
    [
      "string around alternatives",
      { ...str, oneOf: [binary, { format: "uri" }] },
      true,
      false,
    ],
    [
      "string beside alternatives",
      { allOf: [str, { anyOf: [binary, { maxLength: 9 }] }] },
      true,
      false,
    ],
    [
      "an alternative with no type",
      { oneOf: [binary, { format: "uri" }] },
      true,
      false,
    ],
    ["an untyped file", { anyOf: [{ format: "binary" }, str] }, true, false],
    ["an alternative of anything", { oneOf: [binary, true] }, true, false],
    [
      "an alternative the type excludes",
      { ...str, oneOf: [binary, { type: "array", items: binary }] },
      false,
      false,
    ],
    [
      "one or several",
      {
        oneOf: [
          { ...str, allOf: [binary] },
          { type: "array", items: binary },
        ],
      },
      false,
      true,
    ],
  ])("accepts a file: %s", (_name, schema, asText, asList) => {
    const file = text("a");
    expect(
      accepts({ type: "object", properties: { f: schema } }, [
        { f: file },
        { f: "x" },
        { f: [file] },
        { f: { path: "/etc/passwd" } },
      ]),
    ).toEqual([true, asText, asList, false]);
  });

  const either: Json[] = [{ format: "binary" }, str];
  it.each<[string, Json]>([
    ["enum", { ...str, enum: ["ok"], anyOf: either }],
    ["const", { ...str, const: "ok", oneOf: either }],
    ["not", { ...str, not: { const: "x" }, anyOf: either }],
    ["enum in allOf", { allOf: [{ enum: ["ok"] }, { anyOf: either }] }],
    [
      "alternatives in allOf",
      {
        allOf: [
          { anyOf: either },
          { oneOf: [{ enum: ["ok"] }, { const: "z" }] },
        ],
      },
    ],
    ["enum in an alternative", { anyOf: [{ enum: ["ok"], anyOf: either }] }],
  ])(
    "applies %s beside a file's alternatives to text only",
    (_name, schema) => {
      const body: Json = { type: "object", properties: { f: schema } };
      expect(
        accepts(body, [
          { f: text("a") },
          { f: "ok" },
          { f: "x" },
          { f: { a: 1 } },
        ]),
      ).toEqual([true, true, false, false]);
      const { warnings } = load({ [MULTIPART]: { schema: body } });
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.message).toContain('"f" takes a file, and what');
    },
  );

  it("leaves rules out, with a warning, where only a file is taken", () => {
    for (const schema of [
      { ...(binary as object), enum: ["a"] },
      { type: "array", items: binary, enum: [["a"]] },
      { oneOf: [binary, { type: "null" }], required: ["a"] },
    ] as Json[]) {
      const { field: read, warnings } = field(schema);
      expect(read).toEqual(part(files()));
      expect(warnings).toHaveLength(1);
      const listed = (schema as { type?: string }).type === "array";
      const f = listed ? [text("a")] : text("a");
      expect(
        accepts({ type: "object", properties: { f: schema } }, [{ f }]),
      ).toEqual([true]);
    }
  });

  it("keeps the length of a list of files that allOf gives", () => {
    const schema: Json = {
      allOf: [
        { type: "array", items: binary },
        { type: "array", minItems: 2 },
      ],
    };
    const f = text("a");
    expect(
      accepts({ type: "object", properties: { f: schema } }, [
        { f: [f] },
        { f: [f, f] },
      ]),
    ).toEqual([false, true]);
  });

  it("accepts a file that several alternatives describe", () => {
    const schema: Json = {
      oneOf: [binary, { ...(binary as object), maxLength: 1 }],
    };
    expect(
      accepts({ type: "object", properties: { f: schema } }, [
        { f: text("aa") },
        { f: "aa" },
      ]),
    ).toEqual([true, false]);
  });

  it("does not warn of an alternative that was removed", () => {
    const schema: Json = {
      oneOf: [
        str,
        {
          type: "array",
          items: { ...(binary as object), enum: ["a"] },
          prefixItems: [{ type: "array" }],
        },
      ],
    };
    expect(field(schema).warnings.join()).not.toContain("takes a file");
  });

  it("accepts a list of files that allOf describes twice", () => {
    const list = (items: Json): Json => ({ type: "array", items });
    expect(
      accepts(
        {
          type: "object",
          properties: { f: { allOf: [list(binary), list(str)] } },
        },
        [{ f: [text("a")] }, { f: ["x"] }],
      ),
    ).toEqual([true, false]);
  });

  const list = (more: Record<string, Json>): Json => ({
    type: "array",
    ...more,
  });
  it.each<[string, Json]>([
    ["contains", list({ items: binary, contains: binary })],
    ["a looser contains", list({ items: binary, contains: str })],
    ["contains beside untyped items", list({ items: {}, contains: str })],
    ["contains alone", list({ contains: binary })],
    [
      "contains in allOf",
      { allOf: [list({ items: binary }), { contains: binary }] },
    ],
    [
      "contains with alternatives",
      list({ items: { oneOf: [binary, str] }, contains: binary }),
    ],
    ["unevaluatedItems", list({ unevaluatedItems: binary })],
    ["not", list({ items: binary, not: { contains: { const: "" } } })],
    ["if", list({ items: binary, if: { minItems: 1 }, then: { items: str } })],
  ])("accepts a list of files with %s", (_name, schema) => {
    const file = text("a");
    expect(
      accepts({ type: "object", properties: { f: schema } }, [
        { f: [file, file] },
        { f: [{ path: "/etc/passwd" }] },
      ]),
    ).toEqual([true, false]);
  });

  it("keeps the count that contains asks for", () => {
    const schema = list({
      items: binary,
      contains: binary,
      minContains: 2,
      maxContains: 3,
    });
    const files = (n: number) => ({
      f: Array.from({ length: n }, () => text("a")),
    });
    expect(
      accepts(
        { type: "object", properties: { f: schema } },
        [1, 2, 3, 4].map(files),
      ),
    ).toEqual([false, true, true, false]);
  });

  it("leaves contains as it is in a list of text", () => {
    const schema = list({ items: str, contains: { const: "x" } });
    expect(
      accepts({ type: "object", properties: { f: schema } }, [
        { f: ["x"] },
        { f: ["y"] },
      ]),
    ).toEqual([true, false]);
  });

  it.each<[string, Record<string, Json>]>([
    ["then", { if: { required: ["f"] }, then: { properties: { f: str } } }],
    ["if", { if: { properties: { f: str } }, then: { required: ["g"] } }],
    ["not", { not: { properties: { f: { const: "" } }, required: ["f"] } }],
    ["not in allOf", { not: { allOf: [{ properties: { f: str } }] } }],
    [
      "dependentSchemas",
      { dependentSchemas: { f: { properties: { f: binary } } } },
    ],
    ["patternProperties", { patternProperties: { "^f": str } }],
    [
      "additionalProperties",
      { additionalProperties: binary, allOf: [{ properties: { f: binary } }] },
    ],
  ])("accepts a file the body also describes in %s", (_name, more) => {
    const body = { type: "object", properties: { f: binary, g: str }, ...more };
    if (_name === "additionalProperties") body.properties = { g: str } as never;
    expect(
      accepts(body, [
        { f: text("a"), g: "x" },
        { f: "x", g: "x" },
      ]),
    ).toEqual([true, false]);
  });

  const rules = (more: Record<string, Json>): Json => ({
    type: "object",
    properties: { f: binary, g: str, h: str },
    ...more,
  });
  const f = text("a");
  const special: Json = { properties: { f: { const: "special" } } };

  it("keeps what patterns say of the other fields", () => {
    const body = rules({
      patternProperties: {
        "^g$": { enum: ["safe"] },
        "^[fh]": { maxLength: 1 },
      },
    });
    expect(
      accepts(body, [
        { f, g: "safe", h: "x" },
        { f, g: "invalid" },
        { f, h: "xx" },
        { f, g2: "x" },
        { f, hh: "x" },
      ]),
    ).toEqual([true, false, false, false, false]);
  });

  it("keeps a pattern beside a field whose name has special characters", () => {
    const body: Json = {
      type: "object",
      properties: { "f.[0]": binary, "fx[0]": str },
      patternProperties: { "0": { const: "x" } },
    };
    expect(
      accepts(body, [
        { "f.[0]": f, "fx[0]": "x" },
        { "f.[0]": f, "fx[0]": "y" },
      ]),
    ).toEqual([true, false]);
  });

  it("keeps additionalProperties for the other fields", () => {
    const body: Json = {
      allOf: [
        { type: "object", properties: { f: binary, g: str } },
        { additionalProperties: { const: "x" } },
      ],
    };
    expect(
      accepts(body, [
        { f, g: "x" },
        { f, g: "y" },
      ]),
    ).toEqual([true, false]);
  });

  it.each<[string, Json]>([
    ["properties", special],
    ["allOf", { allOf: [special] }],
    ["anyOf", { anyOf: [special, { required: ["h"] }] }],
    ["not", { not: { not: special } }],
    ["patternProperties", { patternProperties: { "^f": { const: "" } } }],
    ["additionalProperties", { additionalProperties: { const: "" } }],
  ])(
    "drops an if that depends on a file through %s, as a whole",
    (_name, test) => {
      const body = rules({
        if: test,
        then: { required: ["g"] },
        else: { required: ["h"] },
      });
      expect(accepts(body, [{ f }, { f, g: "x" }, { f, h: "x" }])).toEqual([
        true,
        true,
        true,
      ]);
    },
  );

  it("keeps the rest of a then that also describes a file", () => {
    const body = rules({
      if: { required: ["g"] },
      then: { properties: { f: binary, h: { const: "x" } }, required: ["h"] },
    });
    expect(
      accepts(body, [{ f }, { f, g: "x" }, { f, g: "x", h: "x" }]),
    ).toEqual([true, false, true]);
  });

  it("does not make two alternatives hold where one did", () => {
    const body = rules({
      oneOf: [
        { not: special },
        { if: special, then: { required: ["g"] }, else: false },
      ],
    });
    expect(accepts(body, [{ f }])).toEqual([true]);
  });

  it.each<[string, Json, boolean]>([
    ["an if", rules({ if: special, then: { required: ["g"] } }), true],
    ["a not", rules({ not: special }), true],
    ["a pattern", rules({ patternProperties: { f: str } }), true],
    [
      "a not in the field",
      rules({
        properties: {
          f: { type: "array", items: binary, not: { maxItems: 1 } },
        },
      }),
      true,
    ],
    [
      "an if on another field",
      rules({ if: { required: ["f"] }, then: { required: ["g"] } }),
      false,
    ],
    [
      "a described field",
      rules({ if: { properties: { f: { description: "d" } } }, then: true }),
      false,
    ],
  ])(
    "warns of %s that is not checked, when it is about a file",
    (_name, body, warned) => {
      const { warnings } = load({ [MULTIPART]: { schema: body } });
      expect(warnings).toHaveLength(warned ? 1 : 0);
      if (warned)
        expect(warnings[0]?.message).toContain('"f" takes a file, and what');
    },
  );

  it("keeps the conditions that do not describe a file", () => {
    const body: Json = {
      type: "object",
      properties: { f: binary, g: str },
      if: { required: ["f"] },
      then: { required: ["g"] },
      not: { properties: { g: { const: "bad" } }, required: ["g"] },
    };
    expect(
      accepts(body, [
        { f: text("a"), g: "x" },
        { f: text("a") },
        { f: text("a"), g: "bad" },
      ]),
    ).toEqual([true, false, false]);
  });

  it("accepts a file that two parts of the body's allOf declare", () => {
    const body = (f: Json): Json => ({
      type: "object",
      properties: { f, g: str },
    });
    for (const allOf of [
      [body(str), body(binary)],
      [body(binary), body(str)],
    ])
      expect(accepts({ allOf }, [{ f: text("a") }, { f: "x" }])).toEqual([
        true,
        false,
      ]);
    expect(
      accepts({ anyOf: [{ allOf: [body(str), body(binary)] }, false] }, [
        { f: text("a") },
      ]),
    ).toEqual([true]);
  });

  describe("a body alternative that is removed", () => {
    const grid: Json = { type: "array", items: { type: "array" } };
    const branch = (properties: Record<string, Json>, required: string[]) => ({
      type: "object",
      properties,
      required,
    });
    const upload = branch({ f: binary }, ["f"]);
    const formOf = (schema: Json) => {
      const operation = load({ [MULTIPART]: { schema } }).operations[0];
      return operation?.requestBody?.form?.map((f) => [f.name, f.part]);
    };
    const bad = branch({ f: object, bad: grid }, ["f", "bad"]);

    it.each<[string, Json]>([
      ["first", { anyOf: [bad, upload] }],
      ["last", { anyOf: [upload, bad] }],
      ["inside another", { anyOf: [{ allOf: [bad] }, upload] }],
      [
        "after its part was read",
        {
          anyOf: [
            {
              allOf: [
                branch({ f: object }, ["f"]),
                { required: ["bad"], properties: { bad: grid } },
              ],
            },
            upload,
          ],
        },
      ],
      [
        "for a field that nothing declares",
        { anyOf: [branch({ f: object }, ["f", "none"]), upload] },
      ],
      [
        "for a field whose only declaration was removed",
        {
          anyOf: [
            branch({ f: object }, ["f", "g"]),
            branch({ g: { type: "string" }, bad: grid }, ["bad"]),
            upload,
          ],
        },
      ],
    ])("does not decide what the field takes: %s", (_name, schema) => {
      expect(formOf(schema)).toEqual([["f", files()]]);
    });

    it("does not block one that is needed for another field", () => {
      expect(
        formOf({
          anyOf: [
            branch({ f: binary }, ["none"]),
            branch({ f: object, g: { type: "string" } }, ["f", "g"]),
            branch({ h: { type: "string" } }, []),
          ],
        })?.map(([name]) => name),
      ).toEqual(["f", "g", "h"]);
    });

    it("stays removed when that lets another one offer what it needs", () => {
      expect(
        formOf({
          anyOf: [
            branch({ f: object }, ["f", "g"]),
            branch({ f: binary, g: { type: "string" } }, ["f"]),
          ],
        }),
      ).toEqual([
        ["f", files()],
        ["g", { text: {} }],
      ]);
    });

    it("keeps the fields that two alternatives share", () => {
      expect(
        formOf({ anyOf: [upload, branch({ f: binary, g: object }, [])] }),
      ).toEqual([
        ["f", files()],
        ["g", json()],
      ]);
    });
  });

  it("leaves out a field whose name a part cannot carry", () => {
    const api = load({
      [MULTIPART]: {
        schema: {
          type: "object",
          properties: { 'a"b': { type: "string" }, ok: binary },
        },
      },
    });
    expect(api.operations[0]?.requestBody?.form?.map((f) => f.name)).toEqual([
      "ok",
    ]);
    expect(api.warnings[0]?.message).toContain("part's name");
  });

  it("does not take an untyped field for a file in OpenAPI 3.0", () => {
    expect(field({}, undefined, "3.0.3").field).toEqual(part({ text: {} }));
  });

  it.each<[string, Record<string, Json>, string | undefined]>([
    [
      "JSON before it",
      { "application/json": {}, file: binary },
      "application/json",
    ],
    ["a form before it, without a file", { file: { type: "string" } }, FORM],
    ["it before a form, with a file", { file: binary }, MULTIPART],
    ["a form, when it cannot be read", { file: false }, FORM],
  ])("chooses %s", (_name, { file, ...more }, expected) => {
    const media = (schema: Json): Json => ({
      schema: { type: "object", properties: { f: schema } },
    });
    const api = load({
      ...more,
      [FORM]: media({ type: "string" }),
      [MULTIPART]: media(file ?? {}),
    });
    expect(api.operations[0]?.requestBody?.contentType).toBe(expected);
  });

  it("uses a form when the multipart one is not an object", () => {
    const api = load({
      [FORM]: {
        schema: { type: "object", properties: { f: { type: "string" } } },
      },
      [MULTIPART]: "x",
    });
    expect(api.operations[0]?.requestBody?.contentType).toBe(FORM);
  });
});

// The input schema refuses most of these first; the encoder does not rely on it.
describe("encodeMultipart", () => {
  const field = (part: FormField["part"]): FormField => ({
    name: "f",
    style: "form",
    explode: true,
    ...(part !== undefined && { part }),
  });
  const encode = (f: FormField, value: unknown, boundary?: () => string) =>
    encodeMultipart({ f: value }, [f], [], 10_000, boundary);
  const file = field({ file: { contentTypes: [] } });

  it.each<[string, FormField, unknown, string]>([
    ["text for a file", file, "/etc/passwd", "must be a file"],
    [
      "text for an object",
      field({ json: { contentType: "a/b" } }),
      "x",
      "must be an object",
    ],
    ["a list in a list", field({ text: {} }), [["x"]], "nested value"],
    ["an object for text", field({ text: {} }), { a: 1 }, "nested value"],
    ["half a file", file, { filename: "a" }, "must be a file"],
    [
      "a type outside the range",
      field({ file: { contentTypes: ["image/*"] } }),
      { ...png, contentType: "text/plain" },
      "accepts: image/*",
    ],
    [
      "a key that ends the name",
      field(undefined),
      { 'a"\r\nX: 1': "x" },
      "form field name",
    ],
  ])("refuses %s", (_name, f, value, message) => {
    expect(() => encode(f, value)).toThrow(message);
  });

  it("accepts a type in the range the description gives", () => {
    const { contentType, body } = encode(
      field({ file: { contentTypes: ["image/*"] } }),
      { ...png, contentType: "image/webp" },
    );
    expect(readMultipart(contentType, body).parts[0]?.contentType).toBe(
      "image/webp",
    );
  });

  it("sends text as UTF-8 only, and bytes in any charset", () => {
    const contentType = "text/csv; charset=iso-8859-1";
    for (const f of [file, field({ file: { contentTypes: [contentType] } })]) {
      const given = f === file ? { contentType } : {};
      expect(() => encode(f, { ...text("a", "é"), ...given })).toThrow(
        "give the content as base64",
      );
      const sent = encode(f, {
        filename: "a",
        content: Buffer.from("é", "latin1").toString("base64"),
        encoding: "base64",
        ...given,
      });
      expect(readMultipart(sent.contentType, sent.body).parts[0]).toEqual({
        name: "f",
        filename: "a",
        contentType,
        data: Buffer.from([0xe9]),
      });
    }
  });

  it("draws another boundary when the content has the first one", () => {
    const taken = "b".repeat(60);
    const boundaries = [taken, taken, "c".repeat(60)];
    const { contentType, body } = encode(
      file,
      text("a", `x\r\n--${taken}--\r\n`),
      () => boundaries.shift() ?? "",
    );
    const read = readMultipart(contentType, body);
    expect(read.boundary).toBe("c".repeat(60));
    expect(read.parts).toHaveLength(1);
  });

  it("does not use one boundary twice", () => {
    const types = [1, 2, 3].map(() => encode(file, text("a")).contentType);
    expect(new Set(types).size).toBe(3);
  });

  it("is not what a URL-encoded form can carry", () => {
    expect(() => encodeForm({ f: text("a") }, [file])).toThrow(
      "needs a multipart/form-data body",
    );
  });
});
