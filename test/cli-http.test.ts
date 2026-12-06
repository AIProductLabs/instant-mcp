// `instant-mcp serve --transport http`: options, precedence, the
// loopback-only rule, logging, and shutdown. Runs the CLI in process.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run, type CliDeps, type CliIo } from "../src/cli/run.js";
import { startServer, type TestServer } from "./executor/helpers.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");
const TOKEN = "cli-http-secret-41c9";

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (text: string) => void (io.out += text),
    stderr: (text: string) => void (io.err += text),
  };
  return io;
}

const dirs: string[] = [];
function writeConfig(extra = "", baseUrl = "https://api.example.com/v1") {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-cli-http-"));
  dirs.push(dir);
  const path = join(dir, "config.yaml");
  writeFileSync(
    path,
    [
      "version: 1",
      "api:",
      `  openapi: ${JSON.stringify(PETSTORE)}`,
      `  baseUrl: ${baseUrl}`,
      "operations:",
      "  listPets:",
      "  showPetById: {}",
      "credentials:",
      "  type: bearer",
      "  env: CLI_HTTP_TOKEN",
      "http:",
      "  allowPrivateNetwork: true",
      extra,
      "",
    ].join("\n"),
  );
  return path;
}

const ENV = { CLI_HTTP_TOKEN: TOKEN };
let upstream: TestServer | undefined;

afterEach(async () => {
  await upstream?.close();
  upstream = undefined;
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** Start `serve` over HTTP and wait until it is listening. */
async function serving(args: string[], deps: CliDeps = {}) {
  const io = capture();
  const stop = new AbortController();
  const exit = run(["serve", ...args], io, {
    env: ENV,
    ...deps,
    signal: stop.signal,
  });
  const listening = /over http at (\S+)\n/;
  await expect
    .poll(() => listening.test(io.err), { timeout: 5_000 })
    .toBe(true);
  const url = listening.exec(io.err)?.[1] ?? "";
  return { io, url, origin: new URL(url).origin, stop, exit };
}

describe("serve --transport http: options", () => {
  it.each([
    [["--transport", "sse"], "--transport must be stdio or http"],
    [["--transport", "http", "--port", "65536"], "--port must be an integer"],
    [["--transport", "http", "--port", "http"], "--port must be an integer"],
    [["--transport", "http", "--host", ""], "--host must not be empty"],
    [["--port", "3000"], "--port is only used with --transport http"],
    [["--host", "127.0.0.1"], "--host is only used with --transport http"],
  ])("rejects %j", async (args, message) => {
    const io = capture();
    const code = await run(["serve", "--config", writeConfig(), ...args], io, {
      env: ENV,
      transport: () => {
        throw new Error("must not start");
      },
    });
    expect(code).toBe(2);
    expect(io.err).toContain(message);
  });

  it("does not accept the serve options on validate", async () => {
    const io = capture();
    const code = await run(
      ["validate", "--config", writeConfig(), "--transport", "http"],
      io,
      { env: ENV },
    );
    expect(code).toBe(2);
    expect(io.err).toContain("--transport is not valid here");
  });

  it("rejects a PORT that is not a port", async () => {
    const io = capture();
    const code = await run(
      ["serve", "--config", writeConfig(), "--transport", "http"],
      io,
      { env: { ...ENV, PORT: "not-a-port" } },
    );
    expect(code).toBe(1);
    expect(io.err).toContain("PORT must be an integer from 0 to 65535");
  });

  it("ignores PORT over stdio", async () => {
    const io = capture();
    const code = await run(["serve", "--config", writeConfig()], io, {
      env: { ...ENV, PORT: "not-a-port" },
      transport: () => ({
        serve: () => Promise.resolve(),
        close: () => Promise.resolve(),
      }),
    });
    expect(code).toBe(0);
    expect(io.err).toContain("over stdio");
  });
});

describe("serve --transport http: loopback-only rule", () => {
  it.each([
    ["--host 0.0.0.0", ["--transport", "http", "--host", "0.0.0.0"], ""],
    ["--host ::", ["--transport", "http", "--host", "::"], ""],
    [
      "server.host",
      [],
      'server:\n  transport: http\n  host: "0.0.0.0"\n  port: 0',
    ],
  ])("exits 1 for %s and names the rule", async (_name, args, extra) => {
    const io = capture();
    const code = await run(
      ["serve", "--config", writeConfig(extra), ...args],
      io,
      { env: ENV },
    );
    expect(code).toBe(1);
    expect(io.err).toContain("refusing to listen on");
    expect(io.err).toContain("without inbound authentication");
    expect(io.err).toContain("loopback address");
    expect(io.err).not.toContain("serving");
    expect(io.out).toBe("");
  });
});

describe("serve --transport http: serving", () => {
  it("serves /mcp and /healthz, logs the request id, and stops on a signal", async () => {
    upstream = await startServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end('{"id":1}');
    });
    const { io, url, origin, stop, exit } = await serving([
      "--config",
      writeConfig("", `${upstream.origin}/v1`),
      "--transport",
      "http",
      "--port",
      "0",
    ]);
    expect(io.err).toContain(
      "serving 2 tool(s) over http at http://127.0.0.1:",
    );

    const health = await fetch(`${origin}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: "ok", tools: 2 });
    expect(upstream.requests).toHaveLength(0);

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: "Bearer inbound-header-value",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "showPetById",
          arguments: { petId: "1" },
          _meta: { note: "body-value-77" },
        },
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("HTTP 200");
    expect(upstream.requests[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);

    const line = io.err.split("\n").find((l) => l.startsWith("{"));
    expect(JSON.parse(line ?? "{}")).toMatchObject({
      event: "tool-call",
      operationId: "showPetById",
      outcome: "ok",
      requestId: res.headers.get("x-request-id"),
    });
    // No headers, bodies or credentials in the log.
    expect(io.err).not.toContain(TOKEN);
    expect(io.err).not.toContain("inbound-header-value");
    expect(io.err).not.toContain("body-value-77");

    stop.abort();
    expect(await exit).toBe(0);
    expect(io.err).toContain("shutting down");
    expect(io.out).toBe("");
    await expect(fetch(`${origin}/healthz`)).rejects.toThrow();
  });

  it("reads transport, host and port from the server section", async () => {
    const { io, origin, stop, exit } = await serving([
      "--config",
      writeConfig("server:\n  transport: http\n  host: localhost\n  port: 0"),
    ]);
    expect(io.err).toContain("over http at");
    expect((await fetch(`${origin}/healthz`)).status).toBe(200);
    stop.abort();
    expect(await exit).toBe(0);
  });

  it("prefers --port to PORT, and PORT to server.port", async () => {
    // Port 1 cannot be bound without privileges, so it must be overridden.
    const config = writeConfig("server:\n  transport: http\n  port: 1");
    const fromEnv = await serving(["--config", config], {
      env: { ...ENV, PORT: "0" },
    });
    fromEnv.stop.abort();
    expect(await fromEnv.exit).toBe(0);

    const fromFlag = await serving(["--config", config, "--port", "0"], {
      env: { ...ENV, PORT: "1" },
    });
    fromFlag.stop.abort();
    expect(await fromFlag.exit).toBe(0);
  });

  it("lets --transport stdio override server.transport", async () => {
    const io = capture();
    const code = await run(
      [
        "serve",
        "--config",
        writeConfig("server:\n  transport: http"),
        "--transport",
        "stdio",
      ],
      io,
      {
        env: ENV,
        transport: () => ({
          serve: () => Promise.resolve(),
          close: () => Promise.resolve(),
        }),
      },
    );
    expect(code).toBe(0);
    expect(io.err).toContain("over stdio");
  });
});
