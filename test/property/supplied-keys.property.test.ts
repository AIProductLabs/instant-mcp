// The schema of a whole query for an agent that does not give the
// credential's key (specs/311-openapi-32): it accepts an argument exactly when
// the description accepts the argument with the key added.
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

/**
 * Rules on which keys there are, nested at most `depth` deep. None asks for the
 * value of the key.
 */
function rulesOf(depth: number): fc.Arbitrary<JsonObject> {
  const flat = {
    required: names,
    dependentRequired: fc.dictionary(anyKey, names, { maxKeys: 2 }),
    minProperties: fc.integer({ min: 0, max: 4 }),
    maxProperties: fc.integer({ min: 1, max: 4 }),
    // With another name in it, so that it does not forbid the key itself.
    not: fc
      .tuple(names, fc.constantFrom(...OTHERS))
      .map(([list, other]) => ({ required: [...new Set([...list, other])] })),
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
    },
    { requiredKeys: [] },
  );
}

describe("the keys the server sends", () => {
  it(
    "leave a schema that accepts what the description accepts with them",
    async () => {
      const given = fc.subarray(OTHERS);
      await check(
        fc.property(
          rulesOf(1),
          fc.array(given, { minLength: 1, maxLength: 4 }),
          (more, calls) => {
            const schema = {
              ...more,
              type: "object",
              properties: { [KEY]: { type: "string" }, a: { type: "string" } },
            };
            const ajv = new Ajv2020({ strict: false });
            const before = ajv.compile(schema);
            const stripped = withoutSuppliedKeys(schema, [KEY]);
            expect(JSON.stringify(stripped)).not.toContain(KEY);
            const after = ajv.compile(stripped as object);
            for (const keys of calls) {
              const query = Object.fromEntries(keys.map((key) => [key, "x"]));
              expect(after(query)).toBe(before({ ...query, [KEY]: "x" }));
            }
          },
        ),
      );
    },
    TIMEOUT_MS,
  );
});
