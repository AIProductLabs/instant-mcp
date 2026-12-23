// Search mode (`tools.mode: search`, see specs/053-search-mode): the
// allowlist is served through three fixed tools, the allowlist is still the
// boundary, and a call through `call_operation` is the call a direct tool
// makes.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { buildToolCatalog, CatalogError } from "../src/catalog/index.js";
import { run, type CliIo } from "../src/cli/run.js";
import {
  ConfigError,
  parseConfig,
  type RuntimeConfig,
  type ToolSettings,
} from "../src/config/index.js";
import type { ExecutionLogEntry } from "../src/executor/index.js";
import type {
  ApiDescription,
  NormalizedOperation,
} from "../src/openapi/index.js";
import type { PolicyProvider } from "../src/policy/index.js";
import {
  createRuntime,
  UnknownToolError,
  type OperationExecutor,
  type OperationResult,
  type Runtime,
} from "../src/runtime/index.js";
import {
  CALL_TOOL,
  DESCRIBE_TOOL,
  exposeTools,
  SEARCH_TOOL,
  words,
} from "../src/search/index.js";
import {
  createMcpServer,
  type TransportAdapter,
} from "../src/transport/index.js";
import {
  httpSettings,
  operation,
  param,
  startServer,
  textOf,
} from "./executor/helpers.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");
const SEARCH: ToolSettings = { mode: "search", direct: [] };

function config(
  operations: Record<string, { allowWrite: boolean; name?: string }>,
  tools?: ToolSettings,
  baseUrl = "https://api.example.com/v1",
): RuntimeConfig {
  return {
    version: 1,
    source: "/test/config.yaml",
    api: { openapi: PETSTORE, baseUrl },
    operations: new Map(Object.entries(operations)),
    http: httpSettings(),
    server: { transport: "stdio", host: "127.0.0.1", port: 3000 },
    ...(tools !== undefined && { tools }),
  };
}

const READS = {
  listPets: { allowWrite: false },
  showPetById: { allowWrite: false },
  petExists: { allowWrite: false },
};
const MIXED = {
  ...READS,
  createPet: { allowWrite: true },
  // A write the operator did not turn on: policy keeps it out.
  deletePet: { allowWrite: false },
};

class RecordingExecutor implements OperationExecutor {
  readonly calls: { operationId: string; args: unknown }[] = [];
  execute(op: NormalizedOperation, args: unknown) {
    this.calls.push({ operationId: op.operationId, args });
    return Promise.resolve<OperationResult>({
      ok: true,
      body: "ok",
      truncated: false,
    });
  }
}

const json = (result: OperationResult | CallToolResult) =>
  JSON.parse(textOf(result)) as {
    total: number;
    operations: { id: string; method: string; path: string }[];
  };

async function found(runtime: Runtime, query: string, limit?: number) {
  return json(
    await runtime.callTool(SEARCH_TOOL, {
      query,
      ...(limit !== undefined && { limit }),
    }),
  );
}

/** An API with `count` read operations, none of them in the petstore. */
function wideApi(count: number): ApiDescription {
  return {
    format: "OpenAPI 3.1",
    title: "Wide",
    version: "1",
    warnings: [],
    operations: Array.from({ length: count }, (_, i) =>
      operation({
        operationId: `things/get-item-${i}`,
        pathTemplate: `/things/${i}/{id}`,
        summary: `Get item ${i} of a thing`,
        tags: ["things"],
        parameters: [param("id", "path")],
      }),
    ),
  };
}

function wideConfig(count: number, tools?: ToolSettings): RuntimeConfig {
  return {
    ...config({}, tools),
    operations: new Map(
      wideApi(count).operations.map((op) => [
        op.operationId,
        { allowWrite: false },
      ]),
    ),
  };
}

describe("tools.mode in the configuration", () => {
  const doc = (tools?: unknown) => ({
    version: 1,
    api: { openapi: "./openapi.yaml", baseUrl: "https://api.example.com" },
    operations: { listPets: {}, showPetById: {} },
    ...(tools !== undefined && { tools }),
  });
  const parse = (tools?: unknown) =>
    parseConfig(doc(tools), { source: "/tmp/instant-mcp.yaml", env: {} });
  const issues = (tools: unknown) => {
    try {
      parse(tools);
    } catch (error) {
      if (error instanceof ConfigError)
        return error.issues.map((i) => `${i.path}: ${i.message}`);
      throw error;
    }
    return [];
  };

  it("defaults to direct mode", () => {
    expect(parse().tools).toEqual({ mode: "direct", direct: [] });
    expect(parse({}).tools).toEqual({ mode: "direct", direct: [] });
  });

  it("reads the mode and the operations kept as tools", () => {
    expect(parse({ mode: "search", direct: ["listPets"] }).tools).toEqual({
      mode: "search",
      direct: ["listPets"],
    });
  });

  it("rejects another mode, an unknown field, and a repeated operationId", () => {
    expect(issues({ mode: "semantic" })).toEqual([
      "tools.mode: must be 'direct' or 'search'",
    ]);
    expect(issues({ mode: "search", index: true })).toEqual([
      "tools: unknown field 'index'",
    ]);
    expect(
      issues({ mode: "search", direct: ["listPets", "listPets"] }),
    ).toEqual(["tools.direct: must not name the same operationId twice"]);
  });

  it("rejects a direct operation the allowlist does not select, without echoing it", () => {
    expect(
      issues({ mode: "search", direct: ["listPets", "deletePet"] }),
    ).toEqual([
      "tools.direct[1]: must be an operationId listed under operations",
    ]);
  });
});

describe("the tool list in search mode", () => {
  it("is the three tools whatever the size of the allowlist", async () => {
    for (const count of [1, 40, 400]) {
      const runtime = await createRuntime({
        config: wideConfig(count, SEARCH),
        source: { load: () => Promise.resolve(wideApi(count)) },
        executor: new RecordingExecutor(),
      });
      expect(runtime.tools.map((t) => t.name)).toEqual([
        SEARCH_TOOL,
        DESCRIBE_TOOL,
        CALL_TOOL,
      ]);
      expect(runtime.exposure.searchable).toHaveLength(count);
      expect(runtime.catalog.tools).toHaveLength(count);
    }
  });

  it("keeps a write and a tools.direct operation as tools of their own", async () => {
    const runtime = await createRuntime({
      config: config(MIXED, { mode: "search", direct: ["showPetById"] }),
      executor: new RecordingExecutor(),
    });
    expect(runtime.tools.map((t) => t.name)).toEqual([
      SEARCH_TOOL,
      DESCRIBE_TOOL,
      CALL_TOOL,
      "createPet",
      "showPetById",
    ]);
    expect(runtime.exposure.searchable.map((t) => t.name)).toEqual([
      "listPets",
      "petExists",
    ]);
    // Every tool that can change something is marked as such; the three are not.
    expect(
      runtime.tools
        .filter((t) => !t.annotations.readOnlyHint)
        .map((t) => t.name),
    ).toEqual(["createPet"]);
  });

  it("is one tool per operation in the default mode, with no search tool", async () => {
    for (const tools of [undefined, { mode: "direct", direct: [] } as const]) {
      const executor = new RecordingExecutor();
      const runtime = await createRuntime({
        config: config(MIXED, tools),
        executor,
      });
      expect(runtime.tools).toBe(runtime.catalog.tools);
      expect(runtime.tools.map((t) => t.name)).toEqual([
        "createPet",
        "listPets",
        "petExists",
        "showPetById",
      ]);
      for (const name of [SEARCH_TOOL, DESCRIBE_TOOL, CALL_TOOL])
        await expect(
          runtime.callTool(name, { query: "pets", operation: "listPets" }),
        ).rejects.toThrow(UnknownToolError);
      expect(executor.calls).toEqual([]);
    }
  });

  it("refuses an allowlisted operation named like one of the three tools", async () => {
    const description: ApiDescription = {
      ...wideApi(1),
      operations: [operation({ operationId: CALL_TOOL })],
    };
    const catalog = buildToolCatalog({
      description,
      operations: new Map([[CALL_TOOL, { allowWrite: false }]]),
    });
    expect(() => exposeTools(catalog, SEARCH)).toThrow(CatalogError);
    expect(() => exposeTools(catalog, SEARCH)).toThrow(
      /"call_operation", which tools\.mode: search uses itself/,
    );
    // The default mode has no such names.
    expect(exposeTools(catalog).listed).toHaveLength(1);
  });
});

describe("search_operations", () => {
  const runtime = () =>
    createRuntime({
      config: config(MIXED, SEARCH),
      executor: new RecordingExecutor(),
    });

  it("finds operations by name, path and summary words, best first", async () => {
    const r = await runtime();
    const list = await found(r, "list pets");
    expect(list.operations[0]).toMatchObject({
      id: "listPets",
      method: "GET",
      path: "/pets",
    });
    // "pet" also matches the other two reads, which rank below.
    expect(list.total).toBe(3);
    expect((await found(r, "exists")).operations.map((o) => o.id)).toEqual([
      "petExists",
    ]);
    // An id found as it is written.
    expect((await found(r, "showPetById")).operations[0]?.id).toBe(
      "showPetById",
    );
    expect(await found(r, "invoices")).toEqual({ total: 0, operations: [] });
  });

  it("gives the same answer every time, and no more than the limit", async () => {
    const r = await createRuntime({
      config: wideConfig(120, SEARCH),
      source: { load: () => Promise.resolve(wideApi(120)) },
      executor: new RecordingExecutor(),
    });
    const first = await found(r, "get item of a thing");
    expect(first.total).toBe(120);
    expect(first.operations).toHaveLength(10);
    expect(await found(r, "get item of a thing")).toEqual(first);
    expect((await found(r, "thing", 3)).operations).toHaveLength(3);
    // The number in the query decides: an exact word beats a partial one.
    expect((await found(r, "item 57")).operations[0]?.id).toBe(
      "things_get-item-57",
    );
  });

  it("never returns an operation that is not allowlisted, a refused write, or a direct tool", async () => {
    const r = await runtime();
    const ids = new Set<string>();
    for (const query of ["pet", "pets", "create", "delete", "update", "photos"])
      for (const hit of (await found(r, query, 50)).operations) ids.add(hit.id);
    // updatePet and patchPhotos are in the API and not in the allowlist;
    // deletePet is allowlisted without allowWrite; createPet is its own tool.
    expect([...ids].sort()).toEqual(["listPets", "petExists", "showPetById"]);
  });

  it("rejects a query with no word, a bad limit, and an unknown argument", async () => {
    const r = await runtime();
    for (const args of [
      undefined,
      {},
      { query: "" },
      { query: " ?! " },
      { query: 7 },
      { query: "x".repeat(201) },
      { query: "pets", limit: 0 },
      { query: "pets", limit: 51 },
      { query: "pets", limit: 1.5 },
      { query: "pets", tag: "pets" },
    ]) {
      const result = await r.callTool(SEARCH_TOOL, args);
      expect(result.ok).toBe(false);
      expect(textOf(result)).toMatch(/^Error \(invalid-arguments\)/);
    }
  });

  it("splits names into words", () => {
    expect(words("listPetsById")).toEqual(["list", "pets", "by", "id"]);
    expect(words("repos/list-for-org")).toEqual([
      "repos",
      "list",
      "for",
      "org",
    ]);
    expect(words("/pets/{petId}")).toEqual(["pets", "pet", "id"]);
    expect(words("Météo à Paris")).toEqual(["météo", "à", "paris"]);
  });
});

describe("describe_operation and call_operation", () => {
  it("describes an operation with the schema its direct tool has", async () => {
    const r = await createRuntime({
      config: config(MIXED, SEARCH),
      executor: new RecordingExecutor(),
    });
    const described = JSON.parse(
      textOf(await r.callTool(DESCRIBE_TOOL, { operation: "showPetById" })),
    ) as Record<string, unknown>;
    const direct = r.catalog.get("showPetById");
    expect(described).toMatchObject({
      id: "showPetById",
      method: "GET",
      path: "/pets/{petId}",
      description: direct?.description,
    });
    expect(described["arguments"]).toEqual(direct?.inputSchema);
  });

  it("passes the executor what the direct tool passes", async () => {
    const calls = async (tools: ToolSettings | undefined) => {
      const executor = new RecordingExecutor();
      const r = await createRuntime({ config: config(READS, tools), executor });
      const call = (name: string, args: unknown) =>
        tools === undefined
          ? r.callTool(name, args)
          : r.callTool(CALL_TOOL, {
              operation: name,
              ...(args !== undefined && { arguments: args }),
            });
      await call("listPets", { limit: 5 });
      await call("showPetById", { petId: "7" });
      await call("listPets", undefined);
      // Rejected before the executor in both modes.
      const bad = await call("listPets", { url: "https://evil.example" });
      return { calls: executor.calls, bad: textOf(bad) };
    };
    const direct = await calls(undefined);
    expect(direct.calls).toHaveLength(3);
    expect(await calls(SEARCH)).toEqual(direct);
  });

  it("sends the same upstream request and returns the same result", async () => {
    const upstream = await startServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ seen: req.url }));
    });
    try {
      const through = async (tools: ToolSettings | undefined) => {
        const r = await createRuntime({
          config: config(READS, tools, `${upstream.origin}/v1`),
        });
        const args = { petId: "a b+7" };
        return tools === undefined
          ? r.callTool("showPetById", args)
          : r.callTool(CALL_TOOL, {
              operation: "showPetById",
              arguments: args,
            });
      };
      const direct = await through(undefined);
      const searched = await through(SEARCH);
      expect(textOf(direct)).toContain("HTTP 200");
      expect(direct.ok).toBe(true);
      expect(searched).toEqual(direct);
      const [first, second] = upstream.requests;
      expect(first?.url).toBe("/v1/pets/a%20b%2B7");
      expect(second).toEqual(first);
    } finally {
      await upstream.close();
    }
  });

  it("answers an operation outside the allowlist as an unknown tool, and calls nothing", async () => {
    const executor = new RecordingExecutor();
    const r = await createRuntime({ config: config(MIXED, SEARCH), executor });
    const unknownTool = await r.callTool("noSuchTool", {}).catch((e) => e);
    expect(unknownTool).toBeInstanceOf(UnknownToolError);
    // In the API but not allowlisted; allowlisted without allowWrite; nowhere.
    for (const id of ["updatePet", "deletePet", "noSuchOperation"]) {
      for (const tool of [DESCRIBE_TOOL, CALL_TOOL]) {
        const error = await r.callTool(tool, { operation: id }).catch((e) => e);
        expect(error).toBeInstanceOf(UnknownToolError);
        expect((error as Error).message).toBe(
          (unknownTool as Error).message.replace("noSuchTool", id),
        );
      }
    }
    expect(executor.calls).toEqual([]);
  });

  it("does not run a write, or a direct tool, through call_operation", async () => {
    const executor = new RecordingExecutor();
    const r = await createRuntime({
      config: config(MIXED, { mode: "search", direct: ["listPets"] }),
      executor,
    });
    for (const id of ["createPet", "listPets"]) {
      for (const tool of [DESCRIBE_TOOL, CALL_TOOL]) {
        const result = await r.callTool(tool, { operation: id });
        expect(result.ok).toBe(false);
        expect(textOf(result)).toBe(
          `Error (invalid-arguments): invalid arguments: "${id}" is a tool of its own; call that tool`,
        );
      }
    }
    expect(executor.calls).toEqual([]);
    // As tools of their own they run as before.
    await r.callTool("createPet", { body: { name: "Rex" } });
    await r.callTool("listPets", {});
    expect(executor.calls.map((c) => c.operationId)).toEqual([
      "createPet",
      "listPets",
    ]);
  });

  it("does not let a searchable operation be called by its own name", async () => {
    const executor = new RecordingExecutor();
    const r = await createRuntime({ config: config(READS, SEARCH), executor });
    await expect(r.callTool("listPets", {})).rejects.toThrow(UnknownToolError);
    expect(executor.calls).toEqual([]);
  });

  it("rejects malformed arguments to the two tools", async () => {
    const r = await createRuntime({
      config: config(READS, SEARCH),
      executor: new RecordingExecutor(),
    });
    for (const [tool, args] of [
      [DESCRIBE_TOOL, undefined],
      [DESCRIBE_TOOL, { operation: 3 }],
      [DESCRIBE_TOOL, { operation: "listPets", arguments: {} }],
      [CALL_TOOL, []],
      [CALL_TOOL, { operation: "" }],
      [CALL_TOOL, { operation: "listPets", args: {} }],
      [CALL_TOOL, { operation: "listPets", arguments: "limit=5" }],
    ] as const) {
      const result = await r.callTool(tool, args);
      expect(textOf(result)).toMatch(/^Error \(invalid-arguments\)/);
    }
  });

  it("asks policy again on every search, description and call", async () => {
    let allowed = true;
    const policy: PolicyProvider = {
      evaluate: (op) =>
        allowed || op.operationId !== "listPets"
          ? { allowed: true }
          : { allowed: false, reason: "not-allowlisted" },
    };
    const executor = new RecordingExecutor();
    const r = await createRuntime({
      config: config(READS, SEARCH),
      policy,
      executor,
    });
    expect((await found(r, "list")).operations.map((o) => o.id)).toEqual([
      "listPets",
    ]);
    allowed = false;
    expect(await found(r, "list")).toEqual({ total: 0, operations: [] });
    await expect(
      r.callTool(DESCRIBE_TOOL, { operation: "listPets" }),
    ).rejects.toThrow(UnknownToolError);
    const called = await r.callTool(CALL_TOOL, { operation: "listPets" });
    expect(textOf(called)).toBe(
      'Error (request-rejected): operation "listPets" is not allowed by configuration',
    );
    expect(executor.calls).toEqual([]);
  });

  it("logs one entry per call, without the query or the arguments", async () => {
    const entries: ExecutionLogEntry[] = [];
    const r = await createRuntime({
      config: config(READS, SEARCH),
      executor: new RecordingExecutor(),
      logger: { log: (entry) => entries.push(entry) },
    });
    await r.callTool(SEARCH_TOOL, { query: "secret-looking-query" });
    await r.callTool(DESCRIBE_TOOL, { operation: "listPets" });
    await r.callTool(SEARCH_TOOL, {});
    await r.callTool(CALL_TOOL, { operation: "nope" }).catch(() => undefined);
    await r.callTool(CALL_TOOL, {
      operation: "listPets",
      arguments: { nope: 1 },
    });
    expect(
      entries.map((entry) =>
        Object.fromEntries(
          Object.entries(entry).filter(([key]) => key !== "durationMs"),
        ),
      ),
    ).toEqual([
      { tool: SEARCH_TOOL, outcome: "ok" },
      { tool: DESCRIBE_TOOL, outcome: "ok" },
      {
        tool: SEARCH_TOOL,
        outcome: "rejected",
        errorCode: "invalid-arguments",
      },
      { tool: "nope", outcome: "rejected", errorCode: "unknown-tool" },
      {
        operationId: "listPets",
        method: "GET",
        outcome: "rejected",
        errorCode: "invalid-arguments",
      },
    ]);
  });
});

describe("a tool with a name in the configuration", () => {
  const NAMED = {
    showPetById: { allowWrite: false, name: "fetch_animal" },
    createPet: { allowWrite: true, name: "add_animal" },
  };

  async function connected(tools?: ToolSettings) {
    const executor = new RecordingExecutor();
    const entries: ExecutionLogEntry[] = [];
    const runtime = await createRuntime({
      config: config(NAMED, tools),
      executor,
      logger: { log: (entry) => void entries.push(entry) },
    });
    const [near, far] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1" });
    await Promise.all([
      createMcpServer(runtime, { version: "1" }).connect(far),
      client.connect(near),
    ]);
    const listed = (await client.listTools()).tools.map((tool) => tool.name);
    return { client, runtime, executor, entries, listed };
  }

  it("is listed and called by it in direct mode, and not by its old name", async () => {
    const { client, executor, listed } = await connected();
    expect(listed).toEqual(["add_animal", "fetch_animal"]);
    await client.callTool({ name: "fetch_animal", arguments: { petId: "1" } });
    expect(executor.calls.map((call) => call.operationId)).toEqual([
      "showPetById",
    ]);
    await expect(
      client.callTool({ name: "showPetById", arguments: { petId: "1" } }),
    ).rejects.toThrow(/unknown tool/);
    expect(executor.calls).toHaveLength(1);
  });

  it("is found, described and called by it in search mode", async () => {
    const { client, executor, listed } = await connected(SEARCH);
    expect(listed).toEqual([
      SEARCH_TOOL,
      DESCRIBE_TOOL,
      CALL_TOOL,
      "add_animal",
    ]);
    const call = async (name: string, args: Record<string, unknown>) =>
      (await client.callTool({ name, arguments: args })) as CallToolResult;
    const result = json(await call(SEARCH_TOOL, { query: "animal" }));
    expect(result.operations.map((op) => op.id)).toEqual(["fetch_animal"]);
    expect(
      textOf(await call(DESCRIBE_TOOL, { operation: "fetch_animal" })),
    ).toContain('"id":"fetch_animal"');
    await call(CALL_TOOL, {
      operation: "fetch_animal",
      arguments: { petId: "1" },
    });
    expect(executor.calls.map((c) => c.operationId)).toEqual(["showPetById"]);
    await expect(
      call(CALL_TOOL, { operation: "showPetById", arguments: { petId: "1" } }),
    ).rejects.toThrow(/unknown tool/);
  });

  it("is still chosen for tools.direct by its operationId", async () => {
    const { listed } = await connected({
      mode: "search",
      direct: ["showPetById"],
    });
    expect(listed).toContain("fetch_animal");
  });

  it("refuses a write by it for a caller that may not write, and logs the operationId", async () => {
    const { runtime, entries } = await connected();
    expect(runtime.refuseWrite("add_animal")).toBe(true);
    expect(entries).toMatchObject([
      { operationId: "createPet", errorCode: "insufficient-scope" },
    ]);
  });

  it("cannot have the name of a search tool in search mode, and can stop having one", () => {
    const build = (operationId: string, name: string) =>
      buildToolCatalog({
        description: {
          ...wideApi(1),
          operations: [operation({ operationId })],
        },
        operations: new Map([[operationId, { allowWrite: false, name }]]),
      });
    expect(() => exposeTools(build("run", CALL_TOOL), SEARCH)).toThrow(
      /operationId "run" maps to tool name "call_operation"/,
    );
    expect(
      exposeTools(build(CALL_TOOL, "run"), SEARCH).searchable,
    ).toHaveLength(1);
    // Names are compared without case only with tools.names: strict.
    const upper = build("run", CALL_TOOL.toUpperCase());
    expect(exposeTools(upper, SEARCH).searchable).toHaveLength(1);
    expect(() => exposeTools(upper, { ...SEARCH, names: "strict" })).toThrow(
      CatalogError,
    );
  });

  it("is derived by tools.names, from the configuration to the tool list and the search", async () => {
    const description = {
      ...wideApi(1),
      operations: [
        operation({ operationId: "videos.get", summary: "Get a video" }),
        operation({ operationId: "videos.list", summary: "List videos" }),
      ],
    };
    for (const [names, listed, found] of [
      [undefined, "videos.get", "videos.list"],
      ["strict", "videos_get", "videos_list"],
    ] as const) {
      const runtime = await createRuntime({
        config: parseConfig(
          {
            version: 1,
            api: { openapi: PETSTORE, baseUrl: "https://api.example.com" },
            operations: { "videos.get": null, "videos.list": null },
            tools: { mode: "search", direct: ["videos.get"], names },
          },
          { source: "/test/config.yaml", env: {} },
        ),
        source: { load: () => Promise.resolve(description) },
        executor: new RecordingExecutor(),
      });
      expect(runtime.tools.map((tool) => tool.name)).toContain(listed);
      const result = await runtime.callTool(SEARCH_TOOL, { query: "list" });
      expect(JSON.stringify(result)).toContain(found);
    }
  });
});

describe("search mode over MCP", () => {
  it("lists the three tools and reports an unlisted operation like an unknown tool", async () => {
    const executor = new RecordingExecutor();
    const runtime = await createRuntime({
      config: config(MIXED, SEARCH),
      executor,
    });
    const server = createMcpServer(runtime, { version: "0" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientSide);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual([
        SEARCH_TOOL,
        DESCRIBE_TOOL,
        CALL_TOOL,
        "createPet",
      ]);
      const hits = await client.callTool({
        name: SEARCH_TOOL,
        arguments: { query: "pet by id" },
      });
      expect(json(hits as CallToolResult).operations[0]?.id).toBe(
        "showPetById",
      );
      const ok = await client.callTool({
        name: CALL_TOOL,
        arguments: { operation: "showPetById", arguments: { petId: "7" } },
      });
      expect(textOf(ok as CallToolResult)).toBe("ok");
      expect(executor.calls).toEqual([
        { operationId: "showPetById", args: { path: { petId: "7" } } },
      ]);

      const failure = (request: Parameters<Client["callTool"]>[0]) =>
        client.callTool(request).then(
          () => undefined,
          (error: { code: number; message: string }) => ({
            code: error.code,
            message: error.message,
          }),
        );
      const unknownTool = await failure({ name: "updatePet", arguments: {} });
      expect(unknownTool?.message).toContain('unknown tool "updatePet"');
      for (const name of [DESCRIBE_TOOL, CALL_TOOL])
        expect(
          await failure({ name, arguments: { operation: "updatePet" } }),
        ).toEqual(unknownTool);
    } finally {
      await client.close();
    }
  });
});

describe("a caller's token in search mode", () => {
  it("is kept out of the log and the error when it is sent as an operation id", async () => {
    const token = "caller-token-0123456789abcdef0123456789";
    const entries: ExecutionLogEntry[] = [];
    const runtime = await createRuntime({
      config: config(READS, SEARCH),
      executor: new RecordingExecutor(),
      logger: { log: (entry) => entries.push(entry) },
    });
    const server = createMcpServer(runtime, { version: "0", redact: [token] });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientSide);
    try {
      for (const name of [DESCRIBE_TOOL, CALL_TOOL]) {
        const message = await client
          .callTool({ name, arguments: { operation: `x-${token}` } })
          .then(
            () => "",
            (error: Error) => error.message,
          );
        expect(message).toContain('unknown tool "x-[REDACTED]"');
      }
      expect(entries).toHaveLength(2);
      expect(JSON.stringify(entries)).not.toContain(token);
    } finally {
      await client.close();
    }
  });
});

describe("an operation's own argument named operation", () => {
  // An API whose operations take a parameter called `operation`.
  const api: ApiDescription = {
    format: "OpenAPI 3.1",
    title: "Jobs",
    version: "1",
    warnings: [],
    operations: ["inspect", "audit"].map((operationId) =>
      operation({
        operationId,
        pathTemplate: `/${operationId}`,
        parameters: [param("operation", "query")],
      }),
    ),
  };
  const token = "caller-token-0123456789abcdef0123456789";
  const value = `inspect-${token}`;

  async function received(
    tools: ToolSettings | undefined,
    call: { name: string; arguments: Record<string, unknown> },
  ) {
    const executor = new RecordingExecutor();
    const runtime = await createRuntime({
      config: {
        ...config({}, tools),
        operations: new Map([
          ["inspect", { allowWrite: false }],
          ["audit", { allowWrite: false }],
        ]),
      },
      source: { load: () => Promise.resolve(api) },
      executor,
    });
    const server = createMcpServer(runtime, { version: "0", redact: [token] });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientSide);
    try {
      await client.callTool(call);
    } finally {
      await client.close();
    }
    return executor.calls;
  }
  const sent = [
    { operationId: "inspect", args: { query: { operation: value } } },
  ];

  it("reaches the executor as sent when the tool is direct, in either mode", async () => {
    const call = { name: "inspect", arguments: { operation: value } };
    expect(await received(undefined, call)).toEqual(sent);
    expect(
      await received({ mode: "search", direct: ["inspect"] }, call),
    ).toEqual(sent);
  });

  it("reaches the executor as sent through call_operation", async () => {
    expect(
      await received(SEARCH, {
        name: CALL_TOOL,
        arguments: { operation: "inspect", arguments: { operation: value } },
      }),
    ).toEqual(sent);
  });
});

describe("the commands in search mode", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0))
      rmSync(dir, { recursive: true, force: true });
  });

  function capture(): CliIo & { out: string; err: string } {
    const io = {
      out: "",
      err: "",
      stdout: (text: string) => {
        io.out += text;
      },
      stderr: (text: string) => {
        io.err += text;
      },
    };
    return io;
  }

  function file(tools: string[]): string {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-search-"));
    dirs.push(dir);
    const path = join(dir, "config.yaml");
    writeFileSync(
      path,
      [
        "version: 1",
        "api:",
        `  openapi: ${JSON.stringify(PETSTORE)}`,
        "  baseUrl: https://api.example.com/v1",
        "operations:",
        "  listPets: {}",
        "  showPetById: {}",
        "  createPet: { allowWrite: true }",
        "  deletePet: {}",
        ...tools,
        "",
      ].join("\n"),
    );
    return path;
  }

  it("validate prints the mode, the operations behind call_operation, and the cost of each mode", async () => {
    const path = file(["tools:", "  mode: search"]);
    const io = capture();
    expect(await run(["validate", "--config", path], io, { env: {} })).toBe(0);
    const lines = io.out.split("\n");
    const at = (start: string) =>
      lines.findIndex((line) => line.startsWith(start));
    expect(lines[at("Tools (")]).toMatch(
      /^Tools \(4\): +bytes {2}approx\. tokens$/,
    );
    expect(
      lines
        .slice(at("Tools (") + 1, at("Tools (") + 5)
        .map((line) => line.replace(/ +\d+ +\d+$/, "")),
    ).toEqual([
      "  search_operations   read   searches the operations reached through call_operation",
      "  describe_operation  read   describes one of them",
      "  call_operation      read   calls one of them",
      "  createPet           write  POST /pets",
    ]);
    expect(
      lines.slice(at("Reached through"), at("Reached through") + 3),
    ).toEqual([
      "Reached through call_operation (2):",
      "  listPets     GET /pets",
      "  showPetById  GET /pets/{petId}",
    ]);
    expect(io.out).toContain(
      "  deletePet: write operation; set allowWrite: true to expose it",
    );
    const modes = lines.slice(
      at("Tool list by mode"),
      at("Tool list by mode") + 3,
    );
    expect(modes[0]).toBe("Tool list by mode (tools.mode):");
    expect(modes[1]).toMatch(
      /^ {2}direct {2}3 tool\(s\) {2}\d+ bytes {2}approx\. +\d+ tokens$/,
    );
    expect(modes[2]).toMatch(
      /^ {2}search {2}4 tool\(s\) {2}\d+ bytes {2}approx\. +\d+ tokens {2}\(in use\)$/,
    );
  });

  it("validate --json reports the mode and both costs, and the default mode says direct", async () => {
    interface Summary {
      toolMode: string;
      tools: { name: string; operationId?: string; bytes: number }[];
      toolList: { bytes: number };
      searchable: { id: string; operationId: string }[];
      modes: {
        mode: string;
        inUse: boolean;
        available: boolean;
        tools: number;
        bytes: number;
      }[];
    }
    const summary = async (tools: string[]) => {
      const io = capture();
      expect(
        await run(["validate", "--config", file(tools), "--json"], io, {
          env: {},
        }),
      ).toBe(0);
      return JSON.parse(io.out) as Summary;
    };
    const search = await summary(["tools:", "  mode: search"]);
    const direct = await summary([]);
    expect(search.toolMode).toBe("search");
    expect(search.tools.map((t) => t.operationId)).toEqual([
      undefined,
      undefined,
      undefined,
      "createPet",
    ]);
    expect(search.searchable.map((o) => o.id)).toEqual([
      "listPets",
      "showPetById",
    ]);
    expect(direct.toolMode).toBe("direct");
    expect(direct.searchable).toEqual([]);
    expect(direct.tools.map((t) => t.name)).toEqual([
      "createPet",
      "listPets",
      "showPetById",
    ]);
    // Each mode's figure is the size of the list that mode serves.
    for (const s of [search, direct]) {
      expect(s.modes.map((m) => [m.mode, m.available])).toEqual([
        ["direct", true],
        ["search", true],
      ]);
      expect(s.modes.find((m) => m.inUse)?.mode).toBe(s.toolMode);
      expect(s.modes.find((m) => m.inUse)?.bytes).toBe(s.toolList.bytes);
    }
    expect(search.modes).toEqual(
      direct.modes.map((m) => ({ ...m, inUse: !m.inUse })),
    );
  });

  it("validate points to search mode when the direct list is over the limit and search is smaller", async () => {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-search-"));
    dirs.push(dir);
    const api = wideApi(60);
    writeFileSync(
      join(dir, "api.json"),
      JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Wide", version: "1" },
        paths: Object.fromEntries(
          api.operations.map((op) => [
            op.pathTemplate,
            {
              get: {
                operationId: op.operationId,
                summary: op.summary,
                parameters: [
                  {
                    name: "id",
                    in: "path",
                    required: true,
                    schema: { type: "string" },
                  },
                ],
                responses: { "200": { description: "ok" } },
              },
            },
          ]),
        ),
      }),
    );
    const write = (mode: string) => {
      const path = join(dir, `${mode}.yaml`);
      writeFileSync(
        path,
        [
          "version: 1",
          "api:",
          "  openapi: ./api.json",
          "  baseUrl: https://api.example.com",
          "operations:",
          ...api.operations.map(
            (op) => `  ${JSON.stringify(op.operationId)}: {}`,
          ),
          "tools:",
          `  mode: ${mode}`,
          "",
        ].join("\n"),
      );
      return path;
    };
    const direct = capture();
    expect(
      await run(
        ["validate", "--config", write("direct"), "--max-tool-tokens", "1000"],
        direct,
        { env: {} },
      ),
    ).toBe(0);
    expect(direct.err).toMatch(
      /warning: the tool list takes about \d+ tokens.*\ninstant-mcp validate: with tools\.mode: search the list would be 3 tool\(s\), about \d+ tokens\n$/,
    );
    const search = capture();
    expect(
      await run(
        ["validate", "--config", write("search"), "--max-tool-tokens", "1000"],
        search,
        { env: {} },
      ),
    ).toBe(0);
    expect(search.err).toBe("");
  });

  it("validate says search mode cannot be used when an operation has one of its names", async () => {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-search-"));
    dirs.push(dir);
    writeFileSync(
      join(dir, "api.json"),
      JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Named", version: "1" },
        paths: {
          "/call": {
            get: {
              operationId: "call_operation",
              responses: { "200": { description: "ok" } },
            },
          },
        },
      }),
    );
    const write = (mode: string) => {
      const path = join(dir, `${mode}.yaml`);
      writeFileSync(
        path,
        [
          "version: 1",
          "api:",
          "  openapi: ./api.json",
          "  baseUrl: https://api.example.com",
          "operations:",
          "  call_operation: {}",
          "tools:",
          `  mode: ${mode}`,
          "",
        ].join("\n"),
      );
      return path;
    };
    const direct = capture();
    expect(
      await run(["validate", "--config", write("direct")], direct, { env: {} }),
    ).toBe(0);
    expect(direct.out).toContain(
      "  search  cannot be used: an operation has the name of one of its tools\n",
    );
    const search = capture();
    expect(
      await run(["validate", "--config", write("search")], search, { env: {} }),
    ).toBe(1);
    expect(search.out).toBe("");
    expect(search.err).toContain(
      'operationId "call_operation" maps to tool name "call_operation", which tools.mode: search uses itself',
    );
  });

  it("serve says how many operations are behind the three tools", async () => {
    const transport: TransportAdapter = {
      serve: () => Promise.resolve(),
      close: () => Promise.resolve(),
    };
    const io = capture();
    expect(
      await run(["serve", "--config", file(["tools:", "  mode: search"])], io, {
        env: {},
        transport: () => transport,
      }),
    ).toBe(0);
    expect(io.err).toContain(
      "instant-mcp serve: serving 4 tool(s) over stdio (search mode: 2 operation(s) through call_operation)\n",
    );
  });

  it("validate fails when tools.direct names an operation outside the allowlist", async () => {
    const io = capture();
    expect(
      await run(
        [
          "validate",
          "--config",
          file(["tools:", "  mode: search", "  direct: [updatePet]"]),
        ],
        io,
        { env: {} },
      ),
    ).toBe(1);
    expect(io.out).toBe("");
    expect(io.err).toContain(
      "tools.direct[0]: must be an operationId listed under operations",
    );
  });

  it("env says that no variable selects search mode", async () => {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-search-"));
    dirs.push(dir);
    const path = join(dir, "config.yaml");
    writeFileSync(
      path,
      [
        "version: 1",
        "api:",
        `  openapi: ${JSON.stringify(PETSTORE)}`,
        "  baseUrl: https://api.example.com/v1",
        "operations:",
        "  listPets: {}",
        "tools:",
        "  mode: search",
        "",
      ].join("\n"),
    );
    const io = capture();
    expect(await run(["env", "--config", path], io, { env: {} })).toBe(1);
    expect(io.err).toContain("tools.mode: no variable selects search mode");
  });
});
