// End-to-end: spawn the built CLI (`instant-mcp serve`) and talk to it over
// stdio with the official MCP SDK client, against a local mock HTTP API.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  CallToolResultSchema,
  ErrorCode,
  McpError,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, type TestServer } from "../executor/helpers.js";

const ROOT = resolve(__dirname, "../..");
const CLI = join(ROOT, "dist/cli/main.js");
const PETSTORE = join(ROOT, "test/openapi/fixtures/petstore.yaml");
const TOKEN = "e2e-secret-token-7f3a";

let upstream: TestServer;
let dir: string;
let client: Client;
let stderr = "";

function text(result: CallToolResult): string {
  const first = result.content[0];
  return first?.type === "text" ? first.text : "";
}

async function call(
  name: string,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  return (await client.callTool(
    { name, arguments: args },
    CallToolResultSchema,
  )) as CallToolResult;
}

beforeAll(async () => {
  execFileSync(
    process.execPath,
    [
      join(ROOT, "node_modules/typescript/bin/tsc"),
      "-p",
      "tsconfig.build.json",
    ],
    { cwd: ROOT, stdio: "inherit" },
  );

  upstream = await startServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ method: req.method, url: req.url }));
  });

  dir = mkdtempSync(join(tmpdir(), "instant-mcp-e2e-"));
  const configPath = join(dir, "instant-mcp.yaml");
  writeFileSync(
    configPath,
    [
      "version: 1",
      "api:",
      `  openapi: ${JSON.stringify(PETSTORE)}`,
      `  baseUrl: ${upstream.origin}/v1`,
      "operations:",
      "  listPets:",
      "  showPetById: {}",
      "  deletePet: {} # a write without allowWrite",
      "credentials:",
      "  type: bearer",
      "  env: E2E_PETSTORE_TOKEN",
      "http:",
      "  timeoutMs: 5000",
      "  allowPrivateNetwork: true # the mock API listens on 127.0.0.1",
      "",
    ].join("\n"),
  );

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, "serve", "--config", configPath],
    env: {
      PATH: process.env["PATH"] ?? "",
      E2E_PETSTORE_TOKEN: TOKEN,
    },
    stderr: "pipe",
  });
  transport.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  client = new Client({ name: "instant-mcp-e2e", version: "0.0.0" });
  await client.connect(transport);
}, 120_000);

afterAll(async () => {
  await client?.close();
  await upstream?.close();
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
});

describe("instant-mcp serve over stdio", () => {
  it("lists exactly the allowlisted read operations", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["listPets", "showPetById"]);
    const show = tools.find((t) => t.name === "showPetById");
    expect(show?.inputSchema).toMatchObject({
      type: "object",
      properties: { petId: { type: "string" } },
      required: ["petId"],
      additionalProperties: false,
    });
    expect(show?.annotations).toMatchObject({ readOnlyHint: true });
  });

  it("invokes an allowlisted operation against the configured upstream", async () => {
    const before = upstream.requests.length;
    const result = await call("showPetById", { petId: "42" });
    expect(result.isError).toBeFalsy();
    expect(text(result)).toContain("HTTP 200");
    expect(text(result)).toContain('"url":"/v1/pets/42"');

    const listed = await call("listPets", { limit: 3 });
    expect(text(listed)).toContain('"url":"/v1/pets?limit=3"');

    const sent = upstream.requests.slice(before);
    expect(sent.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET /v1/pets/42",
      "GET /v1/pets?limit=3",
    ]);
    expect(sent[0]?.headers["authorization"]).toBe(`Bearer ${TOKEN}`);
  });

  it("rejects a call to a non-allowlisted operation", async () => {
    const before = upstream.requests.length;
    const error = await call("createPet", { body: { name: "Rex" } }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(McpError);
    expect((error as McpError).code).toBe(ErrorCode.InvalidParams);
    expect(upstream.requests.length).toBe(before);
  });

  it("keeps write operations unavailable by default", async () => {
    const before = upstream.requests.length;
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).not.toContain("deletePet");
    await expect(call("deletePet", { petId: "42" })).rejects.toBeInstanceOf(
      McpError,
    );
    expect(upstream.requests.length).toBe(before);
  });

  it("does not let arguments change the upstream origin", async () => {
    const before = upstream.requests.length;
    for (const args of [
      { petId: "1", baseUrl: "http://evil.test" },
      { petId: "1", url: "http://evil.test/pets/1" },
      { petId: "../../admin" },
      { petId: "a/b" },
    ]) {
      const result = await call("showPetById", args);
      expect(result.isError).toBe(true);
      expect(text(result)).toContain("invalid-arguments");
    }
    expect(upstream.requests.length).toBe(before);

    // Values that look like a destination are encoded into the path.
    for (const petId of [
      "http:%2F%2Fevil.test",
      "@evil.test:80",
      "evil.test?x=1#y",
    ]) {
      const result = await call("showPetById", { petId });
      expect(result.isError).toBeFalsy();
    }
    const sent = upstream.requests.slice(before);
    expect(sent).toHaveLength(3);
    for (const r of sent) {
      expect(r.url.startsWith("/v1/pets/")).toBe(true);
      expect(r.headers["host"]).toBe(new URL(upstream.origin).host);
    }
  });

  it("logs to stderr without the credential", async () => {
    // Every call above produced a log line on stderr, not stdout (stdout is
    // the protocol channel; any stray output there would break the client).
    expect(stderr).toContain("serving 2 tool(s) over stdio");
    expect(stderr).toContain('"event":"tool-call"');
    expect(stderr).not.toContain(TOKEN);
  });
});
