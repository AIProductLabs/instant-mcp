// Request schemas over the size limit (specs/344-large-schemas).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import {
  ArgumentValidator,
  buildInputSchema,
} from "../src/executor/arguments.js";
import { normalizeOpenApiDocument } from "../src/openapi/index.js";
import type { Json, JsonObject } from "../src/openapi/refs.js";

const ref = (name: string): Json => ({ $ref: `#/components/schemas/${name}` });
const object = (properties: JsonObject, more: JsonObject = {}): JsonObject => ({
  type: "object",
  properties,
  ...more,
});
/** `n` properties made by `make`. */
const fields = (n: number, make: (i: number) => Json): JsonObject =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, make(i)]));

function document(
  body: Json,
  schemas: JsonObject = {},
  content?: JsonObject,
): JsonObject {
  return {
    openapi: "3.1.0",
    info: { title: "Test", version: "1" },
    servers: [{ url: "https://api.example.com" }],
    paths: {
      "/a": {
        post: {
          operationId: "a",
          requestBody: {
            required: true,
            content: content ?? { "application/json": { schema: body } },
          },
          responses: { "200": { description: "ok" } },
        },
      },
    },
    components: { schemas },
  };
}

function load(body: Json, schemas: JsonObject, maxSchemaNodes?: number) {
  const description = normalizeOpenApiDocument(document(body, schemas), {
    limits: maxSchemaNodes === undefined ? {} : { maxSchemaNodes },
  });
  const [operation] = description.operations;
  const validator = new ArgumentValidator();
  return {
    warnings: description.warnings,
    input: operation && (buildInputSchema(operation) as JsonObject),
    accepts: (value: unknown) =>
      operation !== undefined && validator.check(operation, { body: value }).ok,
  };
}

/** A type with some size of its own. */
const LEAF = object(
  fields(5, () => ({ type: "string", maxLength: 3 })),
  { additionalProperties: false },
);

describe("a schema that repeats its types", () => {
  const wide = object({ ...fields(20, () => ref("Leaf")), id: ref("Id") });
  const schemas = { Leaf: LEAF, Id: { type: "string" } };

  it("is written with each type once when it is too large", () => {
    const { input, warnings, accepts } = load(wide, schemas, 150);
    expect(warnings).toEqual([]);
    expect(input?.["$defs"]).toEqual({ Leaf: LEAF });
    // A type that is shorter than a reference is repeated.
    expect(JSON.stringify(input?.["properties"])).toContain(
      '"id":{"type":"string"}',
    );
    expect(accepts({ p3: { p0: "abc" } })).toBe(true);
    expect(accepts({ p3: { p0: "abcd" } })).toBe(false);
    expect(accepts({ p3: { other: "a" } })).toBe(false);
  });

  it("does not require a readOnly property behind many aliases", () => {
    const aliases: JsonObject = {
      A0: { type: "string", readOnly: true, description: "x".repeat(80) },
    };
    for (let i = 1; i <= 35; i++) aliases[`A${i}`] = ref(`A${i - 1}`);
    const body = object(
      { id: ref("A35"), ...fields(20, () => ref("Leaf")) },
      { required: ["id"] },
    );
    for (const limit of [undefined, 250]) {
      const { input, accepts } = load(body, { ...schemas, ...aliases }, limit);
      expect(input?.["$defs"] !== undefined).toBe(limit !== undefined);
      expect(accepts({ p0: { p0: "a" } })).toBe(true);
    }
  });

  it("stays inlined when it fits", () => {
    const { input } = load(wide, schemas);
    expect(JSON.stringify(input)).not.toContain("$ref");
  });

  it("counts a type that doubles at every level once", () => {
    const doubling: JsonObject = { T0: LEAF };
    for (let i = 1; i <= 25; i++)
      doubling[`T${i}`] = object({
        a: ref(`T${i - 1}`),
        b: ref(`T${i - 1}`),
      });
    const { warnings, input } = load(ref("T25"), doubling);
    expect(warnings).toEqual([]);
    expect(JSON.stringify(input).length).toBeLessThan(10_000);
  });
});

describe("a schema that is still too large", () => {
  const deep = object(
    {
      name: { type: "string" },
      small: LEAF,
      big: object(
        { rows: { type: "array", items: object(fields(60, () => LEAF)) } },
        { description: "The rows.", additionalProperties: false },
      ),
    },
    { required: ["name"] },
  );

  it("accepts any value at its deepest optional parts, and says so", () => {
    const { warnings, input, accepts } = load(deep, {}, 150);
    expect(warnings).toEqual([
      {
        code: "schema-simplified",
        operation: "POST /a",
        message:
          'POST /a: the input schema is too large, so these parts accept any value and only the API checks them: "big.rows[]"',
      },
    ]);
    expect(JSON.stringify(input)).toContain("the API checks this value");
    // What is above stays as it was; what is below is not checked.
    expect(accepts({ name: "a", small: { p0: "abcd" } })).toBe(false);
    expect(accepts({ name: "a", big: { other: 1 } })).toBe(false);
    expect(accepts({ name: "a", big: { rows: [1] } })).toBe(false);
    expect(accepts({ name: "a", big: { rows: [{ p0: 1 }] } })).toBe(true);
  });

  it("keeps the type and the description of a part", () => {
    const { input } = load(
      object({
        big: object(
          fields(60, () => ({ type: "string" })),
          { description: "The rows." },
        ),
      }),
      {},
      100,
    );
    const body = (input?.["properties"] as JsonObject)["body"] as JsonObject;
    expect((body["properties"] as JsonObject)["big"]).toEqual({
      type: "object",
      description:
        "Simplified, because the full schema is too large: the API checks this value. The rows.",
    });
  });

  it("never simplifies a required part, and is refused when that is too large", () => {
    const { warnings, input } = load(
      object(
        { all: object(fields(60, () => ({ type: "string" }))) },
        {
          required: ["all"],
        },
      ),
      {},
      100,
    );
    expect(input).toBeUndefined();
    expect(warnings.map((w) => w.message)).toEqual([
      "POST /a skipped: schema expands to more than 100 nodes",
    ]);
  });

  it("does not refuse a value that now matches two alternatives", () => {
    const option = (type: string) =>
      object({ v: object(fields(40, () => ({ type }))) });
    const { warnings, accepts } = load(
      object({ x: { oneOf: [option("string"), option("integer")] } }),
      {},
      60,
    );
    expect(warnings[0]?.code).toBe("schema-simplified");
    expect(accepts({ x: { v: { p0: "a" } } })).toBe(true);
  });

  it("is refused where accepting more would refuse a value the API takes", () => {
    const { input } = load(
      object({ x: { not: ref("Big") }, y: ref("Big") }),
      { Big: object({ v: object(fields(200, () => LEAF)) }) },
      300,
    );
    expect(input).toBeUndefined();
  });

  it("fits where simplified parts would be larger than references", () => {
    const big = object({
      deep: object(fields(60, () => ({ type: "string" }))),
    });
    for (const required of [["p0"], []]) {
      const { warnings, input, accepts } = load(
        object(
          fields(40, () => ref("Big")),
          { required },
        ),
        { Big: big },
        110,
      );
      expect(warnings.map((w) => w.code)).toEqual(["schema-simplified"]);
      expect(JSON.stringify(input)).toContain('"p39":{"$ref":"#/$defs/Big"}');
      expect(accepts({ p0: { deep: { p0: 1 } } })).toBe(true);
      expect(accepts({ p0: { deep: 1 } })).toBe(false);
    }
  });

  it("names every place that uses a simplified type, and keeps its type", () => {
    const { warnings, input } = load(
      object({ a: ref("Alias"), b: ref("Alias") }),
      {
        Alias: ref("Alias2"),
        Alias2: ref("Big"),
        Big: object(fields(60, () => ({ type: "string" }))),
      },
      30,
    );
    expect(warnings[0]?.message).toMatch(/: "a", "b"$/);
    expect(input?.["$defs"]).toEqual({
      Big: { type: "object", description: expect.any(String) as string },
    });
  });

  it("keeps a reference to a type that is written anyway", () => {
    const { warnings, input } = load(
      ref("Node"),
      {
        Node: object({
          next: ref("Node"),
          extra: object({ more: object(fields(30, () => LEAF)) }),
        }),
      },
      150,
    );
    expect(warnings[0]?.message).toContain('"extra.more.p0"');
    expect(JSON.stringify(input)).toContain('"next":{"$ref":"#/$defs/Node"}');
  });
});

describe("a hostile document", () => {
  it("is refused quickly", () => {
    // Every operation has a schema far too large to be made smaller, and
    // another that doubles in place, so no reference stops it.
    const schemas: JsonObject = {
      Wide: object(fields(12_000, () => object({ v: LEAF }))),
      D0: LEAF,
    };
    for (let i = 1; i <= 25; i++)
      schemas[`D${i}`] = { anyOf: [ref(`D${i - 1}`), ref(`D${i - 1}`)] };
    const paths: JsonObject = {};
    for (let i = 0; i < 80; i++)
      paths[`/a${i}`] = {
        post: {
          operationId: `a${i}`,
          requestBody: {
            content: {
              "application/json": { schema: ref(i % 2 ? "Wide" : "D25") },
            },
          },
        },
      };
    const start = performance.now();
    const { operations, warnings } = normalizeOpenApiDocument({
      ...document({}, schemas),
      paths,
    });
    expect(operations).toEqual([]);
    expect(warnings).toHaveLength(80);
    expect(warnings[0]?.message).toContain("more than 10000 nodes");
    expect(performance.now() - start).toBeLessThan(10_000);
  }, 30_000);
});

it("still sends the URL-encoded form when a multipart one is too large", () => {
  const { operations } = normalizeOpenApiDocument(
    document(
      {},
      { Leaf: LEAF },
      {
        "application/x-www-form-urlencoded": {
          schema: object({ a: { type: "string" } }),
        },
        "multipart/form-data": {
          schema: object({
            file: { type: "string", contentMediaType: "image/png" },
            ...fields(30, () => ref("Leaf")),
          }),
        },
      },
    ),
    { limits: { maxSchemaNodes: 100 } },
  );
  expect(operations[0]?.requestBody?.contentType).toBe(
    "application/x-www-form-urlencoded",
  );
});

describe("init and validate", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("name a simplified part, also with --json", async () => {
    dir = mkdtempSync(join(tmpdir(), "instant-mcp-large-"));
    const api = join(dir, "api.json");
    writeFileSync(
      api,
      JSON.stringify(
        document(object({ top: object(fields(600, () => LEAF)) })),
      ),
    );
    const config = join(dir, "instant-mcp.yaml");
    writeFileSync(
      config,
      "version: 1\napi:\n  openapi: api.json\n  baseUrl: https://api.example.com\noperations:\n  a:\n    allowWrite: true\n",
    );
    const call = async (...args: string[]) => {
      let out = "";
      let err = "";
      const status = await run(args, {
        stdout: (t: string) => void (out += t),
        stderr: (t: string) => void (err += t),
      });
      return { status, out, err };
    };
    for (const args of [
      ["init", api, "--dry-run"],
      ["validate", "--config", config],
    ]) {
      const text = await call(...args);
      expect(text.err).toMatch(
        /warning: POST \/a: .*only the API checks.*"top/,
      );
      const json = await call(...args, "--json");
      const { warnings } = JSON.parse(json.out) as { warnings: Json[] };
      expect(warnings).toContainEqual(
        expect.objectContaining({
          code: "schema-simplified",
          operation: "POST /a",
        }),
      );
    }
  });
});
