// The form encoder: whatever an agent passes, the encoded body decodes to
// exactly the fields that were given, or the call is refused.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ArgumentError } from "../../src/executor/index.js";
import { encodeForm } from "../../src/executor/form.js";
import type { FormField } from "../../src/openapi/index.js";
import { check, hostileString, RUNS, TIMEOUT_MS } from "./support.js";

type Shape = "scalar" | "list" | "object";
interface Entry {
  readonly field: FormField;
  readonly shape: Shape;
  readonly value: unknown;
}

const text = fc.oneof(
  { weight: 3, arbitrary: hostileString },
  { weight: 2, arbitrary: fc.stringMatching(/^[a-z&=%+ ]{0,6}$/) },
);
const scalar = fc.oneof(text, fc.boolean(), fc.integer());
const key = fc.oneof(
  text,
  fc.constantFrom("a", "b", "f0", "f1", "f1[a]", "a]", "__proto__"),
);
const entries: fc.Arbitrary<Entry[]> = fc
  .array(
    fc
      .record({
        name: fc.oneof(
          fc.constantFrom("f0", "f1", "f1[a]", "ids[]", "__proto__", "a&b"),
          text,
        ),
        style: fc.constantFrom("form" as const, "deepObject" as const),
        explode: fc.boolean(),
        shape: fc.constantFrom<Shape>("scalar", "list", "object"),
      })
      .chain(({ name, style, explode, shape }) =>
        (shape === "scalar"
          ? scalar
          : shape === "list"
            ? fc.array(scalar, { minLength: 1, maxLength: 3 })
            : fc.dictionary(key, scalar, { minKeys: 1, maxKeys: 3 })
        ).map((value): Entry => ({
          shape,
          value,
          field: {
            name,
            style: shape === "object" ? style : "form",
            explode:
              style === "deepObject" && shape === "object" ? true : explode,
          },
        })),
      ),
    { maxLength: 4 },
  )
  .map((list) => [...new Map(list.map((e) => [e.field.name, e])).values()]);

/**
 * Reads the pairs back with the platform's decoder, as a server that knows
 * the encoding of each field would. Every pair must belong to one field.
 */
function decode(encoded: string, given: readonly Entry[]): [string, unknown][] {
  const pairs = [...new URLSearchParams(encoded)];
  const out = given.map(({ field, shape, value }): [string, unknown] => {
    const take = (wanted: (name: string) => boolean) => {
      const taken = pairs.filter(([name]) => wanted(name));
      for (const pair of taken) pairs.splice(pairs.indexOf(pair), 1);
      return taken;
    };
    const { name, style, explode } = field;
    if (shape === "object" && explode) {
      const keys = Object.keys(value as object);
      const sent = (k: string) =>
        style === "deepObject" ? `${name}[${k}]` : k;
      const taken = take((n) => keys.some((k) => sent(k) === n));
      return [
        name,
        taken.map(([n, v]) => [keys.find((k) => sent(k) === n), v]),
      ];
    }
    const values = take((n) => n === name).map(([, v]) => v);
    if (shape === "scalar") return [name, values];
    if (explode) return [name, values];
    expect(values).toHaveLength(1);
    const parts = (values[0] ?? "").split(",");
    if (shape === "list") return [name, parts];
    return [
      name,
      Array.from({ length: parts.length / 2 }, (_, i) =>
        parts.slice(2 * i, 2 * i + 2),
      ),
    ];
  });
  // Nothing was added.
  expect(pairs).toEqual([]);
  return out;
}

const written = ({ field, shape, value }: Entry): [string, unknown] => [
  field.name,
  shape === "scalar"
    ? [String(value)]
    : shape === "list"
      ? (value as unknown[]).map(String)
      : Object.entries(value as object).map(([k, v]) => [k, String(v)]),
];

describe("encodeForm: properties", () => {
  it(
    "decodes to exactly the fields that were given",
    async () => {
      let encoded = 0;
      await check(
        fc.property(
          entries,
          fc.array(key, { maxLength: 2 }),
          (given, names) => {
            const omitted = names.filter(
              (name) => !given.some((e) => e.field.name === name),
            );
            const body = Object.fromEntries(
              given.map((e) => [e.field.name, e.value]),
            );
            // Integer-like names come first in an object, whatever the order.
            const order = Object.keys(body);
            const sorted = [...given].sort(
              (a, b) =>
                order.indexOf(a.field.name) - order.indexOf(b.field.name),
            );
            let result;
            try {
              result = encodeForm(
                body,
                given.map((e) => e.field),
                omitted,
              );
            } catch (error) {
              expect(error).toBeInstanceOf(ArgumentError);
              return;
            }
            encoded++;
            expect(result).toMatch(/^[A-Za-z0-9*._+%&=-]*$/);
            expect(decode(result, sorted)).toEqual(sorted.map(written));
            for (const [name] of new URLSearchParams(result))
              expect(omitted).not.toContain(name);
          },
        ),
      );
      // The generator must not make the property pass by never encoding.
      expect(encoded).toBeGreaterThan(RUNS / 10);
    },
    TIMEOUT_MS,
  );

  it(
    "never refuses well-formed text in a plain field",
    async () => {
      await check(
        fc.property(fc.string({ unit: "binary" }), (value) => {
          const field: FormField = { name: "f", style: "form", explode: true };
          expect([
            ...new URLSearchParams(encodeForm({ f: value }, [field])),
          ]).toEqual([["f", value]]);
        }),
      );
    },
    TIMEOUT_MS,
  );
});
