// A schema that was made smaller (specs/344-large-schemas) accepts every value
// that the schema accepts as the description wrote it.
import * as fc from "fast-check";
import { expect, it } from "vitest";
import { ArgumentValidator } from "../../src/executor/index.js";
import { normalizeOpenApiDocument } from "../../src/openapi/index.js";
import type { Json } from "../../src/openapi/refs.js";
import { cutAt, sizeOf } from "../../src/openapi/simplify.js";
import { check, TIMEOUT_MS } from "./support.js";

const COUNT = 6;
const name = fc.constantFrom("a", "b", "c", "d");

const { schema } = fc.letrec<{ schema: Json }>((tie) => ({
  schema: fc.oneof(
    { maxDepth: 4 },
    fc.constantFrom<Json>(
      { type: "string" },
      { type: "integer" },
      { type: "string", maxLength: 1 },
      { enum: ["x", 1] },
      {},
      true,
    ),
    fc.nat(COUNT - 1).map((i) => ({ $ref: `#/components/schemas/S${i}` })),
    fc.record(
      {
        type: fc.constant("object"),
        properties: fc.dictionary(name, tie("schema"), { maxKeys: 4 }),
        required: fc.uniqueArray(name, { maxLength: 1 }),
        additionalProperties: fc.oneof(fc.boolean(), tie("schema")),
      },
      { requiredKeys: ["properties"] },
    ),
    fc.record({ type: fc.constant("array"), items: tie("schema") }),
    fc.record(
      {
        anyOf: fc.array(tie("schema"), { minLength: 1, maxLength: 3 }),
        oneOf: fc.array(tie("schema"), { minLength: 1, maxLength: 3 }),
        allOf: fc.array(tie("schema"), { minLength: 1, maxLength: 2 }),
        properties: fc.dictionary(name, tie("schema")),
        not: tie("schema"),
        if: tie("schema"),
        then: tie("schema"),
        unevaluatedProperties: fc.constant(false),
      },
      { requiredKeys: [] },
    ),
  ) as fc.Arbitrary<Json>,
}));

const { value } = fc.letrec<{ value: unknown }>((tie) => ({
  value: fc.oneof(
    { maxDepth: 4 },
    fc.constantFrom<unknown>("x", "xy", 1, null),
    fc.dictionary(name, tie("value"), { maxKeys: 4 }),
    fc.array(tie("value"), { maxLength: 2 }),
  ),
}));

function load(schemas: readonly Json[], maxSchemaNodes?: number) {
  const { operations, warnings } = normalizeOpenApiDocument(
    {
      openapi: "3.1.0",
      info: { title: "t", version: "1" },
      paths: {
        "/a": {
          post: {
            operationId: "a",
            requestBody: {
              content: { "application/json": { schema: schemas[0] ?? {} } },
            },
          },
        },
      },
      components: {
        schemas: Object.fromEntries(schemas.map((s, i) => [`S${i}`, s])),
      },
    },
    { limits: maxSchemaNodes === undefined ? {} : { maxSchemaNodes } },
  );
  return {
    operation: operations[0],
    simplified: warnings.some((w) => w.code === "schema-simplified"),
  };
}

it(
  "a smaller schema refuses no value that the whole one accepts",
  async () => {
    await check(
      fc.property(
        fc.array(schema, { minLength: COUNT, maxLength: COUNT }),
        fc.array(value, { minLength: 12, maxLength: 12 }),
        fc.integer({ min: 6, max: 60 }),
        (schemas, values, max) => {
          const whole = load(schemas).operation;
          const { operation: smaller, simplified } = load(schemas, max);
          if (whole === undefined || smaller === undefined) return;
          const validator = new ArgumentValidator();
          for (const body of values) {
            let accepted: boolean;
            try {
              accepted = validator.check(whole, { body }).ok;
            } catch {
              // Ajv generates code that fails for a few odd schemas.
              return;
            }
            const now = validator.check(smaller, { body });
            const said = JSON.stringify([body, smaller.requestBody?.schema]);
            if (accepted) expect(now, said).toMatchObject({ ok: true });
            // Only simplifying lets more values through.
            else if (!simplified) expect(now.ok, said).toBe(false);
          }
        },
      ),
    );
  },
  TIMEOUT_MS,
);

it(
  "a schema with more levels is never smaller, so the search finds the most that fit",
  async () => {
    // The same schemas, as they are after every type is written once.
    const local = (value: Json): Json =>
      JSON.parse(
        JSON.stringify(value).replaceAll("#/components/schemas/", "#/$defs/"),
      ) as Json;
    await check(
      fc.property(
        fc.array(schema, { minLength: COUNT, maxLength: COUNT }),
        fc.dictionary(name, schema),
        (schemas, properties) => {
          const definitions = Object.fromEntries(
            schemas.map((s, i) => [
              `S${i}`,
              // None is only a reference then.
              Object.hasOwn(s as object, "$ref")
                ? { items: local(s) }
                : local(s),
            ]),
          );
          const root = { type: "object", properties: local(properties) };
          let before = 0;
          for (let limit = 1; limit <= 12; limit++) {
            const cut = cutAt(root, definitions, limit, Infinity);
            if (cut === undefined) return;
            const size = sizeOf(cut.schema as Json);
            expect(size, `level ${limit}`).toBeGreaterThanOrEqual(before);
            before = size;
          }
        },
      ),
    );
  },
  TIMEOUT_MS,
);
