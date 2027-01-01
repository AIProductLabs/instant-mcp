// Properties of the OpenAPI loader. An API description is written by a third
// party, so for any document, however malformed, loading ends in time with
// either a description whose text is sanitized and whose size is bounded, or
// a reported error. It never crashes, hangs, or changes Object.prototype.
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildToolCatalog,
  CatalogError,
  TOOL_NAME_PATTERN,
} from "../../src/catalog/index.js";
import { ArgumentValidator } from "../../src/executor/index.js";
import {
  DEFAULT_RESOLVE_LIMITS,
  loadOpenApiBytes,
  normalizeOpenApiDocument,
  OpenApiLoadError,
  type ApiDescription,
  type DocumentFormat,
  type NormalizeOptions,
  type ResolveLimits,
} from "../../src/openapi/index.js";
import type { Json } from "../../src/openapi/refs.js";
import { sanitizeLine, sanitizeText } from "../../src/openapi/sanitize.js";
import {
  check,
  hostileString,
  PROTO_KEYS,
  RUNS,
  TIMEOUT_MS,
} from "./support.js";

// ---------------------------------------------------------------------------
// The sanitizer's rules, written out here so the test does not read them from
// the code: no control characters other than tab and newline, no characters
// that hide or reorder text, bounded length, nothing empty.
// ---------------------------------------------------------------------------

const HIDDEN_OR_CONTROL =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u{E0000}-\u{E007F}]/u;

const length = (text: string): number => Array.from(text).length;

/** Multi-line text: a description. */
function expectText(value: unknown, max: number, where: string): void {
  expect(typeof value, where).toBe("string");
  const text = value as string;
  expect(
    HIDDEN_OR_CONTROL.test(text),
    `${where}: ${JSON.stringify(text)}`,
  ).toBe(false);
  expect(length(text), where).toBeGreaterThan(0);
  expect(length(text), where).toBeLessThanOrEqual(max);
  expect(text.trim(), where).toBe(text);
}

/** Single-line text: a summary, a title, a tag, a message. */
function expectLine(value: unknown, max: number, where: string): void {
  expectText(value, max, where);
  expect(/[\t\n]/.test(value as string), where).toBe(false);
}

/** A name: any length the caller allows, and nothing a terminal or an agent would misread. */
function expectName(value: unknown, max: number, where: string): void {
  expect(typeof value, where).toBe("string");
  const name = value as string;
  expect(
    HIDDEN_OR_CONTROL.test(name) || /[\t\n]/.test(name),
    `${where}: ${JSON.stringify(name)}`,
  ).toBe(false);
  expect(name.length, where).toBeGreaterThan(0);
  expect(name.length, where).toBeLessThanOrEqual(max);
}

const SUBSCHEMA = new Set([
  "items",
  "additionalItems",
  "additionalProperties",
  "not",
  "if",
  "then",
  "else",
  "contains",
  "propertyNames",
  "unevaluatedItems",
  "unevaluatedProperties",
  "contentSchema",
]);
const SUBSCHEMA_LIST = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
const SUBSCHEMA_MAP = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas",
  "$defs",
  "definitions",
]);

/** Every object the loader emits is an ordinary object: no key reached its prototype. */
function expectOrdinary(value: object, where: string): void {
  expect(Object.getPrototypeOf(value), where).toBe(
    Array.isArray(value) ? Array.prototype : Object.prototype,
  );
}

function countData(value: unknown, where: string): number {
  if (typeof value !== "object" || value === null) return 1;
  expectOrdinary(value, where);
  let nodes = 1;
  for (const item of Object.values(value)) nodes += countData(item, where);
  return nodes;
}

/**
 * Check an emitted schema and return its size: subschemas plus copied data,
 * which is what the loader's limits count.
 */
function checkSchema(
  schema: unknown,
  where: string,
  definitions = (schema as { $defs?: object } | null)?.$defs ?? {},
): number {
  if (typeof schema === "boolean") return 1;
  expect(typeof schema === "object" && schema !== null, where).toBe(true);
  expect(Array.isArray(schema), where).toBe(false);
  expectOrdinary(schema as object, where);
  let nodes = 1;
  for (const [key, value] of Object.entries(schema as object)) {
    // The only references are to the schema's own definitions.
    if (key === "$ref") {
      expect(value, where).toMatch(/^#\/\$defs\/[A-Za-z0-9_-]+$/);
      const name = (value as string).slice("#/$defs/".length);
      expect(Object.hasOwn(definitions, name), where).toBe(true);
      continue;
    }
    if (key === "additionalProperties" && typeof value === "boolean") continue;
    if (SUBSCHEMA.has(key)) {
      nodes += checkSchema(value, `${where}.${key}`, definitions);
    } else if (SUBSCHEMA_LIST.has(key)) {
      expect(Array.isArray(value), where).toBe(true);
      for (const item of value as unknown[])
        nodes += checkSchema(item, `${where}.${key}[]`, definitions);
    } else if (SUBSCHEMA_MAP.has(key)) {
      expectOrdinary(value as object, where);
      for (const [name, item] of Object.entries(value as object)) {
        // Any JSON object key is a property name, the empty one included.
        if (key === "properties" && name !== "")
          expectName(name, Infinity, `${where}.properties name`);
        nodes += checkSchema(item, `${where}.${key}.*`, definitions);
      }
    } else if (key === "title") {
      expectLine(value, 256, `${where}.title`);
    } else if (key === "description" || key === "$comment") {
      expectText(value, 4096, `${where}.${key}`);
    } else {
      nodes += countData(value, `${where}.${key}`);
    }
  }
  return nodes;
}

const METHOD_ORDER = [
  "GET",
  "PUT",
  "POST",
  "DELETE",
  "OPTIONS",
  "HEAD",
  "PATCH",
  "TRACE",
];

const validator = new ArgumentValidator();

/** Everything that must hold for a description the loader returned. */
function checkDescription(
  description: ApiDescription,
  limits: ResolveLimits,
): void {
  expectLine(description.title, 256, "title");
  expectLine(description.version, 256, "version");

  let total = 0;
  const ids = new Set<string>();
  let previous: [string, number] | undefined;
  for (const op of description.operations) {
    const at = `operation ${JSON.stringify(op.operationId)}`;
    expectName(op.operationId, 512, `${at} operationId`);
    expect(op.operationId.trim()).toBe(op.operationId);
    expect(ids.has(op.operationId), `${at} is unique`).toBe(false);
    ids.add(op.operationId);

    // Sorted by path template, then method.
    const key: [string, number] = [
      op.pathTemplate,
      METHOD_ORDER.indexOf(op.method),
    ];
    expect(key[1]).toBeGreaterThanOrEqual(0);
    if (previous !== undefined) {
      expect(
        previous[0] < key[0] ||
          (previous[0] === key[0] && previous[1] < key[1]),
        `${at} order`,
      ).toBe(true);
    }
    previous = key;

    // A path template is sent as written, so it must already be a URL path.
    expect(op.pathTemplate, at).toMatch(
      /^\/[A-Za-z0-9\-._~!$&'()*+,;=:@%/{}]*$/,
    );
    expect(/[{}]/.test(op.pathTemplate.replace(/\{[^{}]*\}/g, "")), at).toBe(
      false,
    );
    expect(op.isWrite).toBe(!["GET", "HEAD", "OPTIONS"].includes(op.method));

    if (op.summary !== undefined) expectLine(op.summary, 256, `${at} summary`);
    if (op.description !== undefined)
      expectText(op.description, 4096, `${at} description`);
    expect((op.tags ?? []).length).toBeLessThanOrEqual(32);
    for (const tag of op.tags ?? []) expectLine(tag, 128, `${at} tag`);

    const names = new Set<string>();
    for (const p of op.parameters) {
      const where = `${at} ${p.in} parameter ${JSON.stringify(p.name)}`;
      expectName(p.name, 128, where);
      expect(["path", "query", "header", "cookie"]).toContain(p.in);
      if (p.in === "header" || p.in === "cookie")
        expect(p.name).toMatch(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/);
      if (p.in === "path") {
        expect(p.required, where).toBe(true);
        expect(op.pathTemplate, where).toContain(`{${p.name}}`);
      }
      const unique = `${p.in}:${p.in === "header" ? p.name.toLowerCase() : p.name}`;
      expect(names.has(unique), `${where} is unique`).toBe(false);
      names.add(unique);
      if (p.description !== undefined)
        expectText(p.description, 4096, `${where} description`);
      const nodes = checkSchema(p.schema, `${where} schema`);
      expect(nodes, `${where} schema size`).toBeLessThanOrEqual(
        limits.maxSchemaNodes,
      );
      total += nodes;
    }
    if (op.requestBody !== undefined) {
      const where = `${at} request body`;
      if (op.requestBody.description !== undefined)
        expectText(op.requestBody.description, 4096, `${where} description`);
      const nodes = checkSchema(op.requestBody.schema, `${where} schema`);
      expect(nodes, `${where} schema size`).toBeLessThanOrEqual(
        limits.maxSchemaNodes,
      );
      total += nodes;
    }

    // What the loader emits is a tree: it can be written out as JSON. The
    // documented response keeps a reference to the source document instead.
    const emitted = { ...op, documentedResponse: undefined };
    expect(() => JSON.stringify(emitted), `${at} is a tree`).not.toThrow();

    // The executor can always answer a call to it, if only with a refusal.
    const answer = validator.check(op, {});
    if (!answer.ok) expectLine(answer.message, 4096, `${at} refusal`);
  }
  expect(total, "total schema size").toBeLessThanOrEqual(
    limits.maxTotalSchemaNodes,
  );

  for (const warning of description.warnings) {
    expectLine(warning.message, 2048, "warning message");
    if (warning.operation !== undefined)
      expectLine(warning.operation, 256, "warning operation");
  }

  // The tool metadata an agent reads is built from the description.
  let catalog;
  try {
    catalog = buildToolCatalog({
      description,
      operations: new Map(
        description.operations.map((op) => [
          op.operationId,
          { allowWrite: true },
        ]),
      ),
    });
  } catch (error) {
    expect(error).toBeInstanceOf(CatalogError);
    return;
  }
  for (const tool of catalog.tools) {
    expect(tool.name).toMatch(TOOL_NAME_PATTERN);
    expectText(tool.description, 4096, `tool ${tool.name} description`);
    if (tool.title !== undefined)
      expectLine(tool.title, 256, `tool ${tool.name} title`);
    checkSchema(tool.inputSchema, `tool ${tool.name} input schema`);
  }
}

/** Longest one load may take. Generated documents are small; a real one loads in milliseconds. */
const TIME_BUDGET_MS = 5_000;

const PROTOTYPE_SNAPSHOT = Object.getOwnPropertyNames(Object.prototype).sort();

function expectPrototypeUntouched(): void {
  expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(
    PROTOTYPE_SNAPSHOT,
  );
  expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
}

type Outcome =
  | { readonly ok: true; readonly description: ApiDescription }
  | { readonly ok: false; readonly error: OpenApiLoadError };

/**
 * Run one load and check the outcome: a valid description or an
 * OpenApiLoadError, within the time budget. Any other error fails the test.
 */
function expectBounded(
  run: () => ApiDescription,
  options: NormalizeOptions = {},
): Outcome {
  const limits = { ...DEFAULT_RESOLVE_LIMITS, ...options.limits };
  const started = performance.now();
  let outcome: Outcome;
  try {
    outcome = { ok: true, description: run() };
  } catch (error) {
    if (!(error instanceof OpenApiLoadError)) throw error;
    outcome = { ok: false, error };
  }
  expect(performance.now() - started).toBeLessThan(TIME_BUDGET_MS);
  if (outcome.ok) checkDescription(outcome.description, limits);
  else expectLine(outcome.error.message, 2048, "error message");
  expectPrototypeUntouched();
  return outcome;
}

afterEach(() => {
  expectPrototypeUntouched();
});

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/**
 * An object from entries. `Object.fromEntries` defines own properties, so a
 * key of `__proto__` is data here, as it is after JSON.parse.
 */
function mapOf<T>(
  key: fc.Arbitrary<string>,
  value: fc.Arbitrary<T>,
  maxLength = 3,
): fc.Arbitrary<Record<string, T>> {
  return fc
    .array(fc.tuple(key, value), { maxLength })
    .map((entries) => Object.fromEntries(entries) as Record<string, T>);
}

const junk: fc.Arbitrary<Json> = fc.oneof(
  fc.constantFrom<Json>(null, true, false, 0, -1, 1e308, "", [], {}),
  hostileString,
  fc.jsonValue({ maxDepth: 2 }) as fc.Arbitrary<Json>,
);

/** `good` most of the time, otherwise anything at all. */
function mostly<T extends Json>(good: fc.Arbitrary<T>): fc.Arbitrary<Json> {
  return fc.oneof(
    { weight: 14, arbitrary: good as fc.Arbitrary<Json> },
    { weight: 1, arbitrary: junk },
  );
}

const COMPONENT_NAMES = [
  "A",
  "B",
  "C",
  "D",
  "__proto__",
  "constructor",
  "toString",
  "a/b",
  "a~b",
  "a b",
  "100%",
] as const;
const componentName = fc.constantFrom(...COMPONENT_NAMES);

const pointerToken = (name: string): string =>
  name.replaceAll("~", "~0").replaceAll("/", "~1");

/** A reference: usually to a component that may or may not exist, sometimes not a local pointer at all. */
function refTo(section: string): fc.Arbitrary<string> {
  return fc.oneof(
    {
      weight: 8,
      arbitrary: componentName.map((n) => `${section}/${pointerToken(n)}`),
    },
    {
      weight: 2,
      arbitrary: fc.constantFrom(
        "#",
        "#/",
        "#/info",
        "#/info/title",
        "#/paths",
        "#/paths/~1items",
        "#/components",
        "#/components/schemas",
        "#/components/schemas/%zz",
        "#/components/schemas/A/properties/__proto__",
        "#/missing/0/1",
        "other.yaml#/components/schemas/A",
        "https://evil.test/schema.json",
        "file:///etc/passwd",
        "",
      ),
    },
    { weight: 1, arbitrary: hostileString },
  );
}

const propertyName = fc.oneof(
  fc.constantFrom("id", "name", ...PROTO_KEYS),
  hostileString,
);

function schemaFor(schemas: string): fc.Arbitrary<Json> {
  const text = mostly(hostileString);
  return fc.letrec<{ schema: Json }>((tie) => ({
    schema: fc.oneof(
      { maxDepth: 4, depthSize: "small" },
      {
        weight: 3,
        arbitrary: fc.constantFrom<Json>(
          { type: "string" },
          { type: "integer", minimum: 0 },
          { type: "boolean" },
          {},
        ),
      },
      {
        weight: 3,
        arbitrary: refTo(schemas).map((ref): Json => ({ $ref: ref })),
      },
      {
        weight: 1,
        arbitrary: fc.record({
          $ref: refTo(schemas),
          description: text,
          nullable: fc.boolean(),
        }),
      },
      {
        weight: 3,
        arbitrary: fc.record(
          {
            type: mostly(
              fc.constantFrom<Json>("string", "number", ["string", "null"]),
            ),
            title: text,
            description: text,
            $comment: text,
            enum: fc.array(junk, { maxLength: 3 }),
            default: junk,
            example: junk,
            nullable: mostly(fc.boolean()),
            minimum: mostly(fc.integer()),
            exclusiveMinimum: mostly(fc.boolean()),
            readOnly: fc.boolean(),
            pattern: hostileString,
            "x-extension": junk,
          },
          { requiredKeys: [] },
        ) as fc.Arbitrary<Json>,
      },
      {
        weight: 3,
        arbitrary: fc.record(
          {
            type: fc.constant("object"),
            properties: mostly(mapOf(propertyName, tie("schema"))),
            patternProperties: mostly(mapOf(hostileString, tie("schema"), 2)),
            required: mostly(fc.array(propertyName, { maxLength: 3 })),
            additionalProperties: fc.oneof(fc.boolean(), tie("schema")),
            description: text,
          },
          { requiredKeys: [] },
        ) as fc.Arbitrary<Json>,
      },
      {
        weight: 2,
        arbitrary: fc.record(
          { type: fc.constant("array"), items: tie("schema") },
          { requiredKeys: ["items"] },
        ) as fc.Arbitrary<Json>,
      },
      {
        weight: 2,
        arbitrary: fc.record(
          {
            allOf: mostly(fc.array(tie("schema"), { maxLength: 3 })),
            anyOf: mostly(fc.array(tie("schema"), { maxLength: 3 })),
            oneOf: mostly(fc.array(tie("schema"), { maxLength: 2 })),
            not: tie("schema"),
          },
          { requiredKeys: [] },
        ) as fc.Arbitrary<Json>,
      },
      {
        weight: 1,
        arbitrary: fc.constantFrom<Json>(
          { $id: "https://evil.test/id" },
          { $anchor: "a" },
          { $dynamicRef: "#a" },
          { $recursiveRef: "#" },
          true,
          false,
        ),
      },
      { weight: 1, arbitrary: junk },
    ),
  })).schema;
}

const parameterName = fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom("id", "name", "limit", "X-Trace") },
  { weight: 2, arbitrary: fc.constantFrom(...PROTO_KEYS, "Authorization") },
  { weight: 2, arbitrary: hostileString },
);

interface Dialect {
  readonly version: Json;
  readonly swagger2: boolean;
}

function parameterFor(dialect: Dialect): fc.Arbitrary<Json> {
  const schemas = dialect.swagger2 ? "#/definitions" : "#/components/schemas";
  const parameters = dialect.swagger2
    ? "#/parameters"
    : "#/components/parameters";
  return fc.oneof(
    {
      weight: 6,
      arbitrary: fc.record(
        {
          name: mostly(parameterName),
          in: mostly(
            fc.constantFrom(
              "path",
              "query",
              "query",
              "query",
              "query",
              "header",
              "header",
              "header",
              "cookie",
              "body",
              "formData",
            ),
          ),
          required: mostly(fc.boolean()),
          description: mostly(hostileString),
          deprecated: mostly(fc.boolean()),
          style: mostly(fc.constantFrom("form", "simple", "matrix", "label")),
          explode: mostly(fc.boolean()),
          schema: schemaFor(schemas),
          // Swagger 2.0 writes the type on the parameter itself.
          type: mostly(fc.constantFrom("string", "integer", "array", "file")),
          items: schemaFor(schemas),
          collectionFormat: mostly(fc.constantFrom("csv", "multi", "pipes")),
          content: junk,
        },
        { requiredKeys: ["name", "in"] },
      ) as fc.Arbitrary<Json>,
    },
    {
      weight: 2,
      arbitrary: refTo(parameters).map((ref): Json => ({ $ref: ref })),
    },
    { weight: 1, arbitrary: junk },
  );
}

const mediaType = fc.constantFrom(
  "application/json",
  "application/json; charset=utf-8",
  "application/problem+json",
  "application/xml",
  "*/*",
  "__proto__",
);

function operationFor(dialect: Dialect): fc.Arbitrary<Json> {
  const schemas = dialect.swagger2 ? "#/definitions" : "#/components/schemas";
  const schema = schemaFor(schemas);
  const body = fc.oneof(
    {
      weight: 5,
      arbitrary: fc.record(
        {
          required: mostly(fc.boolean()),
          description: mostly(hostileString),
          content: mostly(
            mapOf(
              mediaType,
              mostly(fc.record({ schema }, { requiredKeys: [] })),
            ),
          ),
        },
        { requiredKeys: ["content"] },
      ) as fc.Arbitrary<Json>,
    },
    {
      weight: 2,
      arbitrary: refTo("#/components/requestBodies").map((ref): Json => ({
        $ref: ref,
      })),
    },
    { weight: 1, arbitrary: junk },
  );
  const response = fc.oneof(
    {
      weight: 5,
      arbitrary: fc.record(
        {
          description: mostly(hostileString),
          schema,
          content: mostly(
            mapOf(
              mediaType,
              mostly(fc.record({ schema }, { requiredKeys: [] })),
            ),
          ),
        },
        { requiredKeys: [] },
      ) as fc.Arbitrary<Json>,
    },
    {
      weight: 1,
      arbitrary: refTo("#/components/responses").map((ref): Json => ({
        $ref: ref,
      })),
    },
    { weight: 1, arbitrary: junk },
  );
  const operationId = fc.oneof(
    {
      weight: 6,
      arbitrary: fc.constantFrom(
        "listItems",
        "getItem",
        "createItem",
        "deleteItem",
        "a",
        "b",
        "c",
        "__proto__",
        "constructor",
      ),
    },
    { weight: 2, arbitrary: hostileString },
    { weight: 1, arbitrary: junk },
  );
  return mostly(
    fc.record(
      {
        operationId,
        summary: mostly(hostileString),
        description: mostly(hostileString),
        tags: mostly(fc.array(mostly(hostileString), { maxLength: 3 })),
        deprecated: mostly(fc.boolean()),
        parameters: mostly(fc.array(parameterFor(dialect), { maxLength: 4 })),
        requestBody: body,
        consumes: mostly(fc.array(mediaType, { maxLength: 2 })),
        responses: mostly(
          mapOf(
            fc.constantFrom("200", "201", "2XX", "404", "default"),
            response,
          ),
        ),
      },
      { requiredKeys: ["operationId"] },
    ) as fc.Arbitrary<Json>,
  );
}

const pathKey = fc.oneof(
  {
    weight: 8,
    arbitrary: fc.constantFrom(
      "/items",
      "/items/{id}",
      "/items/{id}/parts/{name}",
      "/{__proto__}",
      "/__proto__",
      "/constructor",
    ),
  },
  {
    weight: 2,
    arbitrary: fc.constantFrom(
      "x-extension",
      "items",
      "/a b",
      "/..",
      "/a/../b",
      "/%2e%2e/x",
      "/{",
      "/{}",
      "/items/{id}{id}",
      "/items?x={id}",
      "/items#{id}",
      "//evil.test/{id}",
      "/\\evil.test",
    ),
  },
  { weight: 1, arbitrary: hostileString.map((s) => `/${s}`) },
);

const METHOD_KEYS = [
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
] as const;

function pathItemFor(dialect: Dialect): fc.Arbitrary<Json> {
  const operation = operationFor(dialect);
  return mostly(
    fc
      .record(
        {
          ...Object.fromEntries(METHOD_KEYS.map((m) => [m, operation])),
          summary: mostly(hostileString),
          description: mostly(hostileString),
          parameters: mostly(fc.array(parameterFor(dialect), { maxLength: 2 })),
          $ref: fc.oneof(
            refTo("#/components/pathItems"),
            fc.constantFrom("#/paths/~1items", "#/paths/~1items~1{id}"),
          ),
        },
        // Most path items have a few operations and no reference.
        { requiredKeys: [] },
      )
      .map((item) => {
        const out = { ...item } as Record<string, Json>;
        // Keep a "$ref" on about one path item in four.
        if (Object.keys(out).length % 4 !== 0) delete out["$ref"];
        return out;
      }) as fc.Arbitrary<Json>,
  );
}

const isRecord = (value: Json | undefined): value is { [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Give every operation exactly the path parameters its path template names. */
function withPathParameters(doc: Json, swagger2: boolean): Json {
  if (!isRecord(doc) || !isRecord(doc["paths"])) return doc;
  const paths = Object.entries(doc["paths"]).map(([template, item]) => {
    if (!isRecord(item)) return [template, item];
    const names = [...template.matchAll(/\{([^{}]*)\}/g)].map(
      (m) => m[1] ?? "",
    );
    const fixed = Object.entries(item).map(([key, operation]) => {
      if (!(METHOD_KEYS as readonly string[]).includes(key))
        return [key, operation];
      if (!isRecord(operation)) return [key, operation];
      const others = Array.isArray(operation["parameters"])
        ? operation["parameters"].filter(
            (p) =>
              !isRecord(p) || (p["in"] !== "path" && p["$ref"] === undefined),
          )
        : [];
      const own = [...new Set(names)].map((name): Json => ({
        name,
        in: "path",
        required: true,
        ...(swagger2 ? { type: "string" } : { schema: { type: "string" } }),
      }));
      return [key, { ...operation, parameters: [...others, ...own] }];
    });
    // Path-level parameters could redefine the ones just added.
    return [
      template,
      Object.fromEntries(fixed.filter(([key]) => key !== "parameters")),
    ];
  });
  return { ...doc, paths: Object.fromEntries(paths) as Json };
}

const dialect: fc.Arbitrary<Dialect> = fc.oneof(
  {
    weight: 8,
    arbitrary: fc.constantFrom<Dialect>(
      { version: "3.0.3", swagger2: false },
      { version: "3.1.0", swagger2: false },
      { version: "2.0", swagger2: true },
    ),
  },
  {
    weight: 1,
    arbitrary: fc
      .oneof(fc.constantFrom<Json>("4.0.0", "3", "1.2", 3.1, 2), junk)
      .chain((version) =>
        fc.boolean().map((swagger2): Dialect => ({ version, swagger2 })),
      ),
  },
);

/** A document shaped like an API description, wrong in every way a description can be. */
const hostileDocument: fc.Arbitrary<Json> = dialect.chain((d) => {
  const schemas = schemaFor(
    d.swagger2 ? "#/definitions" : "#/components/schemas",
  );
  const info = mostly(
    fc.record(
      {
        title: fc.oneof(
          { weight: 6, arbitrary: fc.constant<Json>("Items") },
          { weight: 1, arbitrary: junk },
        ),
        version: fc.oneof(
          { weight: 6, arbitrary: fc.constant<Json>("1.0.0") },
          { weight: 1, arbitrary: junk },
        ),
        description: mostly(hostileString),
      },
      { requiredKeys: ["title", "version"] },
    ) as fc.Arbitrary<Json>,
  );
  const sections = {
    schemas: mostly(mapOf(componentName, schemas, 5)),
    parameters: mostly(mapOf(componentName, parameterFor(d))),
    requestBodies: mostly(mapOf(componentName, junk, 2)),
    responses: mostly(mapOf(componentName, junk, 2)),
    pathItems: mostly(mapOf(componentName, pathItemFor(d), 2)),
  };
  const model: Record<string, fc.Arbitrary<Json>> = {
    [d.swagger2 ? "swagger" : "openapi"]: fc.constant(d.version),
    info,
    paths: mostly(mapOf(pathKey, pathItemFor(d), 4)),
    ...(d.swagger2
      ? {
          definitions: sections.schemas,
          parameters: sections.parameters,
          consumes: mostly(fc.array(mediaType, { maxLength: 2 })),
          produces: mostly(fc.array(mediaType, { maxLength: 2 })),
          host: mostly(hostileString),
          basePath: mostly(hostileString),
        }
      : {
          components: mostly(
            fc.record(sections, { requiredKeys: [] }) as fc.Arbitrary<Json>,
          ),
        }),
  };
  const doc = fc.record(model, {
    requiredKeys: [d.swagger2 ? "swagger" : "openapi", "info"],
  }) as fc.Arbitrary<Json>;
  // Three documents in four get the path parameters their templates name, so
  // that operations survive to the later checks; the rest stay as generated.
  return fc
    .tuple(doc, fc.integer({ min: 0, max: 3 }))
    .map(([generated, n]) =>
      n === 0 ? generated : withPathParameters(generated, d.swagger2),
    );
});

const smallLimits: fc.Arbitrary<NormalizeOptions> = fc.oneof(
  { weight: 2, arbitrary: fc.constant<NormalizeOptions>({}) },
  {
    weight: 1,
    arbitrary: fc.record({
      limits: fc.record(
        {
          maxSchemaNodes: fc.integer({ min: 1, max: 60 }),
          maxTotalSchemaNodes: fc.integer({ min: 1, max: 200 }),
          maxDepth: fc.integer({ min: 0, max: 12 }),
        },
        { requiredKeys: [] },
      ),
      maxOperations: fc.integer({ min: 0, max: 6 }),
    }) as fc.Arbitrary<NormalizeOptions>,
  },
);

// ---------------------------------------------------------------------------
// Real documents, to mutate
// ---------------------------------------------------------------------------

const fixture = (name: string): Buffer =>
  readFileSync(new URL(`../openapi/fixtures/${name}`, import.meta.url));

const SEEDS: readonly { bytes: Buffer; format: DocumentFormat }[] = [
  { bytes: fixture("petstore.json"), format: "json" },
  { bytes: fixture("petstore.yaml"), format: "yaml" },
  { bytes: fixture("swagger2-small.yaml"), format: "yaml" },
  { bytes: fixture("swagger2-small.openapi3.yaml"), format: "yaml" },
];

/** Every node of a JSON value, as the list of keys that leads to it. */
function locations(
  value: Json,
  prefix: (string | number)[] = [],
): (string | number)[][] {
  const out = [prefix];
  if (Array.isArray(value)) {
    value.forEach((item, i) => out.push(...locations(item, [...prefix, i])));
  } else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value))
      out.push(...locations(item, [...prefix, key]));
  }
  return out;
}

/** A copy of `root` with the node at `path` replaced. */
function replaceAt(
  root: Json,
  path: readonly (string | number)[],
  value: Json,
): Json {
  const [head, ...rest] = path;
  if (head === undefined) return value;
  if (Array.isArray(root)) {
    const copy = [...root];
    copy[head as number] = replaceAt(root[head as number] as Json, rest, value);
    return copy;
  }
  const source = root as { [key: string]: Json };
  return Object.fromEntries(
    Object.entries(source).map(([key, item]) => [
      key,
      key === head ? replaceAt(item, rest, value) : item,
    ]),
  );
}

interface Mutation {
  /** Which node, as a fraction of the document's nodes. */
  readonly where: number;
  readonly value: Json;
}

const mutation: fc.Arbitrary<Mutation> = fc.record({
  where: fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }),
  value: fc.oneof(
    junk,
    schemaFor("#/components/schemas"),
    refTo("#/components/schemas").map((ref): Json => ({ $ref: ref })),
    mapOf(propertyName, junk),
  ),
});

function mutate(document: Json, mutations: readonly Mutation[]): Json {
  let current = document;
  for (const m of mutations) {
    const all = locations(current);
    const path = all[Math.floor(m.where * all.length)] ?? [];
    current = replaceAt(current, path, m.value);
  }
  return current;
}

interface Edit {
  readonly at: number;
  readonly remove: number;
  readonly insert: Uint8Array;
}

const edit: fc.Arbitrary<Edit> = fc.record({
  at: fc.double({ min: 0, max: 1, noNaN: true }),
  remove: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 40 })),
  insert: fc.oneof(
    fc.constant(new Uint8Array()),
    fc.uint8Array({ maxLength: 6 }),
    fc
      .constantFrom(
        "{",
        "}",
        "[",
        "]",
        '"',
        ":",
        ",",
        "\n",
        "  ",
        "- ",
        "&a ",
        "*a",
        "<<: ",
        "!!js/function ",
        "__proto__: ",
        '"__proto__": {"polluted": true},',
        "$ref: '#'",
        "\u0000",
        "\u202e",
        "\ufeff",
        "\\ud800",
        "1e999",
        "? ",
        "|\n",
        "---\n",
        "%YAML 1.1\n",
      )
      .map((text) => new TextEncoder().encode(text)),
  ),
});

function applyEdits(bytes: Uint8Array, edits: readonly Edit[]): Uint8Array {
  let current = bytes;
  for (const e of edits) {
    const at = Math.floor(e.at * current.length);
    current = Buffer.concat([
      current.subarray(0, at),
      e.insert,
      current.subarray(Math.min(current.length, at + e.remove)),
    ]);
  }
  return current;
}

// ---------------------------------------------------------------------------
// Documents built to be deep or circular
// ---------------------------------------------------------------------------

function document(
  version: string,
  schema: Json,
  more: { [key: string]: Json } = {},
): Json {
  return {
    openapi: version,
    info: { title: "Deep", version: "1" },
    paths: {
      "/items": {
        post: {
          operationId: "createItem",
          parameters: [{ name: "q", in: "query", schema }],
          requestBody: { content: { "application/json": { schema } } },
          responses: { "200": { content: { "application/json": { schema } } } },
        },
      },
    },
    ...more,
  };
}

type Nesting =
  | "items"
  | "allOf"
  | "properties"
  | "not"
  | "example-array"
  | "example-object"
  | "enum";

/** A schema nested `depth` levels through one keyword. Built bottom-up, so building it does not recurse. */
function nested(kind: Nesting, depth: number): Json {
  let current: Json = { type: "string" };
  for (let i = 0; i < depth; i++) {
    switch (kind) {
      case "items":
        current = { type: "array", items: current };
        break;
      case "allOf":
        current = { allOf: [current] };
        break;
      case "properties":
        // Object.fromEntries defines the key; a literal would set the prototype.
        current = {
          type: "object",
          properties: Object.fromEntries([["__proto__", current]]),
        };
        break;
      case "not":
        current = { not: current };
        break;
      case "example-array":
        current = [current];
        break;
      case "example-object":
        current = { a: current };
        break;
      case "enum":
        current = { enum: [current] };
        break;
    }
  }
  return kind === "example-array" || kind === "example-object"
    ? { type: "string", example: current }
    : current;
}

const version = fc.constantFrom("3.0.3", "3.1.0");
/** Mostly small, sometimes far beyond any limit and beyond the call stack. */
const depth = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 0, max: 80 }) },
  { weight: 1, arbitrary: fc.integer({ min: 81, max: 3_000 }) },
  { weight: 1, arbitrary: fc.constantFrom(20_000, 100_000) },
);

describe("the sanitizer: properties", () => {
  it(
    "returns nothing, or text within the rules, for any value, and changes nothing when applied twice",
    async () => {
      await check(
        fc.property(
          fc.oneof(
            hostileString,
            fc.string({ unit: "binary", maxLength: 600 }),
            fc
              .array(hostileString, { maxLength: 40 })
              .map((parts) => parts.join("\n")),
            junk,
          ),
          fc.integer({ min: 2, max: 300 }),
          (value, max) => {
            const text = sanitizeText(value, max);
            if (text !== undefined) {
              expectText(text, max, "sanitizeText");
              expect(text).not.toMatch(/\r|[ \t]\n|\n{3}/);
              expect(sanitizeText(text, max)).toBe(text);
            }
            const line = sanitizeLine(value, max);
            if (line !== undefined) {
              expectLine(line, max, "sanitizeLine");
              expect(line).not.toMatch(/\s{2}/);
              expect(sanitizeLine(line, max)).toBe(line);
            }
            if (typeof value !== "string") {
              expect(text).toBeUndefined();
              expect(line).toBeUndefined();
            }
          },
        ),
      );
    },
    TIMEOUT_MS,
  );
});

describe("the OpenAPI loader: properties", () => {
  it(
    "loads any generated document to a sanitized, bounded description or a reported error",
    async () => {
      let loaded = 0;
      let operations = 0;
      await check(
        fc.property(hostileDocument, smallLimits, (doc, options) => {
          const outcome = expectBounded(
            () => normalizeOpenApiDocument(doc, options),
            options,
          );
          if (outcome.ok) {
            loaded++;
            operations += outcome.description.operations.length;
          }
        }),
      );
      // The generator must reach the code behind the first checks.
      expect(loaded).toBeGreaterThan(RUNS / 4);
      expect(operations).toBeGreaterThan(RUNS / 20);
    },
    TIMEOUT_MS,
  );

  it(
    "gives the same answer for a generated document as JSON text, as YAML text, and as a value",
    async () => {
      await check(
        fc.property(hostileDocument, (doc) => {
          const text = JSON.stringify(doc);
          const bytes = new TextEncoder().encode(text);
          const direct = expectBounded(() =>
            normalizeOpenApiDocument(JSON.parse(text) as Json),
          );
          for (const format of ["json", "yaml"] as const) {
            const outcome = expectBounded(() =>
              loadOpenApiBytes(bytes, format),
            );
            // YAML has no lone surrogates and refuses a repeated key, so it
            // may report an error where JSON loads.
            if (format === "yaml" && !outcome.ok) continue;
            expect(outcome.ok).toBe(direct.ok);
            if (outcome.ok && direct.ok) {
              expect(
                outcome.description.operations.map((o) => o.operationId),
              ).toEqual(
                direct.description.operations.map((o) => o.operationId),
              );
              expect(outcome.description.warnings).toEqual(
                direct.description.warnings,
              );
            }
          }
        }),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "survives any subtree of a real document being replaced",
    async () => {
      const parsed = SEEDS.map(({ bytes, format }) => {
        const outcome = expectBounded(() => loadOpenApiBytes(bytes, format));
        expect(outcome.ok).toBe(true);
        // The JSON view of the same document, to mutate as a value.
        return format === "json"
          ? (JSON.parse(bytes.toString("utf8")) as Json)
          : undefined;
      }).filter((doc): doc is Json => doc !== undefined);
      const nws = JSON.parse(
        readFileSync(
          new URL("../../examples/nws/openapi.json", import.meta.url),
          "utf8",
        ),
      ) as Json;
      await check(
        fc.property(
          fc.constantFrom(...parsed, nws),
          fc.array(mutation, { minLength: 1, maxLength: 4 }),
          smallLimits,
          (doc, mutations, options) => {
            expectBounded(
              () => normalizeOpenApiDocument(mutate(doc, mutations), options),
              options,
            );
          },
        ),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "survives any bytes of a real document being removed, replaced or inserted",
    async () => {
      await check(
        fc.property(
          fc.constantFrom(...SEEDS),
          fc.array(edit, { minLength: 1, maxLength: 5 }),
          ({ bytes, format }, edits) => {
            expectBounded(() =>
              loadOpenApiBytes(applyEdits(bytes, edits), format),
            );
          },
        ),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "survives arbitrary bytes in either format",
    async () => {
      await check(
        fc.property(
          fc.oneof(
            fc.uint8Array({ maxLength: 200 }),
            fc
              .oneof(hostileString, fc.json({ maxDepth: 4 }))
              .filter((text) => {
                try {
                  encodeURIComponent(text);
                  return true;
                } catch {
                  return false;
                }
              })
              .map((text) => new TextEncoder().encode(text)),
          ),
          fc.constantFrom<DocumentFormat>("json", "yaml"),
          (bytes, format) => {
            expectBounded(() => loadOpenApiBytes(bytes, format));
          },
        ),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "ends on a schema nested to any depth, and emits nothing deeper than the limit",
    async () => {
      await check(
        fc.property(
          version,
          fc.constantFrom<Nesting>(
            "items",
            "allOf",
            "properties",
            "not",
            "example-array",
            "example-object",
            "enum",
          ),
          depth,
          (v, kind, n) => {
            const outcome = expectBounded(() =>
              normalizeOpenApiDocument(document(v, nested(kind, n))),
            );
            expect(outcome.ok).toBe(true);
            if (!outcome.ok) return;
            // Each level costs at least one unit of depth, so anything past
            // the limit is skipped with a warning, not emitted.
            const kept = outcome.description.operations.length === 1;
            if (n > DEFAULT_RESOLVE_LIMITS.maxDepth) expect(kept).toBe(false);
            if (!kept)
              expect(outcome.description.warnings.map((w) => w.code)).toContain(
                "unsupported-construct",
              );
          },
        ),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "ends on text nested to any depth, in JSON and in YAML",
    async () => {
      await check(
        fc.property(
          fc.constantFrom<DocumentFormat>("json", "yaml"),
          fc.constantFrom<[string, string]>(
            ["[", "]"],
            ['{"a":', "}"],
            [
              '{"openapi":"3.0.3","info":{"title":"t","version":"1"},"x":[',
              "]}",
            ],
          ),
          depth,
          fc.boolean(),
          (format, [open, close], n, closed) => {
            // Brackets are opened `n` times; "closed" also closes them.
            const text = open.repeat(n) + (closed ? `1${close.repeat(n)}` : "");
            expectBounded(() =>
              loadOpenApiBytes(new TextEncoder().encode(text), format),
            );
          },
        ),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "ends on a chain or a ring of references of any length, wherever a reference may stand",
    async () => {
      await check(
        fc.property(
          version,
          fc.integer({ min: 1, max: 400 }),
          // Where the last link points: back into the chain (a ring), at a
          // real schema, or nowhere.
          fc.constantFrom<"ring" | "self" | "end" | "dangling">(
            "ring",
            "self",
            "end",
            "dangling",
          ),
          fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }),
          fc.constantFrom<"schema" | "items" | "parameter" | "body" | "path">(
            "schema",
            "items",
            "parameter",
            "body",
            "path",
          ),
          (v, n, last, into, where) => {
            const section =
              where === "parameter"
                ? "parameters"
                : where === "body"
                  ? "requestBodies"
                  : where === "path"
                    ? "pathItems"
                    : "schemas";
            const ref = (i: number): Json => ({
              $ref: `#/components/${section}/L${i}`,
            });
            const wrap = (target: Json): Json =>
              where === "items" ? { type: "array", items: target } : target;
            const links: [string, Json][] = [];
            for (let i = 0; i < n - 1; i++)
              links.push([`L${i}`, wrap(ref(i + 1))]);
            const real: Json =
              where === "parameter"
                ? { name: "q", in: "query", schema: { type: "string" } }
                : where === "body"
                  ? { content: { "application/json": { schema: {} } } }
                  : where === "path"
                    ? { get: { operationId: "viaRef", responses: {} } }
                    : { type: "string" };
            links.push([
              `L${n - 1}`,
              last === "ring"
                ? wrap(ref(Math.floor(into * n)))
                : last === "self"
                  ? wrap(ref(n - 1))
                  : last === "dangling"
                    ? wrap(ref(n))
                    : real,
            ]);
            const start = ref(0);
            const doc: Json = {
              openapi: v,
              info: { title: "Rings", version: "1" },
              paths: {
                "/items":
                  where === "path"
                    ? start
                    : {
                        post: {
                          operationId: "createItem",
                          parameters:
                            where === "parameter"
                              ? [start]
                              : [{ name: "q", in: "query", schema: start }],
                          ...(where === "body" && { requestBody: start }),
                          responses: {
                            "200": {
                              content: {
                                "application/json": { schema: start },
                              },
                            },
                          },
                        },
                      },
                // A path item that refers to itself, and two that refer to each other.
                "/self": { $ref: "#/paths/~1self" },
                "/ping": { $ref: "#/paths/~1pong" },
                "/pong": { $ref: "#/paths/~1ping" },
                "/root": { $ref: "#" },
              },
              components: { [section]: Object.fromEntries(links) },
            };
            const outcome = expectBounded(() => normalizeOpenApiDocument(doc));
            expect(outcome.ok).toBe(true);
            if (!outcome.ok) return;
            const { operations, warnings } = outcome.description;
            // A list of itself is a schema like any other.
            if (where === "items" && (last === "ring" || last === "self")) {
              // The first links are inlined, and a long way to the ring is
              // nested past the depth limit.
              if (n <= 16) expect(operations).toHaveLength(1);
            } else if (last !== "end") {
              // Any other ring is never followed to an operation.
              expect(operations).toEqual([]);
              // Three path items that only refer in a circle, and the one under test.
              expect(warnings.length).toBeGreaterThanOrEqual(4);
            }
            // A short chain that ends is followed to its end.
            if (last === "end" && n <= 16) {
              expect(operations.map((o) => o.operationId)).toEqual([
                where === "path" ? "viaRef" : "createItem",
              ]);
            }
          },
        ),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "ends on YAML anchors that repeat or contain themselves",
    async () => {
      await check(
        fc.property(
          fc.integer({ min: 1, max: 30 }),
          fc.integer({ min: 1, max: 6 }),
          fc.constantFrom("schema", "example", "info", "paths"),
          fc.boolean(),
          (levels, width, where, cyclic) => {
            // Each level repeats the one before `width` times: the classic
            // "billion laughs" shape, plus an anchor that holds itself.
            const lines = ["a0: &a0 { type: string }"];
            for (let i = 1; i <= levels; i++) {
              lines.push(
                `a${i}: &a${i} { allOf: [${new Array(width).fill(`*a${i - 1}`).join(", ")}] }`,
              );
            }
            const top = `*a${levels}`;
            const loop = cyclic
              ? "&loop { type: object, properties: { self: *loop } }"
              : top;
            const text = [
              "openapi: 3.1.0",
              `info: { title: Anchors, version: "1"${where === "info" ? `, x-a: ${loop}` : ""} }`,
              "x-anchors:",
              ...lines.map((line) => `  ${line}`),
              "paths:",
              ...(where === "paths" ? [`  x-loop: ${loop}`] : []),
              "  /items:",
              "    get:",
              "      operationId: listItems",
              "      parameters:",
              "        - name: q",
              "          in: query",
              `          schema: ${where === "schema" ? loop : where === "example" ? `{ type: string, example: ${loop} }` : "{ type: string }"}`,
              "      responses: {}",
            ].join("\n");
            expectBounded(() =>
              loadOpenApiBytes(new TextEncoder().encode(text), "yaml"),
            );
          },
        ),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "treats __proto__, constructor and other prototype names as ordinary names",
    async () => {
      await check(
        fc.property(
          version,
          fc.constantFrom(...PROTO_KEYS),
          fc.constantFrom<DocumentFormat>("json", "yaml"),
          (v, key, format) => {
            const doc: Json = {
              openapi: v,
              info: { title: "Names", version: "1" },
              paths: Object.fromEntries([
                [
                  `/${key}/{${key}}`,
                  {
                    get: {
                      operationId: key,
                      parameters: [
                        {
                          name: key,
                          in: "path",
                          required: true,
                          schema: { $ref: `#/components/schemas/${key}` },
                        },
                        { name: key, in: "query", schema: { type: "string" } },
                        { name: key, in: "header", schema: { type: "string" } },
                      ],
                      responses: {},
                    },
                    // Resolves only if the name is looked up as an own key.
                    post: {
                      operationId: `${key}-missing`,
                      parameters: [
                        {
                          name: key,
                          in: "path",
                          required: true,
                          schema: { $ref: `#/components/parameters/${key}` },
                        },
                      ],
                      responses: {},
                    },
                  },
                ],
                [key, { polluted: true }],
              ]),
              components: {
                schemas: Object.fromEntries([
                  [
                    key,
                    {
                      type: "object",
                      properties: Object.fromEntries([
                        [key, { type: "string", description: key }],
                        ["polluted", { type: "boolean", default: true }],
                      ]),
                      required: [key],
                      example: Object.fromEntries([[key, { polluted: true }]]),
                    },
                  ],
                ]),
                parameters: {},
              },
            };
            const text = JSON.stringify(doc);
            // The key is in the text itself, not lost while building the test.
            expect(text.split(`"${key}"`).length).toBeGreaterThan(6);

            // A path that does not start with "/" is refused for the whole
            // document; without it the document loads.
            const whole = expectBounded(() =>
              loadOpenApiBytes(new TextEncoder().encode(text), format),
            );
            expect(whole.ok).toBe(false);
            const paths = Object.fromEntries(
              Object.entries((doc as { paths: object }).paths).filter(([p]) =>
                p.startsWith("/"),
              ),
            ) as Json;
            const outcome = expectBounded(() =>
              loadOpenApiBytes(
                new TextEncoder().encode(
                  JSON.stringify({ ...(doc as object), paths }),
                ),
                format,
              ),
            );
            expect(outcome.ok).toBe(true);
            if (!outcome.ok) return;

            const { operations, warnings } = outcome.description;
            // The reference to a name nobody defined does not resolve to
            // something inherited from Object.prototype.
            expect(operations.map((o) => o.operationId)).toEqual([key]);
            expect(
              warnings.some((w) => w.message.includes("does not resolve")),
            ).toBe(true);

            const [operation] = operations;
            expect(
              operation?.parameters.map((p) => `${p.in}:${p.name}`),
            ).toEqual([`path:${key}`, `query:${key}`, `header:${key}`]);
            const schema = operation?.parameters[0]?.schema as {
              properties: object;
              example: object;
              required: string[];
            };
            expect(Object.keys(schema.properties)).toEqual([key, "polluted"]);
            expect(Object.hasOwn(schema.properties, key)).toBe(true);
            expect(Object.hasOwn(schema.example, key)).toBe(true);
            expect(schema.required).toEqual([key]);

            // And the executor accepts the argument under that name.
            const args = {
              path: Object.fromEntries([
                [key, Object.fromEntries([[key, "v"]])],
              ]),
              query: Object.fromEntries([[key, "v"]]),
              header: Object.fromEntries([[key, "v"]]),
            };
            if (operation !== undefined)
              expect(validator.check(operation, args)).toEqual({
                ok: true,
                args,
              });
          },
        ),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "reads a repeated key as one key: the last one in JSON, an error in YAML",
    async () => {
      const key = fc.constantFrom(
        "openapi",
        "info",
        "paths",
        "title",
        "operationId",
        "__proto__",
        "constructor",
      );
      await check(
        fc.property(
          key,
          junk,
          junk,
          fc.integer({ min: 2, max: 5 }),
          (k, first, last, times) => {
            const pair = (value: Json) =>
              `${JSON.stringify(k)}:${JSON.stringify(value)}`;
            const rest =
              '"openapi":"3.0.3","info":{"title":"t","version":"1"},"paths":{}';
            const repeated = [
              ...new Array<string>(times - 1).fill(pair(first)),
              pair(last),
            ].join(",");
            const bytes = (text: string) => new TextEncoder().encode(text);

            const json = expectBounded(() =>
              loadOpenApiBytes(bytes(`{${rest},${repeated}}`), "json"),
            );
            const single = expectBounded(() =>
              loadOpenApiBytes(bytes(`{${rest},${pair(last)}}`), "json"),
            );
            expect(json.ok).toBe(single.ok);
            if (!json.ok && !single.ok)
              expect(json.error.message).toBe(single.error.message);

            const yaml = expectBounded(() =>
              loadOpenApiBytes(bytes(`{${rest},${repeated}}`), "yaml"),
            );
            expect(yaml.ok).toBe(false);
            if (!yaml.ok) expect(yaml.error.code).toBe("parse-error");
          },
        ),
      );
    },
    TIMEOUT_MS,
  );
});
