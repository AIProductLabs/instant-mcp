// What each parameter style puts on the wire, and what is refused
// (specs/309-parameter-styles). That values read back is in
// test/property/parameters.property.test.ts.
import { describe, expect, it } from "vitest";
import { ArgumentError, buildRequest } from "../../src/executor/index.js";
import type { NormalizedParameter } from "../../src/openapi/index.js";
import { operation, param } from "./helpers.js";

type How = Partial<NormalizedParameter>;

function build(
  parameters: NormalizedParameter[],
  args: Record<string, unknown>,
  pathTemplate = "/items",
) {
  return buildRequest(
    "https://api.example.com",
    operation({ parameters, pathTemplate }),
    args,
  );
}
const inPath = (how: How, value: unknown) =>
  build([param("color", "path", how)], { path: { color: value } }, "/{color}")
    .url.pathname;
const inQuery = (how: How, value: unknown) =>
  build([param("color", "query", how)], { query: { color: value } }).url.search;
const inCookie = (how: How, value: unknown) =>
  build([param("color", "cookie", { style: "form", explode: true, ...how })], {
    cookie: { color: value },
  }).headers["cookie"];

const LIST = ["blue", "black"];
const OBJECT = { R: 100, G: 200 };

describe("the forms in the table of the specification", () => {
  it.each<[NormalizedParameter["style"], boolean, unknown, string]>([
    ["label", false, "blue", "/.blue"],
    ["label", false, LIST, "/.blue,black"],
    ["label", false, OBJECT, "/.R,100,G,200"],
    ["label", true, LIST, "/.blue.black"],
    ["label", true, OBJECT, "/.R=100.G=200"],
    ["label", true, 1.5, "/.1.5"],
    ["matrix", false, "blue", "/;color=blue"],
    ["matrix", false, "", "/;color"],
    ["matrix", false, LIST, "/;color=blue,black"],
    ["matrix", false, OBJECT, "/;color=R,100,G,200"],
    ["matrix", true, LIST, "/;color=blue;color=black"],
    ["matrix", true, OBJECT, "/;R=100;G=200"],
  ])("path, %s, explode %s, %j", (style, explode, value, expected) => {
    expect(inPath({ style, explode }, value)).toBe(expected);
  });

  it.each<[NormalizedParameter["style"], unknown, string]>([
    ["spaceDelimited", LIST, "?color=blue%20black"],
    ["spaceDelimited", OBJECT, "?color=R%20100%20G%20200"],
    ["pipeDelimited", LIST, "?color=blue%7Cblack"],
    ["tabDelimited", LIST, "?color=blue%09black"],
    ["deepObject", OBJECT, "?color%5BR%5D=100&color%5BG%5D=200"],
  ])("query, %s, %j", (style, value, expected) => {
    const explode = style === "deepObject";
    expect(inQuery({ style, explode }, value)).toBe(expected);
  });

  it("cookie", () => {
    expect(inCookie({}, "a b;c=d")).toBe("color=a%20b%3Bc%3Dd");
    expect(inCookie({ explode: false }, LIST)).toBe("color=blue,black");
    expect(inCookie({ explode: false }, OBJECT)).toBe("color=R,100,G,200");
  });

  it("content is JSON, also for text and null", () => {
    const content = "application/json";
    expect(inQuery({ content }, { a: ["é"] })).toBe(
      `?color=${encodeURIComponent('{"a":["é"]}')}`,
    );
    expect(inQuery({ content }, "a")).toBe("?color=%22a%22");
    expect(inQuery({ content }, null)).toBe("?color=null");
    expect(inPath({ content }, [1, 2])).toBe("/%5B1%2C2%5D");
    expect(inCookie({ content }, { a: 1 })).toBe("color=%7B%22a%22%3A1%7D");
    const { headers } = build([param("X-F", "header", { content })], {
      header: { "X-F": { a: "é\n" } },
    });
    expect(headers["x-f"]).toBe('{"a":"\\u00e9\\n"}');
  });
});

describe("what has no form is refused", () => {
  const label: How = { style: "label", explode: false };
  const matrix: How = { style: "matrix", explode: true };
  it.each<[How, unknown]>([
    [label, ""],
    [label, "."],
    [label, ".a"],
    [label, "%2e"],
    [label, "%252E"],
    [label, "a/b"],
    [label, []],
    [label, [""]],
    [label, {}],
    [{ ...label, explode: true }, ["1.5"]],
    [{ ...label, explode: true }, ["", ""]],
    [{ ...label, explode: true }, { "a.b": 1 }],
    [{ ...label, explode: true }, { "": 1 }],
    [matrix, []],
    [matrix, {}],
    [matrix, { "": 1 }],
    [matrix, { "../a": 1 }],
    [matrix, ["a", ["b"]]],
    [{ content: "application/json" }, "a/b"],
  ])("path %j, %j", (how, value) => {
    expect(() => inPath(how, value)).toThrow(ArgumentError);
  });

  const deep: How = { style: "deepObject" };
  const pipes: How = { style: "pipeDelimited", explode: false };
  it.each<[How, unknown]>([
    [deep, "a"],
    [deep, ["a"]],
    [deep, {}],
    [deep, { "": 1 }],
    [deep, { "a][b": 1 }],
    [deep, { a: { b: 1 } }],
    [pipes, "a"],
    [pipes, []],
    [pipes, ["a|b"]],
    [pipes, { "a|b": 1 }],
    [{ ...pipes, style: "spaceDelimited" }, ["a b"]],
    [{ ...pipes, style: "tabDelimited" }, ["a\tb"]],
  ])("query %j, %j", (how, value) => {
    expect(() => inQuery(how, value)).toThrow(ArgumentError);
  });

  it("cookie", () => {
    expect(() => inCookie({}, LIST)).toThrow("no defined form");
    expect(() => inCookie({}, OBJECT)).toThrow("no defined form");
    expect(() => inCookie({ explode: false }, [])).toThrow("empty");
  });
});

describe("no argument adds or sets another parameter", () => {
  it("in a path", () => {
    const parameters = ["a", "b"].map((name) =>
      param(name, "path", { style: "matrix", explode: true }),
    );
    const send = (a: unknown) =>
      build(parameters, { path: { a, b: "1" } }, "/{a}{b}").url.pathname;
    expect(send({ c: 1 })).toBe("/;c=1;b=1");
    expect(send("1;b=2")).toBe("/;a=1%3Bb%3D2;b=1");
    expect(() => send({ B: 2 })).toThrow('must not set "b"');
  });

  it("in a path, where only the parameters of one segment share names", () => {
    const parameters = ["filter", "version"].map((name) =>
      param(name, "path", { style: "matrix", explode: true }),
    );
    const send = (template: string) =>
      build(
        parameters,
        { path: { filter: { version: "latest" }, version: "v1" } },
        template,
      ).url.pathname;
    expect(send("/items{filter}/versions{version}")).toBe(
      "/items;version=latest/versions;version=v1",
    );
    for (const template of [
      "/items{filter}{version}",
      "/items{filter}.x{version}/y",
      // One segment they share is enough.
      "/items{filter}/versions{version}/{version}{filter}",
    ])
      expect(() => send(template)).toThrow('must not set "version"');
  });

  it("two matrix objects in one segment do not send the same key", () => {
    const parameters = ["filter", "version"].map((name) =>
      param(name, "path", { style: "matrix", explode: true }),
    );
    const send = (version: unknown, template = "/items{filter}{version}") =>
      build(
        parameters,
        { path: { filter: { id: "first" }, version } },
        template,
      ).url.pathname;
    for (const key of ["id", "ID"])
      expect(() => send({ [key]: "second" })).toThrow(
        `must not set "${key}", which path parameter "filter" sets too`,
      );
    expect(send({ other: "second" })).toBe("/items;id=first;other=second");
    // Another segment has names of its own.
    expect(send({ id: "second" }, "/items{filter}/v{version}")).toBe(
      "/items;id=first/v;id=second",
    );
  });

  it("two objects in a query do not send the same key", () => {
    const parameters = [
      param("a", "query", { schema: {} }),
      param("b", "query", { schema: {} }),
      param("deep", "query", { style: "deepObject", schema: {} }),
    ];
    const send = (query: Record<string, unknown>) =>
      build(parameters, { query }).url.search;
    // PHP reads "x.id" as "x_id".
    for (const [one, two] of [
      ["id", "id"],
      ["x_id", "x.id"],
      ["x", "x[id]"],
    ] as const)
      expect(() => send({ a: { [one]: 1 }, b: { [two]: 2 } })).toThrow(
        `must not set "${two}", which query parameter "a" sets too`,
      );
    expect(send({ a: { id: 1 }, b: { other: 2 }, deep: { id: 3 } })).toBe(
      "?id=1&other=2&deep%5Bid%5D=3",
    );
    // Not sent as names: a list, and text.
    expect(send({ a: ["id"], b: "id" })).toBe("?a=id&b=id");
  });

  it("in a query", () => {
    const parameters = [
      param("page", "query"),
      param("filter", "query", { schema: {} }),
      param("deep", "query", { style: "deepObject", schema: {} }),
      param("deep[id]", "query"),
    ];
    const send = (query: Record<string, unknown>) =>
      build(parameters, { query }).url.search;
    expect(send({ filter: { other: 1 } })).toBe("?other=1");
    expect(() => send({ filter: { page: 1 } })).toThrow('must not set "page"');
    expect(() => send({ filter: { "PAGE[]": 1 } })).toThrow("another");
    expect(send({ deep: { page: 1 } })).toBe("?deep%5Bpage%5D=1");
    expect(() => send({ deep: { id: 1 } })).toThrow('must not set "deep[id]"');
  });

  // [the deepObject parameter, a key, another parameter, whether it is refused]
  it.each<[string, string, string, boolean]>([
    // PHP reads "." and " " as "_".
    ["filter.id", "name", "filter_id", true],
    ["filter id", "name", "Filter_ID", true],
    ["filter.id", "name", "filter_id[name]", true],
    ["filter.id", "name", "filter_id[other]", false],
    // One value cannot be both text and an object.
    ["filter", "id", "filter[id][x]", true],
    ["filter[a]", "x", "filter", true],
    // "[]" is the next number.
    ["filter", "0", "filter[]", true],
    ["filter", "name", "filter[]", false],
    // A NUL ends the name for PHP, and leaves "[" open: "filter_id".
    ["filter", "id\u0000", "filter_id", true],
    ["filter", "id", "filter_id", false],
    ["filter", "id", "filter[name]", false],
    ["filter", "a.b", "filter[a_b]", false],
  ])(
    "deepObject %j with the key %j, beside %j",
    (name, key, other, refused) => {
      const send = () =>
        build(
          [
            param(other, "query"),
            param(name, "query", { style: "deepObject", schema: {} }),
          ],
          { query: { [other]: "fixed", [name]: { [key]: "x" } } },
        );
      if (refused) expect(send).toThrow("which is another parameter");
      else expect(send).not.toThrow();
    },
  );

  it("lets a deepObject stand beside one that holds it", () => {
    const parameters = ["filter", "filter[a]"].map((name) =>
      param(name, "query", { style: "deepObject", schema: {} }),
    );
    const send = (key: string) =>
      build(parameters, {
        query: { filter: { [key]: 1 }, "filter[a]": { x: 2 } },
      }).url.search;
    expect(send("b")).toBe("?filter%5Bb%5D=1&filter%5Ba%5D%5Bx%5D=2");
    expect(() => send("a")).toThrow('must not set "filter[a]"');
  });

  it.each(["filter[id", "filter.id", "filter[id\u0000]"])(
    "an exploded object with the key %j does not set filter_id, or a credential of that name",
    (key) => {
      const object = param("o", "query", { schema: {} });
      const args = { query: { o: { [key]: 1 } } };
      expect(() => build([object, param("filter_id", "query")], args)).toThrow(
        "another parameter",
      );
      expect(() =>
        buildRequest(
          "https://api.example.com",
          operation({ parameters: [object], pathTemplate: "/items" }),
          args,
          {},
          ["filter_id"],
        ),
      ).toThrow("carries the credential");
    },
  );

  it("in a cookie", () => {
    const { headers } = build(
      ["a", "b"].map((name) => param(name, "cookie", { style: "form" })),
      { cookie: { a: "1; b=2\r\nX: y", b: "3" } },
    );
    expect(headers).toEqual({
      cookie: "a=1%3B%20b%3D2%0D%0AX%3A%20y; b=3",
    });
  });
});
