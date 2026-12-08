import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  matchResponsePath,
  normalizeOpenApiDocument,
  type PathMatch,
} from "../../src/openapi/index.js";
import type { Json } from "../../src/openapi/refs.js";
import { parsePath } from "../../src/response/index.js";

function doc(responses: Json, components: Json = {}): Json {
  return {
    openapi: "3.1.0",
    info: { title: "T", version: "1" },
    paths: { "/x": { get: { operationId: "op", responses } } },
    components,
  };
}

function match(document: Json, path: string, operationId = "op"): PathMatch {
  const api = normalizeOpenApiDocument(document);
  const response = api.operations.find(
    (op) => op.operationId === operationId,
  )?.documentedResponse;
  if (response === undefined) throw new Error("no documented response");
  const parsed = parsePath(path);
  if (!parsed.ok) throw new Error(parsed.problem);
  return matchResponsePath(response, parsed.steps);
}

const json = (schema: Json): Json => ({
  "200": { description: "ok", content: { "application/json": { schema } } },
});

const PET: Json = {
  type: "object",
  properties: {
    id: { type: "integer" },
    tags: { type: "array", items: { $ref: "#/components/schemas/Tag" } },
    owner: { $ref: "#/components/schemas/Owner" },
    meta: { type: "object", additionalProperties: { type: "string" } },
    free: { type: "object" },
  },
};
const COMPONENTS: Json = {
  schemas: {
    Pet: PET,
    Tag: { type: "object", properties: { name: { type: "string" } } },
    // Recursive: an owner has pets, and a pet has an owner.
    Owner: {
      type: "object",
      properties: {
        name: { type: "string" },
        pets: { type: "array", items: { $ref: "#/components/schemas/Pet" } },
      },
    },
  },
};
const PETS = doc(json({ $ref: "#/components/schemas/Pet" }), COMPONENTS);

describe("matchResponsePath", () => {
  it.each([
    ["id", "match"],
    ["tags", "match"],
    ["tags[].name", "match"],
    ["owner.pets[].owner.name", "match"],
    ["meta.anything", "match"],
    ["nme", "miss"],
    ["tags[].nme", "miss"],
    ["tags.name", "miss"],
    ["id[]", "miss"],
    ["id.x", "miss"],
    ["owner.pets[].owner.nme", "miss"],
    ["meta.anything.deeper", "miss"],
    ["free.anything", "unknown"],
    ["[]", "miss"],
  ] as const)("%s: %s", (path, expected) => {
    expect(match(PETS, path)).toBe(expected);
  });

  it("puts the members of allOf together", () => {
    const document = doc(
      json({
        allOf: [
          { type: "object", properties: { a: { type: "object" } } },
          {
            type: "object",
            properties: {
              a: { type: "object", properties: { b: { type: "string" } } },
            },
          },
        ],
      }),
    );
    expect(match(document, "a.b")).toBe("match");
    expect(match(document, "a.c")).toBe("miss");
    expect(match(document, "z")).toBe("miss");
  });

  it("accepts a path that any anyOf or oneOf option has", () => {
    const document = doc(
      json({
        type: "object",
        properties: {
          v: {
            oneOf: [
              { type: "integer" },
              { type: "object", properties: { value: { type: "number" } } },
            ],
          },
        },
      }),
    );
    expect(match(document, "v.value")).toBe("match");
    expect(match(document, "v.other")).toBe("miss");
  });

  it("does not guess about an open or undescribed schema", () => {
    expect(match(doc(json({})), "a.b")).toBe("unknown");
    expect(match(doc(json(true)), "a")).toBe("unknown");
    expect(
      match(
        doc(
          json({
            type: "object",
            properties: { a: {} },
            additionalProperties: true,
          }),
        ),
        "b",
      ),
    ).toBe("unknown");
    expect(match(doc(json({ type: "array", prefixItems: [{}] })), "[].a")).toBe(
      "unknown",
    );
    expect(match(doc(json({ $ref: "#/components/schemas/Gone" })), "a")).toBe(
      "unknown",
    );
  });

  it("matches when any 2xx JSON response has the path", () => {
    const document = doc({
      "200": {
        description: "ok",
        content: {
          "application/geo+json": {
            schema: { type: "object", properties: { geo: {} } },
          },
          "application/ld+json": {
            schema: { type: "object", properties: { ld: {} } },
          },
          "text/html": { schema: { type: "string" } },
        },
      },
      "201": {
        description: "made",
        content: {
          "application/json": {
            schema: { type: "object", properties: { made: {} } },
          },
        },
      },
      default: {
        description: "error",
        content: {
          "application/json": {
            schema: { type: "object", properties: { error: {} } },
          },
        },
      },
    });
    expect(match(document, "geo")).toBe("match");
    expect(match(document, "ld")).toBe("match");
    expect(match(document, "made")).toBe("match");
    expect(match(document, "error")).toBe("miss");
  });

  it("gives up on a schema with too many alternatives", () => {
    const options = Array.from({ length: 12 }, (_, i) => ({
      type: "object",
      properties: { [`k${i}`]: {} },
    }));
    const layers = Array.from({ length: 6 }, () => ({ anyOf: options }));
    expect(match(doc(json({ allOf: layers })), "nope")).toBe("unknown");
  });
});

describe("documentedResponse", () => {
  it("is absent when no 2xx response has a JSON schema", () => {
    const api = normalizeOpenApiDocument(
      doc({
        "200": { description: "ok", content: { "text/plain": { schema: {} } } },
        "204": { description: "none" },
        default: {
          description: "error",
          content: { "application/json": { schema: {} } },
        },
      }),
    );
    expect(api.operations[0]?.documentedResponse).toBeUndefined();
  });

  it("does not skip an operation whose responses are malformed", () => {
    const document = doc({
      "200": { $ref: "#/components/responses/Gone" },
      "201": "nonsense",
      "202": { description: "x", content: { "application/json": 3 } },
      "203": { description: "x", content: "nonsense" },
    });
    const api = normalizeOpenApiDocument(document);
    expect(api.operations.map((op) => op.operationId)).toEqual(["op"]);
    expect(api.warnings).toEqual([]);
    expect(match(document, "anything")).toBe("unknown");
  });

  // What the description leaves out must not turn into "the path is not
  // there" because another response happens to be described.
  describe("next to a described response without the path", () => {
    const described: Json = {
      description: "ok",
      content: {
        "application/json": {
          schema: { type: "object", properties: { id: { type: "integer" } } },
        },
      },
    };
    const jsonContent = (media: Json): Json => ({
      description: "made",
      content: { "application/json": media },
    });

    it.each<[string, Json]>([
      ["a JSON media type with no schema", jsonContent({})],
      [
        "a +json media type with no schema",
        { description: "made", content: { "application/hal+json": {} } },
      ],
      ["a media type that is not an object", jsonContent(3)],
      [
        "a media type reference that does not resolve",
        jsonContent({ $ref: "#/components/mediaTypes/Gone" }),
      ],
      [
        "a response reference that does not resolve",
        { $ref: "#/components/responses/Gone" },
      ],
      ["a response that is not an object", "nonsense"],
      ["content that is not an object", { description: "x", content: 3 }],
      [
        "a */* media type with no schema",
        { description: "made", content: { "*/*": {} } },
      ],
      [
        "an application/* media type with no schema",
        { description: "made", content: { "application/*": {} } },
      ],
    ])("%s keeps the answer unknown", (_what, second) => {
      const document = doc({ "200": described, "201": second });
      expect(match(document, "name")).toBe("unknown");
      expect(match(document, "id")).toBe("match");
    });

    it("reads the schema of a */* media type", () => {
      const document = doc({
        "200": described,
        "201": {
          description: "made",
          content: {
            "*/*": {
              schema: { type: "object", properties: { name: {} } },
            },
          },
        },
      });
      expect(match(document, "name")).toBe("match");
      expect(match(document, "nme")).toBe("miss");
    });

    it.each<[string, Json]>([
      ["a response with no body", { description: "none" }],
      [
        "a response that is not JSON",
        { description: "text", content: { "text/plain": {} } },
      ],
    ])("%s does not hide a miss", (_what, second) => {
      const document = doc({ "200": described, "204": second });
      expect(match(document, "name")).toBe("miss");
    });
  });

  it("reads the schema of a Swagger 2.0 response", () => {
    const document: Json = {
      swagger: "2.0",
      info: { title: "T", version: "1" },
      host: "api.example.com",
      paths: {
        "/x": {
          get: {
            operationId: "op",
            responses: {
              "200": {
                description: "ok",
                schema: { $ref: "#/definitions/Thing" },
              },
            },
          },
        },
      },
      definitions: {
        Thing: { type: "object", properties: { name: { type: "string" } } },
      },
    };
    expect(match(document, "name")).toBe("match");
    expect(match(document, "nme")).toBe("miss");
  });
});

describe("the NWS forecast", () => {
  const nws = JSON.parse(
    readFileSync(resolve(__dirname, "../../examples/nws/openapi.json"), "utf8"),
  ) as Json;

  it.each([
    ["properties.periods[].name", "match"],
    ["properties.periods[].detailedForecast", "match"],
    ["geometry", "match"],
    ["properties.periods[].nme", "miss"],
    ["properties.period[].name", "miss"],
    ["periods[].name", "match"], // the JSON-LD form has periods at the top
    ["forecast", "miss"],
  ] as const)("%s: %s", (path, expected) => {
    expect(match(nws, path, "gridpoint_forecast")).toBe(expected);
  });
});
