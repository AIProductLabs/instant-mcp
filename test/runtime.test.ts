import { resolve } from "node:path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import type { RuntimeConfig } from "../src/config/index.js";
import type { ExecutionLogEntry } from "../src/executor/index.js";
import type { NormalizedOperation } from "../src/openapi/index.js";
import type { PolicyProvider } from "../src/policy/index.js";
import {
  createRuntime,
  groupArguments,
  UnknownToolError,
  type OperationExecutor,
} from "../src/runtime/index.js";
import { httpSettings, textOf } from "./executor/helpers.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");

function config(
  operations: Record<string, { allowWrite: boolean }>,
): RuntimeConfig {
  return {
    version: 1,
    source: "/test/config.yaml",
    api: { openapi: PETSTORE, baseUrl: "https://api.example.com/v1" },
    operations: new Map(Object.entries(operations)),
    http: httpSettings({ allowPrivateNetwork: false }),
    server: { transport: "stdio", host: "127.0.0.1", port: 3000 },
  };
}

class RecordingExecutor implements OperationExecutor {
  readonly calls: { operationId: string; args: unknown }[] = [];
  execute(operation: NormalizedOperation, args: unknown) {
    this.calls.push({ operationId: operation.operationId, args });
    return Promise.resolve<CallToolResult>({
      content: [{ type: "text", text: "ok" }],
    });
  }
}

describe("runtime", () => {
  it("exposes only allowlisted, policy-allowed operations", async () => {
    const runtime = await createRuntime({
      config: config({
        listPets: { allowWrite: false },
        deletePet: { allowWrite: false },
        createPet: { allowWrite: true },
      }),
      executor: new RecordingExecutor(),
    });
    expect(runtime.tools.map((t) => t.name)).toEqual(["createPet", "listPets"]);
    expect(runtime.catalog.excluded).toEqual([
      { operationId: "deletePet", reason: "write-not-allowed" },
    ]);
  });

  it("maps flat arguments onto location groups", async () => {
    const executor = new RecordingExecutor();
    const runtime = await createRuntime({
      config: config({
        listPets: { allowWrite: false },
        showPetById: { allowWrite: false },
        createPet: { allowWrite: true },
      }),
      executor,
    });
    await runtime.callTool("listPets", { limit: 5 });
    await runtime.callTool("showPetById", { petId: "7" });
    await runtime.callTool("createPet", { body: { name: "Rex" } });
    await runtime.callTool("listPets", undefined);
    expect(executor.calls).toEqual([
      { operationId: "listPets", args: { query: { limit: 5 } } },
      { operationId: "showPetById", args: { path: { petId: "7" } } },
      { operationId: "createPet", args: { body: { name: "Rex" } } },
      { operationId: "listPets", args: {} },
    ]);
  });

  it("rejects unknown and destination-like arguments without executing", async () => {
    const executor = new RecordingExecutor();
    const runtime = await createRuntime({
      config: config({ showPetById: { allowWrite: false } }),
      executor,
    });
    for (const args of [
      { petId: "1", baseUrl: "http://evil.test" },
      { petId: "1", url: "http://evil.test/pets/1" },
      { petId: "1", host: "evil.test" },
      { path: { petId: "1" } },
      [],
      "petId=1",
    ]) {
      const result = await runtime.callTool("showPetById", args);
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("invalid-arguments");
    }
    expect(executor.calls).toEqual([]);
  });

  it("throws UnknownToolError for operations that are not tools", async () => {
    const executor = new RecordingExecutor();
    const runtime = await createRuntime({
      config: config({
        listPets: { allowWrite: false },
        deletePet: { allowWrite: false },
      }),
      executor,
    });
    // Not allowlisted, write without allowWrite, absent, and prototype names.
    for (const name of [
      "showPetById",
      "deletePet",
      "nope",
      "__proto__",
      "constructor",
    ]) {
      await expect(runtime.callTool(name, {})).rejects.toBeInstanceOf(
        UnknownToolError,
      );
    }
    expect(executor.calls).toEqual([]);
  });

  it("re-checks policy on every call", async () => {
    let allow = true;
    const policy: PolicyProvider = {
      evaluate: () =>
        allow
          ? { allowed: true }
          : { allowed: false, reason: "not-allowlisted" },
    };
    const executor = new RecordingExecutor();
    const runtime = await createRuntime({
      config: config({ listPets: { allowWrite: false } }),
      policy,
      executor,
    });
    expect(runtime.tools.map((t) => t.name)).toEqual(["listPets"]);

    allow = false;
    const result = await runtime.callTool("listPets", {});
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("not allowed by configuration");
    expect(executor.calls).toEqual([]);
  });

  it("logs calls it rejects before the executor, without argument values", async () => {
    let allow = true;
    const policy: PolicyProvider = {
      evaluate: () =>
        allow
          ? { allowed: true }
          : { allowed: false, reason: "not-allowlisted" },
    };
    const logs: ExecutionLogEntry[] = [];
    const executor = new RecordingExecutor();
    const runtime = await createRuntime({
      config: config({ showPetById: { allowWrite: false } }),
      policy,
      executor,
      logger: { log: (entry) => logs.push(entry) },
    });

    await runtime.callTool("showPetById", {
      petId: "1",
      secretArg: "do-not-log",
    });
    await expect(runtime.callTool("nope\nx", {})).rejects.toBeInstanceOf(
      UnknownToolError,
    );
    allow = false;
    await runtime.callTool("showPetById", { petId: "1" });

    expect(executor.calls).toEqual([]);
    expect(logs).toEqual([
      {
        operationId: "showPetById",
        method: "GET",
        outcome: "rejected",
        errorCode: "invalid-arguments",
        durationMs: expect.any(Number),
      },
      {
        tool: "nope x",
        outcome: "rejected",
        errorCode: "unknown-tool",
        durationMs: expect.any(Number),
      },
      {
        operationId: "showPetById",
        method: "GET",
        outcome: "failed",
        errorCode: "request-rejected",
        durationMs: expect.any(Number),
      },
    ]);
    expect(JSON.stringify(logs)).not.toContain("do-not-log");
    expect(JSON.stringify(logs)).not.toContain("secretArg");
  });

  it("does not log calls it hands to the executor", async () => {
    const logs: ExecutionLogEntry[] = [];
    const runtime = await createRuntime({
      config: config({ listPets: { allowWrite: false } }),
      executor: new RecordingExecutor(),
      logger: { log: (entry) => logs.push(entry) },
    });
    await runtime.callTool("listPets", {});
    expect(logs).toEqual([]);
  });

  it("keeps __proto__ parameters as own properties", () => {
    const grouped = groupArguments(
      [{ argument: "__proto__", in: "query", name: "__proto__" }],
      JSON.parse('{"__proto__": "x"}'),
    );
    expect(grouped.ok).toBe(true);
    if (!grouped.ok) return;
    const query = grouped.args["query"] as Record<string, unknown>;
    expect(Object.hasOwn(query, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(query)).toBeNull();
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
  });

  it("keeps a hasOwnProperty parameter from shadowing anything", () => {
    const grouped = groupArguments(
      [{ argument: "hasOwnProperty", in: "header", name: "hasOwnProperty" }],
      { hasOwnProperty: "x" },
    );
    expect(grouped.ok).toBe(true);
    if (!grouped.ok) return;
    const header = grouped.args["header"] as Record<string, unknown>;
    expect(Object.getPrototypeOf(header)).toBeNull();
    expect(Object.entries(header)).toEqual([["hasOwnProperty", "x"]]);
  });
});
