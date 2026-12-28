// The multipart encoder: whatever an agent passes as a name, a content type
// or content, the body has exactly the parts that were given, each with its
// own headers, or the call is refused.
import { Ajv2020 } from "ajv/dist/2020.js";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ArgumentError, ArgumentValidator } from "../../src/executor/index.js";
import { encodeMultipart } from "../../src/executor/multipart.js";
import {
  normalizeOpenApiDocument,
  type FormField,
} from "../../src/openapi/index.js";
import type { Json } from "../../src/openapi/refs.js";
import { readMultipart } from "../helpers/multipart.js";
import { check, hostileString, RUNS, TIMEOUT_MS } from "./support.js";

const BOUNDARY = "b".repeat(60);
const OTHER = "c".repeat(60);
const LIMIT = 100_000;

const injection = fc
  .array(
    fc.constantFrom(
      "\r\n",
      "\n",
      "\r",
      '"',
      "\\",
      ";",
      "--",
      BOUNDARY,
      ' filename="x"',
      "Content-Type: text/html",
      "Content-Disposition: form-data; name=",
      "é",
      "\u2028",
      "\0",
      "a",
    ),
    { maxLength: 6 },
  )
  .map((pieces) => pieces.join(""));
const hostile = fc.oneof(hostileString, injection);
const mostly = (good: fc.Arbitrary<string>) =>
  fc.oneof({ weight: 4, arbitrary: good }, { weight: 1, arbitrary: hostile });
const name = mostly(fc.stringMatching(/^[a-zé[\]%;=' ]{1,8}$/));
const type = mostly(
  fc.constantFrom("image/png", "text/plain; charset=utf-8", 'a/b;c="d, e"'),
);

interface Given {
  readonly name: string;
  readonly value: unknown;
  readonly field: FormField;
  readonly expected: {
    name: string;
    filename?: string;
    contentType?: string;
    data: Buffer;
  };
}

const field = (named: string, part: FormField["part"]): FormField => ({
  name: named,
  style: "form",
  explode: true,
  ...(part !== undefined && { part }),
});

const upload = fc
  .record({
    name,
    filename: name,
    contentType: fc.option(type, { nil: undefined }),
    content: fc.oneof(
      hostile.map((s) => ({ encoding: "text", content: s, data: s })),
      fc.uint8Array({ maxLength: 40 }).map((bytes) => ({
        encoding: "base64",
        content: Buffer.from(bytes).toString("base64"),
        data: bytes,
      })),
    ),
  })
  .map(({ name: n, filename, contentType, content }): Given => ({
    name: n,
    field: field(n, { file: { contentTypes: [] } }),
    value: {
      filename,
      content: content.content,
      encoding: content.encoding,
      ...(contentType !== undefined && { contentType }),
    },
    expected: {
      name: n,
      filename,
      contentType: contentType ?? "application/octet-stream",
      data: Buffer.from(content.data as string),
    },
  }));
const plain = fc.tuple(name, hostile).map(([n, value]): Given => ({
  name: n,
  field: field(n, { text: {} }),
  value,
  expected: { name: n, data: Buffer.from(value) },
}));
/** A key an agent chooses becomes the name of a part. */
const keyed = fc.tuple(name, hostile).map(([key, value]): Given => ({
  name: "keyed",
  field: field("keyed", undefined),
  value: { [key]: value },
  expected: { name: key, data: Buffer.from(value) },
}));

describe("encodeMultipart: properties", () => {
  it(
    "writes exactly the parts that were given",
    async () => {
      let encoded = 0;
      await check(
        fc.property(
          fc.uniqueArray(fc.oneof(upload, plain, keyed), {
            maxLength: 4,
            selector: (given) => given.name,
          }),
          (given) => {
            const body = Object.fromEntries(
              given.map((g) => [g.name, g.value]),
            );
            const drawn = [BOUNDARY, OTHER];
            let result;
            try {
              result = encodeMultipart(
                body,
                given.map((g) => g.field),
                [],
                LIMIT,
                () => drawn.shift() ?? "d".repeat(60),
              );
            } catch (error) {
              expect(error).toBeInstanceOf(ArgumentError);
              return;
            }
            encoded++;
            const { boundary, parts } = readMultipart(
              result.contentType,
              result.body,
            );
            const order = Object.keys(body);
            expect(parts).toEqual(
              [...given]
                .sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name))
                .map((g) => g.expected),
            );
            expect(
              Buffer.from(result.body).toString("latin1").split(boundary),
            ).toHaveLength(parts.length + 2);
          },
        ),
      );
      // The generator must not make the property pass by never encoding.
      expect(encoded).toBeGreaterThan(RUNS / 10);
    },
    TIMEOUT_MS,
  );

  it(
    "never refuses well-formed content, and never exceeds the limit",
    async () => {
      const f = field("f", { file: { contentTypes: [] } });
      await check(
        fc.property(
          fc.uint8Array({ maxLength: 300 }),
          fc.integer({ min: 1, max: 600 }),
          (bytes, limit) => {
            const value = {
              filename: "a",
              content: Buffer.from(bytes).toString("base64"),
              encoding: "base64",
            };
            const whole = encodeMultipart({ f: value }, [f], [], LIMIT);
            expect(
              readMultipart(whole.contentType, whole.body).parts[0]?.data,
            ).toEqual(Buffer.from(bytes));
            const limited = () => encodeMultipart({ f: value }, [f], [], limit);
            if (whole.body.length > limit)
              expect(limited).toThrow("http.maxUploadBytes");
            else expect(limited().body).toHaveLength(whole.body.length);
          },
        ),
      );
    },
    TIMEOUT_MS,
  );
});

/** Schemas that a file satisfies: strings, composed in any way around one. */
const constraint = fc.constantFrom<Json>(
  {},
  { type: "string" },
  { type: ["string", "null"] },
  { maxLength: 5 },
  { description: "d" },
);
const fileSchema: fc.Arbitrary<Json> = fc.letrec<{ file: Json }>((tie) => ({
  file: fc.oneof(
    { maxDepth: 4 },
    fc.constantFrom<Json>(
      { type: "string", format: "binary" },
      { format: "binary" },
      { type: "string", contentMediaType: "image/png" },
    ),
    fc
      .tuple(constraint, tie("file"), constraint, fc.boolean())
      .map(([around, file, beside, first]): Json => ({
        ...(around as Record<string, Json>),
        allOf: first ? [file, beside] : [beside, file],
      })),
    fc
      .tuple(
        constraint,
        tie("file"),
        fc.constantFrom("anyOf", "oneOf"),
        fc.constantFrom<Json>(
          { type: "string" },
          { format: "uri" },
          { type: "null" },
        ),
      )
      .map(([around, file, key, other]): Json => ({
        ...(around as Record<string, Json>),
        [key]: [file, other],
      })),
  ),
})).file;

/** Ways to describe a list of files. */
const listOf = fc.constantFrom<((item: Json) => Json)[]>(
  (items) => ({ type: "array", items }),
  (items) => ({ type: "array", items, contains: { type: "string" } }),
  (items) => ({ type: "array", items, contains: items }),
  (items) => ({ type: "array", contains: items }),
  (items) => ({ allOf: [{ type: "array", items }, { contains: items }] }),
  (items) => ({ type: "array", items, not: { items: { const: "" } } }),
);

/** A file or text, with any rules about the string around and beside them. */
const ruledFile: fc.Arbitrary<Json> = fc.letrec<{ field: Json; rule: Json }>(
  (tie) => ({
    rule: fc.oneof(
      { maxDepth: 2 },
      fc.constantFrom<Json>(
        { enum: ["a", "b"] },
        { const: "a" },
        { required: ["x"] },
        { minProperties: 1 },
        { properties: { filename: false }, type: "string" },
        { maxLength: 1 },
      ),
      tie("rule").map((rule): Json => ({ not: rule as Json })),
      fc
        .tuple(tie("rule"), tie("rule"), tie("rule"))
        .map(([a, b, c]) => ({ if: a, then: b, else: c }) as Json),
      fc
        .tuple(fc.constantFrom("anyOf", "oneOf"), tie("rule"), tie("rule"))
        .map(([key, a, b]) => ({ [key]: [a, b] }) as Json),
    ),
    field: fc.oneof(
      { maxDepth: 3 },
      fc.constant<Json>({ type: "string", format: "binary" }),
      fc.tuple(tie("rule"), tie("field"), fc.boolean()).map(
        ([rule, field, first]) =>
          ({
            allOf: first ? [rule, field] : [field, rule],
          }) as Json,
      ),
      fc
        .tuple(
          tie("rule"),
          tie("field"),
          fc.oneof(tie("field"), fc.constant<Json>({ type: "string" })),
          fc.constantFrom("anyOf", "oneOf"),
        )
        .map(
          ([rule, a, b, key]) =>
            ({
              ...(rule as Record<string, Json>),
              type: "string",
              [key]: [a, b],
            }) as Json,
        ),
    ),
  }),
).field as fc.Arbitrary<Json>;

describe("file fields: properties", () => {
  it(
    "accept a file whose content the description accepts",
    async () => {
      const read = (f: Json) =>
        normalizeOpenApiDocument({
          openapi: "3.0.3",
          info: { title: "t", version: "1" },
          paths: {
            "/x": {
              post: {
                operationId: "x",
                requestBody: {
                  content: {
                    "multipart/form-data": {
                      schema: { type: "object", properties: { f } },
                    },
                  },
                },
                responses: {},
              },
            },
          },
        }).operations[0];
      await check(
        fc.property(ruledFile, (schema) => {
          const operation = read(schema);
          if (operation?.requestBody?.form?.[0]?.part?.file === undefined)
            return;
          const original = new Ajv2020({
            strict: false,
            validateFormats: false,
          }).compile(schema as object);
          const validator = new ArgumentValidator();
          for (const content of ["a", "b", "long"]) {
            const f = { filename: "a", content, encoding: "text" };
            if (original(content))
              expect(validator.check(operation, { body: { f } }).ok).toBe(true);
          }
        }),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "accept a file, however the schema is composed",
    async () => {
      await check(
        fc.property(
          fileSchema,
          fc.option(listOf, { nil: undefined }),
          (item, listed) => {
            const schema = listed === undefined ? item : listed(item);
            const operation = normalizeOpenApiDocument({
              openapi: "3.1.0",
              info: { title: "t", version: "1" },
              paths: {
                "/x": {
                  post: {
                    operationId: "x",
                    requestBody: {
                      content: {
                        "multipart/form-data": {
                          schema: { type: "object", properties: { f: schema } },
                        },
                      },
                    },
                    responses: {},
                  },
                },
              },
            }).operations[0];
            expect(operation?.requestBody?.form?.[0]?.part?.file).toBeDefined();
            if (operation === undefined) return;
            const file = { filename: "a", content: "x", encoding: "text" };
            const f = listed ? [file] : file;
            expect(
              new ArgumentValidator().check(operation, { body: { f } }),
            ).toMatchObject({ ok: true });
          },
        ),
      );
    },
    TIMEOUT_MS,
  );
});

/** Rules of a body for the names given, in conditions, patterns and the rest. */
const rulesOf = (names: readonly string[]): fc.Arbitrary<Json> =>
  fc.letrec<{ rule: Json; simple: Json }>((tie) => {
    const value = fc.constantFrom<Json>(
      { const: "a" },
      { enum: ["b"] },
      { type: "string" },
      {},
      false,
    );
    const name = fc.constantFrom(...names);
    const required = name.map((n): Json => ({ required: [n] }));
    const rule = tie("rule") as fc.Arbitrary<Json>;
    return {
      simple: fc.oneof(
        required,
        fc.dictionary(name, value, { minKeys: 1 }).map((properties): Json => ({
          properties,
        })),
        fc.tuple(name, value).map(([n, v]): Json => ({
          patternProperties: { [`^${n}`]: v },
        })),
        ...(names.length > 1
          ? [
              value.map((v): Json => ({ additionalProperties: v })),
              value.map((v): Json => ({ unevaluatedProperties: v })),
            ]
          : []),
      ),
      rule: fc.oneof(
        { maxDepth: 3, withCrossShrink: true },
        tie("simple"),
        rule.map((not): Json => ({ not })),
        fc.tuple(rule, rule, rule).map(([a, b, c]): Json => ({
          if: a,
          then: b,
          else: c,
        })),
        fc
          .tuple(fc.constantFrom("allOf", "anyOf", "oneOf"), rule, rule)
          .map(([key, a, b]): Json => ({ [key]: [a, b] })),
        fc.tuple(name, rule).map(([n, r]): Json => ({
          dependentSchemas: { [n]: r },
        })),
      ),
    };
  }).rule;

/** A rule where the body has no declaration in it, only conditions. */
const bodyRule = (names: readonly string[]): fc.Arbitrary<Json> => {
  const rule = rulesOf(names);
  const one = fc.oneof(
    rule.map((not): Json => ({ not })),
    fc.tuple(rule, rule, rule).map(([a, b, c]): Json => ({
      if: a,
      then: b,
      else: c,
    })),
    fc.constantFrom(...names).map((n): Json => ({
      patternProperties: { [`^${n}`]: { const: "a" } },
    })),
    rule.map((r): Json => ({ dependentSchemas: { g: r } })),
  );
  return fc.oneof(
    one,
    fc
      .tuple(fc.constantFrom("allOf", "anyOf", "oneOf"), one, one)
      .map(([key, a, b]): Json => ({ [key]: [a, b] })),
  );
};

describe("rules of a body with a file: properties", () => {
  const answers = (rule: Json) => {
    const schema: Json = {
      ...(rule as Record<string, Json>),
      type: "object",
      properties: {
        f: { type: "string", format: "binary" },
        g: { type: "string" },
        h: { type: "string" },
      },
    };
    const operation = normalizeOpenApiDocument({
      openapi: "3.1.0",
      info: { title: "t", version: "1" },
      paths: {
        "/x": {
          post: {
            operationId: "x",
            requestBody: { content: { "multipart/form-data": { schema } } },
            responses: {},
          },
        },
      },
    }).operations[0];
    if (operation === undefined) throw new Error("not loaded");
    const original = new Ajv2020({
      strict: false,
      validateFormats: false,
    }).compile(schema);
    const validator = new ArgumentValidator();
    const options = [undefined, "a", "b"];
    return options.flatMap((f) =>
      options.flatMap((g) =>
        options.map((h) => {
          const rest = { ...(g && { g }), ...(h && { h }) };
          const file = { filename: "a", content: f, encoding: "text" };
          const body = { ...(f && { f: file }), ...rest };
          return {
            described: original({ ...(f && { f }), ...rest }),
            offered: validator.check(operation, { body }).ok,
          };
        }),
      ),
    );
  };

  it(
    "whatever the description accepts is accepted",
    async () => {
      await check(
        fc.property(bodyRule(["f", "g", "h"]), (rule) => {
          for (const { described, offered } of answers(rule))
            if (described) expect(offered).toBe(true);
        }),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "a rule for other fields stays as it is",
    async () => {
      await check(
        fc.property(bodyRule(["g"]), (rule) => {
          for (const { described, offered } of answers(rule))
            // A condition with a pattern in it may be about the file.
            if (!JSON.stringify(rule).includes("patternProperties"))
              expect(offered).toBe(described);
            else if (described) expect(offered).toBe(true);
        }),
      );
    },
    TIMEOUT_MS,
  );
});

const shape = fc.dictionary(
  fc.constantFrom("f", "g", "h"),
  fc.constantFrom<Json>(
    { type: "string" },
    { type: "string", format: "binary" },
    { type: "object" },
    { type: "array", items: { type: "string", format: "binary" } },
  ),
  { minKeys: 1 },
);

describe("body alternatives: properties", () => {
  it(
    "one that cannot be sent changes nothing for the others",
    async () => {
      const read = (alternatives: Json[]) =>
        normalizeOpenApiDocument({
          openapi: "3.1.0",
          info: { title: "t", version: "1" },
          paths: {
            "/x": {
              post: {
                operationId: "x",
                requestBody: {
                  required: true,
                  content: {
                    "multipart/form-data": { schema: { anyOf: alternatives } },
                  },
                },
                responses: {},
              },
            },
          },
        }).operations[0]?.requestBody?.form;
      await check(
        fc.property(
          fc.array(shape, { minLength: 1, maxLength: 3 }),
          shape,
          fc.constantFrom<Json>(
            // It cannot be sent, and nothing declares it.
            { bad: { type: "array", items: { type: "array" } } },
            {},
          ),
          fc.nat(3),
          (good, fields, extra, at) => {
            const sound = good.map((properties): Json => ({
              type: "object",
              properties,
              required: Object.keys(properties),
            }));
            const removed: Json = {
              type: "object",
              properties: { ...fields, ...(extra as Record<string, Json>) },
              required: ["bad"],
            };
            const byName = (form: readonly FormField[] | undefined) =>
              new Map(form?.map((f) => [f.name, f]));
            expect(
              byName(
                read([...sound.slice(0, at), removed, ...sound.slice(at)]),
              ),
            ).toEqual(byName(read(sound)));
          },
        ),
      );
    },
    TIMEOUT_MS,
  );
});
