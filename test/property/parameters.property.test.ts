// Properties of the parameter styles (specs/309-parameter-styles): a value
// that is sent reads back as it was given, and no value adds a parameter, a
// cookie or a path segment. A value with no defined form is refused.
//
// Each reader below is written from the specification's table of styles, not
// from the serializer, and splits before it decodes, as a server does.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ArgumentError,
  buildRequest,
  type PreparedRequest,
} from "../../src/executor/index.js";
import {
  normalizeOpenApiDocument,
  type NormalizedOperation,
} from "../../src/openapi/index.js";
import type { Json } from "../../src/openapi/refs.js";
import { check, hostileString, RUNS, TIMEOUT_MS } from "./support.js";

type Where = "path" | "query" | "header" | "cookie";
type Value = string | string[] | Record<string, string>;

const LIST: Json = { type: "array", items: { type: "string" } };
const OBJECT: Json = {
  type: "object",
  additionalProperties: { type: "string" },
};
const TEXT: Json = { type: "string" };

function load(
  parameters: Json[],
  path = "/items",
  swagger2 = false,
): NormalizedOperation {
  const { operations, warnings } = normalizeOpenApiDocument({
    ...(swagger2 ? { swagger: "2.0" } : { openapi: "3.1.0" }),
    info: { title: "Property test", version: "1" },
    paths: { [path]: { get: { operationId: "op", parameters } } },
  });
  expect(warnings).toEqual([]);
  const [operation] = operations;
  if (operation === undefined) throw new Error("the operation was skipped");
  return operation;
}

/** The request, or undefined when the arguments were refused. */
function send(
  operation: NormalizedOperation,
  where: Where,
  args: Record<string, unknown>,
): PreparedRequest | undefined {
  try {
    return buildRequest("https://api.example.com/v1", operation, {
      [where]: args,
    });
  } catch (error) {
    // Never an OriginPinError: nothing gets as far as the final check.
    expect(error).toBeInstanceOf(ArgumentError);
    return undefined;
  }
}

// Short pieces as well as hostile ones, so that most cases are sent.
const plain = fc.string({
  unit: fc.constantFrom(..."abzAZ019-_~%&=;,+'\"é日 .|\t"),
  maxLength: 5,
});
const text = fc.oneof(
  { weight: 3, arbitrary: plain },
  { weight: 1, arbitrary: hostileString },
);
const list = fc.array(text, { maxLength: 4 });
// No "__proto__" key: assigning one in the readers would not make a member.
const object = fc
  .uniqueArray(fc.tuple(text, text), {
    maxLength: 4,
    selector: ([key]) => key,
  })
  .map((entries) =>
    Object.fromEntries(entries.filter(([key]) => key !== "__proto__")),
  );

const decode = decodeURIComponent;
const pairs = (flat: string[]): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: flat.length / 2 }, (_, i) => [
      flat[2 * i] ?? "",
      flat[2 * i + 1] ?? "",
    ]),
  );
/** `a=1` as a pair, the text before the first "=" and the text after it. */
const pair = (part: string): [string, string] => {
  const at = part.indexOf("=");
  return at < 0
    ? [decode(part), ""]
    : [decode(part.slice(0, at)), decode(part.slice(at + 1))];
};

/** What the request has where the parameter goes, still encoded. */
function raw(request: PreparedRequest, where: Where): string {
  switch (where) {
    case "path":
      return request.url.pathname.slice("/v1/items/".length);
    case "query":
      return request.url.search.slice(1);
    case "header":
      return request.headers["p"] ?? "";
    case "cookie":
      return request.headers["cookie"] ?? "";
  }
}

interface Style {
  readonly name: string;
  readonly in: Where;
  readonly how: Record<string, Json>;
  readonly schema: Json;
  readonly value: fc.Arbitrary<Value>;
  readonly read: (sent: string) => Value;
  readonly swagger2?: boolean;
}

/** Drops what every form of the style starts with, and checks that it is there. */
const after = (start: string, sent: string): string => {
  expect(sent.startsWith(start)).toBe(true);
  return sent.slice(start.length);
};
/** The one value of `p` in a query or a cookie. */
const only = (sent: string): string => {
  expect(sent).not.toMatch(/[&;]/);
  return after("p=", sent);
};
/** A separator that is sent encoded is one like any other after decoding. */
const split = (separator: string) => (sent: string) =>
  decode(only(sent)).split(separator);
const matrixPairs = (sent: string) => after(";", sent).split(";").map(pair);

const STYLES: Style[] = [
  ...(
    [
      ["spaceDelimited", " "],
      ["pipeDelimited", "|"],
    ] as const
  ).flatMap(([style, separator]): Style[] => [
    {
      name: `${style}, a list`,
      in: "query",
      how: { style },
      schema: LIST,
      value: list,
      read: split(separator),
    },
    {
      name: `${style}, an object`,
      in: "query",
      how: { style },
      schema: OBJECT,
      value: object,
      read: (sent) => pairs(split(separator)(sent)),
    },
  ]),
  ...(
    [
      ["ssv", " "],
      ["tsv", "\t"],
      ["pipes", "|"],
    ] as const
  ).map(([collectionFormat, separator]): Style => ({
    name: `collectionFormat ${collectionFormat}`,
    in: "query",
    how: { collectionFormat },
    schema: LIST,
    value: list,
    read: split(separator),
    swagger2: true,
  })),
  {
    name: "deepObject",
    in: "query",
    how: { style: "deepObject" },
    schema: OBJECT,
    value: object,
    read: (sent) =>
      Object.fromEntries(
        sent.split("&").map((part) => {
          const [name, value] = pair(part);
          expect(name.endsWith("]")).toBe(true);
          return [after("p[", name).slice(0, -1), value];
        }),
      ),
  },
  {
    name: "label, text",
    in: "path",
    how: { style: "label" },
    schema: TEXT,
    value: text,
    read: (sent) => decode(after(".", sent)),
  },
  {
    name: "label, a list",
    in: "path",
    how: { style: "label" },
    schema: LIST,
    value: list,
    read: (sent) => after(".", sent).split(",").map(decode),
  },
  {
    name: "label, an exploded list",
    in: "path",
    how: { style: "label", explode: true },
    schema: LIST,
    value: list,
    read: (sent) => after(".", sent).split(".").map(decode),
  },
  {
    name: "label, an object",
    in: "path",
    how: { style: "label" },
    schema: OBJECT,
    value: object,
    read: (sent) => pairs(after(".", sent).split(",").map(decode)),
  },
  {
    name: "label, an exploded object",
    in: "path",
    how: { style: "label", explode: true },
    schema: OBJECT,
    value: object,
    read: (sent) => Object.fromEntries(after(".", sent).split(".").map(pair)),
  },
  {
    name: "matrix, text",
    in: "path",
    how: { style: "matrix" },
    schema: TEXT,
    value: text,
    read: (sent) => {
      const found = matrixPairs(sent);
      expect(found.map(([name]) => name)).toEqual(["p"]);
      return found[0]?.[1] ?? "";
    },
  },
  {
    name: "matrix, a list",
    in: "path",
    how: { style: "matrix" },
    schema: LIST,
    value: list,
    read: (sent) => after(";p", sent).replace(/^=/, "").split(",").map(decode),
  },
  {
    name: "matrix, an exploded list",
    in: "path",
    how: { style: "matrix", explode: true },
    schema: LIST,
    value: list,
    read: (sent) =>
      matrixPairs(sent).map(([name, value]) => {
        expect(name).toBe("p");
        return value;
      }),
  },
  {
    name: "matrix, an object",
    in: "path",
    how: { style: "matrix" },
    schema: OBJECT,
    value: object,
    read: (sent) => pairs(after(";p=", sent).split(",").map(decode)),
  },
  {
    name: "matrix, an exploded object",
    in: "path",
    how: { style: "matrix", explode: true },
    schema: OBJECT,
    value: object,
    read: (sent) => Object.fromEntries(matrixPairs(sent)),
  },
  {
    name: "a cookie, text",
    in: "cookie",
    how: {},
    schema: TEXT,
    value: text,
    read: (sent) => decode(only(sent)),
  },
  {
    name: "a cookie, a list",
    in: "cookie",
    how: { explode: false },
    schema: LIST,
    value: list,
    read: (sent) => only(sent).split(",").map(decode),
  },
  {
    name: "a cookie, an object",
    in: "cookie",
    how: { explode: false },
    schema: OBJECT,
    value: object,
    read: (sent) => pairs(only(sent).split(",").map(decode)),
  },
];

const parameter = (style: Style): Json => ({
  name: "p",
  in: style.in,
  required: style.in === "path",
  ...style.how,
  ...(style.swagger2 === true
    ? (style.schema as object)
    : { schema: style.schema }),
});

describe("parameter styles: properties", () => {
  it.each(STYLES)(
    "$name reads back as it was given",
    async (style) => {
      const operation = load(
        [parameter(style)],
        style.in === "path" ? "/items/{p}" : "/items",
        style.swagger2,
      );
      let sent = 0;
      await check(
        fc.property(style.value, (value) => {
          const request = send(operation, style.in, { p: value });
          if (request === undefined) return;
          sent++;
          expect(style.read(raw(request, style.in))).toEqual(value);
          if (style.in !== "path")
            expect(request.url.pathname).toBe("/v1/items");
          if (style.in !== "query") expect(request.url.search).toBe("");
          if (style.in !== "cookie")
            expect(request.headers["cookie"]).toBeUndefined();
        }),
      );
      // Not passed by refusing everything.
      expect(sent).toBeGreaterThan(RUNS / 10);
    },
    TIMEOUT_MS,
  );

  it.each(["query", "path", "header", "cookie"] as const)(
    "JSON in a %s reads back as it was given",
    async (where) => {
      const operation = load(
        [
          {
            name: "p",
            in: where,
            required: where === "path",
            content: { "application/json": {} },
          },
        ],
        where === "path" ? "/items/{p}" : "/items",
      );
      let sent = 0;
      await check(
        fc.property(
          fc.oneof(text, fc.jsonValue({ maxDepth: 3, stringUnit: "binary" })),
          (value) => {
            const request = send(operation, where, { p: value });
            if (request === undefined) return;
            sent++;
            const found = raw(request, where);
            const json =
              where === "header"
                ? found
                : decode(where === "path" ? found : only(found));
            expect(found).toMatch(/^[\x20-\x7e]*$/);
            // Through JSON on both sides: it has no negative zero.
            expect(JSON.parse(json)).toEqual(JSON.parse(JSON.stringify(value)));
          },
        ),
      );
      expect(sent).toBeGreaterThan(RUNS / 10);
    },
    TIMEOUT_MS,
  );

  it.each(["simple", "label", "matrix"])(
    "%s keeps the segments of the path, wherever the parameter stands in it",
    async (style) => {
      let sent = 0;
      await check(
        fc.property(
          fc.constantFrom("/{p}", "/a/{p}", "/a.{p}/b", "/{p}/{q}", "/{p}{q}"),
          fc.boolean(),
          fc.oneof(text, list, object),
          text,
          (path, explode, p, q) => {
            const operation = load(
              ["p", "q"]
                .filter((name) => path.includes(`{${name}}`))
                .map((name) => ({
                  name,
                  in: "path",
                  required: true,
                  style,
                  explode,
                  schema: {},
                })),
              path,
            );
            const request = send(operation, "path", { p, q });
            if (request === undefined) return;
            sent++;
            const segments = request.url.pathname.split("/");
            expect(segments).toHaveLength(`/v1${path}`.split("/").length);
            for (const segment of segments)
              expect([".", ".."]).not.toContain(decode(segment));
            expect(new URL(request.url.href).href).toBe(request.url.href);
          },
        ),
      );
      expect(sent).toBeGreaterThan(RUNS / 10);
    },
    TIMEOUT_MS,
  );

  // As PHP's parse_str does: a NUL ends the name, "." and " " become "_", and
  // so does a "[" that is never closed. A later value replaces an earlier one.
  function php(search: string): Map<string, string> {
    const found = new Map<string, string>();
    for (const part of search.slice(1).split("&")) {
      const [encoded, value] = pair(part);
      const [name = ""] = encoded.replace(/^ +/, "").split("\0");
      const open = name.indexOf("[");
      const nested = open > 0 && name.includes("]", open);
      const base = nested ? name.slice(0, open) : name;
      found.set(base.replace(/[. []/g, "_"), value);
    }
    return found;
  }

  it(
    "no key of an object replaces another query parameter, as PHP reads names",
    async () => {
      let sent = 0;
      const key = fc.oneof(
        fc.string({
          unit: fc.constantFrom(..."ab._ []\0"),
          minLength: 1,
          maxLength: 4,
        }),
        fc.constantFrom("a[b", "a.b", "a b", "a_b"),
      );
      await check(
        fc.property(
          fc.constantFrom("a", "a.b", "a_b", "a b", "c"),
          fc.constantFrom("form", "deepObject"),
          fc.dictionary(key, fc.constant("agent"), { minKeys: 1, maxKeys: 3 }),
          (name, style, value) => {
            const operation = load([
              { name: "a_b", in: "query", schema: TEXT },
              // The same name twice is not a description that loads.
              {
                name: name === "a_b" ? "d" : name,
                in: "query",
                style,
                schema: OBJECT,
              },
            ]);
            const request = send(operation, "query", {
              a_b: "fixed",
              [name === "a_b" ? "d" : name]: value,
            });
            if (request === undefined) return;
            sent++;
            expect(php(request.url.search).get("a_b")).toBe("fixed");
          },
        ),
      );
      expect(sent).toBeGreaterThan(RUNS / 10);
    },
    TIMEOUT_MS,
  );

  it(
    "no cookie argument adds a cookie",
    async () => {
      const names = ["a", "b", "c"];
      const operation = load(
        names.map((name) => ({
          name,
          in: "cookie",
          explode: false,
          schema: {},
        })),
      );
      await check(
        fc.property(
          fc.record({
            a: fc.oneof(text, list, object),
            b: text,
            c: fc.oneof(text, list, object),
          }),
          (args) => {
            const request = send(operation, "cookie", args);
            if (request === undefined) return;
            const found = (request.headers["cookie"] ?? "").split(";");
            expect(found.map((one) => one.trim().split("=")[0])).toEqual(names);
          },
        ),
      );
    },
    TIMEOUT_MS,
  );
});
