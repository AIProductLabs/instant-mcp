// `instant-mcp/lambda` (src/lambda/index.ts): the module a Lambda function
// exports its handler from. Importing it builds the runtime from the
// process's environment, so each test imports it anew.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256Hex } from "../../src/openapi/index.js";

const ROOT = resolve(__dirname, "../..");
const PETSTORE_PATH = join(ROOT, "examples/petstore/openapi.yaml");
const SERVER_TOKEN = "lambda-entry-token-0123456789abcdef-01";
const HEALTH = {
  version: "2.0",
  rawPath: "/healthz",
  requestContext: { http: { method: "GET" } },
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

function environment(more: Record<string, string> = {}) {
  for (const [name, value] of Object.entries({
    INSTANT_MCP_API: PETSTORE_PATH,
    INSTANT_MCP_API_SHA256: sha256Hex(readFileSync(PETSTORE_PATH)),
    INSTANT_MCP_OPERATIONS: "listPets,showPetById",
    INSTANT_MCP_BASE_URL: "https://api.example.com/v1",
    INSTANT_MCP_TOKEN: "lambda-entry-upstream-token",
    INSTANT_MCP_SERVER_TOKEN: SERVER_TOKEN,
    ...more,
  }))
    vi.stubEnv(name, value);
}

/** What the module writes to standard error while it is imported and used. */
function standardError(): () => string {
  let text = "";
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    text += String(chunk);
    return true;
  });
  return () => text;
}

describe("the instant-mcp/lambda entry", () => {
  it("exports the handler and nothing else", async () => {
    environment();
    standardError();
    const entry = await import("../../src/lambda/index.js");
    expect(Object.keys(entry)).toEqual(["handler"]);
  });

  it("is ready when the import is: the runtime is built from process.env", async () => {
    environment();
    const written = standardError();
    const { handler } = await import("../../src/lambda/index.js");
    // Already said, before any invocation.
    expect(written()).toContain(
      "instant-mcp lambda: serving 2 tool(s) to each invocation",
    );
    const result = await handler(HEALTH);
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body)).toMatchObject({ status: "ok", tools: 2 });
    expect(written()).not.toContain(SERVER_TOKEN);
  });

  it("can be imported when the function cannot start, and says why on standard error", async () => {
    environment({ INSTANT_MCP_SERVER_TOKEN: "" });
    const written = standardError();
    const { handler } = await import("../../src/lambda/index.js");
    expect(written()).toContain(
      "instant-mcp lambda: refusing to serve: without inbound authentication",
    );
    expect((await handler(HEALTH)).statusCode).toBe(503);
  });
});
