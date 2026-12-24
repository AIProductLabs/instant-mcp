import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  BODY_ARGUMENT,
  CatalogError,
  MAX_TOOL_DESCRIPTION_LENGTH,
  TOOL_NAME_PATTERN,
  buildToolCatalog,
  toolNameFor,
  type CatalogTool,
  type ToolCatalog,
} from "../src/catalog/index.js";
import type { OperationPolicy } from "../src/config/index.js";
import { ArgumentValidator, buildInputSchema } from "../src/executor/index.js";
import {
  OpenApiFileSource,
  normalizeOpenApiDocument,
  type ApiDescription,
  type NormalizedOperation,
} from "../src/openapi/index.js";
import type { Json } from "../src/openapi/refs.js";
import type { PolicyProvider } from "../src/policy/index.js";

let petstore: ApiDescription;
beforeAll(async () => {
  petstore = await new OpenApiFileSource(
    fileURLToPath(new URL("./openapi/fixtures/petstore.yaml", import.meta.url)),
  ).load();
});

function allow(
  entries: Record<string, boolean>,
): ReadonlyMap<string, OperationPolicy> {
  return new Map(
    Object.entries(entries).map(([id, allowWrite]) => [id, { allowWrite }]),
  );
}

function describeDoc(paths: Record<string, Json>): ApiDescription {
  return normalizeOpenApiDocument({
    openapi: "3.1.0",
    info: { title: "Test", version: "1" },
    paths,
  });
}

function catalogError(build: () => unknown): CatalogError {
  try {
    build();
  } catch (error) {
    expect(error).toBeInstanceOf(CatalogError);
    return error as CatalogError;
  }
  throw new Error("expected a CatalogError");
}

function mustGet(catalog: ToolCatalog, name: string): CatalogTool {
  const tool = catalog.get(name);
  if (tool === undefined) throw new Error(`expected tool ${name}`);
  return tool;
}

const names = (catalog: ToolCatalog) => catalog.tools.map((t) => t.name);

describe("buildToolCatalog: allowlist", () => {
  it("exposes only allowlisted operations", () => {
    const catalog = buildToolCatalog({
      description: petstore,
      operations: allow({ showPetById: false, listPets: false }),
    });
    expect(names(catalog)).toEqual(["listPets", "showPetById"]);
    expect(catalog.get("petExists")).toBeUndefined();
    expect(catalog.get("createPet")).toBeUndefined();
    expect(catalog.get("listPets")?.operation.operationId).toBe("listPets");
    expect(catalog.excluded).toEqual([]);
  });

  it("rejects allowlisted operationIds that are not in the description", () => {
    const error = catalogError(() =>
      buildToolCatalog({
        description: petstore,
        operations: allow({ listPets: false, nope: false, alsoNope: true }),
      }),
    );
    expect(error.issues).toHaveLength(2);
    expect(error.issues[0]).toContain('"alsoNope"');
    expect(error.issues[1]).toContain('"nope"');
  });

  it("sanitizes untrusted operationIds quoted in errors", () => {
    const error = catalogError(() =>
      buildToolCatalog({
        description: petstore,
        operations: allow({ "evil\u202Eid\u0007": false }),
      }),
    );
    expect(error.message).not.toContain("\u202E");
    expect(error.message).not.toContain("\u0007");
  });

  it("does not trust a custom policy to enforce the allowlist", () => {
    const allowAll: PolicyProvider = { evaluate: () => ({ allowed: true }) };
    const catalog = buildToolCatalog({
      description: petstore,
      operations: allow({ listPets: false }),
      policy: allowAll,
    });
    expect(names(catalog)).toEqual(["listPets"]);
  });
});

describe("buildToolCatalog: tool names", () => {
  it.each([
    ["listPets", "listPets"],
    ["a.b_c-D9", "a.b_c-D9"],
    ["repos/list-for-org", "repos_list-for-org"],
    ["get pet {id}", "get_pet__id_"],
    ["caf\u00e9", "caf_"],
    ["\u{1F600}x", "_x"],
    ["x".repeat(300), "x".repeat(128)],
  ])("derives the tool name for %j", (id, name) => {
    expect(toolNameFor(id)).toBe(name);
    expect(TOOL_NAME_PATTERN.test(name)).toBe(true);
  });

  it("names a tool from an operationId with a slash and keeps the operation's id", () => {
    const description = describeDoc({
      "/orgs/{org}/repos": {
        get: {
          operationId: "repos/list-for-org",
          parameters: [
            {
              name: "org",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
          ],
        },
      },
    });
    const catalog = buildToolCatalog({
      description,
      operations: allow({ "repos/list-for-org": false }),
    });
    expect(names(catalog)).toEqual(["repos_list-for-org"]);
    const tool = mustGet(catalog, "repos_list-for-org");
    expect(tool.operation.operationId).toBe("repos/list-for-org");
    expect(catalog.get("repos/list-for-org")).toBeUndefined();
  });

  it("fails when two allowlisted operationIds derive the same tool name", () => {
    const description = describeDoc({
      "/a": { get: { operationId: "repos/get" } },
      "/b": {
        get: { operationId: "repos_get" },
        post: { operationId: "repos get" },
      },
    });
    const error = catalogError(() =>
      buildToolCatalog({
        description,
        operations: allow({ "repos/get": false, "repos get": false }),
      }),
    );
    expect(error.issues).toHaveLength(1);
    expect(error.issues[0]).toContain('"repos get"');
    expect(error.issues[0]).toContain('"repos/get"');
    expect(error.issues[0]).toContain('"repos_get"');
  });

  it("does not fail when only one of the colliding operationIds is allowlisted", () => {
    const description = describeDoc({
      "/a": { get: { operationId: "repos/get" } },
      "/b": { get: { operationId: "repos_get" } },
    });
    const catalog = buildToolCatalog({
      description,
      operations: allow({ "repos/get": false }),
    });
    expect(names(catalog)).toEqual(["repos_get"]);
    expect(mustGet(catalog, "repos_get").operation.operationId).toBe(
      "repos/get",
    );
  });
});

describe("buildToolCatalog: a name in the configuration", () => {
  const named = (entries: Record<string, string | undefined>) =>
    new Map<string, OperationPolicy>(
      Object.entries(entries).map(([id, name]) => [
        id,
        { allowWrite: false, ...(name !== undefined && { name }) },
      ]),
    );

  it("is the tool's name, and the operation keeps its id", () => {
    const catalog = buildToolCatalog({
      description: petstore,
      operations: named({ listPets: "all_pets", showPetById: undefined }),
    });
    expect(names(catalog)).toEqual(["all_pets", "showPetById"]);
    expect(mustGet(catalog, "all_pets").operation.operationId).toBe("listPets");
    expect(catalog.get("listPets")).toBeUndefined();
  });

  it.each([
    ["two set names", { listPets: "pets", showPetById: "pets" }],
    [
      "a set and a derived name",
      { listPets: "showPetById", showPetById: undefined },
    ],
    // createPet is a write that is not allowed: the names clash all the same.
    [
      "an operation policy keeps out",
      { listPets: "createPet", createPet: undefined },
    ],
  ])("stops on a name used twice: %s", (_case, entries) => {
    const error = catalogError(() =>
      buildToolCatalog({ description: petstore, operations: named(entries) }),
    );
    expect(error.issues).toHaveLength(1);
    for (const id of Object.keys(entries))
      expect(error.issues[0]).toContain(`"${id}"`);
    expect(error.issues[0]).toContain("operations.<id>.name");
  });

  it("tells apart two operationIds that derive the same name", () => {
    const catalog = buildToolCatalog({
      description: describeDoc({
        "/a": { get: { operationId: "repos/get" } },
        "/b": { get: { operationId: "repos_get" } },
      }),
      operations: named({ "repos/get": "get_repo", repos_get: undefined }),
    });
    expect(names(catalog)).toEqual(["get_repo", "repos_get"]);
  });

  it("lets two operations trade names", () => {
    const catalog = buildToolCatalog({
      description: petstore,
      operations: named({ listPets: "showPetById", showPetById: "listPets" }),
    });
    expect(mustGet(catalog, "listPets").operation.operationId).toBe(
      "showPetById",
    );
  });
});

describe("buildToolCatalog: tools.names: strict", () => {
  const build = (
    entries: Record<string, string | undefined>,
    names?: "strict",
  ) =>
    buildToolCatalog({
      description: describeDoc(
        Object.fromEntries(
          Object.keys(entries).map((operationId, i) => [
            `/p${i}`,
            { get: { operationId } },
          ]),
        ),
      ),
      operations: new Map(
        Object.entries(entries).map(([id, name]) => [
          id,
          { allowWrite: false, ...(name !== undefined && { name }) },
        ]),
      ),
      ...(names !== undefined && { names }),
    });

  it.each([
    ["listPets", "listPets"],
    ["youtube.videos.list", "youtube_videos_list"],
    ["repos/list-for.org", "repos_list-for_org"],
    ["\u{1F600}x", "_x"],
    ["x".repeat(64), "x".repeat(64)],
    ["x".repeat(65), "x".repeat(64)],
  ])("derives the tool name for %j", (id, name) => {
    expect(toolNameFor(id, "strict")).toBe(name);
    expect(names(build({ [id]: undefined }, "strict"))).toEqual([name]);
  });

  it("uses a name the operator set as it is written", () => {
    const set = `my.${"n".repeat(100)}`;
    expect(names(build({ "a.b": set }, "strict"))).toEqual([set]);
  });

  it.each([
    ["a dot and an underscore", { "a.b": undefined, a_b: undefined }],
    ["only case", { getPet: undefined, getpet: undefined }],
    [
      "only what is cut",
      { [`${"x".repeat(64)}1`]: undefined, [`${"x".repeat(64)}2`]: undefined },
    ],
    ["the case of a set name", { getPet: undefined, other: "GETPET" }],
  ])(
    "refuses names that differ by %s, which load without it",
    (_c, entries) => {
      expect(build(entries).tools).toHaveLength(2);
      const error = catalogError(() => build(entries, "strict"));
      expect(error.issues).toHaveLength(1);
      for (const id of Object.keys(entries))
        expect(error.issues[0]).toContain(`"${id}"`);
      expect(error.issues[0]).toContain("tools.names: strict");
    },
  );

  it("prints each operationId with its own name when only case differs", () => {
    const issue = (entries: Record<string, string | undefined>) =>
      catalogError(() => build(entries, "strict")).issues[0];
    expect(issue({ GetUser: undefined, getuser: undefined })).toContain(
      '"GetUser" (tool name "GetUser"), "getuser" (tool name "getuser") have tool names that differ only in case (tools.names: strict',
    );
    // One name for both is printed once, in the case it is served in.
    expect(issue({ "Get.User": undefined, Get_User: undefined })).toContain(
      'all map to tool name "Get_User" (tools.names: strict',
    );
  });
});

describe("buildToolCatalog: write policy", () => {
  it("excludes write operations by default", () => {
    const catalog = buildToolCatalog({
      description: petstore,
      operations: allow({
        listPets: false,
        createPet: false,
        deletePet: false,
      }),
    });
    expect(names(catalog)).toEqual(["listPets"]);
    expect(catalog.get("createPet")).toBeUndefined();
    expect(catalog.excluded).toEqual([
      { operationId: "createPet", reason: "write-not-allowed" },
      { operationId: "deletePet", reason: "write-not-allowed" },
    ]);
  });

  it("includes a write operation only when allowWrite is set for it", () => {
    const catalog = buildToolCatalog({
      description: petstore,
      operations: allow({ createPet: true, deletePet: false }),
    });
    expect(names(catalog)).toEqual(["createPet"]);
    expect(catalog.excluded).toEqual([
      { operationId: "deletePet", reason: "write-not-allowed" },
    ]);
  });

  it("lets a stricter policy remove allowlisted tools", () => {
    const denyAll: PolicyProvider = {
      evaluate: () => ({ allowed: false, reason: "not-allowlisted" }),
    };
    const catalog = buildToolCatalog({
      description: petstore,
      operations: allow({ listPets: false }),
      policy: denyAll,
    });
    expect(catalog.tools).toEqual([]);
  });
});

describe("buildToolCatalog: tool definitions", () => {
  const all = () =>
    buildToolCatalog({
      description: petstore,
      operations: allow(
        Object.fromEntries(
          petstore.operations.map((o) => [o.operationId, true]),
        ),
      ),
    });

  it("builds an input schema from path, query, and header parameters and the body", () => {
    const catalog = all();
    expect(catalog.get("listPets")?.inputSchema).toEqual({
      type: "object",
      properties: {
        limit: {
          type: "integer",
          format: "int32",
          maximum: 100,
          description: "How many items to return at one time (max 100)",
        },
      },
      additionalProperties: false,
    });

    const del = mustGet(catalog, "deletePet");
    expect(Object.keys(del.inputSchema.properties)).toEqual([
      "petId",
      "X-Request-Id",
    ]);
    expect(del.inputSchema.required).toEqual(["petId"]);
    expect(del.bindings).toEqual([
      { argument: "petId", in: "path", name: "petId" },
      { argument: "X-Request-Id", in: "header", name: "X-Request-Id" },
    ]);

    const update = mustGet(catalog, "updatePet");
    expect(update.inputSchema.required).toEqual(["petId", BODY_ARGUMENT]);
    expect(update.inputSchema.properties[BODY_ARGUMENT]).toEqual(
      update.operation.requestBody?.schema,
    );
    expect(update.bindings.at(-1)).toEqual({ argument: "body", in: "body" });

    const patch = mustGet(catalog, "patchPhotos");
    expect(patch.inputSchema.required).toEqual(["petId"]);
    expect(patch.inputSchema.properties[BODY_ARGUMENT]).toMatchObject({
      type: "array",
    });
  });

  it("never adds a URL, host, or origin argument", () => {
    for (const tool of all().tools) {
      for (const argument of Object.keys(tool.inputSchema.properties)) {
        expect(argument.toLowerCase()).not.toMatch(
          /^(url|uri|host|origin|baseurl|server)$/,
        );
      }
    }
  });

  it("derives read-only and destructive hints from the method", () => {
    const hints = (name: string) => {
      const { readOnlyHint, destructiveHint, idempotentHint } = mustGet(
        all(),
        name,
      ).annotations;
      return { readOnlyHint, destructiveHint, idempotentHint };
    };
    expect(hints("listPets")).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    });
    expect(hints("createPet")).toEqual({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    });
    expect(hints("deletePet")).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    });
    expect(hints("patchPhotos")).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
  });

  it("uses the summary as title and falls back to method and path", () => {
    const catalog = all();
    const list = mustGet(catalog, "listPets");
    expect(list.title).toBe("List all pets");
    expect(list.description).toBe("List all pets");
    const update = mustGet(catalog, "updatePet");
    expect(update.title).toBeUndefined();
    expect(update.description).toBe("PUT /pets/{petId}");
  });

  it("returns sorted, frozen tools", () => {
    const catalog = all();
    expect(names(catalog)).toEqual([...names(catalog)].sort());
    expect(Object.isFrozen(catalog.tools)).toBe(true);
    expect(
      Object.isFrozen(mustGet(catalog, "listPets").inputSchema.properties),
    ).toBe(true);
  });
});

describe("buildToolCatalog: argument naming and metadata", () => {
  it("qualifies parameter names that clash across locations", () => {
    const description = describeDoc({
      "/items/{id}": {
        post: {
          operationId: "update",
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            { name: "id", in: "query", schema: { type: "string" } },
            { name: "body", in: "query", schema: { type: "string" } },
          ],
          requestBody: {
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    });
    const tool = mustGet(
      buildToolCatalog({
        description,
        operations: allow({ update: true }),
      }),
      "update",
    );
    expect(tool.bindings).toEqual([
      { argument: "path.id", in: "path", name: "id" },
      { argument: "query.id", in: "query", name: "id" },
      { argument: "query.body", in: "query", name: "body" },
      { argument: "body", in: "body" },
    ]);
    expect(tool.inputSchema.required).toEqual(["path.id"]);
  });

  it("fails when qualified names still clash", () => {
    const description = describeDoc({
      "/items/{id}": {
        get: {
          operationId: "get",
          parameters: [
            {
              name: "id",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            { name: "id", in: "query", schema: { type: "string" } },
            { name: "query.id", in: "header", schema: { type: "string" } },
          ],
        },
      },
    });
    const error = catalogError(() =>
      buildToolCatalog({ description, operations: allow({ get: false }) }),
    );
    expect(error.issues[0]).toContain('"query.id"');
  });

  it("keeps a __proto__ parameter as an ordinary property", () => {
    const description = describeDoc({
      "/a": {
        get: {
          operationId: "a",
          parameters: [
            { name: "__proto__", in: "query", schema: { type: "string" } },
          ],
        },
      },
    });
    const tool = mustGet(
      buildToolCatalog({
        description,
        operations: allow({ a: false }),
      }),
      "a",
    );
    const properties = tool.inputSchema.properties;
    expect(Object.getPrototypeOf(properties)).toBe(Object.prototype);
    expect(Object.hasOwn(properties, "__proto__")).toBe(true);
    expect(
      JSON.parse(JSON.stringify(tool.inputSchema)).properties,
    ).toHaveProperty(["__proto__"]);
  });

  it("bounds and sanitizes descriptions", () => {
    const description = describeDoc({
      "/a": {
        get: {
          operationId: "a",
          summary: "Short",
          description: "x".repeat(5000),
          deprecated: true,
        },
      },
    });
    const tool = mustGet(
      buildToolCatalog({
        description,
        operations: allow({ a: false }),
      }),
      "a",
    );
    expect(tool.description.startsWith("Deprecated.\n\nShort\n\nxxx")).toBe(
      true,
    );
    expect(Array.from(tool.description).length).toBeLessThanOrEqual(
      MAX_TOOL_DESCRIPTION_LENGTH,
    );
  });

  it("does not let tool schemas alias the operation's schemas", () => {
    const catalog = buildToolCatalog({
      description: petstore,
      operations: allow({ listPets: false }),
    });
    const tool = mustGet(catalog, "listPets");
    const operation: NormalizedOperation = tool.operation;
    expect(tool.inputSchema.properties["limit"]).not.toBe(
      operation.parameters[0]?.schema,
    );
  });
});

describe("request body schema", () => {
  // One schema shared by the request and the response: the server generates
  // `id` and `createdAt`, so they are `readOnly` and required only in responses.
  const widget: Json = {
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
    },
  };
  const description = describeDoc({
    "/widgets": {
      post: {
        operationId: "createWidget",
        requestBody: {
          required: true,
          description: "The widget to create",
          content: { "application/json": { schema: widget } },
        },
        responses: {
          "201": {
            description: "Created",
            content: { "application/json": { schema: widget } },
          },
        },
      },
    },
  });
  const tool = mustGet(
    buildToolCatalog({
      description,
      operations: allow({ createWidget: true }),
    }),
    "createWidget",
  );
  const advertised = tool.inputSchema.properties[BODY_ARGUMENT] as {
    required?: string[];
    properties: { owner: { required?: string[] } };
  };

  it("does not advertise read-only properties as required", () => {
    expect(advertised.required).toEqual(["name", "owner"]);
    expect(advertised.properties.owner.required).toEqual(["email"]);
    expect(advertised.properties).toHaveProperty("id");
  });

  it("accepts a call that follows the advertised schema", () => {
    const validator = new ArgumentValidator();
    expect(
      validator.check(tool.operation, {
        body: { name: "x", owner: { email: "a@b.c" } },
      }).ok,
    ).toBe(true);
    expect(validator.check(tool.operation, { body: { name: "x" } }).ok).toBe(
      false,
    );
  });

  it("leaves the operation's schema unchanged", () => {
    expect(
      (tool.operation.requestBody?.schema as { required: string[] }).required,
    ).toEqual(["id", "name", "owner"]);
  });

  it("advertises the schema the executor validates against", () => {
    const catalogs = [
      buildToolCatalog({
        description,
        operations: allow({ createWidget: true }),
      }),
      buildToolCatalog({
        description: petstore,
        operations: new Map(
          petstore.operations.map((o) => [o.operationId, { allowWrite: true }]),
        ),
      }),
    ];
    let bodies = 0;
    for (const catalog of catalogs) {
      for (const t of catalog.tools) {
        if (t.operation.requestBody === undefined) continue;
        bodies += 1;
        expect(t.inputSchema.properties[BODY_ARGUMENT]).toEqual(
          (buildInputSchema(t.operation).properties as Record<string, unknown>)[
            "body"
          ],
        );
      }
    }
    expect(bodies).toBeGreaterThan(1);
  });
});
