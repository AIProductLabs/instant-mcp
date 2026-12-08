import { describe, expect, it } from "vitest";
import {
  ArgumentValidator,
  buildInputSchema,
} from "../../src/executor/index.js";
import { operation, param } from "./helpers.js";

const op = operation({
  method: "POST",
  pathTemplate: "/items/{id}",
  parameters: [
    param("id", "path", { description: "Item id" }),
    param("limit", "query", { schema: { type: "integer", maximum: 10 } }),
    param("id", "header"),
  ],
  requestBody: {
    required: true,
    contentType: "application/json",
    schema: { type: "object", required: ["name"] },
  },
});

describe("buildInputSchema", () => {
  it("groups arguments by location and has no URL argument", () => {
    expect(buildInputSchema(op)).toEqual({
      type: "object",
      properties: {
        path: {
          type: "object",
          properties: { id: { type: "string", description: "Item id" } },
          required: ["id"],
          additionalProperties: false,
        },
        query: {
          type: "object",
          properties: { limit: { type: "integer", maximum: 10 } },
          additionalProperties: false,
        },
        header: {
          type: "object",
          properties: { id: { type: "string" } },
          additionalProperties: false,
        },
        body: { type: "object", required: ["name"] },
      },
      required: ["path", "body"],
      additionalProperties: false,
    });
  });

  it("is an empty object schema for an operation with no inputs", () => {
    expect(buildInputSchema(operation())).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });
  });
});

describe("ArgumentValidator", () => {
  const validator = new ArgumentValidator();

  it("accepts valid arguments", () => {
    const args = {
      path: { id: "1" },
      query: { limit: 3 },
      body: { name: "n" },
    };
    expect(validator.check(op, args)).toEqual({ ok: true, args });
  });

  it("reports at most five problems and counts the rest", () => {
    const query = Object.fromEntries(
      Array.from({ length: 7 }, (_, i) => [`extra${i}`, "x"]),
    );
    const result = validator.check(
      operation({ parameters: [param("limit", "query")] }),
      { query },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message.match(/has unknown property/g)).toHaveLength(5);
    expect(result.message).toMatch(/; and 2 more$/);
  });

  it("treats missing arguments as an empty object", () => {
    expect(validator.check(operation(), undefined)).toEqual({
      ok: true,
      args: {},
    });
  });

  it.each([
    [
      "an unknown top-level argument",
      { path: { id: "1" }, body: { name: "n" }, url: "http://evil" },
      'unknown property "url"',
    ],
    [
      "an unknown query parameter",
      { path: { id: "1" }, query: { x: 1 }, body: { name: "n" } },
      'unknown property "x"',
    ],
    [
      "a missing path parameter",
      { path: {}, body: { name: "n" } },
      "/path must have required property 'id'",
    ],
    [
      "an out-of-range value",
      { path: { id: "1" }, query: { limit: 11 }, body: { name: "n" } },
      "/query/limit must be <= 10",
    ],
    [
      "a missing body",
      { path: { id: "1" } },
      "must have required property 'body'",
    ],
    ["a non-object", "nope", "arguments must be object"],
  ])("rejects %s", (_name, args, fragment) => {
    const result = validator.check(op, args);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain(fragment);
  });

  it("reports a schema that cannot be compiled as an error, not a crash", () => {
    const bad = operation({
      parameters: [param("q", "query", { schema: { type: "not-a-type" } })],
    });
    const result = validator.check(bad, {});
    expect(result.ok).toBe(false);
  });
});

describe("read-only properties in request bodies", () => {
  const create = operation({
    method: "POST",
    requestBody: {
      required: true,
      contentType: "application/json",
      schema: {
        type: "object",
        required: ["id", "name", "owner"],
        properties: {
          id: { type: "string", readOnly: true },
          name: { type: "string" },
          owner: {
            type: "object",
            required: ["createdAt", "email"],
            properties: {
              createdAt: { type: "string", readOnly: true },
              email: { type: "string" },
            },
          },
          tags: {
            type: "array",
            items: {
              allOf: [
                {
                  type: "object",
                  required: ["tagId"],
                  properties: { tagId: { type: "string", readOnly: true } },
                },
              ],
            },
          },
        },
      },
    },
  });
  const validator = new ArgumentValidator();

  it("does not require read-only properties, at any depth", () => {
    expect(
      validator.check(create, {
        body: { name: "x", owner: { email: "a@b.c" }, tags: [{}] },
      }).ok,
    ).toBe(true);
  });

  it("still requires the writable properties", () => {
    const result = validator.check(create, { body: { owner: {} } });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("name");
      expect(result.message).toContain("email");
    }
  });

  it("leaves the operation's schema unchanged", () => {
    buildInputSchema(create);
    expect(
      (create.requestBody?.schema as { required: string[] }).required,
    ).toEqual(["id", "name", "owner"]);
  });
});

describe("parameter named __proto__", () => {
  it("is an own schema property and validates", () => {
    const op = operation({
      parameters: [param("__proto__", "query", { required: true })],
    });
    const query = (
      buildInputSchema(op).properties as Record<
        string,
        { properties: Record<string, unknown> }
      >
    )["query"];
    expect(Object.hasOwn(query?.properties ?? {}, "__proto__")).toBe(true);
    const validator = new ArgumentValidator();
    expect(
      validator.check(op, JSON.parse('{"query":{"__proto__":"x"}}')).ok,
    ).toBe(true);
    const missing = validator.check(op, { query: {} });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.message).toContain("'__proto__'");
  });

  it("leaves the parameters next to it as they are", () => {
    const op = operation({
      parameters: [
        param("__proto__", "query", { required: true }),
        param("limit", "query", { required: true }),
      ],
    });
    const validator = new ArgumentValidator();
    expect(
      validator.check(op, JSON.parse('{"query":{"__proto__":"x","limit":"5"}}'))
        .ok,
    ).toBe(true);
    const missing = validator.check(
      op,
      JSON.parse('{"query":{"__proto__":"x"}}'),
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.message).toContain("'limit'");
    const extra = validator.check(
      op,
      JSON.parse('{"query":{"__proto__":"x","limit":"5","other":"1"}}'),
    );
    expect(extra.ok).toBe(false);
    if (!extra.ok) expect(extra.message).toContain('"other"');
  });
});
