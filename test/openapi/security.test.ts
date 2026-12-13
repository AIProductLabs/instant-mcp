// The headers an API description's `security` asks for, as the normalizer
// keeps them for `validate` (specs/214-fixed-headers).
import { describe, expect, it } from "vitest";
import { normalizeOpenApiDocument } from "../../src/openapi/index.js";
import type { Json } from "../../src/openapi/refs.js";

const apiKey = (name: unknown, location = "header") => ({
  type: "apiKey",
  in: location,
  name,
});

function securityOf(
  security: unknown,
  securitySchemes?: unknown,
  operation: object = {},
) {
  const description = normalizeOpenApiDocument({
    openapi: "3.1.0",
    info: { title: "T", version: "1" },
    ...(securitySchemes !== undefined && { components: { securitySchemes } }),
    ...(security !== undefined && { security }),
    paths: { "/a": { get: { operationId: "a", responses: {}, ...operation } } },
  } as Json);
  expect(description.operations).toHaveLength(1);
  return description.operations[0]?.documentedSecurity;
}

describe("documentedSecurity", () => {
  it.each([
    ["http", { type: "http", scheme: "bearer" }],
    ["oauth2", { type: "oauth2", flows: {} }],
    ["openIdConnect", { type: "openIdConnect", openIdConnectUrl: "x" }],
  ])("reads %s as the Authorization header", (_type, scheme) => {
    expect(securityOf([{ s: [] }], { s: scheme })).toEqual([
      { headers: ["Authorization"], other: false },
    ]);
  });

  it("names a header once, whatever its case, and keeps the alternatives apart", () => {
    const schemes = { a: apiKey("X-A"), a2: apiKey("x-a"), b: apiKey("X-B") };
    expect(
      securityOf(
        [
          { a: [], a2: [] },
          { a: [], b: [] },
        ],
        schemes,
      ),
    ).toEqual([
      { headers: ["x-a"], other: false },
      { headers: ["X-A", "X-B"], other: false },
    ]);
  });

  it("follows a reference to a scheme", () => {
    const schemes = {
      s: { $ref: "#/components/securitySchemes/real" },
      real: apiKey("X-A"),
    };
    expect(securityOf([{ s: [] }], schemes)).toEqual([
      { headers: ["X-A"], other: false },
    ]);
  });

  it.each<[string, unknown]>([
    ["is not declared", undefined],
    ["is a reference that does not resolve", { $ref: "#/nowhere" }],
    ["is not an object", "bearer"],
    ["has a type that is not sent in a header", { type: "mutualTLS" }],
    ["is an API key in the query", apiKey("key", "query")],
    ["has a name that is not text", apiKey(1)],
    ["has a name that is not a header name", apiKey("X A\r\nB")],
  ])("marks a requirement whose scheme %s", (_what, scheme) => {
    const schemes = scheme === undefined ? {} : { s: scheme };
    expect(securityOf([{ s: [] }], schemes)).toEqual([
      { headers: [], other: true },
    ]);
  });

  it("marks a requirement when the document declares no schemes", () => {
    expect(securityOf([{ s: [] }])).toEqual([{ headers: [], other: true }]);
  });

  it("skips an entry that is not a requirement", () => {
    const schemes = { a: apiKey("X-A") };
    expect(securityOf(["a", { a: [] }], schemes)).toEqual([
      { headers: ["X-A"], other: false },
    ]);
    expect(securityOf(["a"], schemes)).toBeUndefined();
  });

  it("gives nothing when a call needs nothing", () => {
    const schemes = { a: apiKey("X-A"), agent: apiKey("User-Agent") };
    expect(securityOf(undefined, schemes)).toBeUndefined();
    expect(securityOf([], schemes)).toBeUndefined();
    expect(securityOf([{ a: [] }, {}], schemes)).toBeUndefined();
    expect(securityOf([{ a: [] }, { agent: [] }], schemes)).toBeUndefined();
    // An operation's own empty list replaces the document's.
    expect(securityOf([{ a: [] }], schemes, { security: [] })).toBeUndefined();
  });

  it("gives nothing for a list or a requirement past the limit", () => {
    const schemes = { a: apiKey("X-A") };
    const many = Object.fromEntries(
      Array.from({ length: 33 }, (_, i) => [`s${i}`, []]),
    );
    expect(securityOf(Array(33).fill({ a: [] }), schemes)).toBeUndefined();
    expect(securityOf([many], schemes)).toBeUndefined();
  });
});
