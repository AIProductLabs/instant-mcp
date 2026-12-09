import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { run, type CliIo } from "../src/cli/run.js";
import {
  BYTES_PER_TOKEN,
  DEFAULT_MAX_TOOL_TOKENS,
  toolListSize,
  toolListWarning,
  type ToolListSize,
  type TransportAdapter,
} from "../src/transport/index.js";

const NWS = resolve(__dirname, "../examples/nws/instant-mcp.yaml");
const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");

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

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function petstoreConfig(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-size-"));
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
      "  deletePet: {}",
      "",
    ].join("\n"),
  );
  return path;
}

interface JsonSummary {
  readonly tools: readonly {
    readonly name: string;
    readonly access: string;
    readonly method: string;
    readonly path: string;
    readonly bytes: number;
    readonly approxTokens: number;
  }[];
  readonly modes: readonly {
    readonly mode: string;
    readonly approxTokens: number;
  }[];
  readonly toolList: {
    readonly bytes: number;
    readonly approxTokens: number;
    readonly maxToolTokens: number;
    readonly overLimit: boolean;
  };
  readonly notExposed: readonly { operationId: string; reason: string }[];
}

async function validateJson(
  config: string,
  ...options: string[]
): Promise<{ summary: JsonSummary; err: string }> {
  const io = capture();
  const code = await run(
    ["validate", "--config", config, "--json", ...options],
    io,
    {
      env: {},
    },
  );
  expect(code).toBe(0);
  return { summary: JSON.parse(io.out) as JsonSummary, err: io.err };
}

/** The `tools` array of the `tools/list` result, as `serve` puts it on the wire. */
async function servedTools(config: string): Promise<unknown[]> {
  const sent: unknown[] = [];
  const transport: TransportAdapter = {
    serve: async (server) => {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      const send = serverSide.send.bind(serverSide);
      serverSide.send = (message, options) => {
        sent.push(message);
        return send(message, options);
      };
      await server.connect(serverSide);
      const client = new Client({ name: "test", version: "0" });
      await client.connect(clientSide);
      await client.listTools();
      await client.close();
    },
    close: () => Promise.resolve(),
  };
  const io = capture();
  expect(
    await run(["serve", "--config", config], io, {
      env: {},
      transport: () => transport,
    }),
  ).toBe(0);
  for (const message of sent) {
    const tools = (message as { result?: { tools?: unknown[] } }).result?.tools;
    if (tools !== undefined) return tools;
  }
  throw new Error("no tools/list result was sent");
}

const bytesOf = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value), "utf8");

describe("the size of the tool list", () => {
  it("matches the tools/list payload serve sends for the NWS example", async () => {
    const { summary, err } = await validateJson(NWS);
    expect(err).toBe("");
    const tools = await servedTools(NWS);
    expect(tools).toHaveLength(3);
    expect(summary.tools.map((tool) => tool.bytes)).toEqual(tools.map(bytesOf));
    expect(summary.tools.map((tool) => tool.name)).toEqual(
      tools.map((tool) => (tool as { name: string }).name),
    );
    // The array is the entries, a comma between each, and two brackets.
    expect(summary.toolList.bytes + tools.length + 1).toBe(bytesOf(tools));
  });

  it("estimates tokens from the bytes and totals both columns", async () => {
    const { summary } = await validateJson(NWS);
    for (const tool of summary.tools)
      expect(tool.approxTokens).toBe(Math.ceil(tool.bytes / BYTES_PER_TOKEN));
    const sum = (pick: (tool: JsonSummary["tools"][number]) => number) =>
      summary.tools.reduce((total, tool) => total + pick(tool), 0);
    expect(summary.toolList.bytes).toBe(sum((tool) => tool.bytes));
    expect(summary.toolList.approxTokens).toBe(
      sum((tool) => tool.approxTokens),
    );
    expect(summary.toolList.maxToolTokens).toBe(DEFAULT_MAX_TOOL_TOKENS);
    expect(summary.toolList.overLimit).toBe(false);
  });

  it("counts bytes, not characters", () => {
    const size = toolListSize([
      {
        name: "t",
        description: "é",
        inputSchema: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
      },
    ]);
    const ascii = toolListSize([
      {
        name: "t",
        description: "e",
        inputSchema: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
      },
    ]);
    expect(size.bytes).toBe(ascii.bytes + 1);
  });
});

describe("validate", () => {
  it("prints the size columns and a total, in the same figures as --json", async () => {
    const config = petstoreConfig();
    const { summary } = await validateJson(config);
    const io = capture();
    expect(await run(["validate", "--config", config], io, { env: {} })).toBe(
      0,
    );
    const lines = io.out.split("\n");
    expect(lines).toContainEqual(
      expect.stringMatching(/^Tools \(2\): +bytes {2}approx\. tokens$/),
    );
    for (const tool of summary.tools) {
      expect(lines).toContainEqual(
        expect.stringMatching(
          new RegExp(
            `^  ${tool.name} +read +GET \\S+ +${tool.bytes} +${tool.approxTokens}$`,
          ),
        ),
      );
    }
    expect(lines).toContainEqual(
      expect.stringMatching(
        new RegExp(
          `^ +total +${summary.toolList.bytes} +${summary.toolList.approxTokens}$`,
        ),
      ),
    );
    // Every line of the table ends in the same column.
    const table = lines.slice(
      lines.findIndex((line) => line.startsWith("Tools (")),
      lines.findIndex((line) => /^ +total /.test(line)) + 1,
    );
    expect(new Set(table.map((line) => line.length)).size).toBe(1);
    expect(io.err).not.toContain("tool list");
  });

  it("leaves the other lines as they were", async () => {
    const io = capture();
    const config = petstoreConfig();
    expect(await run(["validate", "--config", config], io, { env: {} })).toBe(
      0,
    );
    expect(
      io.out
        .split("\n")
        .filter((line) => !/\d+ +\d+$|tokens( {2}\(in use\))?$/.test(line)),
    ).toEqual([
      `Configuration: ${config}`,
      "API: Petstore 1.0.0",
      "Description format: OpenAPI 3.0",
      "Upstream: https://api.example.com/v1",
      "",
      "",
      "Not exposed (1):",
      "  deletePet: write operation; set allowWrite: true to expose it",
      "",
      "Tool list by mode (tools.mode):",
      "",
    ]);
  });

  it("reports the rest of the summary in --json", async () => {
    const config = petstoreConfig();
    const io = capture();
    expect(
      await run(["validate", "-c", config, "--json"], io, { env: {} }),
    ).toBe(0);
    expect(JSON.parse(io.out)).toMatchObject({
      configuration: config,
      api: { title: "Petstore", version: "1.0.0", format: "OpenAPI 3.0" },
      upstream: "https://api.example.com/v1",
      tools: [
        {
          name: "listPets",
          operationId: "listPets",
          access: "read",
          method: "GET",
          path: "/pets",
        },
        {
          name: "showPetById",
          access: "read",
          method: "GET",
          path: "/pets/{petId}",
        },
      ],
      notExposed: [{ operationId: "deletePet", reason: "write-not-allowed" }],
    });
  });

  it("prints one document with the errors on stdout with --json when the configuration is invalid", async () => {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-size-"));
    dirs.push(dir);
    const path = join(dir, "config.yaml");
    writeFileSync(path, "version: 2\n");
    const io = capture();
    expect(await run(["validate", "-c", path, "--json"], io)).toBe(1);
    expect(JSON.parse(io.out)).toMatchObject({
      ok: false,
      command: "validate",
      errors: [
        { code: "invalid-config", path: "version" },
        { code: "invalid-config", path: "api" },
        { code: "invalid-config", path: "operations" },
      ],
    });
    expect(io.err).toContain("Invalid configuration");
  });

  it("warns above --max-tool-tokens and names the largest tools", async () => {
    const { summary } = await validateJson(NWS);
    const total = summary.toolList.approxTokens;
    const searchTokens =
      summary.modes.find((m) => m.mode === "search")?.approxTokens ?? 0;
    const largest = [...summary.tools]
      .sort((a, b) => b.approxTokens - a.approxTokens)
      .map((tool) => `${tool.name} (${tool.approxTokens})`);

    const io = capture();
    const code = await run(
      ["validate", "--config", NWS, "--max-tool-tokens", String(total - 1)],
      io,
      { env: {} },
    );
    expect(code).toBe(0);
    expect(io.err).toBe(
      `instant-mcp validate: warning: the tool list takes about ${total} tokens of the agent's context, ` +
        `more than ${total - 1} (--max-tool-tokens). Largest: ${largest.join(", ")}. ` +
        "Remove operations the agent does not need from the allowlist\n" +
        // Three small tools replace three large ones.
        `instant-mcp validate: with tools.mode: search the list would be 3 tool(s), about ${searchTokens} tokens\n`,
    );
    expect(searchTokens).toBeLessThan(total);
    expect(io.out).toContain("Tools (3):");

    const over = await validateJson(
      NWS,
      "--max-tool-tokens",
      String(total - 1),
    );
    expect(over.summary.toolList.overLimit).toBe(true);
    expect(over.err).toContain("warning: the tool list takes about");

    const at = await validateJson(NWS, "--max-tool-tokens", String(total));
    expect(at.summary.toolList.overLimit).toBe(false);
    expect(at.err).toBe("");
  });

  it("names at most three tools, largest first", () => {
    const size: ToolListSize = {
      tools: [
        { name: "a", bytes: 40, approxTokens: 10 },
        { name: "b", bytes: 400, approxTokens: 100 },
        { name: "c", bytes: 80, approxTokens: 20 },
        { name: "d", bytes: 200, approxTokens: 50 },
      ],
      bytes: 720,
      approxTokens: 180,
    };
    expect(toolListWarning(size, 180)).toBeUndefined();
    expect(toolListWarning(size, 100)).toContain(
      "more than 100. Largest: b (100), d (50), c (20). Remove",
    );
  });

  it.each(["0", "-1", "1.5", "many", "", "100000001"])(
    "rejects --max-tool-tokens %j",
    async (value) => {
      const io = capture();
      expect(
        await run(["validate", "-c", NWS, `--max-tool-tokens=${value}`], io),
      ).toBe(2);
      expect(io.err).toContain(
        "--max-tool-tokens must be an integer from 1 to",
      );
    },
  );

  it.each(["--json", "--max-tool-tokens=5"])(
    "accepts %s only for validate",
    async (option) => {
      const io = capture();
      expect(await run(["serve", "-c", NWS, option], io)).toBe(2);
      expect(io.err).toContain("is not valid here");
    },
  );
});
