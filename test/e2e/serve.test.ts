// End-to-end: spawn the built CLI (`instant-mcp serve`, built by
// test/global-setup.ts) and talk to it with
// the official MCP SDK client, against a local mock HTTP API. The same
// assertions run over stdio and over Streamable HTTP, and a third time
// against a server this process builds from the package's library entry
// (`createHttpHandler`, specs/129-library-entry-point); the HTTP-only rules
// (loopback binding, Origin check, health endpoint, shutdown) follow.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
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
/** The built library entry: what `import "instant-mcp"` resolves to. */
const LIBRARY = pathToFileURL(join(ROOT, "dist/index.js")).href;
type Library = typeof import("../../src/index.js");
const PETSTORE = join(ROOT, "test/openapi/fixtures/petstore.yaml");
const TOKEN = "e2e-secret-token-7f3a";
/**
 * Windows has no signals. There `child.kill("SIGTERM")` ends the process at
 * once: no handler runs in it, and it has no exit code. Ctrl+C in a terminal
 * still reaches the server as SIGINT, which a test cannot send.
 */
const WINDOWS = process.platform === "win32";
/** The exit code of a server stopped with SIGTERM. */
const STOPPED = WINDOWS ? null : 0;

let upstream: TestServer;
let dir: string;
let configPath: string;
let client: Client;
let stderr = "";

const ENV = () => ({
  PATH: process.env["PATH"] ?? "",
  E2E_PETSTORE_TOKEN: TOKEN,
});

interface HttpServe {
  readonly child: ChildProcess;
  /** The MCP endpoint, as printed on stderr at startup. */
  readonly url: string;
  readonly origin: string;
  stderr(): string;
  /** Resolves to the exit code. */
  readonly exited: Promise<number | null>;
}

const children: ChildProcess[] = [];

/** Spawn `serve --transport http` on a free port and wait until it listens. */
async function serveHttp(
  config = configPath,
  args: string[] = [],
  env: Record<string, string> = {},
): Promise<HttpServe> {
  const child = spawn(
    process.execPath,
    [
      CLI,
      "serve",
      "--config",
      config,
      "--transport",
      "http",
      "--port",
      "0",
    ].concat(args),
    { env: { ...ENV(), ...env }, stdio: ["ignore", "pipe", "pipe"] },
  );
  children.push(child);
  let err = "";
  const exited = once(child, "exit").then(([code]) => code as number | null);
  const url = await new Promise<string>((resolve, reject) => {
    child.stderr.on("data", (chunk: Buffer) => {
      err += chunk.toString("utf8");
      const match = /over http at (\S+)\n/.exec(err);
      if (match?.[1] !== undefined) resolve(match[1]);
    });
    void exited.then(() => reject(new Error(`serve exited early: ${err}`)));
  });
  return {
    child,
    url,
    origin: new URL(url).origin,
    stderr: () => err,
    exited,
  };
}

/** Servers this process listens with, for the library entry. */
const embedded: http.Server[] = [];

/**
 * What `serve --transport http` does, in this process: a runtime and its
 * HTTP handler from the library entry, on a server of our own. Tool calls
 * are logged as the lines `serve` writes, into `lines`.
 */
async function embedHttp(
  config = configPath,
  env: Record<string, string> = {},
  lines: string[] = [],
): Promise<{ url: string; origin: string }> {
  const library = (await import(LIBRARY)) as Library;
  const all = { ...ENV(), ...env };
  const loaded = await library.loadConfig(config, { env: all });
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.issues));
  const runtime = await library.createRuntime(loaded.config, {
    env: all,
    logger: {
      log: (entry) =>
        lines.push(JSON.stringify({ event: "tool-call", ...entry })),
    },
  });
  const server = http.createServer(
    await library.createHttpHandler(runtime, { env: all }),
  );
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  embedded.push(server);
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url: `${origin}/mcp`, origin };
}

/** What each transport returned, to check that they agree. */
const seen = new Map<string, { tools: unknown; show: string; list: string }>();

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
  upstream = await startServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ method: req.method, url: req.url }));
  });

  dir = mkdtempSync(join(tmpdir(), "instant-mcp-e2e-"));
  configPath = join(dir, "instant-mcp.yaml");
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
}, 120_000);

afterAll(async () => {
  for (const child of children) child.kill("SIGKILL");
  for (const server of embedded) {
    server.closeAllConnections();
    server.close();
  }
  await upstream?.close();
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
});

describe.each(["stdio", "http", "library"] as const)(
  "instant-mcp serve over %s",
  (kind) => {
    const logged: string[] = [];

    beforeAll(async () => {
      stderr = "";
      client = new Client({ name: "instant-mcp-e2e", version: "0.0.0" });
      if (kind === "library") {
        const served = await embedHttp(configPath, {}, logged);
        await client.connect(
          new StreamableHTTPClientTransport(new URL(served.url)),
        );
        return;
      }
      if (kind === "http") {
        const served = await serveHttp();
        served.child.stderr?.on("data", (chunk: Buffer) => {
          stderr += chunk.toString("utf8");
        });
        stderr = served.stderr();
        await client.connect(
          new StreamableHTTPClientTransport(new URL(served.url)),
        );
        return;
      }
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [CLI, "serve", "--config", configPath],
        env: ENV(),
        stderr: "pipe",
      });
      transport.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      await client.connect(transport);
    });

    afterAll(async () => {
      await client?.close();
    });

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
      seen.set(kind, { tools, show: "", list: "" });
    });

    it("invokes an allowlisted operation against the configured upstream", async () => {
      const before = upstream.requests.length;
      const result = await call("showPetById", { petId: "42" });
      expect(result.isError).toBeFalsy();
      expect(text(result)).toContain("HTTP 200");
      expect(text(result)).toContain('"url":"/v1/pets/42"');

      const listed = await call("listPets", { limit: 3 });
      expect(text(listed)).toContain('"url":"/v1/pets?limit=3"');
      Object.assign(seen.get(kind) ?? {}, {
        show: text(result),
        list: text(listed),
      });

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
        // A separator that is already percent-encoded is refused as well.
        { petId: "http:%2F%2Fevil.test" },
      ]) {
        const result = await call("showPetById", args);
        expect(result.isError).toBe(true);
        expect(text(result)).toContain("invalid-arguments");
      }
      expect(upstream.requests.length).toBe(before);

      // Values that look like a destination are encoded into the path.
      for (const petId of [
        "http:evil.test",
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
      if (kind === "library") {
        // The library writes nothing itself: the lines went to the logger
        // this test passed, one per call above.
        expect(logged.length).toBeGreaterThan(5);
        expect(logged.join("\n")).toContain('"operationId":"showPetById"');
        expect(logged.join("\n")).not.toContain(TOKEN);
        return;
      }
      // Every call above produced a log line on stderr, not stdout (stdout is
      // the protocol channel; any stray output there would break the client).
      expect(stderr).toContain(`serving 2 tool(s) over ${kind}`);
      expect(stderr).toContain('"event":"tool-call"');
      expect(stderr).not.toContain(TOKEN);
    });
  },
);

describe("instant-mcp serve over http", () => {
  const HEADERS = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  const callShow = (petId: string) =>
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "showPetById", arguments: { petId } },
    });

  it("returns the same tools and results as stdio", () => {
    expect(seen.get("http")).toBeDefined();
    expect(seen.get("http")?.show).toContain("HTTP 200");
    expect(seen.get("http")).toEqual(seen.get("stdio"));
  });

  it("returns the same from a server built with createHttpHandler", () => {
    expect(seen.get("library")).toBeDefined();
    expect(seen.get("library")).toEqual(seen.get("http"));
  });

  it("refuses to bind a non-loopback address without inbound authentication", async () => {
    const child = spawn(
      process.execPath,
      [CLI, "serve", "--config", configPath, "--transport", "http"].concat([
        "--host",
        "0.0.0.0",
        "--port",
        "0",
      ]),
      { env: ENV(), stdio: ["ignore", "pipe", "pipe"] },
    );
    children.push(child);
    let err = "";
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString("utf8")));
    const [code] = (await once(child, "exit")) as [number | null];
    expect(code).toBe(1);
    expect(err).toContain("refusing to listen on 0.0.0.0");
    expect(err).toContain("without inbound authentication");
    expect(err).toContain("loopback address");
    expect(err).not.toContain("serving");
  });

  it("listens on 0.0.0.0 with a bearer token and refuses callers without it", async () => {
    const serverToken = "e2e-server-token-0123456789abcdef-9d1c";
    const path = join(dir, "auth.yaml");
    writeFileSync(
      path,
      [
        "version: 1",
        "api:",
        `  openapi: ${JSON.stringify(PETSTORE)}`,
        `  baseUrl: ${upstream.origin}/v1`,
        "operations:",
        "  showPetById: {}",
        "credentials:",
        "  type: bearer",
        "  env: E2E_PETSTORE_TOKEN",
        "http:",
        "  allowPrivateNetwork: true",
        "server:",
        "  auth:",
        "    type: bearer",
        "    env: E2E_SERVER_TOKEN",
        "",
      ].join("\n"),
    );
    const served = await serveHttp(path, ["--host", "0.0.0.0"], {
      E2E_SERVER_TOKEN: serverToken,
    });
    expect(served.url).toMatch(/^http:\/\/0\.0\.0\.0:\d+\/mcp$/);
    const url = `http://127.0.0.1:${new URL(served.url).port}/mcp`;
    const before = upstream.requests.length;
    for (const [target, headers] of [
      [url, {}],
      [url, { authorization: `Bearer ${TOKEN}` }],
      [`${url}?access_token=${serverToken}`, {}],
    ] as const) {
      const res = await fetch(target, {
        method: "POST",
        headers: { ...HEADERS, ...headers },
        body: callShow("42"),
      });
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
    }
    expect(upstream.requests.length).toBe(before);

    const authed = new Client({ name: "e2e-auth", version: "0.0.0" });
    await authed.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { authorization: `Bearer ${serverToken}` } },
      }),
    );
    const result = await authed.callTool({
      name: "showPetById",
      arguments: { petId: "42" },
    });
    expect(result.isError).not.toBe(true);
    await authed.close();
    expect(upstream.requests.length).toBe(before + 1);
    // The upstream gets its own credential, never the caller's token.
    expect(upstream.requests.at(-1)?.headers.authorization).toBe(
      `Bearer ${TOKEN}`,
    );

    served.child.kill("SIGTERM");
    expect(await served.exited).toBe(STOPPED);
    expect(served.stderr()).toContain("must send a bearer token (1 accepted)");
    expect(served.stderr()).not.toContain(serverToken);
    expect(served.stderr()).not.toContain(TOKEN);
  });

  it("rejects a request with a foreign Origin", async () => {
    const served = await serveHttp();
    const before = upstream.requests.length;
    const res = await fetch(served.url, {
      method: "POST",
      headers: { ...HEADERS, origin: "https://evil.test" },
      body: callShow("42"),
    });
    expect(res.status).toBe(403);
    expect(upstream.requests.length).toBe(before);
    const same = await fetch(served.url, {
      method: "POST",
      headers: { ...HEADERS, origin: served.origin },
      body: callShow("42"),
    });
    expect(same.status).toBe(200);
    served.child.kill("SIGTERM");
    expect(await served.exited).toBe(STOPPED);
  });

  it("answers /healthz while the upstream API is unreachable", async () => {
    // Nothing listens on the upstream port once this server is closed.
    const gone = await startServer(() => undefined);
    await gone.close();
    const path = join(dir, "unreachable.yaml");
    writeFileSync(
      path,
      [
        "version: 1",
        "api:",
        `  openapi: ${JSON.stringify(PETSTORE)}`,
        `  baseUrl: ${gone.origin}/v1`,
        "operations:",
        "  showPetById: {}",
        "http:",
        "  timeoutMs: 2000",
        "  allowPrivateNetwork: true",
        "",
      ].join("\n"),
    );
    const served = await serveHttp(path);
    const health = await fetch(`${served.origin}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: "ok", tools: 1 });

    const call = await fetch(served.url, {
      method: "POST",
      headers: HEADERS,
      body: callShow("42"),
    });
    const body = (await call.json()) as { result: CallToolResult };
    expect(body.result.isError).toBe(true);
    expect((await fetch(`${served.origin}/healthz`)).status).toBe(200);
    expect((await fetch(`${served.origin}/other`)).status).toBe(404);
    served.child.kill("SIGTERM");
    expect(await served.exited).toBe(STOPPED);
  });

  // Not on Windows: a process cannot be sent SIGTERM there (see WINDOWS).
  // The same shutdown, started without a signal, is tested on every platform
  // in test/transport/http.test.ts.
  it.skipIf(WINDOWS)(
    "finishes a slow tool call on SIGTERM, then exits 0",
    async () => {
      const slow = await startServer((_req, res) => {
        setTimeout(() => {
          res.setHeader("content-type", "application/json");
          res.end('{"slow":true}');
        }, 700);
      });
      try {
        const path = join(dir, "slow.yaml");
        writeFileSync(
          path,
          [
            "version: 1",
            "api:",
            `  openapi: ${JSON.stringify(PETSTORE)}`,
            `  baseUrl: ${slow.origin}/v1`,
            "operations:",
            "  showPetById: {}",
            "http:",
            "  allowPrivateNetwork: true",
            "",
          ].join("\n"),
        );
        const served = await serveHttp(path);
        const call = fetch(served.url, {
          method: "POST",
          headers: HEADERS,
          body: callShow("42"),
        });
        // The call is in flight once the upstream API has received it.
        await expect.poll(() => slow.requests.length).toBe(1);
        served.child.kill("SIGTERM");

        const res = await call;
        expect(res.status).toBe(200);
        const body = (await res.json()) as { result: CallToolResult };
        expect(body.result.isError).toBeFalsy();
        expect(text(body.result)).toContain('{"slow":true}');
        expect(await served.exited).toBe(0);
        expect(served.stderr()).toContain("shutting down");
        await expect(fetch(`${served.origin}/healthz`)).rejects.toThrow();
      } finally {
        await slow.close();
      }
    },
  );
});

// The HTTP-only rules again, for a server this process builds from the
// library entry. It has no listener of its own, so the rule about the
// address is applied to each connection: test/library.test.ts covers a
// connection that did not arrive on a loopback address.
describe("a server built with createHttpHandler", () => {
  const HEADERS = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  const callShow = (petId: string) =>
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "showPetById", arguments: { petId } },
    });

  /** A configuration of this describe's own, next to the shared one. */
  const write = (name: string, baseUrl: string, more: string[]) => {
    const path = join(dir, name);
    writeFileSync(
      path,
      [
        "version: 1",
        "api:",
        `  openapi: ${JSON.stringify(PETSTORE)}`,
        `  baseUrl: ${baseUrl}`,
        "operations:",
        "  showPetById: {}",
        "http:",
        "  timeoutMs: 2000",
        "  allowPrivateNetwork: true",
        ...more,
        "",
      ].join("\n"),
    );
    return path;
  };

  it("refuses callers without the bearer token", async () => {
    const serverToken = "e2e-library-token-0123456789abcdef-51b0";
    const lines: string[] = [];
    const served = await embedHttp(
      write("library-auth.yaml", `${upstream.origin}/v1`, [
        "credentials:",
        "  type: bearer",
        "  env: E2E_PETSTORE_TOKEN",
        "server:",
        "  auth:",
        "    type: bearer",
        "    env: E2E_SERVER_TOKEN",
      ]),
      { E2E_SERVER_TOKEN: serverToken },
      lines,
    );
    const before = upstream.requests.length;
    for (const [target, headers] of [
      [served.url, {}],
      [served.url, { authorization: `Bearer ${TOKEN}` }],
      [`${served.url}?access_token=${serverToken}`, {}],
    ] as const) {
      const res = await fetch(target, {
        method: "POST",
        headers: { ...HEADERS, ...headers },
        body: callShow("42"),
      });
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
    }
    expect(upstream.requests.length).toBe(before);

    const authed = new Client({ name: "e2e-auth", version: "0.0.0" });
    await authed.connect(
      new StreamableHTTPClientTransport(new URL(served.url), {
        requestInit: { headers: { authorization: `Bearer ${serverToken}` } },
      }),
    );
    const result = await authed.callTool({
      name: "showPetById",
      arguments: { petId: serverToken },
    });
    expect(result.isError).not.toBe(true);
    await authed.close();
    expect(upstream.requests.length).toBe(before + 1);
    // The upstream gets its own credential, never the caller's token.
    expect(upstream.requests.at(-1)?.headers.authorization).toBe(
      `Bearer ${TOKEN}`,
    );
    expect(JSON.stringify(result)).not.toContain(serverToken);
    expect(lines).toHaveLength(1);
    expect(lines.join("\n")).not.toContain(serverToken);
    expect(lines.join("\n")).not.toContain(TOKEN);
  });

  it("rejects a request with a foreign Origin", async () => {
    const served = await embedHttp();
    const before = upstream.requests.length;
    const res = await fetch(served.url, {
      method: "POST",
      headers: { ...HEADERS, origin: "https://evil.test" },
      body: callShow("42"),
    });
    expect(res.status).toBe(403);
    expect(upstream.requests.length).toBe(before);
    const same = await fetch(served.url, {
      method: "POST",
      headers: { ...HEADERS, origin: served.origin },
      body: callShow("42"),
    });
    expect(same.status).toBe(200);
  });

  it("answers /healthz while the upstream API is unreachable", async () => {
    // Nothing listens on the upstream port once this server is closed.
    const gone = await startServer(() => undefined);
    await gone.close();
    const served = await embedHttp(
      write("library-unreachable.yaml", `${gone.origin}/v1`, []),
    );
    const health = await fetch(`${served.origin}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: "ok", tools: 1 });
    const call = await fetch(served.url, {
      method: "POST",
      headers: HEADERS,
      body: callShow("42"),
    });
    const body = (await call.json()) as { result: CallToolResult };
    expect(body.result.isError).toBe(true);
    expect((await fetch(`${served.origin}/healthz`)).status).toBe(200);
    expect((await fetch(`${served.origin}/other`)).status).toBe(404);
  });
});

// The package as another program sees it. Node resolves a package's own
// name through its "exports", so these run from the checkout as they would
// from node_modules; scripts/pack-smoke.mjs repeats them on the packed
// tarball, installed into an empty project.
describe("the package's entry points", () => {
  const node = (script: string) =>
    promisify(execFile)(
      process.execPath,
      ["--input-type=module", "--eval", script],
      { cwd: ROOT, env: { PATH: process.env["PATH"] ?? "" } },
    );

  it("imports by its name without writing anything", async () => {
    const { stdout, stderr } = await node(
      'const lib = await import("instant-mcp"); process.stdout.write(typeof lib.loadApiDescription);',
    );
    expect(stdout).toBe("function");
    expect(stderr).toBe("");
  });

  it("does not resolve a path inside the package", async () => {
    for (const path of ["dist/cli/run.js", "dist/index.js", "package.json"]) {
      const { stdout } = await node(
        `try { await import("instant-mcp/${path}"); process.stdout.write("resolved"); } catch (error) { process.stdout.write(error.code); }`,
      );
      expect(stdout).toBe("ERR_PACKAGE_PATH_NOT_EXPORTED");
    }
  });
});
