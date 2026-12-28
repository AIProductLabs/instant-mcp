// Form bodies and `+json` bodies, from the description to the bytes the API
// receives (specs/267-form-bodies).
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeConfig } from "../src/config/index.js";
import { ArgumentValidator } from "../src/executor/index.js";
import {
  normalizeOpenApiDocument,
  OpenApiFileSource,
  type ApiDescription,
} from "../src/openapi/index.js";
import type { Json } from "../src/openapi/refs.js";
import { createRuntime } from "../src/runtime/index.js";
import {
  httpSettings,
  startServer,
  type TestServer,
} from "./executor/helpers.js";

const FORM = "application/x-www-form-urlencoded";
const fixture = (name: string) =>
  fileURLToPath(new URL(`./openapi/fixtures/${name}`, import.meta.url));

let upstream: TestServer;
beforeAll(async () => {
  upstream = await startServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end("{}");
  });
});
afterAll(() => upstream.close());

async function runtimeFor(
  file: string,
  operationId: string,
  allowWrite = true,
) {
  const config: RuntimeConfig = {
    version: 1,
    source: "/test/config.yaml",
    api: { openapi: fixture(file), baseUrl: upstream.origin },
    operations: new Map([[operationId, { allowWrite }]]),
    http: httpSettings({ allowPrivateNetwork: true }),
    server: { transport: "stdio", host: "127.0.0.1", port: 3000 },
  };
  return createRuntime({ config });
}

function load(
  content: Record<string, Json>,
  required = true,
  version = "3.1.0",
): ApiDescription {
  return normalizeOpenApiDocument({
    openapi: version,
    info: { title: "t", version: "1" },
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
}
const form = (schema: Json, encoding?: Json): Record<string, Json> => ({
  [FORM]: { schema, ...(encoding !== undefined && { encoding }) },
});

describe.each(["form-openapi30.yaml", "form-openapi31.yaml"])(
  "form bodies: %s",
  (file) => {
    it("offers what can be written, and names what cannot", async () => {
      const api = await new OpenApiFileSource(fixture(file)).load();
      expect(api.operations.map((op) => op.operationId)).toEqual([
        "createCustomer",
      ]);
      const body = api.operations[0]?.requestBody;
      expect(body?.contentType).toBe(FORM);
      expect(body?.form).toEqual([
        { name: "email", style: "form", explode: true },
        { name: "note", style: "form", explode: true },
        { name: "tags", style: "form", explode: true },
        { name: "codes", style: "form", explode: false },
        { name: "metadata", style: "deepObject", explode: true },
        { name: "address", style: "deepObject", explode: true },
        { name: "size", style: "form", explode: true },
        { name: "range", style: "form", explode: false },
      ]);
      expect(body?.schema).toMatchObject({
        type: "object",
        required: ["email"],
        additionalProperties: false,
        properties: {
          // Null has no form.
          note: { type: "string" },
          metadata: { anyOf: [{ type: "object" }] },
        },
      });
      const messages = api.warnings.map((w) => `${w.code} ${w.message}`);
      expect(messages).toHaveLength(5);
      for (const [i, text] of [
        'ignored-request-body POST /customers: form field "metadata" is offered without',
        'ignored-request-body POST /customers: optional form field "billing"',
        'ignored-request-body POST /customers: optional form field "shipping"',
        'ignored-request-body POST /customers: optional form field "flags"',
        'unsupported-construct POST /orders skipped: required form field "items"',
      ].entries())
        expect(messages[i]).toContain(text);
    });

    it("sends each field as its encoding says", async () => {
      const runtime = await runtimeFor(file, "createCustomer");
      const result = await runtime.callTool("createCustomer", {
        body: {
          email: "a+b@example.com",
          tags: ["x&y=z", "two words"],
          codes: [1, 2],
          metadata: { "order id": "6735" },
          address: { city: "Zürich", zip: "8001" },
          size: { w: 3, h: 4 },
          range: { from: 1, to: 9 },
        },
      });
      expect(result.ok, result.body).toBe(true);
      const request = upstream.requests.at(-1);
      expect(request?.headers["content-type"]).toBe(FORM);
      expect([...new URLSearchParams(request?.body)]).toEqual([
        ["email", "a+b@example.com"],
        ["tags", "x&y=z"],
        ["tags", "two words"],
        ["codes", "1,2"],
        ["metadata[order id]", "6735"],
        ["address[city]", "Zürich"],
        ["address[zip]", "8001"],
        ["w", "3"],
        ["h", "4"],
        ["range", "from,1,to,9"],
      ]);
    });

    it.each([
      ["a missing required field", { note: "x" }],
      ["a wrong type", { email: 5 }],
      ["an unknown field", { email: "a", admin: "1" }],
      ["a field that was left out", { email: "a", billing: { city: "x" } }],
      ["a null", { email: "a", note: null }],
      ["a key that sets another field", { email: "a", size: { email: "b" } }],
      ["a key with a bracket", { email: "a", metadata: { "a][b": "c" } }],
      ["an empty list", { email: "a", tags: [] }],
      ["a comma in a joined object", { email: "a", range: { "x,y": 1 } }],
      ["a nested value", { email: "a", size: { w: 1, z: { deep: 1 } } }],
    ])("refuses %s before anything is sent", async (_name, body) => {
      const runtime = await runtimeFor(file, "createCustomer");
      const before = upstream.requests.length;
      const result = await runtime.callTool("createCustomer", { body });
      expect(result.ok).toBe(false);
      expect(result).toMatchObject({ errorCode: "invalid-arguments" });
      expect(upstream.requests.length).toBe(before);
    });

    it("is a write like any other: not a tool without allowWrite", async () => {
      const outcome = await runtimeFor(file, "createCustomer", false).then(
        (runtime) => runtime.tools.map((tool) => tool.name),
        () => [],
      );
      expect(outcome).toEqual([]);
    });
  },
);

describe("form bodies: Swagger 2.0", () => {
  it("reads formData parameters, without files", async () => {
    const api = await new OpenApiFileSource(
      fixture("form-swagger2.yaml"),
    ).load();
    expect(api.operations.map((op) => op.operationId)).toEqual([
      "createCustomer",
    ]);
    const body = api.operations[0]?.requestBody;
    expect(body).toMatchObject({ required: true, contentType: FORM });
    expect(body?.form).toEqual([
      { name: "email", style: "form", explode: true },
      { name: "tags", style: "form", explode: true },
      { name: "codes", style: "form", explode: false },
    ]);
    expect(body?.schema).toMatchObject({
      properties: { email: { type: "string", description: "Where to write" } },
    });
    const messages = api.warnings.map((w) => w.message).join("\n");
    for (const text of [
      '"photo"',
      '"flags"',
      '"grid"',
      "collectionFormat pipes",
    ])
      expect(messages).toContain(text);
    expect(
      api.warnings
        .filter((w) => w.code === "unsupported-construct")
        .map((w) => w.operation),
    ).toEqual(["POST /flags", "POST /photo"]);
  });

  it("sends them", async () => {
    const runtime = await runtimeFor("form-swagger2.yaml", "createCustomer");
    const result = await runtime.callTool("createCustomer", {
      body: { email: "a@b.c", tags: ["1", "2"], codes: [3, 4] },
    });
    expect(result.ok, result.body).toBe(true);
    expect(upstream.requests.at(-1)?.body).toBe(
      "email=a%40b.c&tags=1&tags=2&codes=3%2C4",
    );
  });
});

describe("form bodies: what is refused", () => {
  const object: Json = {
    type: "object",
    properties: { a: { type: "string" } },
  };
  it.each<[string, Json, Json | undefined]>([
    ["an object with no encoding", object, undefined],
    [
      "deepObject with explode: false",
      object,
      { style: "deepObject", explode: false },
    ],
    [
      "deepObject on a list",
      { type: "array", items: {} },
      { style: "deepObject" },
    ],
    ["deepObject on text", { type: "string" }, { style: "deepObject" }],
    ["a list of objects", { type: "array", items: object }, { style: "form" }],
    ["a contentType", object, { contentType: "application/json" }],
    ["a non-boolean explode", { type: "string" }, { explode: "yes" }],
    ["an unknown style", { type: "string" }, { style: "spaceDelimited" }],
  ])("%s", (_name, field, encoding) => {
    const schema = (required: string[]): Json => ({
      type: "object",
      required,
      properties: { f: field, ok: { type: "string" } },
    });
    const enc = encoding === undefined ? undefined : { f: encoding };
    const needed = load(form(schema(["f"]), enc));
    expect(needed.operations).toEqual([]);
    expect(needed.warnings[0]?.message).toContain('"f"');
    const optional = load(form(schema([]), enc));
    expect(
      optional.operations[0]?.requestBody?.form?.map((f) => f.name),
    ).toEqual(["ok"]);
    expect(optional.warnings[0]?.message).toContain('"f"');
  });

  it("skips a required form without described fields, and ignores an optional one", () => {
    for (const schema of [{}, { type: "string" }, { type: "object" }]) {
      expect(load(form(schema)).operations).toEqual([]);
      const optional = load(form(schema), false);
      expect(optional.operations[0]?.requestBody).toBeUndefined();
      expect(optional.warnings).toHaveLength(1);
    }
  });

  it("says nothing of an optional form that declares it has no fields", () => {
    const api = load(form({ type: "object", properties: {} }), false);
    expect(api.operations[0]?.requestBody).toBeUndefined();
    expect(api.warnings).toEqual([]);
  });

  it("reads fields through allOf and closes the whole body", () => {
    const api = load(
      form({
        allOf: [
          { type: "object", properties: { a: { type: "string" }, n: object } },
          { type: "object", required: ["b"], properties: { b: {} } },
        ],
      }),
    );
    const body = api.operations[0]?.requestBody;
    expect(body?.form?.map((f) => f.name)).toEqual(["a", "b"]);
    expect(body?.schema).toMatchObject({ propertyNames: { enum: ["a", "b"] } });
    expect(body?.omittedFormFields).toEqual(["n"]);
    expect(JSON.stringify(body?.schema)).not.toContain('"n"');
  });
});

describe("form bodies: which values of a field stay", () => {
  const text: Json = { type: "string" };
  const nested: Json = { type: "object", properties: { a: { type: "array" } } };
  const deep: Json = { style: "deepObject" };
  /** The field's schema as offered; undefined when it was left out. */
  const offered = (field: Json, encoding?: Json) => {
    const api = load(
      form(
        { type: "object", properties: { f: field, ok: text } },
        encoding === undefined ? undefined : { f: encoding },
      ),
    );
    const schema = api.operations[0]?.requestBody?.schema as {
      properties: Record<string, unknown>;
    };
    return { schema: schema.properties["f"], warnings: api.warnings.length };
  };

  it.each<[string, Json, Json | undefined, unknown, number]>([
    ["any value", true, undefined, true, 0],
    ["no value", false, undefined, undefined, 1],
    ["only null", { type: "null" }, undefined, undefined, 1],
    ["a type list", { type: ["string", "object"] }, undefined, text, 1],
    ["null in a type list", { type: ["string", "null"] }, undefined, text, 0],
    [
      "null as an alternative",
      { oneOf: [text, { type: "null" }] },
      undefined,
      { oneOf: [text] },
      0,
    ],
    ["no alternative", { anyOf: [nested] }, undefined, undefined, 1],
    ["one bad part of allOf", { allOf: [text, nested] }, deep, undefined, 1],
    ["an untyped object", { properties: { a: text } }, undefined, undefined, 1],
    [
      "an untyped object with a style",
      { properties: { a: text } },
      deep,
      { properties: { a: text } },
      0,
    ],
    ["an untyped list", { items: text }, undefined, { items: text }, 0],
    [
      "an untyped list of lists",
      { items: { items: {} } },
      undefined,
      undefined,
      1,
    ],
    [
      "a tuple",
      { type: "array", prefixItems: [text], items: false },
      undefined,
      { type: "array", prefixItems: [text], items: false },
      0,
    ],
    [
      "a tuple with an object",
      { type: "array", prefixItems: [nested] },
      undefined,
      undefined,
      1,
    ],
    [
      "a map of objects",
      { type: "object", additionalProperties: nested },
      deep,
      undefined,
      1,
    ],
    [
      "a list whose items lose an alternative",
      { type: "array", items: { type: ["string", "array"] } },
      undefined,
      { type: "array", items: text },
      1,
    ],
  ])("%s", (_name, field, encoding, schema, warnings) => {
    expect(offered(field, encoding)).toEqual({ schema, warnings });
  });

  it("skips an operation whose required field is not described", () => {
    const api = load(
      form({ type: "object", required: ["b"], properties: { a: text } }),
    );
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]?.message).toContain('"b" is not described');
  });

  it("does not need a readOnly field", () => {
    const api = load(
      form({
        type: "object",
        required: ["a", "id"],
        properties: { a: text, id: { ...nested, readOnly: true } },
      }),
    );
    expect(api.operations[0]?.requestBody?.schema).toMatchObject({
      required: ["a"],
    });
  });

  it("refuses a Swagger 2.0 form field without a type", () => {
    const api = normalizeOpenApiDocument({
      swagger: "2.0",
      info: { title: "t", version: "1" },
      paths: {
        "/x": {
          post: {
            operationId: "x",
            parameters: [{ name: "f", in: "formData" }],
          },
        },
      },
    });
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]?.code).toBe("invalid-operation");
  });
});

describe("form bodies: alternatives", () => {
  const text: Json = { type: "string" };
  const nested: Json = { type: "object", properties: { a: text } };
  const branch = (
    required: string[],
    properties: Record<string, Json>,
  ): Json => ({
    type: "object",
    required,
    properties,
  });
  const names = (api: ApiDescription) =>
    api.operations[0]?.requestBody?.form?.map((f) => f.name);
  const accepts = (api: ApiDescription, body: unknown) => {
    const operation = api.operations[0];
    if (operation === undefined) throw new Error("not loaded");
    return new ArgumentValidator().check(operation, { body }).ok;
  };

  it.each(["oneOf", "anyOf"])(
    "%s: an alternative that needs an unsupported field does not skip the others",
    (key) => {
      const api = load(
        form({
          [key]: [
            branch(["payload"], { payload: nested, memo: text }),
            branch(["name"], { name: text }),
          ],
        }),
      );
      expect(names(api)).toEqual(["name"]);
      expect(accepts(api, { name: "Alice" })).toBe(true);
      expect(accepts(api, { memo: "x" })).toBe(false);
      expect(accepts(api, {})).toBe(false);
      expect(api.operations[0]?.requestBody?.omittedFormFields).toEqual([
        "payload",
        "memo",
      ]);
      const messages = api.warnings.map((w) => w.message).join("\n");
      expect(messages).toContain('"payload"');
      expect(messages).toContain('"memo"');
    },
  );

  it("keeps a field in the alternative that can send it", () => {
    const api = load(
      form({
        anyOf: [
          branch(["payload"], { payload: nested }),
          branch(["payload"], { payload: text }),
          branch(["name"], { name: text, payload: nested }),
        ],
      }),
    );
    expect(names(api)).toEqual(["payload", "name"]);
    expect(accepts(api, { payload: "x" })).toBe(true);
    expect(accepts(api, { name: "x" })).toBe(true);
    expect(accepts(api, { name: "x", payload: { a: "x" } })).toBe(false);
    expect(api.warnings[0]?.message).toContain('"payload" is offered without');
  });

  it("offers nothing of an alternative that is removed for a part of it", () => {
    const api = load(
      form({
        anyOf: [
          {
            allOf: [branch([], { memo: text })],
            oneOf: [branch(["payload"], { payload: nested })],
          },
          branch(["name"], { name: text }),
        ],
      }),
    );
    expect(names(api)).toEqual(["name"]);
    expect(accepts(api, { name: "x", memo: "y" })).toBe(false);
  });

  it("says so when the removed alternative had another kind of a field", () => {
    const api = load(
      form({
        oneOf: [
          branch(["payload"], { payload: nested }),
          branch(["payload"], { payload: text }),
        ],
      }),
    );
    expect(names(api)).toEqual(["payload"]);
    expect(api.warnings.map((w) => w.message)).toEqual([
      expect.stringContaining('"payload" is offered without'),
    ]);
  });

  it("reads alternatives that only list what is required", () => {
    const api = load(
      form({
        type: "object",
        properties: { payload: nested, name: text },
        anyOf: [{ required: ["payload"] }, { required: ["name"] }],
      }),
    );
    expect(names(api)).toEqual(["name"]);
    expect(accepts(api, { name: "x" })).toBe(true);
    expect(accepts(api, {})).toBe(false);
  });

  it("removes an alternative that needs a field only a removed one describes", () => {
    const api = load(
      form({
        anyOf: [
          branch(["payload"], { payload: nested, memo: text }),
          { required: ["memo"] },
          branch([], { name: text }),
        ],
      }),
    );
    expect(names(api)).toEqual(["name"]);
    const schema = api.operations[0]?.requestBody?.schema as {
      anyOf: unknown[];
    };
    expect(schema.anyOf).toHaveLength(1);
  });

  it.each<[string, Json]>([
    [
      "no alternative can be sent",
      { oneOf: [branch(["payload"], { payload: nested }), false] },
    ],
    [
      "the body itself requires it",
      {
        ...(branch(["payload"], { payload: nested }) as object),
        anyOf: [branch([], { name: text })],
      },
    ],
    [
      "allOf requires it",
      {
        allOf: [{ required: ["payload"] }, branch([], { payload: nested })],
        anyOf: [branch([], { name: text })],
      },
    ],
    [
      "every alternative inside allOf requires it",
      {
        properties: { name: text },
        allOf: [{ anyOf: [branch(["payload"], { payload: nested })] }],
      },
    ],
  ])("skips the operation when %s", (_name, schema) => {
    const api = load(form(schema));
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]?.message).toContain(
      'required form field "payload" cannot be sent',
    );
  });

  it("bounds a chain of alternatives that remove each other", () => {
    const chain = Array.from({ length: 40 }, (_, i) =>
      branch([`f${i}`], { [`f${i + 1}`]: text }),
    );
    const api = load(form({ anyOf: [...chain, branch([], { name: text })] }));
    expect(api.operations).toEqual([]);
    expect(api.warnings[0]?.message).toContain("too deeply");
  });
});

describe("form bodies: constraints and reserved names", () => {
  const text: Json = { type: "string" };
  const map: Json = { type: "object", additionalProperties: text };
  const check = async (api: ApiDescription, body: unknown) => {
    const operation = api.operations[0];
    if (operation === undefined) throw new Error("not loaded");
    const { ApiExecutor } = await import("../src/executor/index.js");
    const before = upstream.requests.length;
    const result = await new ApiExecutor({
      baseUrl: upstream.origin,
      http: httpSettings({ allowPrivateNetwork: true }),
    }).execute(operation, { body });
    if (!result.ok) {
      expect(result.errorCode).toBe("invalid-arguments");
      expect(upstream.requests.length).toBe(before);
    }
    return result.ok;
  };

  it.each<[string, Record<string, Json>]>([
    ["additionalProperties", { additionalProperties: { maxLength: 3 } }],
    [
      "unevaluatedProperties",
      {
        unevaluatedProperties: { maxLength: 3 },
        anyOf: [{ required: ["code"] }],
        allOf: [{ properties: { other: text } }],
        properties: { code: { type: "string", maxLength: 3 } },
      },
    ],
    ["propertyNames", { propertyNames: { maxLength: 4 } }],
  ])("keeps %s of a composed body", async (keyword, more) => {
    const api = load(
      form({ allOf: [{ properties: { code: text, other: text } }], ...more }),
    );
    expect(JSON.stringify(api.operations[0]?.requestBody?.schema)).toContain(
      `"${keyword}"`,
    );
    expect(await check(api, { code: "abc" })).toBe(true);
    expect(await check(api, { code: "abc", undeclared: "x" })).toBe(false);
    expect(
      await check(
        api,
        keyword === "propertyNames" ? { other: "x" } : { code: "abcd" },
      ),
    ).toBe(false);
  });

  it.each<[string, Json, Json]>([
    [
      "left out",
      { roles: { type: "array", items: text } },
      { roles: { style: "spaceDelimited" } },
    ],
    ["named by the encoding only", {}, { roles: { style: "form" } }],
  ])(
    "does not let a key set a field that is %s",
    async (_name, more, encoding) => {
      const api = load(
        form(
          {
            type: "object",
            properties: { metadata: map, ...(more as object) },
          },
          {
            metadata: { style: "form", explode: true },
            ...(encoding as object),
          },
        ),
      );
      expect(await check(api, { metadata: { roles: "admin" } })).toBe(false);
      expect(await check(api, { metadata: { colour: "red" } })).toBe(true);
    },
  );

  it("does not let a key set a field declared in a condition", async () => {
    const api = load(
      form(
        {
          type: "object",
          properties: { metadata: map },
          if: { required: ["metadata"] },
          then: { properties: { roles: text } },
          dependentSchemas: { metadata: { properties: { owner: text } } },
        },
        { metadata: { style: "form" } },
      ),
    );
    expect(await check(api, { metadata: { roles: "admin" } })).toBe(false);
    expect(await check(api, { metadata: { owner: "me" } })).toBe(false);
    expect(await check(api, { metadata: { colour: "red" } })).toBe(true);
  });

  it("reserves the name of a Swagger 2.0 file field", async () => {
    const api = await new OpenApiFileSource(
      fixture("form-swagger2.yaml"),
    ).load();
    expect(
      [...(api.operations[0]?.requestBody?.omittedFormFields ?? [])].sort(),
    ).toEqual(["flags", "grid", "photo"]);
  });
});

describe("the choice of media type", () => {
  const media: Json = {
    schema: { type: "object", properties: { a: { type: "string" } } },
  };
  it.each<[string, string[], string | undefined]>([
    [
      "JSON first",
      [FORM, "application/merge-patch+json", "application/json; charset=utf-8"],
      "application/json",
    ],
    [
      "then +json",
      [FORM, "application/merge-patch+json"],
      "application/merge-patch+json",
    ],
    ["then a form", ["application/xml", FORM], FORM],
    [
      "parameters are kept",
      ['application/vnd.api+json; ext="x"'],
      'application/vnd.api+json; ext="x"',
    ],
    ["not a range", ["application/*+json"], undefined],
    ["not a line break", ["application/a+json;\r\nx-evil: 1"], undefined],
    ["then a multipart form", ["multipart/form-data"], "multipart/form-data"],
    [
      "not a line break before the parameters",
      ["application/vendor+json\r\n; charset=utf-8"],
      undefined,
    ],
    ["not a line break at the end", ["application/vendor+json\n"], undefined],
    ["not a tab", ["application/vendor+json\t;a=b"], undefined],
    ["not a wide space", ["application/vendor+json\u00a0;a=b"], undefined],
  ])("%s", (_name, types, expected) => {
    const api = load(Object.fromEntries(types.map((type) => [type, media])));
    expect(api.operations[0]?.requestBody?.contentType).toBe(expected);
  });

  it("sends a +json body as JSON with its own media type", async () => {
    const { ApiExecutor } = await import("../src/executor/index.js");
    const executor = new ApiExecutor({
      baseUrl: upstream.origin,
      http: httpSettings({ allowPrivateNetwork: true }),
    });
    const operation = load({ "application/merge-patch+json": {} })
      .operations[0];
    if (operation === undefined) throw new Error("not loaded");
    const result = await executor.execute(operation, {
      body: { a: null, b: { c: [1] } },
    });
    expect(result.ok).toBe(true);
    const request = upstream.requests.at(-1);
    expect(request?.headers["content-type"]).toBe(
      "application/merge-patch+json",
    );
    expect(request?.body).toBe('{"a":null,"b":{"c":[1]}}');
  });

  it("reads a +json type from a Swagger 2.0 consumes", () => {
    const api = normalizeOpenApiDocument({
      swagger: "2.0",
      info: { title: "t", version: "1" },
      consumes: ["application/vnd.api+json"],
      paths: {
        "/x": {
          post: {
            operationId: "x",
            parameters: [{ name: "b", in: "body", required: true, schema: {} }],
          },
        },
      },
    });
    expect(api.operations[0]?.requestBody?.contentType).toBe(
      "application/vnd.api+json",
    );
  });
});
