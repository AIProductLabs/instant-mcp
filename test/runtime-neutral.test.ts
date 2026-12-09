// The runtime's interface belongs to no agent protocol (#40): the tools are
// listed and called, and a call gives a neutral result. Nothing here imports
// the MCP SDK or src/transport, and the last test holds the core to that.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { RuntimeConfig } from "../src/config/index.js";
import type {
  HttpClient,
  HttpRequest,
  HttpResponse,
} from "../src/executor/index.js";
import { createRuntime, UnknownToolError } from "../src/runtime/index.js";

const ROOT = resolve(__dirname, "..");
const PETSTORE = join(ROOT, "test/openapi/fixtures/petstore.yaml");

function config(more: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    version: 1,
    source: "/test/config.yaml",
    api: { openapi: PETSTORE, baseUrl: "https://api.example.com/v1" },
    operations: new Map([
      ["listPets", { allowWrite: false }],
      ["showPetById", { allowWrite: false }],
    ]),
    http: {
      timeoutMs: 2_000,
      maxResponseBytes: 64,
      allowPrivateNetwork: false,
    },
    server: { transport: "stdio", host: "127.0.0.1", port: 3000 },
    ...more,
  };
}

/** An upstream that answers every request with `response`. */
function upstream(response: Partial<HttpResponse>): HttpClient & {
  readonly requests: HttpRequest[];
} {
  const requests: HttpRequest[] = [];
  return {
    requests,
    send(request) {
      requests.push(request);
      return Promise.resolve({
        status: 200,
        statusText: "OK",
        headers: { "content-type": "application/json" },
        body: new TextEncoder().encode('{"id":7}'),
        truncated: false,
        ...response,
      });
    },
  };
}

describe("the runtime's neutral interface", () => {
  it("lists the tools without a protocol's shape", async () => {
    const runtime = await createRuntime({
      config: config(),
      httpClient: upstream({}),
    });
    expect(runtime.tools.map((tool) => tool.name)).toEqual([
      "listPets",
      "showPetById",
    ]);
    const tool = runtime.tools[1];
    expect(tool?.inputSchema).toMatchObject({ type: "object" });
    expect(tool?.annotations.readOnlyHint).toBe(true);
  });

  it("gives an upstream response as status, content type and body", async () => {
    const httpClient = upstream({});
    const runtime = await createRuntime({ config: config(), httpClient });
    const result = await runtime.callTool("showPetById", { petId: "7" });
    expect(result).toEqual({
      ok: true,
      status: 200,
      statusText: "OK",
      contentType: "application/json",
      body: '{"id":7}',
      truncated: false,
    });
    expect(httpClient.requests[0]?.url.pathname).toBe("/v1/pets/7");
  });

  it("marks a non-2xx response and a truncated body", async () => {
    const runtime = await createRuntime({
      config: config(),
      httpClient: upstream({
        status: 404,
        statusText: "Not Found",
        headers: { "content-type": "text/plain" },
        body: new TextEncoder().encode("no such pet"),
        truncated: true,
      }),
    });
    const result = await runtime.callTool("showPetById", { petId: "7" });
    expect(result).toMatchObject({
      ok: false,
      status: 404,
      statusText: "Not Found",
      contentType: "text/plain",
      truncated: true,
    });
    expect(result.errorCode).toBeUndefined();
    expect(result.body).toContain("no such pet");
    expect(result.body).toContain("response truncated");
  });

  it("gives a call that ends without a response an error code", async () => {
    const httpClient = upstream({});
    const runtime = await createRuntime({ config: config(), httpClient });
    const result = await runtime.callTool("showPetById", { nope: 1 });
    expect(result).toEqual({
      ok: false,
      errorCode: "invalid-arguments",
      body: 'invalid arguments: unknown argument "nope"',
      truncated: false,
    });
    expect(httpClient.requests).toHaveLength(0);
    await expect(runtime.callTool("deletePet", {})).rejects.toBeInstanceOf(
      UnknownToolError,
    );
  });

  it("answers search mode's own tools without a status", async () => {
    const runtime = await createRuntime({
      config: config({ tools: { mode: "search", direct: [] } }),
      httpClient: upstream({}),
    });
    const result = await runtime.callTool("search_operations", {
      query: "pets",
    });
    expect(result).toMatchObject({
      ok: true,
      contentType: "application/json",
      truncated: false,
    });
    expect(result.status).toBeUndefined();
    expect(
      (JSON.parse(result.body) as { total: number }).total,
    ).toBeGreaterThan(0);
  });

  it("is built without the MCP SDK", () => {
    const files = (dir: string): string[] =>
      readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? files(join(dir, entry.name))
          : [join(dir, entry.name)],
      );
    for (const file of [
      ...files("src/executor"),
      ...files("src/runtime"),
      "test/runtime-neutral.test.ts",
    ]) {
      expect(readFileSync(join(ROOT, file), "utf8"), file).not.toMatch(
        /from\s+["']@modelcontextprotocol\//,
      );
    }
  });
});
