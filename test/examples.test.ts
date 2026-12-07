// The configurations under examples/ (see docs/getting-started.md) load and
// work. The pet store example runs against its own mock API; the NWS example
// is only validated here, since CI does not call the live API.
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolResultSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { run, type CliIo } from "../src/cli/run.js";
import type { TransportAdapter } from "../src/transport/index.js";

const EXAMPLES = resolve(__dirname, "../examples");

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (t: string) => void (io.out += t),
    stderr: (t: string) => void (io.err += t),
  };
  return io;
}

function text(result: CallToolResult): string {
  const first = result.content[0];
  return first?.type === "text" ? first.text : "";
}

describe("examples/nws", () => {
  it("validates with exactly the three allowlisted tools", async () => {
    const io = capture();
    const code = await run(
      ["validate", "--config", join(EXAMPLES, "nws/instant-mcp.yaml")],
      io,
      { env: {} },
    );
    expect(io.err).toBe("");
    expect(code).toBe(0);
    expect(io.out).toContain("Tools (3):");
    for (const name of ["point", "gridpoint_forecast", "alerts_active_area"]) {
      expect(io.out).toMatch(new RegExp(`^  ${name} +read +GET `, "m"));
    }
  });
});

describe("examples/petstore", () => {
  const TOKEN = "example-token";
  let mock: ChildProcess;
  let baseUrl: string;
  let client: Client;
  let served: Promise<number>;
  const io = capture();

  beforeAll(async () => {
    mock = spawn(process.execPath, [join(EXAMPLES, "petstore/mock-api.mjs")], {
      env: { PETSTORE_TOKEN: TOKEN, PORT: "0" },
      stdio: ["ignore", "ignore", "pipe"],
    });
    if (mock.stderr === null) throw new Error("mock API has no stderr");
    const [chunk] = (await once(mock.stderr, "data")) as [Buffer];
    const match = /listening on (\S+)/.exec(chunk.toString("utf8"));
    if (match?.[1] === undefined) throw new Error("mock API did not start");
    baseUrl = match[1];

    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    let server: Server | undefined;
    const adapter: TransportAdapter = {
      async serve(s) {
        server = s;
        const closed = new Promise<void>((r) => (s.onclose = () => r()));
        await s.connect(serverSide);
        await closed;
      },
      async close() {
        await server?.close();
      },
    };
    // As in the guide: the token and the mock's address come from the
    // environment, the rest from the example file.
    served = run(
      ["serve", "--config", join(EXAMPLES, "petstore/instant-mcp.yaml")],
      io,
      {
        env: { PETSTORE_TOKEN: TOKEN, INSTANT_MCP_BASE_URL: baseUrl },
        transport: () => adapter,
      },
    );
    client = new Client({ name: "examples-test", version: "0.0.0" });
    await client.connect(clientSide);
  });

  afterAll(async () => {
    await client?.close();
    mock?.kill();
  });

  it("lists the two read operations and hides the write", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "listPets",
      "showPetById",
    ]);
  });

  it("calls the mock API with the token from the environment", async () => {
    const result = (await client.callTool(
      { name: "showPetById", arguments: { petId: "2" } },
      CallToolResultSchema,
    )) as CallToolResult;
    expect(result.isError).toBeFalsy();
    expect(text(result)).toContain("HTTP 200");
    expect(text(result)).toContain('"name":"Tom"');
  });

  it("init finds the description and writes a read-only configuration", async () => {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-examples-"));
    try {
      const out = capture();
      const env = { PETSTORE_TOKEN: TOKEN };
      const code = await run(
        [
          "init",
          baseUrl,
          "--allow-private-network",
          "--token-env",
          "PETSTORE_TOKEN",
          "--out",
          dir,
        ],
        out,
        { env },
      );
      expect(out.err).toContain("1 warning");
      expect(code).toBe(0);
      const config = readFileSync(join(dir, "instant-mcp.yaml"), "utf8");
      expect(config).toContain("type: bearer");
      expect(config).toContain("env: PETSTORE_TOKEN");
      expect(config).toMatch(/^ {2}listPets:/m);
      expect(config).toMatch(/^ {2}# deletePet:/m);
      expect(config).not.toContain(TOKEN);
      expect(out.out + out.err).not.toContain(TOKEN);
      expect(readFileSync(join(dir, "openapi.yaml"))).toEqual(
        readFileSync(join(EXAMPLES, "petstore/openapi.yaml")),
      );

      const checked = capture();
      expect(
        await run(
          ["validate", "--config", join(dir, "instant-mcp.yaml")],
          checked,
          { env },
        ),
      ).toBe(0);
      expect(checked.out).toContain("Tools (4):");
      expect(checked.out).not.toContain("write");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("logs calls to stderr without the token", async () => {
    await client.close();
    expect(await served).toBe(0);
    expect(io.out).toBe("");
    expect(io.err).toContain('"operationId":"showPetById"');
    expect(io.err).not.toContain(TOKEN);
  });
});
