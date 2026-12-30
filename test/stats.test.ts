// The usage report (specs/054-usage-report): `serve --log-file` writes the
// tool-call lines to a file, and `stats` counts them against the allowlist.
// Nothing here needs outside network access.
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  lockPath,
  LogFileError,
  rotateIfFull,
  RotatingLogFile,
  rotatedPath,
  STALE_LOCK_MS,
} from "../src/cli/log-file.js";
import { run, type CliIo } from "../src/cli/run.js";
import {
  LARGE_RESPONSE_BYTES,
  MAX_DISTINCT_NAMES,
  MAX_EXACT_SAMPLES,
  MEDIAN_RELATIVE_ERROR,
  RunningMedian,
  MAX_LOG_LINE_LENGTH,
  parseLogLine,
  reportLines,
  UsageCollector,
  type UsageReport,
} from "../src/stats/index.js";
import type { TransportAdapter } from "../src/transport/index.js";
import { startServer, type TestServer } from "./executor/helpers.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (t: string) => void (io.out += t),
    stderr: (t: string) => void (io.err += t),
  };
  return io;
}

const dirs: string[] = [];
const servers: TestServer[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-stats-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** A pet store that answers 200 to the list and 404 to pet 9. */
async function petstore(): Promise<TestServer> {
  const server = await startServer((req, res) => {
    const missing = req.url.endsWith("/pets/9");
    res.writeHead(missing ? 404 : 200, { "content-type": "application/json" });
    res.end(missing ? '{"error":"no such pet"}' : '[{"id":1,"name":"Rex"}]');
  });
  servers.push(server);
  return server;
}

function writeConfig(baseUrl: string, more: string[] = []): string {
  const path = join(tempDir(), "instant-mcp.yaml");
  writeFileSync(
    path,
    [
      "version: 1",
      "api:",
      `  openapi: ${JSON.stringify(PETSTORE)}`,
      `  baseUrl: ${baseUrl}`,
      "operations:",
      "  listPets: {}",
      "  showPetById: {}",
      "  petExists: {}",
      "http:",
      "  allowPrivateNetwork: true",
      ...more,
      "",
    ].join("\n"),
  );
  return path;
}

/** Runs `serve` over stdio with an in-memory client in place of the pipe. */
async function session(
  args: string[],
  use: (client: Client) => Promise<void>,
  cwd = tempDir(),
) {
  const io = capture();
  const transport: TransportAdapter = {
    serve: async (mcp) => {
      const client = new Client({ name: "test", version: "0" });
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await mcp.connect(serverSide);
      await client.connect(clientSide);
      await use(client);
      await client.close();
    },
    close: () => Promise.resolve(),
  };
  const code = await run(["serve", ...args], io, {
    env: {},
    cwd,
    transport: () => transport,
  });
  return { code, io };
}

/** The tool-call lines `serve` wrote to stderr, each with its line end. */
function toolCallLines(stderr: string): string[] {
  return stderr
    .split("\n")
    .filter((line) => line.startsWith('{"event":"tool-call"'))
    .map((line) => `${line}\n`);
}

/** What an agent does in the session the acceptance criteria describe. */
async function agentSession(client: Client): Promise<void> {
  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: args }).catch(() => undefined);
  await call("listPets");
  await call("listPets", { limit: 5 });
  await call("showPetById", { petId: "9" });
  await call("listPets", { nope: true });
  await call("searchPets", { q: "rex" });
  await call("searchPets");
  await call("deletePet", { petId: "1" });
}

async function stats(args: string[], cwd?: string) {
  const io = capture();
  const code = await run(["stats", ...args], io, {
    env: {},
    ...(cwd !== undefined && { cwd }),
  });
  return { code, io };
}

function line(fields: Record<string, unknown>): string {
  return JSON.stringify({ event: "tool-call", ...fields });
}

describe("serve --log-file", () => {
  it("writes the lines stderr gets, and stats counts them", async () => {
    const pets = await petstore();
    const config = writeConfig(`${pets.origin}/v1`);
    const log = join(tempDir(), "calls.log");

    const served = await session(
      ["--config", config, "--log-file", log],
      agentSession,
    );
    expect(served.code).toBe(0);
    expect(served.io.err).toContain(`tool calls are also logged to ${log}`);
    const lines = toolCallLines(served.io.err);
    expect(lines).toHaveLength(7);
    // Identical to stderr, and nothing but the tool-call lines.
    expect(readFileSync(log, "utf8")).toBe(lines.join(""));
    if (process.platform !== "win32")
      expect(statSync(log).mode & 0o777).toBe(0o600);

    const { code, io } = await stats(["--config", config, "--log", log]);
    expect(code).toBe(0);
    expect(io.err).toBe("");
    expect(io.out).toContain("(3 allowlisted operation(s))");
    expect(io.out).toContain("(7 line(s), 7 tool call(s))");
    // Calls, OK, HTTP error, invalid arguments, timeout, other.
    expect(io.out).toMatch(/^listPets +3 +2 +0 +1 +0 +0 +\d+ +\d+$/m);
    expect(io.out).toMatch(/^showPetById +1 +0 +1 +0 +0 +0 +\d+ +\d+$/m);
    expect(io.out).toContain("Unused (1, no call in this log): petExists");
    expect(io.out).toContain(
      "Asked for and not exposed (calls): searchPets (2), deletePet (1)",
    );
    expect(io.out).toContain("Suggestions (nothing was changed):");
    expect(io.out).toContain("1 operation(s) were never called: petExists.");
    expect(io.out).toContain("Every call to showPetById ended in an error");

    const json = await stats(["--config", config, "--log", log, "--json"]);
    const report = JSON.parse(json.io.out) as UsageReport & { config: string };
    expect(report.config).toBe(config);
    expect(report.log).toEqual({ files: [log], lines: 7, toolCalls: 7 });
    expect(report.operations.map((op) => [op.operationId, op.calls])).toEqual([
      ["listPets", 3],
      ["showPetById", 1],
    ]);
    expect(report.operations[0]).toMatchObject({
      ok: 2,
      errors: { httpError: 0, invalidArguments: 1, timeout: 0, other: 0 },
      errorCodes: { "invalid-arguments": 1 },
      medianResponseBytes: 23,
    });
    expect(report.unused).toEqual(["petExists"]);
    expect(report.notExposed).toEqual([
      { name: "searchPets", calls: 2 },
      { name: "deletePet", calls: 1 },
    ]);
  });

  it("appends to a file from an earlier start", async () => {
    const pets = await petstore();
    const config = writeConfig(`${pets.origin}/v1`);
    const cwd = tempDir();
    for (let start = 0; start < 2; start += 1)
      await session(
        ["--config", config, "--log-file", "calls.log"],
        async (client) => {
          await client.callTool({ name: "listPets", arguments: {} });
        },
        cwd,
      );
    // A relative path is from the directory the server was started in.
    const text = readFileSync(join(cwd, "calls.log"), "utf8");
    expect(text.split("\n").filter((l) => l !== "")).toHaveLength(2);
  });

  it("rotates at the configured size and loses no line of two files", async () => {
    const pets = await petstore();
    const config = writeConfig(`${pets.origin}/v1`);
    const log = join(tempDir(), "calls.log");
    const served = await session(
      ["--config", config, "--log-file", log, "--log-max-bytes", "1024"],
      async (client) => {
        for (let i = 0; i < 10; i += 1)
          await client.callTool({ name: "listPets", arguments: {} });
      },
    );
    expect(served.io.err).toContain(`moved to ${log}.1 at 1024 bytes`);
    const lines = toolCallLines(served.io.err);
    expect(lines).toHaveLength(10);
    expect(Buffer.byteLength(lines.join(""))).toBeGreaterThan(1024);
    expect(Buffer.byteLength(lines.join(""))).toBeLessThan(2048);

    const current = readFileSync(log, "utf8");
    const previous = readFileSync(rotatedPath(log), "utf8");
    expect(statSync(log).size).toBeLessThanOrEqual(1024);
    expect(statSync(rotatedPath(log)).size).toBeLessThanOrEqual(1024);
    expect(previous + current).toBe(lines.join(""));

    // Both files, oldest first, give the whole session.
    const { io } = await stats([
      "--config",
      config,
      "--log",
      rotatedPath(log),
      "--log",
      log,
    ]);
    expect(io.out).toMatch(/^listPets +10 +10 /m);
  });

  it("does not start when the file cannot be written", async () => {
    const pets = await petstore();
    const config = writeConfig(`${pets.origin}/v1`);
    const log = join(tempDir(), "missing", "calls.log");
    let started = false;
    const { code, io } = await session(
      ["--config", config, "--log-file", log],
      () => {
        started = true;
        return Promise.resolve();
      },
    );
    expect(code).toBe(1);
    expect(started).toBe(false);
    expect(io.err).toContain(
      `cannot write --log-file ${log}: its directory does not exist`,
    );
  });

  it("creates no file when the command stops before serving", async () => {
    const cwd = tempDir();
    const { code } = await session(
      ["--config", join(cwd, "none.yaml"), "--log-file", "calls.log"],
      () => Promise.resolve(),
      cwd,
    );
    expect(code).toBe(1);
    expect(existsSync(join(cwd, "calls.log"))).toBe(false);
  });

  it("checks its options", async () => {
    const usage = async (args: string[], message: string) => {
      const io = capture();
      expect(await run(args, io, { env: {} })).toBe(2);
      expect(io.err).toContain(message);
    };
    const serve = ["serve", "--config", "x.yaml"];
    await usage([...serve, "--log-file", ""], "--log-file must not be empty");
    await usage(
      [...serve, "--log-max-bytes", "4096"],
      "--log-max-bytes is only used with --log-file",
    );
    for (const bad of ["1023", "1073741825", "1e6", "-1"])
      await usage(
        [...serve, "--log-file", "a.log", `--log-max-bytes=${bad}`],
        "--log-max-bytes must be an integer from 1024 to 1073741824",
      );
    await usage(
      ["validate", "--config", "x.yaml", "--log-file", "a.log"],
      "option --log-file is not valid here",
    );
  });
});

describe("RotatingLogFile", () => {
  it("keeps one earlier file and never passes the size", () => {
    const path = join(tempDir(), "calls.log");
    const file = new RotatingLogFile(path, 1024, () => {
      throw new Error("no write should fail");
    });
    const lines = Array.from(
      { length: 40 },
      (_, i) => `${line({ operationId: "listPets", n: i, outcome: "ok" })}\n`,
    );
    for (const text of lines) {
      file.write(text);
      expect(statSync(path).size).toBeLessThanOrEqual(1024);
    }
    const kept =
      readFileSync(rotatedPath(path), "utf8") + readFileSync(path, "utf8");
    // The newest lines, in order, with nothing cut in the middle of a line.
    expect(lines.join("").endsWith(kept)).toBe(true);
    expect(kept.length).toBeGreaterThan(1024);
    expect(existsSync(`${path}.2`)).toBe(false);
  });

  it("writes a line longer than the size on its own", () => {
    const path = join(tempDir(), "calls.log");
    const file = new RotatingLogFile(path, 1024, () => undefined);
    const long = `${"x".repeat(2000)}\n`;
    file.write("first\n");
    file.write(long);
    expect(readFileSync(rotatedPath(path), "utf8")).toBe("first\n");
    expect(readFileSync(path, "utf8")).toBe(long);
  });

  it("shares a file with another writer", () => {
    const path = join(tempDir(), "calls.log");
    const a = new RotatingLogFile(path, 1024, () => undefined);
    const b = new RotatingLogFile(path, 1024, () => undefined);
    for (let i = 0; i < 20; i += 1) (i % 2 === 0 ? a : b).write(`line ${i}\n`);
    expect(readFileSync(path, "utf8").split("\n")).toHaveLength(21);
  });

  it("does not rotate a file another server has just rotated", () => {
    const path = join(tempDir(), "calls.log");
    const full = `${"a".repeat(1020)}\n`;
    writeFileSync(path, full);
    // Two servers see the 1021-byte file as full for their next line. The
    // first rotates it and writes.
    new RotatingLogFile(path, 1024, () => undefined).write("first\n");
    expect(readFileSync(rotatedPath(path), "utf8")).toBe(full);
    // The second acts on what it saw: it must find the new file and keep
    // the full one.
    rotateIfFull(path, 1024, Buffer.byteLength("second\n"));
    new RotatingLogFile(path, 1024, () => undefined).write("second\n");
    expect(readFileSync(rotatedPath(path), "utf8")).toBe(full);
    expect(readFileSync(path, "utf8")).toBe("first\nsecond\n");
    expect(existsSync(lockPath(path))).toBe(false);
  });

  it("writes without rotating while another server rotates", () => {
    const path = join(tempDir(), "calls.log");
    const full = `${"a".repeat(1020)}\n`;
    writeFileSync(path, full);
    writeFileSync(rotatedPath(path), "earlier\n");
    writeFileSync(lockPath(path), "");
    const problems: string[] = [];
    const file = new RotatingLogFile(path, 1024, (r) => problems.push(r));
    file.write("line\n");
    expect(readFileSync(path, "utf8")).toBe(`${full}line\n`);
    expect(readFileSync(rotatedPath(path), "utf8")).toBe("earlier\n");
    // The lock belongs to the other server: it is still there.
    expect(existsSync(lockPath(path))).toBe(true);
    expect(problems).toEqual([]);

    // Released: the next write rotates.
    rmSync(lockPath(path));
    file.write("next\n");
    expect(readFileSync(rotatedPath(path), "utf8")).toBe(`${full}line\n`);
    expect(readFileSync(path, "utf8")).toBe("next\n");
  });

  it("takes over a lock left by a server that was killed", () => {
    const path = join(tempDir(), "calls.log");
    const full = `${"a".repeat(1020)}\n`;
    writeFileSync(path, full);
    writeFileSync(lockPath(path), "");
    const old = new Date(Date.now() - STALE_LOCK_MS - 1000);
    utimesSync(lockPath(path), old, old);
    new RotatingLogFile(path, 1024, () => undefined).write("line\n");
    expect(readFileSync(rotatedPath(path), "utf8")).toBe(full);
    expect(readFileSync(path, "utf8")).toBe("line\n");
    expect(existsSync(lockPath(path))).toBe(false);
  });

  it("refuses a path it cannot append to", () => {
    const dir = tempDir();
    expect(() => new RotatingLogFile(dir, 1024, () => undefined)).toThrow(
      LogFileError,
    );
    expect(() => new RotatingLogFile(dir, 1024, () => undefined)).toThrow(
      "the path is a directory",
    );
  });

  it("reports a failed write once and goes on", () => {
    const path = join(tempDir(), "logs", "calls.log");
    const reasons: string[] = [];
    expect(() => new RotatingLogFile(path, 1024, () => undefined)).toThrow(
      "its directory does not exist",
    );
    const other = tempDir();
    const file = new RotatingLogFile(join(other, "calls.log"), 1024, (r) =>
      reasons.push(r),
    );
    rmSync(other, { recursive: true, force: true });
    file.write("a\n");
    file.write("b\n");
    expect(reasons).toEqual(["its directory does not exist"]);
  });
});

describe("parseLogLine", () => {
  it("reads a tool-call line, with or without something before it", () => {
    const text = line({
      operationId: "listPets",
      durationMs: 12,
      method: "GET",
      path: "/v1/pets",
      status: 200,
      outcome: "ok",
      responseBytes: 23,
      truncated: false,
    });
    const expected = {
      operationId: "listPets",
      outcome: "ok",
      durationMs: 12,
      responseBytes: 23,
    };
    expect(parseLogLine(text)).toEqual(expected);
    expect(
      parseLogLine(`2026-12-08T10:00:00.000Z [pets] [info] ${text}`),
    ).toEqual(expected);
  });

  it("skips everything else", () => {
    for (const text of [
      "",
      "instant-mcp serve: serving 3 tool(s) over stdio",
      '{"event":"other","operationId":"listPets","outcome":"ok"}',
      '{"event":"tool-call","operationId":"listPets","outcome":"ok"',
      '{"event":"tool-call","operationId":"listPets","outcome":"maybe"}',
      '{"event":"tool-call","operationId":"listPets"}',
      '{"event":"tool-call","outcome":"ok"}',
      '{"event":"tool-call","operationId":7,"outcome":"ok"}',
      `${line({ operationId: "listPets", outcome: "ok" })} trailing`,
      line({ operationId: "a".repeat(MAX_LOG_LINE_LENGTH), outcome: "ok" }),
    ])
      expect(parseLogLine(text)).toBeUndefined();
  });

  it("keeps names printable and numbers plausible", () => {
    expect(
      parseLogLine(
        line({
          tool: `evil\u001b[31m‮name${"x".repeat(300)}`,
          outcome: "rejected",
          errorCode: "unknown-tool",
          durationMs: -4,
          responseBytes: "many",
        }),
      ),
    ).toEqual({
      tool: `evil[31mname${"x".repeat(107)}…`,
      outcome: "rejected",
      errorCode: "unknown-tool",
    });
  });
});

describe("UsageCollector", () => {
  const operations = [
    { operationId: "listPets", shaped: false },
    { operationId: "showPetById", shaped: true },
    { operationId: "petExists", shaped: false },
  ];

  function collect(lines: string[], search: string[] = []): UsageReport {
    const collector = new UsageCollector(operations, search);
    for (const text of lines) collector.add(text);
    return collector.report();
  }

  it("counts errors by kind and takes medians", () => {
    const report = collect([
      line({
        operationId: "listPets",
        outcome: "ok",
        durationMs: 10,
        responseBytes: 100,
      }),
      line({
        operationId: "listPets",
        outcome: "ok",
        durationMs: 30,
        responseBytes: 300,
      }),
      line({
        operationId: "listPets",
        outcome: "ok",
        durationMs: 20,
        responseBytes: 200,
        returnedBytes: 50,
      }),
      line({
        operationId: "listPets",
        outcome: "http-error",
        status: 500,
        durationMs: 40,
        responseBytes: 400,
      }),
      line({
        operationId: "listPets",
        outcome: "rejected",
        errorCode: "invalid-arguments",
        durationMs: 0,
      }),
      line({
        operationId: "listPets",
        outcome: "failed",
        errorCode: "timeout",
        durationMs: 1000,
      }),
      line({
        operationId: "listPets",
        outcome: "failed",
        errorCode: "network",
        durationMs: 5,
      }),
      line({
        operationId: "listPets",
        outcome: "failed",
        errorCode: "request-rejected",
        durationMs: 0,
      }),
      "not a log line",
    ]);
    expect(report.log).toEqual({ lines: 9, toolCalls: 8 });
    expect(report.operations).toEqual([
      {
        operationId: "listPets",
        calls: 8,
        ok: 3,
        errors: {
          httpError: 1,
          toolError: 0,
          graphqlError: 0,
          soapFault: 0,
          invalidArguments: 1,
          timeout: 1,
          callLimit: 0,
          other: 2,
        },
        errorCodes: {
          "invalid-arguments": 1,
          timeout: 1,
          network: 1,
          "request-rejected": 1,
        },
        medianDurationMs: 15,
        medianResponseBytes: 250,
        medianReturnedBytes: 200,
      },
    ]);
    expect(report.unused).toEqual(["showPetById", "petExists"]);
    const text = reportLines(report, "/c.yaml", ["/a.log"]).join("\n");
    expect(text).toContain(
      "Other errors of listPets: network (1), request-rejected (1)",
    );
  });

  it("matches an operation by its id as logged, whatever its length or spacing", () => {
    const long = "o".repeat(512);
    const spaced = "list  all\tpets";
    const collector = new UsageCollector([
      { operationId: long, shaped: false },
      { operationId: spaced, shaped: false },
      { operationId: "o".repeat(120), shaped: false },
    ]);
    collector.add(line({ operationId: long, outcome: "ok", durationMs: 3 }));
    collector.add(line({ operationId: spaced, outcome: "ok", durationMs: 4 }));
    const report = collector.report();
    expect(report.operations.map((op) => [op.operationId, op.calls])).toEqual([
      [spaced, 1],
      [long, 1],
    ]);
    // The id that the long one would be cut to is another operation.
    expect(report.unused).toEqual(["o".repeat(120)]);
    expect(report.notInConfiguration).toEqual([]);
    // Longer than any operationId the loader accepts: not a call to count.
    expect(
      parseLogLine(line({ operationId: "o".repeat(513), outcome: "ok" })),
    ).toBeUndefined();
  });

  it("prints a name from the log safely, and matches a code as logged", () => {
    const report = collect([
      line({
        operationId: `old\u001b[31m  ${"x".repeat(300)}`,
        outcome: "ok",
        durationMs: 5,
        responseBytes: 9,
      }),
      line({
        operationId: "listPets",
        outcome: "failed",
        errorCode: "time\u200bout",
      }),
      line({
        operationId: "listPets",
        outcome: "failed",
        errorCode: "timeout",
      }),
      line({
        operationId: "listPets",
        outcome: "failed",
        errorCode: "__proto__",
      }),
      line({
        operationId: "listPets",
        outcome: "failed",
        errorCode: "c".repeat(41),
      }),
    ]);
    // Counts only, and no medians, for an operation that is not allowlisted.
    expect(report.notInConfiguration).toEqual([
      {
        operationId: `old[31m ${"x".repeat(111)}\u2026`,
        calls: 1,
        ok: 1,
        errors: {
          httpError: 0,
          toolError: 0,
          graphqlError: 0,
          soapFault: 0,
          invalidArguments: 0,
          timeout: 0,
          callLimit: 0,
          other: 0,
        },
        errorCodes: {},
      },
    ]);
    // Only the code the server writes is a timeout; both print the same.
    expect(report.operations[0]?.errors).toEqual({
      httpError: 0,
      toolError: 0,
      graphqlError: 0,
      soapFault: 0,
      invalidArguments: 0,
      timeout: 1,
      callLimit: 0,
      other: 3,
    });
    expect(Object.entries(report.operations[0]?.errorCodes ?? {})).toEqual([
      ["timeout", 2],
      ["__proto__", 1],
    ]);
  });

  it("lists operations the configuration no longer has", () => {
    const report = collect([
      line({ operationId: "oldOperation", outcome: "ok", durationMs: 1 }),
      line({ operationId: "oldOperation", outcome: "ok", durationMs: 1 }),
    ]);
    expect(report.operations).toEqual([]);
    expect(
      report.notInConfiguration.map((op) => [op.operationId, op.calls]),
    ).toEqual([["oldOperation", 2]]);
    const text = reportLines(report, "/c.yaml", ["/a.log"]).join("\n");
    expect(text).toContain("No allowlisted operation was called.");
    expect(text).toContain(
      "In the log and not in this configuration (calls): oldOperation (2)",
    );
  });

  it("counts the search tools apart from names that are not tools", () => {
    const lines = [
      line({ tool: "search_operations", outcome: "ok", durationMs: 1 }),
      line({
        tool: "search_operations",
        outcome: "rejected",
        errorCode: "invalid-arguments",
        durationMs: 0,
      }),
      line({ tool: "describe_operation", outcome: "ok", durationMs: 1 }),
      line({
        tool: "deletePet",
        outcome: "rejected",
        errorCode: "unknown-tool",
        durationMs: 0,
      }),
    ];
    const search = collect(lines, [
      "search_operations",
      "describe_operation",
      "call_operation",
    ]);
    expect(search.searchTools).toEqual([
      { tool: "search_operations", calls: 2, invalidArguments: 1 },
      { tool: "describe_operation", calls: 1, invalidArguments: 0 },
    ]);
    expect(search.notExposed).toEqual([{ name: "deletePet", calls: 1 }]);
    expect(reportLines(search, "/c.yaml", ["/a.log"]).join("\n")).toContain(
      "Search mode (calls): search_operations (2, 1 with invalid arguments), describe_operation (1)",
    );
    // Without search mode they are names the server does not have.
    expect(collect(lines).searchTools).toEqual([]);
    expect(collect(lines).notExposed).toHaveLength(3);
  });

  it("suggests shaping a large response, and says when one is still large", () => {
    const big = LARGE_RESPONSE_BYTES;
    const report = collect([
      line({ operationId: "listPets", outcome: "ok", responseBytes: big }),
      line({
        operationId: "showPetById",
        outcome: "ok",
        responseBytes: 4 * big,
        returnedBytes: 2 * big,
      }),
      line({ operationId: "petExists", outcome: "ok", responseBytes: big - 1 }),
    ]);
    expect(report.suggestions).toEqual([
      "listPets gives the agent about 8.0 KB per call (median). A response section can keep only the fields the agent needs: see docs/how-to/shape-a-response.md.",
      "showPetById still gives the agent about 16.0 KB per call (median) after its response section. Fewer select paths, or maxBytes, would make it smaller.",
    ]);
    // A response a section already made small earns nothing.
    expect(
      collect([
        line({
          operationId: "showPetById",
          outcome: "ok",
          responseBytes: 4 * big,
          returnedBytes: 100,
        }),
        line({ operationId: "listPets", outcome: "ok" }),
        line({ operationId: "petExists", outcome: "ok" }),
      ]).suggestions,
    ).toEqual([]);
  });

  it("suggests nothing from a log without a call", () => {
    const report = collect(["instant-mcp serve: serving 3 tool(s) over stdio"]);
    expect(report.unused).toHaveLength(3);
    expect(report.suggestions).toEqual([]);
    const text = reportLines(report, "/c.yaml", ["/a.log"]).join("\n");
    expect(text).not.toContain("Suggestions");
  });

  it("says so when every operation was used", () => {
    const report = collect(
      operations.map((op) =>
        line({ operationId: op.operationId, outcome: "ok" }),
      ),
    );
    expect(reportLines(report, "/c.yaml", ["/a.log"]).join("\n")).toContain(
      "Unused: none. Every allowlisted operation was called.",
    );
  });

  it("bounds the names it keeps from a log", () => {
    const lines: string[] = [];
    for (let i = 0; i < MAX_DISTINCT_NAMES + 5; i += 1) {
      lines.push(
        line({ tool: `t${i}`, outcome: "rejected", errorCode: "unknown-tool" }),
      );
      lines.push(line({ operationId: `o${i}`, outcome: "ok" }));
    }
    lines.push(
      line({ tool: "t0", outcome: "rejected", errorCode: "unknown-tool" }),
    );
    lines.push(line({ operationId: "o0", outcome: "ok" }));
    const report = collect(lines);
    expect(report.notExposed).toHaveLength(MAX_DISTINCT_NAMES);
    expect(report.notExposed[0]).toEqual({ name: "t0", calls: 2 });
    expect(report.notExposedOverflow).toBe(5);
    expect(report.notInConfiguration).toHaveLength(MAX_DISTINCT_NAMES);
    expect(report.notInConfigurationOverflow).toBe(5);
    const text = reportLines(report, "/c.yaml", ["/a.log"]).join("\n");
    expect(text).toContain(
      `and ${MAX_DISTINCT_NAMES - 20} more, and 5 call(s) to other names`,
    );
  });
});

describe("RunningMedian", () => {
  function medianOf(values: number[]): number | undefined {
    const running = new RunningMedian();
    for (const value of values) running.add(value);
    return running.median();
  }

  it("is exact up to the samples it keeps", () => {
    expect(medianOf([])).toBeUndefined();
    expect(medianOf([7])).toBe(7);
    expect(medianOf([1, 9])).toBe(5);
    expect(medianOf([5, 1, 3])).toBe(3);
    const values = Array.from(
      { length: MAX_EXACT_SAMPLES },
      (_, i) => (i * 7919) % 100_003,
    );
    const sorted = [...values].sort((a, b) => a - b);
    const middle = sorted.length / 2;
    expect(medianOf(values)).toBe(
      Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2),
    );
  });

  it("stays within its error past that, whatever the values", () => {
    for (const scale of [1, 250, 13_000, 5_000_000_000]) {
      const values = Array.from(
        { length: 50_001 },
        (_, i) => ((i * 7919) % 50_001) * scale,
      );
      const truth = 25_000 * scale;
      const got = medianOf(values) ?? NaN;
      expect(Math.abs(got - truth)).toBeLessThanOrEqual(
        truth * MEDIAN_RELATIVE_ERROR + 1,
      );
    }
    // An even count takes the mean of the two middle values, as the exact
    // median does, also when they are far apart.
    const halves = (low: number, high: number, each: number) => [
      ...new Array<number>(each).fill(low),
      ...new Array<number>(each).fill(high),
    ];
    expect(medianOf(halves(0, 20_000, 2))).toBe(10_000);
    for (const [low, high] of [
      [0, 20_000],
      [100, 900_000],
      [7, 7],
    ] as const) {
      const truth = (low + high) / 2;
      const got = medianOf(halves(low, high, 2_500)) ?? NaN;
      expect(Math.abs(got - truth)).toBeLessThanOrEqual(
        truth * MEDIAN_RELATIVE_ERROR + 1,
      );
    }
    // One more of the low value, and the count is odd: the low value.
    expect(medianOf([0, ...halves(0, 20_000, 2_500)])).toBe(0);
    expect(medianOf(new Array<number>(10_000).fill(0))).toBe(0);
    expect(medianOf(new Array<number>(10_000).fill(1))).toBe(1);
    expect(
      medianOf([
        ...new Array<number>(6_000).fill(0),
        ...new Array<number>(5_000).fill(900),
      ]),
    ).toBe(0);
    // A value no size or duration has is counted, not kept as it is.
    expect(medianOf(new Array<number>(5_000).fill(1e300))).toBeGreaterThan(
      Number.MAX_SAFE_INTEGER * 0.98,
    );
  });

  it("counts half a million calls of one operation within its error", () => {
    const collector = new UsageCollector([
      { operationId: "listPets", shaped: false },
    ]);
    const durations: number[] = [];
    const sizes: number[] = [];
    let fed = 0;
    const feed = (calls: number) => {
      for (const end = fed + calls; fed < end; fed += 1)
        collector.add(
          `{"event":"tool-call","operationId":"listPets","outcome":"ok","durationMs":${fed % 9000},"responseBytes":${(fed * 31) % 2_000_000}}`,
        );
    };
    // Heap use is not asserted: without a forced collection it is noise.
    // The bound is that no array of samples exists past MAX_EXACT_SAMPLES.
    feed(500_000);

    for (let i = 0; i < fed; i += 1) {
      durations.push(i % 9000);
      sizes.push((i * 31) % 2_000_000);
    }
    // 500,000 values: the mean of the two middle ones.
    const middle = (values: number[]) => {
      values.sort((a, b) => a - b);
      const upper = values.length / 2;
      return ((values[upper - 1] ?? NaN) + (values[upper] ?? NaN)) / 2;
    };
    const [op] = collector.report().operations;
    expect(op?.calls).toBe(500_000);
    for (const [got, truth] of [
      [op?.medianDurationMs, middle(durations)],
      [op?.medianResponseBytes, middle(sizes)],
      [op?.medianReturnedBytes, middle(sizes)],
    ] as const)
      expect(Math.abs((got ?? NaN) - truth)).toBeLessThanOrEqual(
        truth * MEDIAN_RELATIVE_ERROR + 1,
      );
  });
});

describe("stats", () => {
  it("reads a log from another machine: no document, no credential, no connection", async () => {
    const dir = tempDir();
    // The OpenAPI document and the credential's variable are not here.
    writeFileSync(
      join(dir, "instant-mcp.yaml"),
      [
        "version: 1",
        "api:",
        "  openapi: ./not-on-this-machine.yaml",
        "  baseUrl: https://api.example.com/v1",
        "operations:",
        "  listPets: {}",
        "  showPetById:",
        "    response:",
        "      select: [name]",
        "credentials:",
        "  type: bearer",
        "  env: PETSTORE_TOKEN",
        "tools:",
        "  mode: search",
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "calls.log"),
      [
        "instant-mcp serve: serving 3 tool(s) over stdio (search mode: 2 operation(s) through call_operation)",
        line({ tool: "search_operations", outcome: "ok", durationMs: 1 }),
        line({
          operationId: "listPets",
          outcome: "ok",
          durationMs: 7,
          responseBytes: 40,
        }),
        "x".repeat(3 * MAX_LOG_LINE_LENGTH),
        // No line end after the last line, and Windows line ends before it.
        line({
          operationId: "listPets",
          outcome: "failed",
          errorCode: "timeout",
          durationMs: 9,
        }),
      ].join("\r\n"),
    );
    const connect = vi.spyOn(net.Socket.prototype, "connect");
    const lookup = vi.spyOn(globalThis, "fetch");

    const { code, io } = await stats(
      ["--config", "instant-mcp.yaml", "--log", "calls.log"],
      dir,
    );
    expect(io.err).toBe("");
    expect(code).toBe(0);
    expect(io.out).toContain("(5 line(s), 3 tool call(s))");
    expect(io.out).toMatch(/^listPets +2 +1 +0 +0 +1 +0 +8 +40$/m);
    expect(io.out).toContain("Unused (1, no call in this log): showPetById");
    expect(io.out).toContain("Search mode (calls): search_operations (1)");
    expect(connect).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
    // The configuration is read, never written.
    expect(readFileSync(join(dir, "instant-mcp.yaml"), "utf8")).toContain(
      "showPetById:",
    );
  });

  it("fails on a log or a configuration it cannot read", async () => {
    const config = writeConfig("https://api.example.com/v1");
    const missing = join(tempDir(), "none.log");
    const noLog = await stats(["--config", config, "--log", missing]);
    expect(noLog.code).toBe(1);
    expect(noLog.io.out).toBe("");
    expect(noLog.io.err).toBe(
      `instant-mcp stats: cannot read the log ${missing}: file not found\n`,
    );
    const directory = await stats(["--config", config, "--log", tempDir()]);
    expect(directory.code).toBe(1);
    expect(directory.io.err).toContain("path is a directory");

    const noConfig = await stats([
      "--config",
      join(tempDir(), "none.yaml"),
      "--log",
      missing,
    ]);
    expect(noConfig.code).toBe(1);
    expect(noConfig.io.err).toContain("file not found");
  });

  it("checks its arguments", async () => {
    const usage = async (args: string[], message: string) => {
      const { code, io } = await stats(args);
      expect(code).toBe(2);
      expect(io.err).toContain(message);
    };
    await usage(["--log", "a.log"], "--config is required");
    await usage(["--config", "x.yaml"], "--log is required");
    await usage(["--config", "x.yaml", "--log", ""], "--log must not be empty");
    await usage(
      ["--config", "x.yaml", "--log", "a.log", "--log-file", "b.log"],
      "option --log-file is not valid here",
    );
    const help = capture();
    expect(await run(["stats", "--help"], help)).toBe(0);
    expect(help.out).toContain("Usage: instant-mcp stats --config <path>");
  });
});
