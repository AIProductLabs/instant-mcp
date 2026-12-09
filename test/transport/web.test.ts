// The web-standard form of the HTTP transport (McpRequestHandler.respond),
// which a function platform uses in place of a listener (see src/lambda).
// It shares every check with the node:http form, which the other files in
// this directory test over a socket; these tests are about what the form
// itself does: a complete response, the headers a request carries onto it,
// the deadline, and that a request is never taken to be local.
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeConfig } from "../../src/config/index.js";
import { createRuntime, validateConfig } from "../../src/index.js";
import { createWebHandler, type WebHandler } from "../../src/lib/server.js";
import { McpRequestHandler } from "../../src/transport/http.js";
import { startServer, type TestServer } from "../executor/helpers.js";
import {
  startAuthServer,
  TEST_AUDIENCE,
  type TestAuthServer,
} from "../helpers/auth-server.js";

const PETSTORE = resolve(__dirname, "../openapi/fixtures/petstore.yaml");
const UPSTREAM_TOKEN = "web-upstream-secret-91ac";
const SERVER_TOKEN = "web-inbound-token-0123456789abcdef-55";
const PAGE = "https://app.example.com";
const URL_ = "https://mcp.example.test/mcp";

const HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};
const call = (name: string, args: Record<string, unknown> = {}) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function upstream(): Promise<TestServer> {
  const server = await startServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ method: req.method, url: req.url }));
  });
  closers.push(() => server.close());
  return server;
}

async function handlerFor(
  api: TestServer,
  server: Record<string, unknown>,
  options: Parameters<typeof createWebHandler>[1] = {},
): Promise<WebHandler> {
  const result = validateConfig({
    version: 1,
    api: { openapi: PETSTORE, baseUrl: `${api.origin}/v1` },
    operations: {
      listPets: null,
      showPetById: {},
      deletePet: { allowWrite: true },
    },
    credentials: { type: "bearer", env: "WEB_API_TOKEN" },
    http: { timeoutMs: 5000, allowPrivateNetwork: true },
    server: { transport: "http", ...server },
  });
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  const config: RuntimeConfig = result.config;
  const env = {
    WEB_API_TOKEN: UPSTREAM_TOKEN,
    WEB_SERVER_TOKEN: SERVER_TOKEN,
  };
  const runtime = await createRuntime(config, { env });
  return (await createWebHandler(runtime, { env, ...options })).handle;
}

const BEARER = { auth: { type: "bearer", env: "WEB_SERVER_TOKEN" } };
const post = (body: string, headers: Record<string, string> = {}) =>
  new Request(URL_, {
    method: "POST",
    headers: {
      ...HEADERS,
      authorization: `Bearer ${SERVER_TOKEN}`,
      ...headers,
    },
    body,
  });

describe("the web-standard handler", () => {
  it("answers a tool call with a complete JSON response and a request id", async () => {
    const api = await upstream();
    const handle = await handlerFor(api, BEARER);
    const response = await handle(post(call("showPetById", { petId: "7" })));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.headers.get("mcp-session-id")).toBeNull();
    expect(await response.text()).toContain("/v1/pets/7");
    expect(api.requests[0]?.headers.authorization).toBe(
      `Bearer ${UPSTREAM_TOKEN}`,
    );
  });

  it("answers a notification with 202 and no body", async () => {
    const handle = await handlerFor(await upstream(), BEARER);
    const response = await handle(
      post(
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      ),
    );
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });

  it("refuses every request when there is no inbound authentication", async () => {
    const api = await upstream();
    const handle = await handlerFor(api, {});
    for (const request of [
      new Request("https://mcp.example.test/healthz"),
      // A request cannot make itself local with a header.
      new Request("http://localhost/healthz", {
        headers: { host: "localhost" },
      }),
      new Request(URL_, {
        method: "POST",
        headers: HEADERS,
        body: call("listPets"),
      }),
    ]) {
      const response = await handle(request);
      expect(response.status).toBe(403);
      expect(await response.text()).toContain("no inbound authentication");
    }
    expect(api.requests).toEqual([]);
  });

  it("does not apply the loopback Host check: the name is the platform's", async () => {
    const handle = await handlerFor(await upstream(), BEARER);
    const response = await handle(
      new Request("https://anything.example.net/healthz", {
        headers: { origin: "https://elsewhere.example.org" },
      }),
    );
    expect(response.status).toBe(200);
  });

  it("puts the CORS headers of a listed origin on every response, the tool's included", async () => {
    const handle = await handlerFor(await upstream(), {
      ...BEARER,
      cors: { allowedOrigins: [PAGE] },
    });
    const preflight = await handle(
      new Request(URL_, {
        method: "OPTIONS",
        headers: { origin: PAGE, "access-control-request-method": "POST" },
      }),
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(PAGE);
    expect(preflight.headers.get("access-control-allow-methods")).toBe("POST");
    expect(await preflight.text()).toBe("");

    const called = await handle(post(call("listPets"), { origin: PAGE }));
    expect(called.status).toBe(200);
    expect(called.headers.get("access-control-allow-origin")).toBe(PAGE);
    expect(called.headers.get("vary")).toBe("Origin");

    const refused = await handle(
      new Request(URL_, {
        method: "POST",
        headers: { ...HEADERS, origin: PAGE },
        body: call("listPets"),
      }),
    );
    expect(refused.status).toBe(401);
    expect(refused.headers.get("access-control-allow-origin")).toBe(PAGE);
    expect(refused.headers.get("access-control-expose-headers")).toContain(
      "WWW-Authenticate",
    );

    const other = await handle(
      post(call("listPets"), { origin: "https://other.example.com" }),
    );
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
    expect(other.headers.get("vary")).toBe("Origin");
  });

  it("refuses a body over the limit, by its declared and by its real length", async () => {
    const api = await upstream();
    const handle = await handlerFor(api, BEARER, { maxRequestBytes: 64 });
    const long = call("showPetById", { petId: "x".repeat(200) });
    expect((await handle(post(long))).status).toBe(413);
    // A stream has no declared length.
    const streamed = new Request(URL_, {
      method: "POST",
      headers: { ...HEADERS, authorization: `Bearer ${SERVER_TOKEN}` },
      body: new Blob([long]).stream(),
      duplex: "half",
    } as RequestInit);
    expect(streamed.headers.get("content-length")).toBeNull();
    expect((await handle(streamed)).status).toBe(413);
    expect(api.requests).toEqual([]);
  });

  it("stops at the time the platform leaves, when that is less than its own limit", async () => {
    let closed: (() => void) | undefined;
    const upstreamClosed = new Promise<void>((done) => (closed = done));
    const api = await startServer((_req, _res, raw) => {
      raw.socket.once("close", () => closed?.());
    });
    closers.push(() => api.close());
    const handle = await handlerFor(api, BEARER);
    const response = await handle(post(call("listPets")), { timeoutMs: 100 });
    expect(response.status).toBe(504);
    await upstreamClosed;

    const none = await handle(post(call("listPets")), { timeoutMs: 0 });
    expect(none.status).toBe(504);
    expect(api.requests).toHaveLength(1);
  });

  it("cancels the call when the platform says the caller has gone", async () => {
    let arrived: (() => void) | undefined;
    const called = new Promise<void>((done) => (arrived = done));
    let closed: (() => void) | undefined;
    const upstreamClosed = new Promise<void>((done) => (closed = done));
    const api = await startServer((_req, _res, raw) => {
      raw.socket.once("close", () => closed?.());
      arrived?.();
    });
    closers.push(() => api.close());
    const handle = await handlerFor(api, BEARER);
    const gone = new AbortController();
    void handle(
      new Request(URL_, {
        method: "POST",
        headers: { ...HEADERS, authorization: `Bearer ${SERVER_TOKEN}` },
        body: call("listPets"),
        signal: gone.signal,
      }),
    );
    await called;
    gone.abort();
    await upstreamClosed;
  });
});

describe("the web-standard handler: OAuth", () => {
  let auth: TestAuthServer;

  async function oauthHandler(api: TestServer): Promise<WebHandler> {
    auth = await startAuthServer();
    closers.push(() => auth.close());
    return handlerFor(api, {
      auth: {
        type: "oauth",
        issuer: auth.issuer,
        audience: TEST_AUDIENCE,
        allowPrivateNetwork: true,
        requiredScopes: ["mcp:tools"],
        writeScopes: ["mcp:write"],
      },
    });
  }
  const as = (token: string, body: string) =>
    new Request(URL_, {
      method: "POST",
      headers: { ...HEADERS, authorization: `Bearer ${token}` },
      body,
    });

  it("serves the protected resource metadata without a token", async () => {
    const handle = await oauthHandler(await upstream());
    const response = await handle(
      new Request(
        "https://mcp.example.test/.well-known/oauth-protected-resource/mcp",
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.json()).toMatchObject({
      resource: TEST_AUDIENCE,
      authorization_servers: [auth.issuer],
    });
  });

  it("answers 401 with the challenge, and a read with a token that has the scope", async () => {
    const api = await upstream();
    const handle = await oauthHandler(api);
    const missing = await handle(
      new Request(URL_, {
        method: "POST",
        headers: HEADERS,
        body: call("listPets"),
      }),
    );
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toContain(
      "resource_metadata=",
    );
    const token = await auth.sign();
    const read = await handle(as(token, call("listPets")));
    expect(read.status).toBe(200);
    // The caller's token is not what the API is sent.
    expect(JSON.stringify(api.requests)).not.toContain(token);
  });

  it("answers 403 with the write challenge before a write tool runs", async () => {
    const api = await upstream();
    const handle = await oauthHandler(api);
    const reader = await auth.sign();
    const refused = await handle(as(reader, call("deletePet", { petId: "1" })));
    expect(refused.status).toBe(403);
    expect(refused.headers.get("www-authenticate")).toContain(
      'error="insufficient_scope"',
    );
    expect(refused.headers.get("www-authenticate")).toContain("mcp:write");
    expect(api.requests).toEqual([]);

    const writer = await auth.sign({ scope: "mcp:tools mcp:write" });
    const done = await handle(as(writer, call("deletePet", { petId: "1" })));
    expect(done.status).toBe(200);
    expect(api.requests.map((r) => r.method)).toEqual(["DELETE"]);
  });
});

describe("the web-standard handler: the deadline covers authentication", () => {
  const NETWORK = { loopback: false, allowedHosts: new Set<string>() };
  const post = () =>
    new Request(URL_, {
      method: "POST",
      headers: { ...HEADERS, authorization: `Bearer ${SERVER_TOKEN}` },
      body: call("listPets"),
    });

  // An authenticator that waits, as OAuth does when it fetches the identity
  // provider's keys.
  function slow(ms: number, ok: boolean) {
    let servers = 0;
    const handler = new McpRequestHandler(
      {
        createServer: () => {
          servers += 1;
          throw new Error("no server may be made after the deadline");
        },
        info: { version: "0.0.0", toolCount: 0 },
        auth: {
          authenticate: async () => {
            await new Promise((resolve) => setTimeout(resolve, ms));
            return ok
              ? { ok: true as const }
              : {
                  ok: false as const,
                  status: 401 as const,
                  challenge: "Bearer",
                };
          },
        },
      },
      // Never called: there is no connection.
      () => NETWORK,
    );
    return { handler, servers: () => servers };
  }

  it("answers 504 when checking the token takes the time the platform left", async () => {
    const { handler, servers } = slow(400, true);
    const started = Date.now();
    const response = await handler.respond(post(), NETWORK, { timeoutMs: 40 });
    expect(response.status).toBe(504);
    expect(Date.now() - started).toBeLessThan(300);
    // The check ends later; nothing is started by it.
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(servers()).toBe(0);
  });

  it("answers 504, not a late 401, when a refusal comes after the deadline", async () => {
    const { handler } = slow(400, false);
    const started = Date.now();
    const response = await handler.respond(post(), NETWORK, { timeoutMs: 40 });
    expect(response.status).toBe(504);
    expect(Date.now() - started).toBeLessThan(300);
  });

  it("still answers 401 inside the deadline", async () => {
    const { handler } = slow(5, false);
    const response = await handler.respond(post(), NETWORK, {
      timeoutMs: 2000,
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
  });
});
