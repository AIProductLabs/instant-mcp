// Google Discovery documents under `api.openapi` (specs/227-google-discovery).
// The small fixture has one case for each row of "Mapping" and "Paths" in
// specs/209-more-sources; Calendar's is Google's document as downloaded.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { OperationPolicy } from "../../src/config/index.js";
import { buildToolCatalog, CatalogError } from "../../src/catalog/index.js";
import { ArgumentError, buildRequest } from "../../src/executor/index.js";
import { convertDiscovery, isDiscovery } from "../../src/discovery/index.js";
import {
  detectFormat,
  loadOpenApiBytes,
  normalizeOpenApiDocument,
  OpenApiLoadError,
  openApi3View,
  type ApiDescription,
  type NormalizedOperation,
} from "../../src/openapi/index.js";
import type { Json, JsonObject } from "../../src/openapi/refs.js";

const FIXTURES = join(import.meta.dirname, "fixtures");
const read = (name: string) => readFileSync(join(FIXTURES, name));
const small = (): JsonObject =>
  JSON.parse(read("small.discovery.json").toString("utf8")) as JsonObject;

function load(document: Json): ApiDescription {
  return normalizeOpenApiDocument(document);
}

function op(description: ApiDescription, id: string): NormalizedOperation {
  const found = description.operations.find((o) => o.operationId === id);
  if (found === undefined) throw new Error(`no operation ${id}`);
  return found;
}

const BASE = "https://small.example.com";

describe("detection", () => {
  it("recognizes a Discovery document by its kind and reports its format", () => {
    const doc = small();
    expect(isDiscovery(doc)).toBe(true);
    expect(detectFormat(doc)).toBe("Google Discovery");
    expect(isDiscovery({ kind: "discovery#directoryList" })).toBe(false);
    expect(isDiscovery({ openapi: "3.1.0" })).toBe(false);
    const description = load(doc);
    expect(description.format).toBe("Google Discovery");
    expect(description.title).toBe("Small API");
    expect(description.version).toBe("v1");
  });

  it("refuses a protocol other than rest", () => {
    for (const protocol of ["rpc", undefined]) {
      const doc = { ...small(), protocol } as JsonObject;
      if (protocol === undefined) delete doc["protocol"];
      expect(() => load(doc)).toThrow(OpenApiLoadError);
      try {
        load(doc);
      } catch (error) {
        expect((error as OpenApiLoadError).code).toBe("unsupported-version");
        expect((error as Error).message).toContain('only "rest"');
      }
    }
  });

  it("falls back to the name for a title, and needs a version", () => {
    const doc = small();
    delete doc["title"];
    expect(load(doc).title).toBe("small");
    delete doc["version"];
    expect(() => load(doc)).toThrow(/info\.version/);
  });

  it("reads Calendar's published document completely", () => {
    const description = loadOpenApiBytes(
      read("calendar-v3.discovery.json"),
      "json",
    );
    expect(description.format).toBe("Google Discovery");
    expect(description.operations).toHaveLength(38);
    expect(description.warnings).toEqual([]);
    const list = op(description, "calendar.events.list");
    expect(list.method).toBe("GET");
    expect(list.pathTemplate).toBe("/calendars/{calendarId}/events");
    expect(list.isWrite).toBe(false);
    expect(list.tags).toEqual(["events"]);
    expect(op(description, "calendar.events.insert").isWrite).toBe(true);
  });
});

describe("mapping", () => {
  const description = load(small());

  it("keeps the method id as the operationId and the resource path as its tag", () => {
    expect(description.operations.map((o) => o.operationId).sort()).toEqual([
      "small.ping",
      "small.projects.objects.get",
      "small.projects.topics.create",
      "small.projects.topics.delete",
      "small.projects.topics.get",
      "small.projects.topics.list",
      "small.projects.topics.testIamPermissions",
    ]);
    expect(op(description, "small.projects.topics.get").tags).toEqual([
      "projects.topics",
    ]);
    // A method of the API itself has no resource, so no tag.
    expect(op(description, "small.ping").tags).toBeUndefined();
  });

  it("puts rootUrl and servicePath in servers, as init reads it", () => {
    const view = openApi3View(small()) as JsonObject;
    expect(view["servers"]).toEqual([{ url: "https://small.example.com/" }]);
    const calendar = openApi3View(
      JSON.parse(read("calendar-v3.discovery.json").toString("utf8")) as Json,
    ) as JsonObject;
    expect(calendar["servers"]).toEqual([
      { url: "https://www.googleapis.com/calendar/v3/" },
    ]);
  });

  it("uses baseUrl when rootUrl or servicePath is missing", () => {
    const doc = small();
    delete doc["servicePath"];
    doc["baseUrl"] = "https://other.example.com/base/";
    const view = convertDiscovery(doc, { maxOperations: 100 }).document;
    expect(view["servers"]).toEqual([
      { url: "https://other.example.com/base/" },
    ]);
    delete doc["baseUrl"];
    expect(
      convertDiscovery(doc, { maxOperations: 100 }).document["servers"],
    ).toBeUndefined();
  });

  it("converts schema values written as text to the type the schema says", () => {
    const body = op(description, "small.projects.topics.create").requestBody;
    expect(body?.required).toBe(true);
    const properties = (body?.schema as JsonObject)["properties"] as Record<
      string,
      JsonObject
    >;
    // int64 as a string: kept as a string, bounds dropped.
    expect(properties["size"]).toEqual({
      type: "string",
      format: "int64",
      default: "10",
    });
    expect(properties["count"]).toEqual({
      type: "integer",
      format: "int32",
      default: 5,
      minimum: 1,
      maximum: 500,
    });
    expect(properties["ratio"]).toEqual({ type: "number", default: 0.5 });
    expect(properties["enabled"]).toEqual({ type: "boolean", default: true });
    // type: any has no type.
    expect(properties["payload"]).toEqual({ description: "Anything." });
    // enumDescriptions are not given to clients.
    expect(properties["state"]).toEqual({
      type: "string",
      enum: ["ACTIVE", "DELETED"],
    });
    expect(properties["labels"]).toEqual({
      type: "object",
      additionalProperties: { type: "string" },
    });
    expect(properties["tags"]).toEqual({
      type: "array",
      items: { type: "string" },
    });
    expect(properties["old"]).toEqual({
      type: "string",
      readOnly: true,
      deprecated: true,
    });
    // annotations.required: in the description, not enforced.
    expect(properties["name"]?.["description"]).toBe(
      "Resource name.\n\nRequired by: small.projects.topics.create.",
    );
    expect((body?.schema as JsonObject)["required"]).toBeUndefined();
  });

  it("documents the response, and the deprecated flag", () => {
    const get = op(description, "small.projects.topics.get");
    expect(get.documentedResponse).toBeDefined();
    expect(op(description, "small.projects.topics.delete").deprecated).toBe(
      true,
    );
  });

  it("makes repeated parameters arrays and converts their bounds", () => {
    const list = op(description, "small.projects.topics.list");
    const byName = new Map(list.parameters.map((p) => [p.name, p]));
    expect(byName.get("label")?.schema).toEqual({
      type: "array",
      items: { type: "string" },
    });
    expect(byName.get("label")?.explode).toBe(true);
    expect(byName.get("pageSize")?.schema).toEqual({
      type: "integer",
      format: "int32",
      minimum: 1,
      maximum: 1000,
      default: 50,
    });
    const url = buildRequest(BASE, list, {
      path: { projectsId: "p" },
      query: { label: ["a", "b"] },
    }).url;
    expect(url.pathname).toBe("/v1/projects/p/topics");
    expect(url.searchParams.getAll("label")).toEqual(["a", "b"]);
  });

  it("shows a parameter's pattern in its description", () => {
    const doc = small();
    const list = (
      (
        ((doc["resources"] as JsonObject)["projects"] as JsonObject)[
          "resources"
        ] as JsonObject
      )["topics"] as JsonObject
    )["methods"] as JsonObject;
    ((list["list"] as JsonObject)["parameters"] as JsonObject)["filter"] = {
      type: "string",
      location: "query",
      pattern: "^[a-z]+$",
      description: "A filter.",
    };
    const filter = op(load(doc), "small.projects.topics.list").parameters.find(
      (p) => p.name === "filter",
    );
    expect(filter?.description).toBe("A filter. Pattern: ^[a-z]+$");
    // Not enforced: Google's patterns are RE2.
    expect(filter?.schema).toEqual({ type: "string" });
  });

  it("asks for the method's scopes with an OAuth 2.0 scheme, sent as a bearer token", () => {
    expect(
      op(description, "small.projects.topics.get").documentedSecurity,
    ).toEqual([{ headers: ["Authorization"], other: false }]);
    // A method without scopes needs no credential.
    expect(op(description, "small.ping").documentedSecurity).toBeUndefined();
    const view = openApi3View(small()) as JsonObject;
    const paths = view["paths"] as Record<string, Record<string, JsonObject>>;
    expect(
      paths["/v1/projects/{projectsId}/topics"]?.["get"]?.["security"],
    ).toEqual([
      { google_oauth2: ["https://www.example.com/auth/small.readonly"] },
    ]);
  });

  it("declares no scheme when the document has no scopes", () => {
    const doc = small();
    delete doc["auth"];
    const description = load(doc);
    expect(
      op(description, "small.projects.topics.get").documentedSecurity,
    ).toBeUndefined();
  });
});

describe("global parameters", () => {
  const description = load(small());

  it("offers fields on every method, and the method's own when it has one", () => {
    for (const operation of description.operations) {
      const fields = operation.parameters.filter((p) => p.name === "fields");
      expect(fields, operation.operationId).toHaveLength(1);
      expect(fields[0]?.in).toBe("query");
      expect(fields[0]?.required).toBe(false);
    }
    expect(
      op(description, "small.projects.topics.list").parameters.find(
        (p) => p.name === "fields",
      )?.description,
    ).toBe("The method's own fields.");
  });

  it("drops credentials and parameters that change the exchange", () => {
    const names = new Set(
      description.operations.flatMap((o) => o.parameters.map((p) => p.name)),
    );
    for (const dropped of [
      "key",
      "access_token",
      "oauth_token",
      "alt",
      "callback",
      "prettyPrint",
      "$.xgafv",
      "upload_protocol",
      "uploadType",
      "quotaUser",
      "userIp",
      "mysteryParam",
    ])
      expect(names.has(dropped), dropped).toBe(false);
  });

  it("warns about a global parameter it does not know", () => {
    expect(description.warnings).toContainEqual({
      code: "ignored-parameter",
      message:
        'global parameter "mysteryParam" is not one instant-mcp knows, and was dropped',
    });
    // Known ones are dropped without a word.
    expect(
      description.warnings.filter((w) => w.message.includes('"key"')),
    ).toEqual([]);
  });

  it("drops bearer_token too", () => {
    const doc = small();
    (doc["parameters"] as JsonObject)["bearer_token"] = {
      type: "string",
      location: "query",
    };
    const loaded = load(doc);
    expect(
      loaded.operations.some((o) =>
        o.parameters.some((p) => p.name === "bearer_token"),
      ),
    ).toBe(false);
  });
});

describe("paths", () => {
  const description = load(small());

  it("serves {+name} through flatPath, with ids as arguments", () => {
    const get = op(description, "small.projects.topics.get");
    expect(get.pathTemplate).toBe(
      "/v1/projects/{projectsId}/topics/{topicsId}",
    );
    const path = get.parameters.filter((p) => p.in === "path");
    expect(path.map((p) => [p.name, p.required, p.schema])).toEqual([
      ["projectsId", true, { type: "string" }],
      ["topicsId", true, { type: "string" }],
    ]);
    expect(path[0]?.description).toContain('follows "projects/"');
    // The last segment carries the original description and pattern.
    expect(path[1]?.description).toContain('follows "topics/"');
    expect(path[1]?.description).toContain("The name of the topic.");
    expect(path[1]?.description).toContain(
      "Pattern of the whole name: ^projects/[^/]+/topics/[^/]+$",
    );
    const url = buildRequest(BASE, get, {
      path: { projectsId: "p1", topicsId: "t1" },
    }).url;
    expect(url.href).toBe("https://small.example.com/v1/projects/p1/topics/t1");
  });

  it("keeps a literal suffix after the last variable", () => {
    const test = op(description, "small.projects.topics.testIamPermissions");
    expect(test.pathTemplate).toBe(
      "/v1/projects/{projectsId}/topics/{topicsId}:testIamPermissions",
    );
    expect(
      buildRequest(BASE, test, {
        path: { projectsId: "p", topicsId: "t" },
        body: {},
      }).url.pathname,
    ).toBe("/v1/projects/p/topics/t:testIamPermissions");
  });

  it("still refuses a slash, a dot segment and their encodings in a path value", () => {
    const get = op(description, "small.projects.topics.get");
    for (const bad of [
      "a/b",
      "..",
      "%2f",
      "a%2Fb",
      "%2e%2e",
      "projects/p/topics/t",
    ]) {
      expect(
        () =>
          buildRequest(BASE, get, { path: { projectsId: "p", topicsId: bad } }),
        bad,
      ).toThrow(ArgumentError);
    }
  });

  it("keeps a method whose name may span segments, and says only one can be given", () => {
    const get = op(description, "small.projects.objects.get");
    const last = get.parameters.find((p) => p.name === "objectsId");
    expect(last?.description).toContain(
      "Only a value of one segment can be given here",
    );
    // The one-segment version of a topic does not say so.
    expect(
      op(description, "small.projects.topics.get").parameters.find(
        (p) => p.name === "topicsId",
      )?.description,
    ).not.toContain("Only a value of one segment");
    expect(() =>
      buildRequest(BASE, get, {
        path: { projectsId: "p", objectsId: "dir/file" },
      }),
    ).toThrow(ArgumentError);
  });

  it("keeps a simple {name} path as it is", () => {
    const doc = small();
    const calendars = (doc["resources"] as JsonObject)[
      "calendars"
    ] as JsonObject;
    delete (calendars["methods"] as JsonObject)["getAgain"];
    const get = op(load(doc), "small.calendars.get");
    expect(get.pathTemplate).toBe("/calendars/{calendarId}");
    expect(get.parameters[0]).toMatchObject({
      name: "calendarId",
      in: "path",
      required: true,
      description: "Calendar identifier.",
    });
  });

  it("skips what cannot be represented, naming the method id", () => {
    const messages = description.warnings.map((w) => w.message);
    expect(messages).toContain(
      'small.projects.objects.noFlatPath skipped: its path "v1/{+name}:touch" has a "{+...}" variable and it has no "flatPath"',
    );
    expect(messages).toContain(
      'small.projects.objects.reservedFlatPath skipped: its "flatPath" "v1/{+name}:poke" has a "{+...}" variable too',
    );
    expect(messages).toContain(
      'small.projects.objects.subscribe skipped: its httpMethod "SUBSCRIBE" is not an HTTP method',
    );
    // The normalizer's own warnings get the method id in front.
    expect(messages).toContain(
      'small.projects.objects.graft: POST /v1/objects:graft skipped: recursive schema at "#/components/schemas/Node" is not supported',
    );
    expect(messages).toContain(
      'small.projects.objects.lookup: POST /v1/objects:lookup skipped: "$ref" "#/components/schemas/NotDefined" does not resolve',
    );
  });

  it("skips both methods that share a method and path, whatever their order", () => {
    const skipped = description.warnings
      .filter((w) => w.message.includes("same method and path"))
      .map((w) => w.operation)
      .sort();
    expect(skipped).toEqual([
      "small.calendars.get",
      "small.calendars.getAgain",
    ]);
  });

  it("skips a method whose path starts with a slash, or has none", () => {
    const doc = small();
    (doc["methods"] as JsonObject)["abs"] = {
      id: "small.abs",
      path: "/elsewhere",
      httpMethod: "GET",
    };
    (doc["methods"] as JsonObject)["nopath"] = {
      id: "small.nopath",
      httpMethod: "GET",
    };
    const messages = load(doc).warnings.map((w) => w.message);
    expect(messages).toContain(
      'small.abs skipped: its path "/elsewhere" starts with "/"',
    );
    expect(messages).toContain('small.nopath skipped: it has no "path"');
  });

  it("names a method without an id after its resources", () => {
    const doc = small();
    (doc["methods"] as JsonObject)["anon"] = {
      path: "v1/anon",
      httpMethod: "GET",
    };
    expect(load(doc).operations.map((o) => o.operationId)).toContain(
      "small.anon",
    );
  });

  it("refuses a document with more methods than the limit", () => {
    expect(() =>
      normalizeOpenApiDocument(small(), { maxOperations: 3 }),
    ).toThrow(/more than 3 operations/);
  });
});

describe("reads and writes", () => {
  const description = load(small());

  it("makes every method other than GET a write, POST reads included", () => {
    expect(op(description, "small.projects.topics.list").isWrite).toBe(false);
    expect(op(description, "small.projects.topics.create").isWrite).toBe(true);
    expect(
      op(description, "small.projects.topics.testIamPermissions").isWrite,
    ).toBe(true);
  });

  it("does not make a listed POST a tool without allowWrite", () => {
    const operations = new Map<string, OperationPolicy>([
      ["small.projects.topics.list", { allowWrite: false }],
      ["small.projects.topics.testIamPermissions", { allowWrite: false }],
    ]);
    const catalog = buildToolCatalog({ description, operations });
    expect(catalog.tools.map((t) => t.name)).toEqual([
      "small.projects.topics.list",
    ]);
    const allowed = new Map<string, OperationPolicy>([
      ["small.projects.topics.testIamPermissions", { allowWrite: true }],
    ]);
    expect(
      buildToolCatalog({ description, operations: allowed }).tools.map(
        (t) => t.name,
      ),
    ).toEqual(["small.projects.topics.testIamPermissions"]);
  });

  it("refuses to list a method that was skipped", () => {
    expect(() =>
      buildToolCatalog({
        description,
        operations: new Map<string, OperationPolicy>([
          ["small.projects.objects.graft", { allowWrite: true }],
        ]),
      }),
    ).toThrow(CatalogError);
  });
});

describe("parameter locations", () => {
  it("skips a method with a parameter outside the path and the query", () => {
    const doc = small();
    (doc["methods"] as JsonObject)["header"] = {
      id: "small.header",
      path: "v1/header",
      httpMethod: "GET",
      parameters: { "X-Thing": { type: "string", location: "header" } },
    };
    const description = load(doc);
    expect(description.operations.map((o) => o.operationId)).not.toContain(
      "small.header",
    );
    expect(description.warnings.map((w) => w.message)).toContain(
      'small.header skipped: its parameter "X-Thing" has location "header"; only "path" and "query" are read',
    );
  });
});

describe("template variables", () => {
  it("skips a variable that is not a plain name, or has no parameter", () => {
    const doc = small();
    const methods = doc["methods"] as JsonObject;
    methods["slashOp"] = {
      id: "small.slashOp",
      path: "v1{/name}",
      httpMethod: "GET",
      parameters: {
        name: { type: "string", location: "path", required: true },
      },
    };
    methods["explode"] = {
      id: "small.explode",
      path: "v1/x",
      flatPath: "v1/{ids*}",
      httpMethod: "GET",
    };
    methods["undeclared"] = {
      id: "small.undeclared",
      path: "v1/things/{thingId}",
      httpMethod: "GET",
    };
    const messages = load(doc).warnings.map((w) => w.message);
    expect(messages).toContain(
      'small.slashOp skipped: its path "v1{/name}" has a variable "{/name}" that is not a plain name',
    );
    expect(messages).toContain(
      'small.undeclared skipped: its path variable "thingId" has no path parameter',
    );
    // flatPath is read only for a {+name} path; this one is served as path.
    expect(load(doc).operations.map((o) => o.operationId)).toContain(
      "small.explode",
    );
  });
});
