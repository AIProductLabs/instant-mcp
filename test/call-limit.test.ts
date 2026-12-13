// `http.maxCallsPerMinute` through `serve` (specs/219-call-limit): stdio and
// HTTP, direct and search mode, the log, `stats`, and the configuration.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run, type CliDeps, type CliIo } from "../src/cli/run.js";
import type { UsageReport } from "../src/stats/index.js";
import { startServer, type TestServer } from "./executor/helpers.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");

let dir: string;
let api: TestServer;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "instant-mcp-call-limit-"));
  api = await startServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("[]");
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await api.close();
  rmSync(dir, { recursive: true, force: true });
});

function writeConfig(limit: unknown, more: object = {}): string {
  const path = join(dir, "instant-mcp.json");
  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      api: { openapi: PETSTORE, baseUrl: api.origin },
      operations: { listPets: {}, showPetById: {} },
      http: {
        allowPrivateNetwork: true,
        ...(limit !== undefined && { maxCallsPerMinute: limit }),
      },
      ...more,
    }),
  );
  return path;
}

async function cli(args: string[], deps: CliDeps = {}) {
  const io = { out: "", err: "" };
  const sink: CliIo = {
    stdout: (text) => void (io.out += text),
    stderr: (text) => void (io.err += text),
  };
  const code = await run(args, sink, { env: {}, cwd: dir, ...deps });
  return { code, ...io };
}

/** `serve` over stdio, with an in-memory client in place of the pipe. */
const overStdio = (args: string[], use: (client: Client) => Promise<void>) =>
  cli(["serve", ...args], {
    transport: () => ({
      serve: async (mcp) => {
        const client = new Client({ name: "test", version: "0" });
        const [a, b] = InMemoryTransport.createLinkedPair();
        await mcp.connect(b);
        await client.connect(a);
        await use(client);
        await client.close();
      },
      close: () => Promise.resolve(),
    }),
  });

const LIMIT =
  /^Error \(call-limit\): the limit of 3 calls per minute \(http\.maxCallsPerMinute\) is reached; try again in (\d+) seconds$/;

type Called = Awaited<ReturnType<Client["callTool"]>>;
const textOf = (result: Called) =>
  (result.content as { text: string }[])[0]?.text ?? "";
const list = (client: Client) =>
  client.callTool({ name: "listPets", arguments: {} });

describe("http.maxCallsPerMinute", () => {
  it("over stdio: refuses the fourth call, says when to try again, and works then", async () => {
    let skipped = 0;
    const real = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => real() + skipped);
    const log = join(dir, "calls.log");
    const config = writeConfig(3);

    const { code } = await overStdio(
      ["--config", config, "--log-file", log],
      async (client) => {
        // Neither of these sends a request, so neither counts.
        await client.listTools();
        const invalid = await client.callTool({
          name: "listPets",
          arguments: { nope: 1 },
        });
        expect(textOf(invalid)).toContain("invalid-arguments");

        for (let i = 0; i < 3; i++)
          expect((await list(client)).isError).toBeUndefined();
        const refused = await list(client);
        expect(refused.isError).toBe(true);
        const seconds = Number(LIMIT.exec(textOf(refused))?.[1]);
        expect(seconds).toBeGreaterThan(50);
        expect(seconds).toBeLessThanOrEqual(60);
        expect(api.requests).toHaveLength(3);

        skipped += seconds * 1000;
        expect((await list(client)).isError).toBeUndefined();
        expect(api.requests).toHaveLength(4);
      },
    );
    expect(code).toBe(0);

    const stats = ["stats", "--config", config, "--log", log];
    const text = await cli(stats);
    expect(text.out).toMatch(/Timeout {2}Call limit {2}Other error/);
    expect(text.out).not.toContain("Other errors of");
    const report = JSON.parse(
      (await cli([...stats, "--json"])).out,
    ) as UsageReport;
    expect(report.operations[0]).toMatchObject({
      calls: 6,
      ok: 4,
      errors: { invalidArguments: 1, callLimit: 1, other: 0 },
      errorCodes: { "call-limit": 1 },
    });
  });

  it("over HTTP: calls of several clients at the same moment share the limit", async () => {
    const io = { err: "" };
    const stop = new AbortController();
    const exit = run(
      ["serve", "--config", writeConfig(3), "--transport", "http"].concat([
        "--port",
        "0",
      ]),
      { stdout: () => undefined, stderr: (text) => void (io.err += text) },
      { env: {}, signal: stop.signal },
    );
    try {
      const listening = /over http at (\S+)\n/;
      await expect.poll(() => listening.test(io.err)).toBe(true);
      const url = new URL(listening.exec(io.err)?.[1] ?? "");
      const clients = await Promise.all(
        [1, 2].map(async () => {
          const client = new Client({ name: "test", version: "0" });
          await client.connect(new StreamableHTTPClientTransport(url));
          return client;
        }),
      );
      const results = await Promise.all(
        clients.flatMap((client) => [1, 2, 3, 4, 5].map(() => list(client))),
      );
      expect(results.filter((r) => r.isError !== true)).toHaveLength(3);
      expect(results.filter((r) => LIMIT.test(textOf(r)))).toHaveLength(7);
      expect(api.requests).toHaveLength(3);
      // The clients are still connected.
      expect((await clients[0]?.listTools())?.tools).toHaveLength(2);
      await Promise.all(clients.map((client) => client.close()));
      expect(io.err).toMatch(
        /"operationId":"listPets".*"outcome":"rejected","errorCode":"call-limit"/,
      );
    } finally {
      stop.abort();
      await exit;
    }
  });

  it("in search mode: counts call_operation, and not the other two", async () => {
    const config = writeConfig(3, { tools: { mode: "search" } });
    await overStdio(["--config", config], async (client) => {
      const call = (name: string, args: Record<string, unknown>) =>
        client.callTool({ name, arguments: args });
      for (let i = 0; i < 4; i++) {
        await call("search_operations", { query: "pets" });
        await call("describe_operation", { operation: "listPets" });
      }
      const pets = () =>
        call("call_operation", { operation: "listPets", arguments: {} });
      for (let i = 0; i < 3; i++)
        expect((await pets()).isError).toBeUndefined();
      expect(textOf(await pets())).toMatch(LIMIT);
      expect(
        (await call("search_operations", { query: "pets" })).isError,
      ).toBeUndefined();
    });
    expect(api.requests).toHaveLength(3);
  });

  it("is no limit when it is not set", async () => {
    await overStdio(["--config", writeConfig(undefined)], async (client) => {
      for (let i = 0; i < 80; i++)
        expect((await list(client)).isError).toBeUndefined();
    });
    expect(api.requests).toHaveLength(80);
  });

  it.each([
    [0, "must be greater than 0"],
    [-1, "must be greater than 0"],
    [1.5, "must be an integer"],
    ["60", "must be a number"],
    [null, "must be a number"],
    [10_001, "must be at most 10000 calls"],
  ])("of %j stops the start and names the field", async (value, message) => {
    const { code, err } = await cli(["serve", "--config", writeConfig(value)]);
    expect(code).not.toBe(0);
    expect(err).toContain(`http.maxCallsPerMinute: ${message}`);
  });

  it("is refused by env --config, which could not state it", async () => {
    const result = await cli(["env", "--config", writeConfig(3)]);
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).toContain("http.maxCallsPerMinute: no variable states");
  });
});
