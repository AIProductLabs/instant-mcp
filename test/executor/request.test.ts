import { describe, expect, it } from "vitest";
import {
  ArgumentError,
  buildRequest,
  OriginPinError,
  type ToolArguments,
} from "../../src/executor/index.js";
import { operation, param } from "./helpers.js";

const BASE = "https://api.example.com/v1";

const getItem = operation({
  pathTemplate: "/items/{id}",
  parameters: [param("id", "path")],
});

function urlFor(op = getItem, args: ToolArguments): string {
  return buildRequest(BASE, op, args).url.href;
}

describe("buildRequest: path parameters", () => {
  it("joins base path and template and percent-encodes the value", () => {
    expect(urlFor(getItem, { path: { id: "a b:c@d" } })).toBe(
      "https://api.example.com/v1/items/a%20b%3Ac%40d",
    );
  });

  it("works with an origin-only base URL", () => {
    expect(
      buildRequest("http://h.test", getItem, { path: { id: "7" } }).url.href,
    ).toBe("http://h.test/items/7");
  });

  it.each([
    ["simple array", false, ["a", "b"], "a,b"],
    ["simple object", false, { x: "1", y: "2" }, "x,1,y,2"],
    ["exploded object", true, { x: "1", y: "2" }, "x=1,y=2"],
    ["number", false, 42, "42"],
    ["boolean", false, true, "true"],
  ])("serializes a %s", (_name, explode, value, expected) => {
    const op = operation({
      pathTemplate: "/items/{id}",
      parameters: [param("id", "path", { explode })],
    });
    expect(urlFor(op, { path: { id: value } })).toBe(
      `https://api.example.com/v1/items/${expected}`,
    );
  });

  it.each([
    ["a slash", "../admin"],
    ["a plain slash", "a/b"],
    ["a backslash", "a\\b"],
    ["a dot-dot", ".."],
    ["a single dot", "."],
    ["an embedded dot-dot", "a..b"],
    ["a control character", "a\nb"],
    ["an empty value", ""],
    ["a slash inside an array item", ["ok", "x/y"]],
  ])("rejects %s", (_name, value) => {
    expect(() => urlFor(getItem, { path: { id: value } })).toThrow(
      ArgumentError,
    );
  });

  it("encodes scheme and authority characters so they cannot change the origin", () => {
    for (const id of ["http:", "@evil.test", "evil.test?x=1", "x#frag"]) {
      const url = new URL(urlFor(getItem, { path: { id } }));
      expect(url.origin).toBe("https://api.example.com");
      expect(url.pathname.startsWith("/v1/items/")).toBe(true);
      expect(url.search).toBe("");
      expect(url.hash).toBe("");
    }
  });

  it("rejects nested values and lone surrogates", () => {
    expect(() => urlFor(getItem, { path: { id: [["x"]] } })).toThrow(
      ArgumentError,
    );
    expect(() => urlFor(getItem, { path: { id: "\ud800" } })).toThrow(
      ArgumentError,
    );
  });
});

describe("buildRequest: query parameters", () => {
  const listOp = (explode: boolean) =>
    operation({ parameters: [param("id", "query", { explode })] });

  it.each([
    [true, ["1", "2"], "id=1&id=2"],
    [false, ["1", "2"], "id=1,2"],
    [true, { a: "1", b: "2" }, "a=1&b=2"],
    [false, { a: "1", b: "2" }, "id=a,1,b,2"],
    [true, "x y&z=1", "id=x%20y%26z%3D1"],
  ])("form explode=%s serializes %j", (explode, value, expected) => {
    expect(
      new URL(urlFor(listOp(explode), { query: { id: value } })).search,
    ).toBe(`?${expected}`);
  });

  it("omits absent and null values", () => {
    expect(urlFor(listOp(true), { query: { id: null } })).toBe(
      "https://api.example.com/v1/items",
    );
  });

  it("cannot change the origin or path through a query value", () => {
    const url = new URL(
      urlFor(listOp(true), { query: { id: "https://evil.test/#/../x" } }),
    );
    expect(url.origin).toBe("https://api.example.com");
    expect(url.pathname).toBe("/v1/items");
    expect(url.hash).toBe("");
  });

  it("percent-encodes apostrophes in query names, values, and object keys", () => {
    expect(
      new URL(urlFor(listOp(true), { query: { id: "O'Reilly" } })).search,
    ).toBe("?id=O%27Reilly");
    expect(
      new URL(urlFor(listOp(true), { query: { id: { "it's": "a'b" } } }))
        .search,
    ).toBe("?it%27s=a%27b");
    const named = operation({ parameters: [param("o'k", "query")] });
    expect(new URL(urlFor(named, { query: { "o'k": "1" } })).search).toBe(
      "?o%27k=1",
    );
  });

  it("encodes an apostrophe in a path value the same way", () => {
    expect(urlFor(getItem, { path: { id: "O'Reilly" } })).toBe(
      "https://api.example.com/v1/items/O%27Reilly",
    );
  });
});

describe("buildRequest: headers and body", () => {
  it("serializes header parameters and rejects line breaks", () => {
    const op = operation({ parameters: [param("X-Tags", "header")] });
    expect(
      buildRequest(BASE, op, { header: { "X-Tags": ["a", "b"] } }).headers,
    ).toEqual({ "x-tags": "a,b" });
    expect(() =>
      buildRequest(BASE, op, { header: { "X-Tags": "a\r\nHost: evil" } }),
    ).toThrow(ArgumentError);
  });

  it("encodes the JSON body", () => {
    const op = operation({
      method: "POST",
      requestBody: {
        required: true,
        contentType: "application/json",
        schema: {},
      },
    });
    const req = buildRequest(BASE, op, { body: { name: "x" } });
    expect(new TextDecoder().decode(req.body)).toBe('{"name":"x"}');
  });
});

describe("buildRequest: header parameter named __proto__", () => {
  it("is sent as an own header", () => {
    const op = operation({ parameters: [param("__proto__", "header")] });
    const { headers } = buildRequest(
      BASE,
      op,
      JSON.parse('{"header":{"__proto__":"v"}}') as ToolArguments,
    );
    expect(Object.hasOwn(headers, "__proto__")).toBe(true);
    expect(headers["__proto__"]).toBe("v");
    expect(Object.getPrototypeOf(headers)).toBeNull();
  });
});

describe("buildRequest: header parameter named hasOwnProperty", () => {
  it("is an ordinary header on an object with no prototype", () => {
    const op = operation({ parameters: [param("hasOwnProperty", "header")] });
    const { headers } = buildRequest(BASE, op, {
      header: { hasOwnProperty: "v" },
    });
    expect(Object.getPrototypeOf(headers)).toBeNull();
    expect(Object.entries(headers)).toEqual([["hasownproperty", "v"]]);
    expect("hasOwnProperty" in headers).toBe(false);
  });
});

// Arguments are encoded before they reach the URL, so only a path template
// the normalizer would never produce gets this far. The check is the last
// line of defence if one ever does.
describe("buildRequest: origin and base path pin", () => {
  it.each([
    ["missing", {}],
    ["null", { path: { id: null } }],
  ])("refuses a %s path argument", (_name, args) => {
    expect(() => buildRequest(BASE, getItem, args)).toThrow(ArgumentError);
  });

  it("refuses a template variable that no parameter fills", () => {
    const op = operation({ pathTemplate: "/items/{id}", parameters: [] });
    expect(() => buildRequest(BASE, op, {})).toThrow(OriginPinError);
  });

  it.each([
    ["dot segments that leave the base path", "/../admin"],
    ["dot segments inside the base path", "/items/../other"],
    ["a query string", "/items?admin=true"],
    ["a fragment", "/items#top"],
    ["a backslash", "/items\\..\\..\\admin"],
    ["characters the URL parser encodes", "/items/a b"],
  ])("refuses a path template with %s", (_name, pathTemplate) => {
    expect(() => buildRequest(BASE, operation({ pathTemplate }), {})).toThrow(
      OriginPinError,
    );
  });

  it("serializes an object-valued header parameter", () => {
    const op = (explode: boolean) =>
      operation({
        parameters: [param("X-Filter", "header", { explode })],
      });
    const args = { header: { "X-Filter": { a: "1", b: "2" } } };
    expect(buildRequest(BASE, op(false), args).headers["x-filter"]).toBe(
      "a,1,b,2",
    );
    expect(buildRequest(BASE, op(true), args).headers["x-filter"]).toBe(
      "a=1,b=2",
    );
  });
});
