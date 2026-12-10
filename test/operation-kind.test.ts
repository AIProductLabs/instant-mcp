// An operation has a kind (specs/176-operation-kind). No source gives an
// operation of the `mcp` kind yet, so these tests make them by hand and check
// that the catalog, the runtime, search mode, the summary, the operations
// list, the library's tool type and the usage report handle an operation
// with no method and no path.
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildToolCatalog,
  CatalogError,
  isHttpTool,
  toolForOperation,
} from "../src/catalog/index.js";
import { listOperations } from "../src/cli/operations.js";
import { responsePathWarnings } from "../src/cli/response-check.js";
import { summaryJson, summaryLines } from "../src/cli/summary.js";
import type { OperationPolicy, RuntimeConfig } from "../src/config/index.js";
import type {
  ExecutionLogEntry,
  HttpClient,
  HttpRequest,
} from "../src/executor/index.js";
import { exposed } from "../src/lib/catalog.js";
import {
  isHttpOperation,
  OpenApiFileSource,
  operationKind,
  type ApiDescription,
  type McpOperation,
  type NormalizedOperation,
  type Operation,
} from "../src/openapi/index.js";
import {
  createRuntime,
  executorByKind,
  UnknownToolError,
  type OperationExecutor,
  type OperationResult,
} from "../src/runtime/index.js";
import { exposeTools } from "../src/search/index.js";
import { UsageCollector } from "../src/stats/index.js";
import { toolListSize } from "../src/transport/index.js";
import { httpSettings, textOf } from "./executor/helpers.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");

const searchItems: McpOperation = {
  kind: "mcp",
  operationId: "search_items",
  title: "Search items",
  description: "Find items by text.",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string" } },
    required: ["query"],
  },
  isWrite: false,
};

const deleteItem: McpOperation = {
  kind: "mcp",
  operationId: "delete_item",
  description: "Delete one item.",
  inputSchema: { type: "object", properties: { id: { type: "string" } } },
  isWrite: true,
};

// Characters a definition must not carry into a tool list.
const RLO = String.fromCharCode(0x202e);
const NUL = String.fromCharCode(0);
const ZWSP = String.fromCharCode(0x200b);

const ok: OperationResult = { ok: true, body: "ok", truncated: false };

function describing(
  operations: readonly Operation[],
): ApiDescription<Operation> {
  return {
    format: "OpenAPI 3.1",
    title: "Mixed",
    version: "1",
    operations,
    warnings: [],
  };
}

function allow(
  entries: Record<string, OperationPolicy>,
): ReadonlyMap<string, OperationPolicy> {
  return new Map(Object.entries(entries));
}

function config(
  operations: Record<string, OperationPolicy>,
  more: Partial<RuntimeConfig> = {},
): RuntimeConfig {
  return {
    version: 1,
    source: "/test/config.yaml",
    api: { openapi: PETSTORE, baseUrl: "https://api.example.com/v1" },
    operations: allow(operations),
    http: httpSettings({ allowPrivateNetwork: false }),
    server: { transport: "stdio", host: "127.0.0.1", port: 3000 },
    ...more,
  };
}

class RecordingExecutor implements OperationExecutor {
  readonly calls: { operation: Operation; args: unknown }[] = [];
  execute(operation: Operation, args: unknown) {
    this.calls.push({ operation, args });
    return Promise.resolve(ok);
  }
}

class RecordingLogger {
  readonly entries: ExecutionLogEntry[] = [];
  log(entry: ExecutionLogEntry) {
    this.entries.push(entry);
  }
}

/** Fails the test if anything is sent. */
class NoRequests implements HttpClient {
  readonly requests: HttpRequest[] = [];
  send(request: HttpRequest): Promise<never> {
    this.requests.push(request);
    return Promise.reject(new Error("a request was sent"));
  }
}

async function petstore(): Promise<readonly NormalizedOperation[]> {
  return (await new OpenApiFileSource(PETSTORE).load()).operations;
}

describe("the kind of an operation", () => {
  it("is http when the operation does not say", async () => {
    const [first] = await petstore();
    expect(first).toBeDefined();
    expect(first?.kind).toBeUndefined();
    expect(operationKind(first as NormalizedOperation)).toBe("http");
    expect(isHttpOperation(first as NormalizedOperation)).toBe(true);
    expect(
      operationKind({ ...(first as NormalizedOperation), kind: "http" }),
    ).toBe("http");
  });

  it("is mcp for an operation that says so", () => {
    expect(operationKind(searchItems)).toBe("mcp");
    expect(isHttpOperation(searchItems)).toBe(false);
  });
});

describe("catalog: an operation without a method and a path", () => {
  it("becomes a tool with the operation's own schema and no bindings", () => {
    const catalog = buildToolCatalog({
      description: describing([searchItems]),
      operations: allow({ search_items: { allowWrite: false } }),
    });
    const tool = catalog.get("search_items");
    expect(tool).toEqual({
      name: "search_items",
      title: "Search items",
      description: "Find items by text.",
      inputSchema: searchItems.inputSchema,
      annotations: {
        title: "Search items",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
      operation: searchItems,
    });
    expect(tool !== undefined && isHttpTool(tool)).toBe(false);
    expect(tool).not.toHaveProperty("bindings");
    // The tool list does not alias the operation's schema.
    expect(tool?.inputSchema).not.toBe(searchItems.inputSchema);
    expect(Object.isFrozen(tool?.inputSchema)).toBe(true);
    expect(Object.isFrozen(searchItems.inputSchema)).toBe(false);
  });

  it("keeps a write out unless it is allowed, as for an API operation", () => {
    const description = describing([searchItems, deleteItem]);
    const off = buildToolCatalog({
      description,
      operations: allow({
        search_items: { allowWrite: false },
        delete_item: { allowWrite: false },
      }),
    });
    expect(off.tools.map((t) => t.name)).toEqual(["search_items"]);
    expect(off.excluded).toEqual([
      { operationId: "delete_item", reason: "write-not-allowed" },
    ]);

    const on = buildToolCatalog({
      description,
      operations: allow({ delete_item: { allowWrite: true } }),
    });
    expect(on.tools.map((t) => t.name)).toEqual(["delete_item"]);
  });

  it("does not expose an operation that is not listed", () => {
    const catalog = buildToolCatalog({
      description: describing([searchItems, deleteItem]),
      operations: allow({ search_items: { allowWrite: false } }),
    });
    expect(catalog.get("delete_item")).toBeUndefined();
    expect(catalog.excluded).toEqual([]);
  });

  it("makes the hints of a write from its class and what the operation says", () => {
    const hints = (more: Partial<McpOperation>) => {
      const built = toolForOperation({ ...deleteItem, ...more });
      if (!("tool" in built)) throw new Error(built.issues.join("; "));
      return built.tool.annotations;
    };
    expect(hints({})).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    });
    expect(hints({ destructive: false, idempotent: true })).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    });
    // What the operation says of a write changes nothing for a read.
    expect(
      hints({ isWrite: false, destructive: true, idempotent: false }),
    ).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    });
  });

  it("sanitizes the title and the description, and falls back to the name", () => {
    const built = toolForOperation({
      ...searchItems,
      title: `Search${RLO} items\nsecond line`,
      description: `Find${NUL} items.${ZWSP}`,
    });
    if (!("tool" in built)) throw new Error("no tool");
    expect(built.tool.title).toBe("Search items second line");
    expect(built.tool.description).toBe("Find items.");

    const bare = toolForOperation({
      kind: "mcp",
      operationId: "bare",
      inputSchema: { type: "object" },
      isWrite: false,
    });
    if (!("tool" in bare)) throw new Error("no tool");
    expect(bare.tool.title).toBeUndefined();
    expect(bare.tool.description).toBe("bare");
  });

  it("refuses an input schema that is not an object schema", () => {
    const broken = {
      ...searchItems,
      inputSchema: { type: "string" },
    } as unknown as McpOperation;
    expect(toolForOperation(broken)).toEqual({
      issues: [
        'operation "search_items" does not have an object as its input schema',
      ],
    });
    expect(() =>
      buildToolCatalog({
        description: describing([broken]),
        operations: allow({ search_items: { allowWrite: false } }),
      }),
    ).toThrow(CatalogError);
  });

  it("holds both kinds in one catalog, and stops on a shared tool name", async () => {
    const operations = [...(await petstore()), searchItems];
    const catalog = buildToolCatalog({
      description: describing(operations),
      operations: allow({
        listPets: { allowWrite: false },
        search_items: { allowWrite: false },
      }),
    });
    expect(
      catalog.tools.map((t) => [t.name, operationKind(t.operation)]),
    ).toEqual([
      ["listPets", "http"],
      ["search_items", "mcp"],
    ]);
    const http = catalog.get("listPets");
    expect(http !== undefined && isHttpTool(http) && http.bindings.length).toBe(
      1,
    );

    expect(() =>
      buildToolCatalog({
        description: describing([
          searchItems,
          { ...searchItems, operationId: "search items" },
        ]),
        operations: allow({
          search_items: { allowWrite: false },
          "search items": { allowWrite: false },
        }),
      }),
    ).toThrow(/all map to tool name/);
  });
});

describe("runtime: an operation without a method and a path", () => {
  const source = (operations: readonly Operation[]) => ({
    load: () => Promise.resolve(describing(operations)),
  });

  it("hands the arguments to the executor as the client sent them", async () => {
    const executor = new RecordingExecutor();
    const runtime = await createRuntime({
      config: config({ search_items: { allowWrite: false } }),
      source: source([searchItems]),
      executor,
    });
    const args = { query: "x", path: { not: "a group" }, body: 1 };
    await runtime.callTool("search_items", args);
    await runtime.callTool("search_items", undefined);
    expect(executor.calls).toEqual([
      { operation: searchItems, args },
      { operation: searchItems, args: {} },
    ]);
  });

  it("rejects arguments that are not an object, and logs no method", async () => {
    const executor = new RecordingExecutor();
    const logger = new RecordingLogger();
    const runtime = await createRuntime({
      config: config({ search_items: { allowWrite: false } }),
      source: source([searchItems]),
      executor,
      logger,
    });
    for (const args of ["x", 1, ["query"]]) {
      const result = await runtime.callTool("search_items", args);
      expect(result).toMatchObject({
        ok: false,
        errorCode: "invalid-arguments",
      });
    }
    expect(executor.calls).toEqual([]);
    expect(logger.entries).toHaveLength(3);
    for (const entry of logger.entries) {
      expect(entry).toMatchObject({
        operationId: "search_items",
        outcome: "rejected",
        errorCode: "invalid-arguments",
      });
      expect(entry).not.toHaveProperty("method");
      expect(entry).not.toHaveProperty("path");
    }
  });

  it("checks policy again on every call, before the executor", async () => {
    const executor = new RecordingExecutor();
    let allowed = true;
    const runtime = await createRuntime({
      config: config({ delete_item: { allowWrite: true } }),
      source: source([deleteItem]),
      executor,
      policy: {
        evaluate: () =>
          allowed
            ? { allowed: true }
            : { allowed: false, reason: "write-not-allowed" },
      },
    });
    allowed = false;
    const result = await runtime.callTool("delete_item", { id: "1" });
    expect(result).toMatchObject({ ok: false, errorCode: "request-rejected" });
    expect(executor.calls).toEqual([]);
  });

  it("answers a call to an unlisted operation like one that does not exist", async () => {
    const executor = new RecordingExecutor();
    const runtime = await createRuntime({
      config: config({ search_items: { allowWrite: false } }),
      source: source([searchItems, deleteItem]),
      executor,
    });
    await expect(runtime.callTool("delete_item", {})).rejects.toBeInstanceOf(
      UnknownToolError,
    );
    expect(executor.calls).toEqual([]);
  });

  it("refuses a write for a caller that may not write, and logs no method", async () => {
    const logger = new RecordingLogger();
    const runtime = await createRuntime({
      config: config({
        search_items: { allowWrite: false },
        delete_item: { allowWrite: true },
      }),
      source: source([searchItems, deleteItem]),
      executor: new RecordingExecutor(),
      logger,
    });
    expect(runtime.refuseWrite("search_items")).toBe(false);
    expect(runtime.refuseWrite("delete_item")).toBe(true);
    expect(logger.entries).toEqual([
      {
        tool: "delete_item",
        operationId: "delete_item",
        outcome: "rejected",
        errorCode: "insufficient-scope",
        durationMs: 0,
      },
    ]);
  });

  it("without an executor for the kind, refuses the call and sends nothing", async () => {
    const httpClient = new NoRequests();
    const logger = new RecordingLogger();
    const runtime = await createRuntime({
      config: config({ search_items: { allowWrite: false } }),
      source: source([searchItems]),
      httpClient,
      logger,
    });
    const result = await runtime.callTool("search_items", { query: "x" });
    expect(result).toMatchObject({ ok: false, errorCode: "request-rejected" });
    expect(textOf(result)).toContain('"search_items"');
    expect(httpClient.requests).toEqual([]);
    expect(logger.entries).toEqual([
      {
        operationId: "search_items",
        outcome: "failed",
        errorCode: "request-rejected",
        durationMs: 0,
      },
    ]);
  });

  it("gives each operation to the executor for its kind", async () => {
    const http = new RecordingExecutor();
    const mcp = new RecordingExecutor();
    const executor = executorByKind({ http, mcp });
    const [listPets] = (await petstore()).filter(
      (op) => op.operationId === "listPets",
    );
    if (listPets === undefined) throw new Error("no listPets");
    await executor.execute(listPets, {});
    await executor.execute({ ...listPets, kind: "http" }, {});
    await executor.execute(searchItems, { query: "x" });
    expect(http.calls.map((c) => c.operation.operationId)).toEqual([
      "listPets",
      "listPets",
    ]);
    expect(mcp.calls).toEqual([
      { operation: searchItems, args: { query: "x" } },
    ]);
  });
});

describe("search mode: an operation without a method and a path", () => {
  const settings = { mode: "search" as const, direct: [] };

  async function searching(executor: OperationExecutor) {
    return createRuntime({
      config: config(
        {
          listPets: { allowWrite: false },
          search_items: { allowWrite: false },
          delete_item: { allowWrite: true },
        },
        { tools: settings },
      ),
      source: {
        load: async () =>
          describing([...(await petstore()), searchItems, deleteItem]),
      },
      executor,
    });
  }
  const json = (result: OperationResult) =>
    JSON.parse(result.body) as Record<string, unknown>;

  it("searches reads and keeps a write a tool of its own", async () => {
    const runtime = await searching(new RecordingExecutor());
    expect(runtime.exposure.searchable.map((t) => t.name)).toEqual([
      "listPets",
      "search_items",
    ]);
    expect([...runtime.exposure.direct.keys()]).toEqual(["delete_item"]);
  });

  it("finds it by name, title and description, with no method, path or tags", async () => {
    const runtime = await searching(new RecordingExecutor());
    for (const query of ["search_items", "items", "find text"]) {
      const found = json(
        await runtime.callTool("search_operations", { query }),
      );
      expect(found["operations"]).toContainEqual({
        id: "search_items",
        summary: "Search items",
      });
    }
    // An API operation's result is what it was.
    const pets = json(
      await runtime.callTool("search_operations", { query: "listPets" }),
    );
    expect((pets["operations"] as unknown[])[0]).toMatchObject({
      id: "listPets",
      method: "GET",
      path: "/pets",
    });
  });

  it("describes it with its own schema and calls it with its arguments", async () => {
    const executor = new RecordingExecutor();
    const runtime = await searching(executor);
    expect(
      json(
        await runtime.callTool("describe_operation", {
          operation: "search_items",
        }),
      ),
    ).toEqual({
      id: "search_items",
      summary: "Search items",
      description: "Find items by text.",
      arguments: searchItems.inputSchema,
    });
    await runtime.callTool("call_operation", {
      operation: "search_items",
      arguments: { query: "x" },
    });
    expect(executor.calls).toEqual([
      { operation: searchItems, args: { query: "x" } },
    ]);
    // A write is never reached through call_operation.
    const refused = await runtime.callTool("call_operation", {
      operation: "delete_item",
      arguments: {},
    });
    expect(refused).toMatchObject({
      ok: false,
      errorCode: "invalid-arguments",
    });
    expect(executor.calls).toHaveLength(1);
  });
});

describe("output: an operation without a method and a path", () => {
  async function summaryInput(mode: "direct" | "search") {
    const description = describing([
      ...(await petstore()),
      searchItems,
      deleteItem,
    ]);
    const catalog = buildToolCatalog({
      description,
      operations: allow({
        listPets: { allowWrite: false },
        search_items: { allowWrite: false },
        delete_item: { allowWrite: true },
      }),
    });
    const exposure = exposeTools(catalog, { mode, direct: [] });
    return {
      source: "/test/config.yaml",
      description,
      baseUrl: "https://api.example.com/v1",
      catalog,
      exposure,
      size: toolListSize(exposure.listed),
    };
  }

  it("validate prints the row without a method and a path", async () => {
    const lines = summaryLines(await summaryInput("direct"));
    const row = (name: string) =>
      lines.find((line) => line.trimStart().startsWith(name)) ?? "";
    expect(row("listPets")).toMatch(/^ {2}listPets\s+read {3}GET \/pets\s/);
    expect(row("search_items")).toMatch(
      /^ {2}search_items\s+read\s+\d+\s+\d+$/,
    );
    expect(row("delete_item")).toMatch(/^ {2}delete_item\s+write\s+\d+\s+\d+$/);

    const searched = summaryLines(await summaryInput("search"));
    const reached = searched.slice(
      searched.findIndex((line) => line.startsWith("Reached through")),
    );
    expect(reached).toContain("  search_items");
    expect(reached).toContain("  listPets      GET /pets");
  });

  it("validate --json says kind mcp and leaves method and path out", async () => {
    const direct = summaryJson(await summaryInput("direct"), 1000);
    const tools = direct["tools"] as Record<string, unknown>[];
    const byName = (name: string) => {
      const { bytes, approxTokens, ...rest } =
        tools.find((tool) => tool["name"] === name) ?? {};
      expect(bytes).toBeGreaterThan(0);
      expect(approxTokens).toBeGreaterThan(0);
      return rest;
    };
    expect(byName("search_items")).toEqual({
      name: "search_items",
      operationId: "search_items",
      access: "read",
      kind: "mcp",
    });
    expect(byName("delete_item")).toEqual({
      name: "delete_item",
      operationId: "delete_item",
      access: "write",
      kind: "mcp",
    });
    // The fields of an API operation are what they were: no `kind`.
    expect(byName("listPets")).toEqual({
      name: "listPets",
      operationId: "listPets",
      access: "read",
      method: "GET",
      path: "/pets",
    });

    const search = summaryJson(await summaryInput("search"), 1000);
    expect(search["searchable"]).toEqual([
      { id: "listPets", operationId: "listPets", method: "GET", path: "/pets" },
      { id: "search_items", operationId: "search_items", kind: "mcp" },
    ]);
  });

  it("the operations list has it, with kind mcp and no method and path", async () => {
    const [listPets] = (await petstore()).filter(
      (op) => op.operationId === "listPets",
    );
    if (listPets === undefined) throw new Error("no listPets");
    const [api, read, write] = listOperations([
      listPets,
      searchItems,
      deleteItem,
    ]);
    expect(api).toMatchObject({ method: "GET", path: "/pets" });
    expect(api).not.toHaveProperty("kind");
    expect(read).toEqual({
      operationId: "search_items",
      toolName: "search_items",
      kind: "mcp",
      tags: [],
      summary: "Search items",
      access: "read",
      exposable: true,
      bytes: expect.any(Number) as number,
      approxTokens: expect.any(Number) as number,
    });
    expect(write).toMatchObject({
      kind: "mcp",
      summary: null,
      access: "write",
    });
    expect(write).not.toHaveProperty("method");
    expect(write).not.toHaveProperty("path");
  });

  it("the library's tool has the kind, and a method and a path only for an API", async () => {
    const input = await summaryInput("direct");
    const byName = (name: string) => {
      const tool = input.catalog.get(name);
      if (tool === undefined) throw new Error(`no ${name}`);
      return exposed(tool);
    };
    expect(byName("search_items").operation).toEqual({
      operationId: "search_items",
      kind: "mcp",
      isWrite: false,
    });
    expect(byName("search_items").inputSchema).toEqual(searchItems.inputSchema);
    expect(byName("listPets").operation).toEqual({
      operationId: "listPets",
      kind: "http",
      method: "GET",
      path: "/pets",
      isWrite: false,
    });
  });

  it("response paths of such an operation give no warning", () => {
    const warnings = responsePathWarnings(
      config({
        search_items: { allowWrite: false, response: { select: ["nothing"] } },
      }),
      describing([searchItems]),
    );
    expect(warnings).toEqual([]);
  });
});

describe("usage report: a call without a method and a path", () => {
  it("counts a log line that has neither", () => {
    const collector = new UsageCollector([
      { operationId: "search_items", shaped: false },
      { operationId: "delete_item", shaped: false },
    ]);
    collector.add(
      JSON.stringify({
        event: "tool-call",
        operationId: "search_items",
        durationMs: 12,
        outcome: "ok",
        responseBytes: 40,
        truncated: false,
      }),
    );
    collector.add(
      JSON.stringify({
        event: "tool-call",
        operationId: "search_items",
        durationMs: 0,
        outcome: "failed",
        errorCode: "request-rejected",
      }),
    );
    const report = collector.report();
    const used = report.operations.find(
      (op) => op.operationId === "search_items",
    );
    expect(used).toMatchObject({
      calls: 2,
      ok: 1,
      errors: { httpError: 0, other: 1 },
      errorCodes: { "request-rejected": 1 },
      medianResponseBytes: 40,
    });
    expect(report.unused).toEqual(["delete_item"]);
  });
});
