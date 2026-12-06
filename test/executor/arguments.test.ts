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
