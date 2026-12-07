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

describe("serve --transport http: bearer token", () => {
  const SERVER_TOKEN = "cli-http-server-token-0123456789abcdef";
  const NEXT_TOKEN = "cli-http-server-next-0123456789abcdef";
  const SHORT_TOKEN = "cli-http-short-token-31-chars--";
  const AUTH =
    "server:\n  transport: http\n  port: 0\n  auth:\n    type: bearer\n    env: SERVER_TOKEN";
  const AUTH_TWO =
    "server:\n  transport: http\n  port: 0\n  auth:\n    type: bearer\n    env: [SERVER_TOKEN, SERVER_TOKEN_NEXT]";

  const post = (
    url: string,
    headers: Record<string, string> = {},
    petId = "1",
  ) =>
    fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "showPetById", arguments: { petId } },
      }),
    });

  async function upstreamConfig(extra: string) {
    upstream = await startServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end('{"id":1}');
    });
    return writeConfig(extra, `${upstream.origin}/v1`);
  }

  it("refuses callers without the token and makes no upstream request", async () => {
    const config = await upstreamConfig(AUTH);
    const { io, url, origin, stop, exit } = await serving(
      ["--config", config],
      {
        env: { ...ENV, SERVER_TOKEN },
      },
    );
    expect(io.err).toContain("must send a bearer token (1 accepted)");

    const refused = [
      await post(url),
      await post(url, { authorization: `Bearer ${NEXT_TOKEN}` }),
      await post(url, { authorization: `Bearer ${TOKEN}` }),
      await post(`${url}?token=${SERVER_TOKEN}`),
      await post(`${url}?access_token=${SERVER_TOKEN}`),
    ];
    for (const res of refused) {
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
      expect(await res.text()).not.toContain(SERVER_TOKEN);
    }
    expect(upstream?.requests).toHaveLength(0);
    expect((await fetch(`${origin}/healthz`)).status).toBe(200);

    const res = await post(url, { authorization: `Bearer ${SERVER_TOKEN}` });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("HTTP 200");
    expect(upstream?.requests).toHaveLength(1);
    // The inbound token is never sent upstream; the upstream credential is.
    expect(upstream?.requests[0]?.headers.authorization).toBe(
      `Bearer ${TOKEN}`,
    );

    stop.abort();
    expect(await exit).toBe(0);
    expect(io.err).not.toContain(SERVER_TOKEN);
    expect(io.err).not.toContain(TOKEN);
    expect(io.out).toBe("");
  });

  it("answers a browser page on an origin listed in server.cors", async () => {
    const page = "https://inspector.example.com";
    const config = await upstreamConfig(
      `${AUTH}\n  cors:\n    allowedOrigins:\n      - ${page}`,
    );
    const { io, url, stop, exit } = await serving(["--config", config], {
      env: { ...ENV, SERVER_TOKEN },
    });
    expect(io.err).toContain(`browser pages on ${page} may call /mcp\n`);
    expect(io.err).not.toContain("no server.auth");

    const preflight = await fetch(url, {
      method: "OPTIONS",
      headers: { origin: page, "access-control-request-method": "POST" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(page);

    const challenge = await post(url, { origin: page });
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get("access-control-expose-headers")).toContain(
      "WWW-Authenticate",
    );
    const res = await post(url, {
      origin: page,
      authorization: `Bearer ${SERVER_TOKEN}`,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(page);

    const other = await post(url, {
      origin: "https://evil.test",
      authorization: `Bearer ${SERVER_TOKEN}`,
    });
    expect(other.status).toBe(403);
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
    expect(upstream?.requests).toHaveLength(1);

    stop.abort();
    expect(await exit).toBe(0);
  });

  it("says so when server.cors is set without server.auth", async () => {
    const config = await upstreamConfig(
      "server:\n  transport: http\n  port: 0\n  cors:\n    allowedOrigins: [https://inspector.example.com]",
    );
    const { io, stop, exit } = await serving(["--config", config]);
    expect(io.err).toContain(
      "no server.auth: any script on those pages can call every tool on this machine without a token",
    );
    stop.abort();
    expect(await exit).toBe(0);
  });

  it("accepts either of two tokens, and one when the other is unset", async () => {
    const config = await upstreamConfig(AUTH_TWO);
    const both = await serving(["--config", config], {
      env: { ...ENV, SERVER_TOKEN, SERVER_TOKEN_NEXT: NEXT_TOKEN },
    });
    expect(both.io.err).toContain("(2 accepted)");
    for (const token of [SERVER_TOKEN, NEXT_TOKEN]) {
      const res = await post(both.url, { authorization: `Bearer ${token}` });
      expect(res.status).toBe(200);
    }
    both.stop.abort();
    expect(await both.exit).toBe(0);
    expect(both.io.err).not.toContain(SERVER_TOKEN);
    expect(both.io.err).not.toContain(NEXT_TOKEN);

    const one = await serving(["--config", config], {
      env: { ...ENV, SERVER_TOKEN_NEXT: NEXT_TOKEN },
    });
    expect(one.io.err).toContain("(1 accepted)");
    expect(
      (await post(one.url, { authorization: `Bearer ${SERVER_TOKEN}` })).status,
    ).toBe(401);
    expect(
      (await post(one.url, { authorization: `Bearer ${NEXT_TOKEN}` })).status,
    ).toBe(200);
    one.stop.abort();
    expect(await one.exit).toBe(0);
  });

  it("listens on 0.0.0.0 when authentication is configured", async () => {
    const config = await upstreamConfig(AUTH);
    const { io, url, stop, exit } = await serving(
      ["--config", config, "--host", "0.0.0.0"],
      { env: { ...ENV, SERVER_TOKEN } },
    );
    expect(io.err).toContain("over http at http://0.0.0.0:");
    const local = `http://127.0.0.1:${new URL(url).port}/mcp`;
    expect((await post(local)).status).toBe(401);
    expect(
      (await post(local, { authorization: `Bearer ${SERVER_TOKEN}` })).status,
    ).toBe(200);
    stop.abort();
    expect(await exit).toBe(0);
  });

  it("keeps the token out of the log when a caller passes it as an argument", async () => {
    const config = await upstreamConfig(AUTH);
    const { io, url, stop, exit } = await serving(["--config", config], {
      env: { ...ENV, SERVER_TOKEN },
    });
    const res = await post(
      url,
      { authorization: `Bearer ${SERVER_TOKEN}` },
      SERVER_TOKEN,
    );
    expect(res.status).toBe(200);
    stop.abort();
    expect(await exit).toBe(0);
    expect(io.err).toContain('"event":"tool-call"');
    expect(io.err).toContain("[REDACTED]");
    expect(io.err).not.toContain(SERVER_TOKEN);
  });

  it("keeps a token with punctuation out of the log, however it is encoded", async () => {
    // Characters that are percent-encoded in a path and escaped in JSON.
    const punctuated = `cli-http/punct"token\\'0123456789abcdef+==`;
    const config = await upstreamConfig(AUTH);
    const { io, url, stop, exit } = await serving(["--config", config], {
      env: { ...ENV, SERVER_TOKEN: punctuated },
    });
    const headers = { authorization: `Bearer ${punctuated}` };
    const call = (name: string, args: Record<string, string>) =>
      fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...headers,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }).then((res) => res.text());

    // As a path argument (logged percent-encoded), as an unknown tool name
    // (logged and returned JSON-escaped), and far enough into a long name
    // that the logged name is cut inside it.
    const answers = [
      await call("showPetById", { petId: punctuated }),
      await call(`no-such-${punctuated}`, {}),
      await call(`${"x".repeat(100)}${punctuated}`, {}),
      await call("showPetById", { [punctuated]: "1" }),
    ];
    stop.abort();
    expect(await exit).toBe(0);

    const lines = io.err.split("\n").filter((l) => l.startsWith("{"));
    expect(lines).toHaveLength(4);
    const forms = [
      punctuated,
      encodeURIComponent(punctuated),
      encodeURIComponent(punctuated).replaceAll("'", "%27"),
      JSON.stringify(punctuated).slice(1, -1),
      // Recognizable pieces, in case only part of it were replaced.
      "0123456789abcdef",
      "%2B%3D%3D",
      "+==",
    ];
    for (const text of [io.err, ...answers]) {
      for (const form of forms) expect(text).not.toContain(form);
    }
    for (const line of lines) {
      const fields = Object.values(JSON.parse(line) as Record<string, unknown>);
      for (const value of fields) {
        if (typeof value !== "string") continue;
        expect(decodeURIComponent(value)).not.toContain(punctuated);
      }
    }
    expect(io.err).toContain("[REDACTED]");
  });

  it.each([
    [
      "a token under 32 characters",
      AUTH,
      { SERVER_TOKEN: SHORT_TOKEN },
      "the token in environment variable SERVER_TOKEN is shorter than 32 characters",
    ],
    [
      "a short second token",
      AUTH_TWO,
      { SERVER_TOKEN, SERVER_TOKEN_NEXT: SHORT_TOKEN },
      "SERVER_TOKEN_NEXT is shorter than 32 characters",
    ],
    [
      "an unset variable",
      AUTH,
      {},
      "server.auth: environment variable SERVER_TOKEN is not set",
    ],
    [
      "no variable set",
      AUTH_TWO,
      { SERVER_TOKEN: "" },
      "none of the environment variables SERVER_TOKEN, SERVER_TOKEN_NEXT is set",
    ],
  ])(
    "exits 1 for %s without printing it",
    async (_name, extra, env, message) => {
      const io = capture();
      const code = await run(["serve", "--config", writeConfig(extra)], io, {
        env: { ...ENV, ...env },
      });
      expect(code).toBe(1);
      expect(io.err).toContain(message);
      expect(io.err).not.toContain("serving");
      expect(io.err).not.toContain(SHORT_TOKEN);
      expect(io.err).not.toContain(SERVER_TOKEN + "\n");
      expect(io.out).toBe("");
    },
  );

  it("does not read server.auth over stdio or for validate", async () => {
    const config = writeConfig(AUTH);
    const io = capture();
    const code = await run(
      ["serve", "--config", config, "--transport", "stdio"],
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
    const validated = capture();
    expect(
      await run(["validate", "--config", config], validated, { env: ENV }),
    ).toBe(0);
  });
});

describe("token", () => {
  it("prints a new random token that serve accepts", async () => {
    const first = capture();
    const second = capture();
    expect(await run(["token"], first)).toBe(0);
    expect(await run(["token"], second)).toBe(0);
    expect(first.out).toMatch(/^[A-Za-z0-9_-]{43}\n$/);
    expect(first.out).not.toBe(second.out);
    expect(first.err).toBe("");

    const { url, stop, exit } = await serving(
      [
        "--config",
        writeConfig(
          "server:\n  transport: http\n  port: 0\n  auth:\n    type: bearer\n    env: SERVER_TOKEN",
        ),
      ],
      { env: { ...ENV, SERVER_TOKEN: first.out.trim() } },
    );
    const res = await fetch(url, {
      method: "GET",
      headers: { authorization: `Bearer ${first.out.trim()}` },
    });
    expect(res.status).toBe(405);
    stop.abort();
    expect(await exit).toBe(0);
  });

  it("takes no arguments or options, and has help", async () => {
    const extra = capture();
    expect(await run(["token", "32"], extra)).toBe(2);
    expect(extra.err).toContain("unexpected argument");
    const option = capture();
    expect(await run(["token", "--config", "x.yaml"], option)).toBe(2);
    expect(option.err).toContain("--config is not valid here");
    const help = capture();
    expect(await run(["token", "--help"], help)).toBe(0);
    expect(help.out).toContain("Usage: instant-mcp token");
    expect(extra.out + option.out).toBe("");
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
