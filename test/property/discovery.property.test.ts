// Properties of the Google Discovery converter (specs/209-more-sources,
// "Fixtures and the real runs"). A Discovery document is written by a third
// party. Whatever it says, loading it ends in a description or a reported
// error; no operation it gives has a host of its own; and no value an agent
// passes for a path variable adds a path segment.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ArgumentError, buildRequest } from "../../src/executor/index.js";
import {
  normalizeOpenApiDocument,
  OpenApiLoadError,
  type ApiDescription,
} from "../../src/openapi/index.js";
import type { Json, JsonObject } from "../../src/openapi/refs.js";
import {
  check,
  hostileString,
  PROTO_KEYS,
  RUNS,
  TIMEOUT_MS,
} from "./support.js";

const BASE = "https://api.example.com/svc/v1/";

/** Pieces a path or flatPath is made of, weighted toward the dangerous ones. */
const pathPiece: fc.Arbitrary<string> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.constantFrom("v1", "projects", "topics", "a:b", "x.y"),
  },
  {
    weight: 3,
    arbitrary: fc.constantFrom(
      "{name}",
      "{+name}",
      "{projectsId}",
      "{topicsId}",
      "{+resource}",
    ),
  },
  {
    weight: 2,
    arbitrary: fc.constantFrom(
      "",
      "..",
      ".",
      "%2e%2e",
      "%2f",
      "//evil.example",
      "http://evil.example",
      "@evil.example",
      "?q=1",
      "#frag",
      "\\",
      "{",
      "}",
      "{a}{b}",
      "{name*}",
      "{/name}",
      "{?name}",
    ),
  },
  { weight: 1, arbitrary: hostileString },
);

const template: fc.Arbitrary<string> = fc
  .array(pathPiece, { minLength: 0, maxLength: 5 })
  .chain((pieces) =>
    fc
      .constantFrom("/", "", ":")
      .map((join) => pieces.join(join === "" ? "/" : join)),
  )
  .chain((path) => fc.constantFrom(path, `/${path}`, `${path}:verb`));

/** The global parameters that must never become arguments. */
const DROPPED = [
  "key",
  "access_token",
  "oauth_token",
  "bearer_token",
  "alt",
  "callback",
  "prettyPrint",
  "pp",
  "$.xgafv",
  "uploadType",
  "upload_protocol",
  "quotaUser",
  "userIp",
];

const parameterName = fc
  .oneof(
    fc.constantFrom("name", "projectsId", "topicsId", "resource", "fields"),
    fc.constantFrom(...PROTO_KEYS),
    hostileString,
  )
  .filter((name) => !DROPPED.includes(name));

const globalName = fc.oneof(
  fc.constantFrom(...DROPPED, "fields", "unknownGlobal"),
  parameterName,
);

const parameter: fc.Arbitrary<Json> = fc.record(
  {
    type: fc.constantFrom(
      "string",
      "integer",
      "number",
      "boolean",
      "any",
      "object",
      7,
    ),
    location: fc.constantFrom("path", "query", "header", "body", 3),
    required: fc.boolean(),
    repeated: fc.boolean(),
    pattern: fc.constantFrom("^projects/[^/]+$", "^.*$", "(?i)x", 5),
    default: fc.oneof(
      fc.constantFrom("1", "x", "true", "1e999"),
      hostileString,
    ),
    minimum: fc.constantFrom("0", "-5", "abc", "99999999999999999999"),
    description: hostileString,
  },
  { requiredKeys: [] },
) as fc.Arbitrary<Json>;

const method: fc.Arbitrary<Json> = fc.record(
  {
    id: fc.oneof(fc.constantFrom("api.r.get", "api.r.list"), hostileString),
    path: template,
    flatPath: template,
    httpMethod: fc.constantFrom(
      "GET",
      "POST",
      "DELETE",
      "PATCH",
      "get",
      "CONNECT",
      1,
    ),
    parameters: fc.dictionary(parameterName, parameter, { maxKeys: 4 }),
    request: fc.constantFrom(
      { $ref: "S" },
      { $ref: "Missing" },
      { $ref: 3 },
      "x",
    ),
    response: fc.constantFrom({ $ref: "S" }, {}),
    scopes: fc.constantFrom(["s1"], [], "s1", [1]),
    description: hostileString,
    deprecated: fc.boolean(),
  },
  { requiredKeys: ["path", "httpMethod"] },
) as fc.Arbitrary<Json>;

const resource: fc.Arbitrary<Json> = fc.letrec<{ resource: Json }>((tie) => ({
  resource: fc.record(
    {
      methods: fc.dictionary(parameterName, method, { maxKeys: 3 }),
      resources: fc.dictionary(parameterName, tie("resource"), {
        maxKeys: 2,
        depthIdentifier: "resources",
      }),
    },
    { requiredKeys: [] },
  ),
})).resource;

const document: fc.Arbitrary<JsonObject> = fc
  .record({
    resource,
    rootUrl: fc.constantFrom(
      "https://evil.example/",
      "javascript:alert(1)//",
      5,
    ),
    servicePath: fc.constantFrom("", "svc/", "../../"),
    globals: fc.dictionary(globalName, parameter, { maxKeys: 6 }),
    schemas: fc.constantFrom(
      { S: { type: "object", properties: { a: { type: "string" } } } },
      { S: { $ref: "S" } },
      { S: { type: "object", properties: { s: { $ref: "S" } } } },
      {},
    ),
  })
  .map(({ resource, rootUrl, servicePath, globals, schemas }) => ({
    ...(resource as JsonObject),
    kind: "discovery#restDescription",
    protocol: "rest",
    name: "api",
    title: "API",
    version: "v1",
    rootUrl,
    servicePath,
    parameters: globals,
    schemas: schemas as Json,
    auth: { oauth2: { scopes: { s1: { description: "s" } } } },
  }));

function tryLoad(doc: JsonObject): ApiDescription | undefined {
  try {
    return normalizeOpenApiDocument(doc);
  } catch (error) {
    // A document-level problem is reported, not thrown as anything else.
    expect(error).toBeInstanceOf(OpenApiLoadError);
    return undefined;
  }
}

/** A path template's segments, with a variable in place of each value. */
const segments = (path: string) => path.split("/").length;

describe("Google Discovery converter", () => {
  it(
    "gives operations with no host of their own, and simple variables only",
    async () => {
      await check(
        fc.property(document, (doc) => {
          const description = tryLoad(doc);
          if (description === undefined) return;
          expect(description.format).toBe("Google Discovery");
          for (const operation of description.operations) {
            expect(operation.pathTemplate.startsWith("/")).toBe(true);
            expect(operation.pathTemplate.startsWith("//")).toBe(false);
            expect(operation.pathTemplate).not.toMatch(/[?#\\]/);
            // No reserved expansion, nor any other operator, survives.
            expect(operation.pathTemplate).not.toMatch(/\{[^A-Za-z0-9_]/);
            for (const p of operation.parameters) {
              expect(["path", "query"]).toContain(p.in);
              // A global credential, or one that changes the exchange, is
              // never an argument. (Methods here never name one themselves.)
              expect(DROPPED).not.toContain(p.name);
            }
          }
        }),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "never lets a path value add a segment or change the origin",
    async () => {
      let built = 0;
      await check(
        fc.property(
          document,
          fc.array(hostileString, { minLength: 1, maxLength: 4 }),
          (doc, values) => {
            const description = tryLoad(doc);
            if (description === undefined) return;
            for (const operation of description.operations) {
              const pathParams = operation.parameters.filter(
                (p) => p.in === "path",
              );
              const path: Record<string, unknown> = {};
              pathParams.forEach((p, i) =>
                Object.defineProperty(path, p.name, {
                  value: values[i % values.length],
                  enumerable: true,
                }),
              );
              let url: URL;
              try {
                ({ url } = buildRequest(BASE, operation, { path }));
              } catch (error) {
                expect(error).toBeInstanceOf(ArgumentError);
                continue;
              }
              built++;
              expect(url.origin).toBe("https://api.example.com");
              expect(url.pathname.startsWith("/svc/v1/")).toBe(true);
              expect(segments(url.pathname)).toBe(
                segments(`/svc/v1${operation.pathTemplate}`),
              );
            }
          },
        ),
      );
      // Some calls must have been built, or the property says nothing.
      if (RUNS >= 50) expect(built).toBeGreaterThan(0);
    },
    TIMEOUT_MS,
  );
});
