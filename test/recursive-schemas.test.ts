// Request schemas that contain themselves (specs/310-recursive-schemas).
import { describe, expect, it } from "vitest";
import { buildToolCatalog } from "../src/catalog/index.js";
import {
  ArgumentValidator,
  buildInputSchema,
  MAX_RECURSIVE_ARGUMENT_DEPTH,
} from "../src/executor/arguments.js";
import { buildRequest } from "../src/executor/request.js";
import { normalizeOpenApiDocument } from "../src/openapi/index.js";
import type { Json } from "../src/openapi/refs.js";

const ref = (name: string): Json => ({ $ref: `#/components/schemas/${name}` });

function load(
  schemas: Record<string, Json>,
  {
    body = ref("Node"),
    type = "application/json",
    openapi = "3.1.0",
    more = {},
    limits = {},
  }: {
    body?: Json;
    type?: string;
    openapi?: string;
    more?: Record<string, Json>;
    limits?: { maxSchemaNodes?: number };
  } = {},
) {
  return normalizeOpenApiDocument(
    {
      openapi,
      info: { title: "Test", version: "1" },
      paths: {
        "/a": {
          post: {
            operationId: "a",
            requestBody: {
              required: true,
              content: { [type]: { schema: body } },
            },
            ...more,
          },
        },
      },
      components: { schemas },
    },
    { limits },
  );
}

function only(description: ReturnType<typeof load>) {
  const [operation] = description.operations;
  if (operation === undefined)
    throw new Error(description.warnings.map((w) => w.message).join("\n"));
  const tool = buildToolCatalog({
    description,
    operations: new Map([["a", { allowWrite: true }]]),
  }).tools[0];
  const validator = new ArgumentValidator();
  return {
    operation,
    input: tool?.inputSchema as unknown as Record<string, Json>,
    check: (args: unknown) => validator.check(operation, args),
    accepts: (body: unknown) => validator.check(operation, { body }).ok,
  };
}

const NODE: Json = {
  type: "object",
  properties: { name: { type: "string" }, next: ref("Node") },
  required: ["name"],
};

/** `depth` values inside each other. */
function nest(depth: number, wrap: (inner: unknown) => unknown, last: unknown) {
  let value = last;
  for (let i = 0; i < depth; i++) value = wrap(value);
  return value;
}

describe("a schema that contains itself", () => {
  it.each(["3.0.3", "3.1.0"])("directly, in OpenAPI %s", (openapi) => {
    const { input, accepts } = only(load({ Node: NODE }, { openapi }));
    const node = {
      type: "object",
      properties: { name: { type: "string" }, next: { $ref: "#/$defs/Node" } },
      required: ["name"],
    };
    // The first level is written out; the definition is at the root.
    expect(input).toEqual({
      type: "object",
      properties: { body: node },
      required: ["body"],
      additionalProperties: false,
      $defs: { Node: node },
    });
    expect(accepts({ name: "a", next: { name: "b", next: { name: "c" } } })) //
      .toBe(true);
    expect(accepts({ name: "a", next: { name: "b", next: {} } })).toBe(false);
    expect(accepts({ name: "a", next: { name: "b", next: { name: 1 } } })) //
      .toBe(false);
  });

  it("through a second schema", () => {
    const { input, accepts } = only(
      load({
        Node: { type: "object", properties: { owner: ref("Owner") } },
        Owner: {
          type: "object",
          properties: { id: { type: "integer" }, node: ref("Node") },
        },
      }),
    );
    expect(Object.keys(input["$defs"] as object).sort()).toEqual([
      "Node",
      "Owner",
    ]);
    expect(accepts({ owner: { node: { owner: { id: 1 } } } })).toBe(true);
    expect(accepts({ owner: { node: { owner: { id: "1" } } } })).toBe(false);
  });

  it("inside a list", () => {
    const { accepts } = only(
      load({
        Node: {
          type: "object",
          properties: {
            id: { type: "string" },
            children: { type: "array", items: ref("Node") },
          },
        },
      }),
    );
    expect(accepts({ children: [{ children: [{ id: "x" }] }] })).toBe(true);
    expect(accepts({ children: [{ children: [{ id: 1 }] }] })).toBe(false);
  });

  it("in alternatives, as filters do", () => {
    const { accepts } = only(
      load(
        {
          Filter: {
            anyOf: [
              {
                type: "object",
                properties: { and: { type: "array", items: ref("Filter") } },
                required: ["and"],
                additionalProperties: false,
              },
              {
                type: "object",
                properties: { field: { type: "string" } },
                required: ["field"],
                additionalProperties: false,
              },
            ],
          },
        },
        { body: { type: "object", properties: { filter: ref("Filter") } } },
      ),
    );
    expect(accepts({ filter: { and: [{ and: [{ field: "a" }] }] } })) //
      .toBe(true);
    expect(accepts({ filter: { and: [{ and: [{ other: "a" }] }] } })) //
      .toBe(false);
  });

  it("is sent as the agent wrote it", () => {
    const { operation } = only(load({ Node: NODE }));
    const body = { name: "a", next: { name: "b", next: { name: "c" } } };
    const request = buildRequest("https://api.example.com", operation, {
      body,
    });
    expect(
      JSON.parse(Buffer.from(request.body ?? "").toString("utf8")),
    ).toEqual(body);
  });

  it("does not change a schema that is only used twice", () => {
    const { input } = only(
      load({
        Node: {
          type: "object",
          properties: { a: ref("Leaf"), b: ref("Leaf") },
        },
        Leaf: { type: "string" },
      }),
    );
    expect(input["$defs"]).toBeUndefined();
    expect(JSON.stringify(input)).not.toContain("$ref");
  });

  it("does not require a readOnly property of a definition", () => {
    const { accepts } = only(
      load({
        Node: {
          type: "object",
          properties: { id: ref("Id"), next: ref("Node") },
          required: ["id"],
        },
        Id: { type: "object", readOnly: true, properties: { of: ref("Node") } },
      }),
    );
    expect(accepts({ next: { next: {} } })).toBe(true);
  });

  it("gives two schemas with one name a definition each", () => {
    const self = (path: string, type: string): Json => ({
      type: "object",
      properties: { value: { type }, next: { $ref: path } },
    });
    const { input, accepts } = only(
      load(
        {
          "x.Node": self("#/components/schemas/x.Node", "string"),
          x_Node: self("#/components/schemas/x_Node", "integer"),
        },
        {
          body: {
            type: "object",
            properties: { a: ref("x.Node"), b: ref("x_Node") },
          },
        },
      ),
    );
    expect(Object.keys(input["$defs"] as object).sort()).toEqual([
      "x_Node",
      "x_Node_2",
    ]);
    expect(
      accepts({ a: { next: { value: "s" } }, b: { next: { value: 1 } } }),
    ).toBe(true);
    expect(accepts({ a: { next: { value: 1 } } })).toBe(false);
    expect(accepts({ b: { next: { value: "s" } } })).toBe(false);
  });

  it("shares a definition between a parameter and the body", () => {
    const { input, operation, check } = only(
      load(
        { Node: NODE },
        {
          more: {
            parameters: [
              {
                name: "filter",
                in: "query",
                content: { "application/json": { schema: ref("Node") } },
              },
            ],
          },
        },
      ),
    );
    expect(Object.keys(input["$defs"] as object)).toEqual(["Node"]);
    expect(JSON.stringify(input["properties"])).not.toContain('$defs":');
    expect(Object.keys(buildInputSchema(operation)["$defs"] as object)) //
      .toEqual(["Node"]);
    const body = { name: "a" };
    expect(check({ query: { filter: { name: "a", next: body } }, body }).ok) //
      .toBe(true);
    expect(check({ query: { filter: { name: "a", next: {} } }, body }).ok) //
      .toBe(false);
  });

  it("keeps a parameter's required readOnly property that the body may leave out", () => {
    const { input, check } = only(
      load(
        {
          // Reached through a schema that is the same in both.
          Node: { type: "object", properties: { item: ref("Item") } },
          Item: {
            type: "object",
            properties: {
              id: { type: "string", readOnly: true },
              node: ref("Node"),
            },
            required: ["id"],
            // Data, not a reference.
            example: { $ref: "#/$defs/Item" },
          },
        },
        {
          more: {
            parameters: ["first", "second"].map((name) => ({
              name,
              in: "query",
              content: { "application/json": { schema: ref("Node") } },
            })),
          },
        },
      ),
    );
    const definitions = input["$defs"] as Record<string, Record<string, Json>>;
    expect(Object.keys(definitions).sort()).toEqual([
      "Item",
      "Item_2",
      "Node",
      "Node_2",
    ]);
    expect(definitions["Item_2"]?.["example"]).toEqual({
      $ref: "#/$defs/Item",
    });
    expect(JSON.stringify(input["properties"])).toContain("#/$defs/Item_2");
    const without = { item: { node: { item: {} } } };
    const inside = { item: { id: "a", node: { item: {} } } };
    const whole = { item: { id: "a", node: { item: { id: "b" } } } };
    expect(check({ body: without }).ok).toBe(true);
    for (const name of ["first", "second"]) {
      expect(check({ query: { [name]: whole }, body: without }).ok).toBe(true);
      expect(check({ query: { [name]: inside }, body: without }).ok).toBe(
        false,
      );
    }
  });

  it("in place of a `$defs` the description wrote", () => {
    const { input, accepts } = only(
      load(
        { Node: NODE },
        {
          body: {
            $defs: { Node: { type: "string" } },
            type: "object",
            properties: { node: ref("Node") },
          },
        },
      ),
    );
    expect((input["$defs"] as Record<string, Json>)["Node"]).toMatchObject({
      type: "object",
    });
    expect(accepts({ node: { name: "a", next: { name: "b" } } })).toBe(true);
  });
});

describe("in a form", () => {
  it("is sent as JSON in a multipart field", () => {
    const { operation, accepts } = only(
      load(
        { Node: NODE },
        {
          type: "multipart/form-data",
          body: {
            type: "object",
            properties: { tree: ref("Node"), note: { type: "string" } },
          },
        },
      ),
    );
    expect(
      operation.requestBody?.form?.find((f) => f.name === "tree")?.part?.json,
    ).toBeDefined();
    expect(accepts({ tree: { name: "a", next: { name: "b" } } })).toBe(true);
    expect(accepts({ tree: { name: "a", next: {} } })).toBe(false);
  });

  it("is left out of a URL-encoded one, which has no form for it", () => {
    const description = load(
      { Node: NODE },
      {
        type: "application/x-www-form-urlencoded",
        body: {
          type: "object",
          properties: { tree: ref("Node"), note: { type: "string" } },
        },
      },
    );
    const { operation, input } = only(description);
    expect(operation.requestBody?.form?.map((f) => f.name)).toEqual(["note"]);
    expect(input["$defs"]).toBeUndefined();
    expect(description.warnings[0]?.message).toMatch(/form field "tree"/);
  });
});

describe("limits", () => {
  it.each<[string, Record<string, Json>]>([
    ["allOf", { Node: { allOf: [ref("Node")] } }],
    ["a reference alone", { Node: ref("Other"), Other: ref("Node") }],
    [
      "anyOf of a second",
      { Node: { anyOf: [ref("B")] }, B: { not: ref("Node") } },
    ],
  ])("refuses a schema that is only itself: %s", (_name, schemas) => {
    const { operations, warnings } = load(schemas);
    expect(operations).toEqual([]);
    expect(warnings[0]?.message).toMatch(/refers to itself without/);
  });

  it("counts each definition once, and still has a limit", () => {
    // Every type refers to every other one: inlined, this never ends.
    const names = Array.from({ length: 30 }, (_, i) => `T${i}`);
    const schemas = Object.fromEntries(
      names.map((name): [string, Json] => [
        name,
        {
          type: "object",
          properties: Object.fromEntries(names.map((n) => [n, ref(n)])),
        },
      ]),
    );
    const body = ref("T0");
    const { input } = only(load(schemas, { body }));
    expect(Object.keys(input["$defs"] as object)).toHaveLength(30);
    const small = load(schemas, { body, limits: { maxSchemaNodes: 20 } });
    expect(small.operations).toEqual([]);
    expect(small.warnings[0]?.message).toMatch(/more than 20 nodes/);
  });

  it("reads a ring of 20,000 schemas without recursing", () => {
    const n = 20_000;
    const schemas = Object.fromEntries(
      Array.from({ length: n }, (_, i): [string, Json] => [
        `T${i}`,
        { type: "object", properties: { next: ref(`T${(i + 1) % n}`) } },
      ]),
    );
    const { operations, warnings } = load(schemas, { body: ref("T0") });
    // Too large, so what is far down the ring accepts any value.
    expect(operations).toHaveLength(1);
    expect(warnings.map((w) => w.code)).toEqual(["schema-simplified"]);
  });

  it("refuses arguments nested too deeply", () => {
    const { check } = only(load({ Node: NODE }));
    const at = (depth: number) => ({
      body: nest(depth, (next) => ({ name: "a", next }), { name: "z" }),
    });
    // The arguments and the innermost node are two of the levels.
    expect(check(at(MAX_RECURSIVE_ARGUMENT_DEPTH - 2)).ok).toBe(true);
    for (const depth of [MAX_RECURSIVE_ARGUMENT_DEPTH - 1, 100_000])
      expect(check(at(depth))).toEqual({
        ok: false,
        message: "invalid arguments: they nest deeper than 64 levels",
      });
  });

  it("stops a check whose work doubles at every level", () => {
    const { check } = only(
      load({
        Node: {
          allOf: [
            { type: "object", properties: { next: ref("Node") } },
            { type: "object", properties: { next: ref("Node") } },
          ],
        },
      }),
    );
    const at = (depth: number) => ({
      body: nest(depth, (next) => ({ next }), {}),
    });
    expect(check(at(8)).ok).toBe(true);
    const refused = check(at(50));
    expect(refused).toMatchObject({ ok: false });
    expect((refused as { message: string }).message).toMatch(/too many steps/);
    // The count starts again with the next call.
    expect(check(at(8)).ok).toBe(true);
  });
});
