// The schema of a whole query for an agent that does not give the
// credential's key (specs/311-openapi-32): it accepts every argument that the
// description accepts with the key added.
import { Ajv2020 } from "ajv/dist/2020.js";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { JsonObject } from "../../src/openapi/refs.js";
import { withoutSuppliedKeys } from "../../src/openapi/supplied-keys.js";
import { check, TIMEOUT_MS } from "./support.js";

const KEY = "api_key";
const OTHERS = ["a", "b", "c"];
const names = fc.uniqueArray(fc.constantFrom(KEY, ...OTHERS), { maxLength: 3 });
const anyKey = fc.constantFrom(KEY, ...OTHERS);

/** Any rules on an object with text values, nested at most `depth` deep. */
function rulesOf(depth: number): fc.Arbitrary<JsonObject> {
  const flat = {
    required: names,
    dependentRequired: fc.dictionary(anyKey, names, { maxKeys: 2 }),
    minProperties: fc.integer({ min: 0, max: 4 }),
    maxProperties: fc.integer({ min: 1, max: 4 }),
    properties: fc.dictionary(
      anyKey,
      fc.constantFrom<JsonObject>({ const: "x" }, { const: "y" }, {}),
      { maxKeys: 2 },
    ),
    additionalProperties: fc.boolean(),
    unevaluatedProperties: fc.boolean(),
    enum: fc.constant<JsonObject[]>([{ [KEY]: "x", a: "x" }]),
  };
  if (depth === 0) return fc.record(flat, { requiredKeys: [] });
  const inner = rulesOf(depth - 1);
  const few = fc.array(inner, { minLength: 1, maxLength: 2 });
  return fc.record(
    {
      ...flat,
      dependentSchemas: fc.dictionary(anyKey, inner, { maxKeys: 2 }),
      allOf: few,
      anyOf: few,
      oneOf: few,
      if: inner,
      then: inner,
      else: inner,
      not: inner,
    },
    { requiredKeys: [] },
  );
}

describe("the keys the server sends", () => {
  it(
    "leave a schema that accepts all that the description accepts with them",
    async () => {
      const given = fc.subarray(OTHERS);
      await check(
        fc.property(
          rulesOf(1),
          fc.array(given, { minLength: 1, maxLength: 4 }),
          (more, calls) => {
            const schema = { ...more, type: "object" };
            const ajv = new Ajv2020({ strict: false });
            const before = ajv.compile(schema);
            const stripped = withoutSuppliedKeys(schema, [KEY]);
            expect(JSON.stringify(stripped)).not.toContain(KEY);
            const after = ajv.compile(stripped as object);
            for (const keys of calls) {
              const query = Object.fromEntries(keys.map((key) => [key, "x"]));
              // The credential's value is not known to the check.
              const accepted = ["x", "y"].some((value) =>
                before({ ...query, [KEY]: value }),
              );
              if (accepted) expect(after(query)).toBe(true);
            }
          },
        ),
      );
    },
    TIMEOUT_MS,
  );
});
