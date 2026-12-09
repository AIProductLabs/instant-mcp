// The Streamable HTTP adapter, in process: routing, the loopback-only rule,
// Host and Origin checks, limits, request ids, and shutdown.
import http from "node:http";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeConfig } from "../../src/config/index.js";
import { createRuntime, type Runtime } from "../../src/runtime/index.js";
import {
  BearerTokenAuth,
  BindRefusedError,
  createMcpServer,
  currentRequestId,
  HttpListenError,
  HttpTransportAdapter,
  isLoopbackAddress,
  type HttpTransportOptions,
} from "../../src/transport/index.js";
import type { ExecutionLogEntry } from "../../src/executor/index.js";
import { httpSettings, startServer } from "../executor/helpers.js";

const PETSTORE = resolve(__dirname, "../openapi/fixtures/petstore.yaml");
const VERSION = "9.9.9-test";

const config: RuntimeConfig = {
  version: 1,
  source: "/test/config.yaml",
  api: { openapi: PETSTORE, baseUrl: "https://api.example.com/v1" },
  operations: new Map([
    ["listPets", { allowWrite: false }],
    ["showPetById", { allowWrite: false }],
  ]),
  http: httpSettings({ allowPrivateNetwork: false }),
  server: { transport: "http", host: "127.0.0.1", port: 0 },
};

/** Request ids seen by the executor, which is where log lines are written. */
let seenRequestIds: (string | undefined)[] = [];
let release: (() => void) | undefined;
/** The cancellation signal the executor was given for each call. */
let seenSignals: (AbortSignal | undefined)[] = [];

async function runtime(): Promise<Runtime> {
  return createRuntime({
    config,
    executor: {
      async execute(operation, args, options): Promise<CallToolResult> {
        seenRequestIds.push(currentRequestId());
        seenSignals.push(options?.signal);
        const petId = (args as { path?: { petId?: string } }).path?.petId;
        // "slow" waits until the test releases it; "never" does not answer.
        if (petId === "slow") await new Promise<void>((r) => (release = r));
        if (petId === "never") await new Promise<void>(() => undefined);
        return {
          content: [{ type: "text", text: `${operation.operationId} ok` }],
        };
      },
    },
  });
}

const open: HttpTransportAdapter[] = [];
async function start(
  options: Partial<HttpTransportOptions> = {},
): Promise<{ adapter: HttpTransportAdapter; url: string; origin: string }> {
  const rt = await runtime();
  const adapter = new HttpTransportAdapter({
    createServer: () => createMcpServer(rt, { version: VERSION }),
    info: { version: VERSION, toolCount: rt.tools.length },
    port: 0,
    shutdownGraceMs: 200,
    ...options,
  });
  open.push(adapter);
  const url = await adapter.listen();
  return { adapter, url, origin: new URL(url).origin };
}

afterEach(async () => {
  release?.();
  release = undefined;
  seenRequestIds = [];
  seenSignals = [];
  await Promise.all(open.splice(0).map((a) => a.close()));
});

const HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

function rpc(method: string, params: unknown = {}, id = 1): string {
  return JSON.stringify({ jsonrpc: "2.0", id, method, params });
}

const callBody = (petId: string) =>
  rpc("tools/call", { name: "showPetById", arguments: { petId } });

/** A request with full control of the Host header, which fetch does not give. */
function raw(
  url: string,
  options: http.RequestOptions,
  body?: string,
): Promise<{ status: number; body: string }> {
  return new Promise((done, reject) => {
    const req = http.request(url, { agent: false, ...options }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (text += c));
      res.on("end", () => done({ status: res.statusCode ?? 0, body: text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

describe("HttpTransportAdapter: MCP over Streamable HTTP", () => {
  it("lists and calls tools with the SDK client", async () => {
    const { url } = await start();
    const client = new Client({ name: "test", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(url)));
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(["listPets", "showPetById"]);
      const result = await client.callTool({
        name: "showPetById",
        arguments: { petId: "1" },
      });
      expect(result.content).toEqual([
        { type: "text", text: "showPetById ok" },
      ]);
      await expect(
        client.callTool({ name: "createPet", arguments: {} }),
      ).rejects.toThrow(/unknown tool/);
    } finally {
      await client.close();
    }
  });

  it("is stateless: a call needs no initialize and gets no session id", async () => {
    const { url } = await start();
    const res = await fetch(url, {
      method: "POST",
      headers: HEADERS,
      body: callBody("1"),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("mcp-session-id")).toBeNull();
    const body = (await res.json()) as { result: CallToolResult };
    expect(body.result.content).toEqual([
      { type: "text", text: "showPetById ok" },
    ]);
  });

  it("gives each request an id that log lines can carry", async () => {
    const { url } = await start();
    const ids: (string | null)[] = [];
    for (let i = 0; i < 2; i++) {
      const res = await fetch(url, {
        method: "POST",
        headers: HEADERS,
        body: callBody("1"),
      });
      await res.text();
      ids.push(res.headers.get("x-request-id"));
    }
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(ids[0]).not.toBe(ids[1]);
    expect(seenRequestIds).toEqual(ids);
    expect(currentRequestId()).toBeUndefined();
  });
});

describe("HttpTransportAdapter: routing", () => {
  it("answers GET /healthz with the version and tool count", async () => {
    const { origin } = await start();
    const res = await fetch(`${origin}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "ok",
      version: VERSION,
      tools: 2,
    });
    expect((await fetch(`${origin}/healthz?x=1`)).status).toBe(200);
    const post = await fetch(`${origin}/healthz`, { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET, HEAD");
  });

  it("answers 404 for every other path", async () => {
    const { origin } = await start();
    for (const path of ["/", "/mcp/", "/mcp/x", "/sse", "/healthz/x"]) {
      const res = await fetch(`${origin}${path}`, {
        method: "POST",
        headers: HEADERS,
        body: callBody("1"),
      });
      expect(res.status, path).toBe(404);
    }
    expect(seenRequestIds).toEqual([]);
  });

  it("allows only POST on /mcp", async () => {
    const { url } = await start();
    for (const method of ["GET", "DELETE", "PUT"]) {
      const res = await fetch(url, { method, headers: HEADERS });
      expect(res.status, method).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
  });
});

describe("HttpTransportAdapter: loopback-only rule", () => {
  it.each(["0.0.0.0", "::", "192.168.1.10", "10.0.0.1", "8.8.8.8", "[::]"])(
    "refuses to listen on %s",
    async (host) => {
      const error = await start({ host }).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(BindRefusedError);
      expect((error as Error).message).toContain(host);
      expect((error as Error).message).toContain("inbound authentication");
      expect((error as Error).message).toContain("loopback");
    },
  );

  it("listens on loopback names and addresses", async () => {
    for (const host of ["localhost", "127.0.0.1"]) {
      const { origin } = await start({ host });
      expect((await fetch(`${origin}/healthz`)).status, host).toBe(200);
    }
  });

  it("allows any address in 127.0.0.0/8, not only 127.0.0.1", async () => {
    // Linux and Windows answer on all of 127.0.0.0/8. macOS gives the
    // loopback interface 127.0.0.1 only, so the bind fails there with
    // EADDRNOTAVAIL: the rule let the address through, which is what this
    // checks, and the system had no such address.
    const host = "127.0.0.2";
    let origin: string;
    try {
      ({ origin } = await start({ host }));
    } catch (error) {
      expect(error).not.toBeInstanceOf(BindRefusedError);
      expect(error).toBeInstanceOf(HttpListenError);
      expect((error as Error).message).toContain("EADDRNOTAVAIL");
      return;
    }
    expect((await fetch(`${origin}/healthz`)).status).toBe(200);
  });

  it("accepts requests to the URL it reports, however the host was written", async () => {
    // `URL` rewrites these host names; the Host check must agree with it.
    for (const host of [
      "::ffff:127.0.0.1",
      "[::ffff:127.0.0.1]",
      "LOCALHOST",
    ]) {
      const { url, origin } = await start({ host });
      expect((await fetch(`${origin}/healthz`)).status, host).toBe(200);
      const res = await fetch(url, {
        method: "POST",
        headers: { ...HEADERS, origin },
        body: callBody("1"),
      });
      expect(res.status, host).toBe(200);
    }
  });

  it("classifies loopback addresses", () => {
    for (const a of ["127.0.0.1", "127.255.0.9", "::1", "[::1]", "0:0::1"])
      expect(isLoopbackAddress(a), a).toBe(true);
    for (const a of ["0.0.0.0", "::", "128.0.0.1", "1.127.0.0", "::2", "x"])
      expect(isLoopbackAddress(a), a).toBe(false);
    expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("::ffff:10.0.0.1")).toBe(false);
  });

  it("reports a port that is already in use", async () => {
    const { url } = await start();
    const port = Number(new URL(url).port);
    const error = await start({ port }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HttpListenError);
    expect((error as Error).message).toContain("already in use");
  });
});

describe("HttpTransportAdapter: bearer token", () => {
  const TOKEN = "http-test-token-a-0123456789abcdef";
  const OTHER = "http-test-token-b-0123456789abcdef";
  const call = (url: string, headers: Record<string, string> = {}) =>
    fetch(url, {
      method: "POST",
      headers: { ...HEADERS, ...headers },
      body: callBody("1"),
    });

  it("answers 401 without the header and runs no tool", async () => {
    const { url } = await start({ auth: new BearerTokenAuth([TOKEN]) });
    const res = await call(url);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      jsonrpc: "2.0",
      error: { code: -32000, message: "unauthorized" },
      id: null,
    });
    expect(text).not.toContain(TOKEN);
    expect(seenRequestIds).toEqual([]);
  });

  it.each([
    ["a wrong token", { authorization: `Bearer ${OTHER}` }, ""],
    ["a truncated token", { authorization: `Bearer ${TOKEN.slice(1)}` }, ""],
    ["another scheme", { authorization: `Basic ${TOKEN}` }, ""],
    ["the bare token", { authorization: TOKEN }, ""],
    ["the token in another header", { "x-api-key": TOKEN }, ""],
    ["the token in the query string", {}, `?token=${TOKEN}`],
    ["the token as access_token", {}, `?access_token=${TOKEN}`],
    [
      "a wrong header and the token in the query string",
      { authorization: `Bearer ${OTHER}` },
      `?access_token=${TOKEN}`,
    ],
  ])("answers 401 for %s and runs no tool", async (_name, headers, query) => {
    const { url } = await start({ auth: new BearerTokenAuth([TOKEN]) });
    const res = await call(`${url}${query}`, headers);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
    expect(await res.text()).not.toContain(TOKEN);
    expect(seenRequestIds).toEqual([]);
  });

  it("is checked before the method and before the body is read", async () => {
    const { url } = await start({
      auth: new BearerTokenAuth([TOKEN]),
      maxRequestBytes: 64,
    });
    for (const method of ["GET", "DELETE"]) {
      expect((await fetch(url, { method })).status, method).toBe(401);
    }
    const big = await fetch(url, {
      method: "POST",
      headers: HEADERS,
      body: "x".repeat(1024),
    });
    expect(big.status).toBe(401);
    const allowed = await fetch(url, {
      method: "GET",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(allowed.status).toBe(405);
  });

  it("serves a request with the token", async () => {
    const { url } = await start({ auth: new BearerTokenAuth([TOKEN]) });
    const res = await call(url, { authorization: `Bearer ${TOKEN}` });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { result: CallToolResult };
    expect(body.result.content).toEqual([
      { type: "text", text: "showPetById ok" },
    ]);
    expect(seenRequestIds).toHaveLength(1);
  });

  it("serves the SDK client when it sends the header", async () => {
    const { url } = await start({ auth: new BearerTokenAuth([TOKEN]) });
    const connect = (headers: Record<string, string>) => {
      const client = new Client({ name: "test", version: "0" });
      return client
        .connect(
          new StreamableHTTPClientTransport(new URL(url), {
            requestInit: { headers },
          }),
        )
        .then(() => client);
    };
    await expect(connect({})).rejects.toThrow();
    const client = await connect({ authorization: `Bearer ${TOKEN}` });
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(2);
    } finally {
      await client.close();
    }
  });

  it("accepts either of two tokens", async () => {
    const { url } = await start({ auth: new BearerTokenAuth([TOKEN, OTHER]) });
    for (const token of [TOKEN, OTHER]) {
      const res = await call(url, { authorization: `Bearer ${token}` });
      expect(res.status).toBe(200);
    }
    expect((await call(url, { authorization: "Bearer " })).status).toBe(401);
  });

  it("leaves /healthz open, with nothing but the version and tool count", async () => {
    const { origin } = await start({ auth: new BearerTokenAuth([TOKEN]) });
    const res = await fetch(`${origin}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "ok",
      version: VERSION,
      tools: 2,
    });
    // Other paths stay 404 whether or not the caller is authenticated.
    expect((await fetch(`${origin}/sse`)).status).toBe(404);
  });

  it("listens on a non-loopback address only with authentication", async () => {
    await expect(start({ host: "0.0.0.0" })).rejects.toBeInstanceOf(
      BindRefusedError,
    );
    const { url } = await start({
      host: "0.0.0.0",
      auth: new BearerTokenAuth([TOKEN]),
    });
    expect(url).toMatch(/^http:\/\/0\.0\.0\.0:\d+\/mcp$/);
    const local = `http://127.0.0.1:${new URL(url).port}`;
    expect((await call(`${local}/mcp`)).status).toBe(401);
    // Reached by a name the server cannot know, as behind a proxy.
    const options = {
      method: "POST",
      headers: {
        ...HEADERS,
        host: "mcp.example.test",
        authorization: `Bearer ${TOKEN}`,
      },
    };
    const res = await raw(`${local}/mcp`, options, callBody("1"));
    expect(res.status).toBe(200);
    const health = await raw(`${local}/healthz`, {
      headers: { host: "mcp.example.test" },
    });
    expect(health.status).toBe(200);
  });

  it("keeps the Host and Origin checks on loopback", async () => {
    const { url } = await start({ auth: new BearerTokenAuth([TOKEN]) });
    const res = await call(url, {
      authorization: `Bearer ${TOKEN}`,
      origin: "http://evil.test",
    });
    expect(res.status).toBe(403);
    const foreign = await raw(
      url,
      {
        method: "POST",
        headers: {
          ...HEADERS,
          host: "evil.test",
          authorization: `Bearer ${TOKEN}`,
        },
      },
      callBody("1"),
    );
    expect(foreign.status).toBe(403);
    expect(seenRequestIds).toEqual([]);
  });

  it("redacts the tokens from tool results and tool errors", async () => {
    const rt = await createRuntime({
      config,
      executor: {
        execute: (_operation, args) =>
          Promise.resolve({
            content: [{ type: "text", text: `echo ${JSON.stringify(args)}` }],
          }),
      },
    });
    const adapter = new HttpTransportAdapter({
      createServer: () =>
        createMcpServer(rt, { version: VERSION, redact: [TOKEN, OTHER] }),
      info: { version: VERSION, toolCount: rt.tools.length },
      port: 0,
      auth: new BearerTokenAuth([TOKEN, OTHER]),
    });
    open.push(adapter);
    const url = await adapter.listen();
    const post = (name: string) =>
      fetch(url, {
        method: "POST",
        headers: { ...HEADERS, authorization: `Bearer ${TOKEN}` },
        body: rpc("tools/call", { name, arguments: { petId: OTHER } }),
      }).then((res) => res.text());
    const result = await post("showPetById");
    expect(result).toContain("[REDACTED]");
    expect(result).not.toContain(OTHER);
    const unknown = await post(`no-such-${TOKEN}`);
    expect(unknown).toContain("unknown tool");
    expect(unknown).not.toContain(TOKEN);
  });

  it("redacts a token in its percent-encoded and JSON-escaped forms", async () => {
    const punctuated = `http-test/punct"token\\'0123456789abcdef+==`;
    const component = encodeURIComponent(punctuated);
    const escaped = JSON.stringify(punctuated).slice(1, -1);
    // An upstream that echoes the request: the path it was sent, and a
    // JSON body that quotes the value.
    const rt = await createRuntime({
      config,
      executor: {
        execute: () =>
          Promise.resolve({
            content: [
              {
                type: "text",
                text: [
                  `path /v1/pets/${component.replaceAll("'", "%27")}`,
                  `query ?id=${component}`,
                  `body {"id":"${escaped}"}`,
                  `plain ${punctuated}`,
                ].join("\n"),
              },
            ],
          }),
      },
    });
    const adapter = new HttpTransportAdapter({
      createServer: () =>
        createMcpServer(rt, { version: VERSION, redact: [punctuated] }),
      info: { version: VERSION, toolCount: rt.tools.length },
      port: 0,
      auth: new BearerTokenAuth([punctuated]),
    });
    open.push(adapter);
    const url = await adapter.listen();
    const post = (name: string) =>
      fetch(url, {
        method: "POST",
        headers: { ...HEADERS, authorization: `Bearer ${punctuated}` },
        body: rpc("tools/call", { name, arguments: { petId: "1" } }),
      }).then((res) => res.json() as Promise<Record<string, unknown>>);

    const result = (await post("showPetById")) as { result: CallToolResult };
    expect(result.result.content).toEqual([
      {
        type: "text",
        text: [
          "path /v1/pets/[REDACTED]",
          "query ?id=[REDACTED]",
          'body {"id":"[REDACTED]"}',
          "plain [REDACTED]",
        ].join("\n"),
      },
    ]);

    // The name is redacted before it is quoted and cut to 120 characters.
    for (const name of [
      `no-such-${punctuated}`,
      `${"x".repeat(100)}${punctuated}`,
    ]) {
      const unknown = (await post(name)) as { error: { message: string } };
      expect(unknown.error.message).toContain("unknown tool");
      expect(unknown.error.message).toContain("[REDACTED]");
      expect(unknown.error.message).not.toContain("0123456789abcdef");
      expect(unknown.error.message).not.toContain("punct");
    }
  });
});

describe("HttpTransportAdapter: DNS rebinding protection", () => {
  it("rejects a foreign Origin and accepts a local one", async () => {
    const { url, origin } = await start();
    for (const foreign of [
      "http://evil.test",
      "https://localhost.evil.test",
      "null",
      "file://",
    ]) {
      const res = await fetch(url, {
        method: "POST",
        headers: { ...HEADERS, origin: foreign },
        body: callBody("1"),
      });
      expect(res.status, foreign).toBe(403);
      const health = await fetch(`${origin}/healthz`, {
        headers: { origin: foreign },
      });
      expect(health.status, foreign).toBe(403);
    }
    expect(seenRequestIds).toEqual([]);

    for (const local of ["http://localhost:6274", "http://127.0.0.1", origin]) {
      const res = await fetch(url, {
        method: "POST",
        headers: { ...HEADERS, origin: local },
        body: callBody("1"),
      });
      expect(res.status, local).toBe(200);
    }
  });

  it("rejects a foreign Host and accepts a local one", async () => {
    const { url } = await start();
    const port = new URL(url).port;
    const post = (host: string) =>
      raw(
        url,
        { method: "POST", headers: { ...HEADERS, host } },
        callBody("1"),
      );
    for (const host of [
      "evil.test",
      `evil.test:${port}`,
      "127.0.0.1.evil.test",
    ])
      expect((await post(host)).status, host).toBe(403);
    expect(seenRequestIds).toEqual([]);
    for (const host of [`localhost:${port}`, `127.0.0.1:${port}`, "localhost"])
      expect((await post(host)).status, host).toBe(200);
  });
});

describe("HttpTransportAdapter: limits", () => {
  it("rejects a body over the size cap", async () => {
    const { url } = await start({ maxRequestBytes: 256 });
    const big = rpc("tools/call", {
      name: "showPetById",
      arguments: { petId: "x".repeat(1_000) },
    });
    const declared = await raw(url, { method: "POST", headers: HEADERS }, big);
    expect(declared.status).toBe(413);
    // Without Content-Length the cap is applied while reading.
    const chunked = await new Promise<number>((done, reject) => {
      const req = http.request(
        url,
        { method: "POST", headers: HEADERS, agent: false },
        (res) => {
          res.resume();
          done(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.write(big.slice(0, 500));
      req.end(big.slice(500));
    });
    expect(chunked).toBe(413);
    expect(seenRequestIds).toEqual([]);
  });

  it("rejects a body that is not JSON", async () => {
    const { url } = await start();
    const res = await fetch(url, {
      method: "POST",
      headers: HEADERS,
      body: "{not json",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: -32700 } });
  });

  it("answers 504 when a request takes longer than the timeout", async () => {
    const { url } = await start({ requestTimeoutMs: 100 });
    const res = await fetch(url, {
      method: "POST",
      headers: HEADERS,
      body: callBody("never"),
    });
    expect(res.status).toBe(504);
  });
});

describe("HttpTransportAdapter: request deadline", () => {
  /** POST a call whose body is sent in two parts, `gapMs` apart. */
  function slowUpload(url: string, gapMs: number): Promise<number> {
    const body = callBody("1");
    return new Promise((done, reject) => {
      const req = http.request(
        url,
        {
          method: "POST",
          agent: false,
          headers: { ...HEADERS, "content-length": Buffer.byteLength(body) },
        },
        (res) => {
          res.resume();
          done(res.statusCode ?? 0);
        },
      );
      // The server closes the connection once it has answered.
      req.on("error", () => undefined);
      req.on("close", () => reject(new Error("closed without a response")));
      req.write(body.slice(0, 10));
      setTimeout(() => req.end(body.slice(10)), gapMs);
    });
  }

  it("counts the time a slow body takes, and runs no tool after it", async () => {
    const { url } = await start({ requestTimeoutMs: 150 });
    expect(await slowUpload(url, 600)).toBe(504);
    // The rest of the body has arrived by now; the call must not have run.
    await new Promise((r) => setTimeout(r, 700));
    expect(seenRequestIds).toEqual([]);
  });

  it("still answers a body that arrives within the deadline", async () => {
    const { url } = await start({ requestTimeoutMs: 2_000 });
    expect(await slowUpload(url, 100)).toBe(200);
    expect(seenRequestIds).toHaveLength(1);
  });

  it("runs no tool when the client leaves before the body is complete", async () => {
    const { url, origin } = await start();
    const req = http.request(url, {
      method: "POST",
      agent: false,
      headers: { ...HEADERS, "content-length": 500 },
    });
    req.on("error", () => undefined);
    req.write(callBody("1").slice(0, 10));
    await new Promise((r) => setTimeout(r, 50));
    req.destroy();
    await new Promise((r) => setTimeout(r, 100));
    expect(seenRequestIds).toEqual([]);
    expect((await fetch(`${origin}/healthz`)).status).toBe(200);
  });

  it("cancels the tool call when the deadline passes", async () => {
    const { url } = await start({ requestTimeoutMs: 100 });
    const res = await fetch(url, {
      method: "POST",
      headers: HEADERS,
      body: callBody("never"),
    });
    expect(res.status).toBe(504);
    await expect.poll(() => seenSignals[0]?.aborted).toBe(true);
  });

  it("cancels the tool call when the client disconnects", async () => {
    const { url } = await start();
    const gone = new AbortController();
    const response = fetch(url, {
      method: "POST",
      headers: HEADERS,
      body: callBody("never"),
      signal: gone.signal,
    }).catch(() => undefined);
    await expect.poll(() => seenSignals.length).toBe(1);
    expect(seenSignals[0]?.aborted).toBe(false);
    gone.abort();
    await response;
    await expect.poll(() => seenSignals[0]?.aborted).toBe(true);
  });
});

describe("HttpTransportAdapter: shutdown", () => {
  async function inFlight(url: string, petId: string) {
    const response = fetch(url, {
      method: "POST",
      headers: HEADERS,
      body: callBody(petId),
    });
    await expect.poll(() => seenRequestIds.length).toBe(1);
    // Wrapped, so that awaiting this function does not await the response.
    return { response };
  }

  it("finishes a request in flight, then stops", async () => {
    const { adapter, url, origin } = await start({ shutdownGraceMs: 5_000 });
    const { response } = await inFlight(url, "slow");
    const closing = adapter.close();
    // New connections are refused while the old request is still running.
    await expect(fetch(`${origin}/healthz`)).rejects.toThrow();
    release?.();
    const res = await response;
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      result: { content: [{ type: "text", text: "showPetById ok" }] },
    });
    expect(await closing).toBe(0);
    expect(seenSignals[0]?.aborted).toBe(false);
  });

  it("leaves no upstream request running after the grace period", async () => {
    let upstreamClosed = false;
    const upstream = await startServer((_req, _res, raw) => {
      /* never respond */
      raw.socket.once("close", () => (upstreamClosed = true));
    });
    try {
      const logs: ExecutionLogEntry[] = [];
      const rt = await createRuntime({
        config: {
          ...config,
          api: { openapi: PETSTORE, baseUrl: `${upstream.origin}/v1` },
          http: httpSettings({ timeoutMs: 60_000 }),
        },
        logger: { log: (entry) => logs.push(entry) },
      });
      const adapter = new HttpTransportAdapter({
        createServer: () => createMcpServer(rt, { version: VERSION }),
        info: { version: VERSION, toolCount: rt.tools.length },
        port: 0,
        shutdownGraceMs: 100,
      });
      open.push(adapter);
      const url = await adapter.listen();
      const response = fetch(url, {
        method: "POST",
        headers: HEADERS,
        body: callBody("1"),
      }).catch(() => undefined);
      await expect.poll(() => upstream.requests.length).toBe(1);

      expect(await adapter.close()).toBe(1);
      await response;
      // Not after the 60 s upstream timeout: straight away.
      await expect.poll(() => upstreamClosed, { timeout: 2_000 }).toBe(true);
      await expect
        .poll(() => logs, { timeout: 2_000 })
        .toMatchObject([{ outcome: "failed", errorCode: "cancelled" }]);
    } finally {
      await upstream.close();
    }
  });

  it("cuts off a request that outlasts the grace period", async () => {
    const { adapter, url } = await start({ shutdownGraceMs: 100 });
    const response = (await inFlight(url, "never")).response.then(
      () => "answered",
      () => "cut off",
    );
    expect(await adapter.close()).toBe(1);
    expect(await response).toBe("cut off");
    // The call is cancelled too, so its upstream request does not keep the
    // process alive after shutdown.
    await expect.poll(() => seenSignals[0]?.aborted).toBe(true);
  });
});
