// CORS on /mcp for MCP clients that run in a browser page: the preflight,
// the headers on responses, and what stays refused.
import http from "node:http";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import type { RuntimeConfig } from "../../src/config/index.js";
import { createRuntime } from "../../src/runtime/index.js";
import {
  BearerTokenAuth,
  CORS_ALLOWED_HEADERS,
  CORS_MAX_AGE_SECONDS,
  createMcpServer,
  HttpTransportAdapter,
  type AuthDecision,
  type HttpTransportOptions,
  type InboundAuthenticator,
} from "../../src/transport/index.js";
import { httpSettings } from "../executor/helpers.js";

const PETSTORE = resolve(__dirname, "../openapi/fixtures/petstore.yaml");
const VERSION = "9.9.9-test";
const TOKEN = "cors-test-token-0123456789abcdefgh";
const PAGE = "https://inspector.example.com";
const OTHER_PAGE = "https://evil.test";

const config: RuntimeConfig = {
  version: 1,
  source: "/test/config.yaml",
  api: { openapi: PETSTORE, baseUrl: "https://api.example.com/v1" },
  operations: new Map([["listPets", { allowWrite: false }]]),
  http: httpSettings({ allowPrivateNetwork: false }),
  server: { transport: "http", host: "127.0.0.1", port: 0 },
};

/** Tool calls that reached the executor. */
let calls = 0;
const open: HttpTransportAdapter[] = [];

async function start(options: Partial<HttpTransportOptions> = {}) {
  const rt = await createRuntime({
    config,
    executor: {
      execute() {
        calls += 1;
        return Promise.resolve({ content: [{ type: "text", text: "ok" }] });
      },
    },
  });
  const adapter = new HttpTransportAdapter({
    createServer: () => createMcpServer(rt, { version: VERSION }),
    info: { version: VERSION, toolCount: rt.tools.length },
    port: 0,
    shutdownGraceMs: 200,
    ...options,
  });
  open.push(adapter);
  const url = await adapter.listen();
  return { url, origin: new URL(url).origin };
}

afterEach(async () => {
  calls = 0;
  await Promise.all(open.splice(0).map((a) => a.close()));
});

const JSON_HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};
const LIST = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
const CALL = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: "listPets", arguments: {} },
});

const post = (url: string, headers: Record<string, string>, body = LIST) =>
  fetch(url, {
    method: "POST",
    headers: { ...JSON_HEADERS, ...headers },
    body,
  });

const preflight = (url: string, origin: string) =>
  fetch(url, {
    method: "OPTIONS",
    headers: {
      origin,
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization,content-type",
    },
  });

const CORS_RESPONSE_HEADERS = [
  "access-control-allow-origin",
  "access-control-allow-methods",
  "access-control-allow-headers",
  "access-control-max-age",
  "access-control-expose-headers",
  "access-control-allow-credentials",
];
function corsHeaders(res: Response): Record<string, string> {
  return Object.fromEntries(
    CORS_RESPONSE_HEADERS.flatMap((name) => {
      const value = res.headers.get(name);
      return value === null ? [] : [[name, value]];
    }),
  );
}

/** A request with full control of the Host header, and the raw answer. */
function raw(
  url: string,
  options: http.RequestOptions,
  body?: string,
): Promise<{ status: number; headers: http.IncomingHttpHeaders }> {
  return new Promise((done, reject) => {
    const req = http.request(url, { agent: false, ...options }, (res) => {
      res.resume();
      res.on("end", () =>
        done({ status: res.statusCode ?? 0, headers: res.headers }),
      );
    });
    req.on("error", reject);
    req.end(body);
  });
}

/**
 * `fetch` as a page on `pageOrigin` gets it: the browser sends Origin, asks
 * first with a preflight when the request is not a simple one, and withholds
 * the response unless the server allows the origin. Response headers the
 * server does not expose are removed, as a page cannot read them.
 */
function browserFetch(pageOrigin: string): typeof fetch {
  const SAFE = new Set(["accept", "accept-language", "content-language"]);
  const READABLE = new Set([
    "cache-control",
    "content-language",
    "content-length",
    "content-type",
    "expires",
    "last-modified",
    "pragma",
  ]);
  const list = (value: string | null) =>
    (value ?? "")
      .split(",")
      .map((v) => v.trim().toLowerCase())
      .filter((v) => v !== "");
  const allowed = (res: Response) =>
    res.headers.get("access-control-allow-origin") === pageOrigin;

  return async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const unsafe = [...headers.keys()].filter((name) => !SAFE.has(name));
    if (unsafe.length > 0 || !["GET", "HEAD", "POST"].includes(method)) {
      const pre = await fetch(input, {
        method: "OPTIONS",
        headers: {
          origin: pageOrigin,
          "access-control-request-method": method,
          "access-control-request-headers": unsafe.sort().join(","),
        },
      });
      const allowHeaders = list(
        pre.headers.get("access-control-allow-headers"),
      );
      const methodOk =
        ["GET", "HEAD", "POST"].includes(method) ||
        list(pre.headers.get("access-control-allow-methods")).includes(
          method.toLowerCase(),
        );
      if (
        !pre.ok ||
        !allowed(pre) ||
        !methodOk ||
        !unsafe.every((name) => allowHeaders.includes(name))
      )
        throw new TypeError("Failed to fetch (CORS preflight)");
    }
    headers.set("origin", pageOrigin);
    const res = await fetch(input, { ...init, headers });
    if (!allowed(res)) throw new TypeError("Failed to fetch (CORS)");
    const exposed = list(res.headers.get("access-control-expose-headers"));
    const visible = new Headers();
    for (const [name, value] of res.headers)
      if (READABLE.has(name) || exposed.includes(name))
        visible.set(name, value);
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: visible,
    });
  };
}

describe("CORS: nothing configured", () => {
  it("sends no CORS header and does not answer a preflight", async () => {
    for (const options of [{}, { corsOrigins: [] }]) {
      const { url } = await start({
        ...options,
        auth: new BearerTokenAuth([TOKEN]),
      });
      // Not on loopback names, so the Origin check refuses the page.
      const pre = await preflight(url, PAGE);
      expect(pre.status).toBe(403);
      expect(corsHeaders(pre)).toEqual({});
      expect(pre.headers.get("vary")).toBeNull();

      // A local origin passes that check; the preflight has no token.
      const local = await preflight(url, "http://localhost:6274");
      expect(local.status).toBe(401);
      expect(corsHeaders(local)).toEqual({});
      expect(local.headers.get("vary")).toBeNull();

      const ok = await post(url, {
        origin: "http://localhost:6274",
        authorization: `Bearer ${TOKEN}`,
      });
      expect(ok.status).toBe(200);
      expect(corsHeaders(ok)).toEqual({});
      expect(ok.headers.get("vary")).toBeNull();
    }
  });

  it("answers with the same headers as a server that has no CORS option", async () => {
    const names = async (options: Partial<HttpTransportOptions>) => {
      const { url } = await start(options);
      const res = await raw(
        url,
        { method: "POST", headers: JSON_HEADERS },
        LIST,
      );
      return Object.keys(res.headers).sort();
    };
    expect(await names({ corsOrigins: [] })).toEqual(await names({}));
    expect(await names({})).not.toContain("vary");
  });
});

describe("CORS: an allowed origin", () => {
  it("answers the preflight with 204 before authentication", async () => {
    const { url } = await start({
      auth: new BearerTokenAuth([TOKEN]),
      corsOrigins: [PAGE],
    });
    const res = await preflight(url, PAGE);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(corsHeaders(res)).toEqual({
      "access-control-allow-origin": PAGE,
      "access-control-allow-methods": "POST",
      "access-control-allow-headers": CORS_ALLOWED_HEADERS,
      "access-control-max-age": String(CORS_MAX_AGE_SECONDS),
    });
    expect(res.headers.get("vary")).toBe("Origin");
    expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("allows the headers the SDK client sends", () => {
    const allowed = CORS_ALLOWED_HEADERS.split(", ");
    for (const name of [
      "authorization",
      "content-type",
      "accept",
      "mcp-protocol-version",
      "mcp-session-id",
      "last-event-id",
    ])
      expect(allowed).toContain(name);
  });

  it("does not ask the authenticator about a preflight", async () => {
    let asked = 0;
    const auth: InboundAuthenticator = {
      authenticate(): Promise<AuthDecision> {
        asked += 1;
        return Promise.resolve({ ok: false, status: 401, challenge: "Bearer" });
      },
    };
    const { url } = await start({ auth, corsOrigins: [PAGE] });
    expect((await preflight(url, PAGE)).status).toBe(204);
    expect(asked).toBe(0);
    expect((await post(url, { origin: PAGE })).status).toBe(401);
    expect(asked).toBe(1);
  });

  it("lets the page read the 401 and 403 challenges", async () => {
    const { url } = await start({
      auth: new BearerTokenAuth([TOKEN]),
      corsOrigins: [PAGE],
    });
    const res = await post(url, { origin: PAGE }, CALL);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
    expect(corsHeaders(res)).toEqual({
      "access-control-allow-origin": PAGE,
      "access-control-expose-headers": "WWW-Authenticate, x-request-id",
    });
    expect(res.headers.get("vary")).toBe("Origin");
    expect(calls).toBe(0);

    const forbidden: InboundAuthenticator = {
      authenticate: () =>
        Promise.resolve({
          ok: false,
          status: 403,
          challenge: 'Bearer error="insufficient_scope"',
        }),
    };
    const second = await start({ auth: forbidden, corsOrigins: [PAGE] });
    const denied = await post(second.url, { origin: PAGE }, CALL);
    expect(denied.status).toBe(403);
    expect(corsHeaders(denied)).toEqual({
      "access-control-allow-origin": PAGE,
      "access-control-expose-headers": "WWW-Authenticate, x-request-id",
    });
    expect(calls).toBe(0);
  });

  it("puts the headers on a successful answer and on other errors", async () => {
    const { url } = await start({
      auth: new BearerTokenAuth([TOKEN]),
      corsOrigins: [PAGE],
    });
    const authorization = `Bearer ${TOKEN}`;
    const ok = await post(url, { origin: PAGE, authorization });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("access-control-allow-origin")).toBe(PAGE);
    expect(ok.headers.get("vary")).toBe("Origin");
    expect(await ok.text()).toContain("listPets");

    const bad = await post(url, { origin: PAGE, authorization }, "{");
    expect(bad.status).toBe(400);
    expect(bad.headers.get("access-control-allow-origin")).toBe(PAGE);

    const get = await fetch(url, { headers: { origin: PAGE, authorization } });
    expect(get.status).toBe(405);
    expect(get.headers.get("access-control-allow-origin")).toBe(PAGE);
  });

  it("never sends Access-Control-Allow-Credentials or a wildcard", async () => {
    const { url } = await start({
      auth: new BearerTokenAuth([TOKEN]),
      corsOrigins: [PAGE],
    });
    for (const res of [
      await preflight(url, PAGE),
      await post(url, { origin: PAGE }),
      await post(url, { origin: PAGE, authorization: `Bearer ${TOKEN}` }),
    ]) {
      expect(res.headers.get("access-control-allow-credentials")).toBeNull();
      expect(res.headers.get("access-control-allow-origin")).toBe(PAGE);
    }
  });

  it("adds CORS headers to /mcp only", async () => {
    const { origin } = await start({ corsOrigins: [PAGE] });
    for (const path of ["/healthz", "/other"]) {
      const res = await fetch(`${origin}${path}`, {
        headers: { origin: PAGE },
      });
      expect(corsHeaders(res), path).toEqual({});
      expect(res.headers.get("vary"), path).toBeNull();
    }
    const pre = await preflight(`${origin}/healthz`, PAGE);
    expect(pre.status).toBe(405);
    expect(corsHeaders(pre)).toEqual({});
  });
});

describe("CORS: a page in a browser", () => {
  it("completes the preflight, reads the challenge, and lists tools with a token", async () => {
    const { url } = await start({
      auth: new BearerTokenAuth([TOKEN]),
      corsOrigins: [PAGE],
    });
    const page = browserFetch(PAGE);

    const challenge = await page(url, {
      method: "POST",
      headers: JSON_HEADERS,
      body: LIST,
    });
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get("www-authenticate")).toBe("Bearer");
    expect(challenge.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);

    // The SDK client, with the browser's rules applied to every request it
    // makes: its own headers have to pass the preflight.
    const client = new Client({ name: "browser-page", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        fetch: page,
        requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
      }),
    );
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(["listPets"]);
    const result = await client.callTool({ name: "listPets", arguments: {} });
    expect(result.content).toEqual([{ type: "text", text: "ok" }]);
    await client.close();
  });

  it("is refused on any other origin", async () => {
    // On another address than loopback, as behind a proxy: there the Origin
    // check does not apply and the browser is what refuses the page.
    const { url } = await start({
      host: "0.0.0.0",
      auth: new BearerTokenAuth([TOKEN]),
      corsOrigins: [PAGE],
    });
    const target = url.replace("0.0.0.0", "127.0.0.1");
    for (const other of [
      OTHER_PAGE,
      "http://inspector.example.com",
      "https://inspector.example.com:8443",
      "https://sub.inspector.example.com",
      "https://inspector.example.com.evil.test",
      "null",
    ]) {
      const pre = await preflight(target, other);
      expect(pre.status, other).toBe(401);
      expect(corsHeaders(pre), other).toEqual({});

      const res = await post(target, {
        origin: other,
        authorization: `Bearer ${TOKEN}`,
      });
      expect(corsHeaders(res), other).toEqual({});
      expect(res.headers.get("vary"), other).toBe("Origin");

      const page = browserFetch(other);
      await expect(
        page(target, {
          method: "POST",
          headers: { ...JSON_HEADERS, authorization: `Bearer ${TOKEN}` },
          body: LIST,
        }),
        other,
      ).rejects.toThrow(TypeError);
    }
  });
});

describe("CORS: DNS rebinding protection on loopback", () => {
  it("adds the allowed origin to the Origin check and nothing else", async () => {
    const { url, origin } = await start({ corsOrigins: [PAGE] });

    // The allowed page is accepted, where it was refused before.
    const allowed = await post(url, { origin: PAGE }, CALL);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(PAGE);
    expect(
      (await fetch(`${origin}/healthz`, { headers: { origin: PAGE } })).status,
    ).toBe(200);
    expect(calls).toBe(1);

    // Every other foreign origin is still answered 403, with no CORS header.
    for (const foreign of [
      OTHER_PAGE,
      "https://inspector.example.com.evil.test",
      "https://inspector.example.com:8443",
      "null",
    ]) {
      const res = await post(url, { origin: foreign }, CALL);
      expect(res.status, foreign).toBe(403);
      expect(corsHeaders(res), foreign).toEqual({});
      const pre = await preflight(url, foreign);
      expect(pre.status, foreign).toBe(403);
      expect(corsHeaders(pre), foreign).toEqual({});
    }

    // Local origins are accepted as before, and get no CORS header.
    const local = await post(url, { origin: "http://localhost:6274" }, CALL);
    expect(local.status).toBe(200);
    expect(corsHeaders(local)).toEqual({});
    expect(calls).toBe(2);
  });

  it("still refuses a foreign Host, even from the allowed origin", async () => {
    const { url } = await start({ corsOrigins: [PAGE] });
    const port = new URL(url).port;
    // A rebinding page: its own name resolves to 127.0.0.1, so the browser
    // sends that name in Host. Claiming the allowed origin does not help it.
    for (const host of [
      "evil.test",
      `evil.test:${port}`,
      "inspector.example.com",
    ]) {
      const res = await raw(
        url,
        { method: "POST", headers: { ...JSON_HEADERS, host, origin: PAGE } },
        CALL,
      );
      expect(res.status, host).toBe(403);
      expect(res.headers["access-control-allow-origin"], host).toBeUndefined();

      const pre = await raw(url, {
        method: "OPTIONS",
        headers: {
          host,
          origin: PAGE,
          "access-control-request-method": "POST",
        },
      });
      expect(pre.status, host).toBe(403);
      expect(pre.headers["access-control-allow-origin"], host).toBeUndefined();
    }
    expect(calls).toBe(0);
  });

  it("keeps both checks when a token is required", async () => {
    const { url } = await start({
      auth: new BearerTokenAuth([TOKEN]),
      corsOrigins: [PAGE],
    });
    const authorization = `Bearer ${TOKEN}`;
    const foreign = await post(
      url,
      { origin: OTHER_PAGE, authorization },
      CALL,
    );
    expect(foreign.status).toBe(403);
    expect(corsHeaders(foreign)).toEqual({});
    const rebound = await raw(
      url,
      {
        method: "POST",
        headers: {
          ...JSON_HEADERS,
          host: "evil.test",
          origin: PAGE,
          authorization,
        },
      },
      CALL,
    );
    expect(rebound.status).toBe(403);
    expect(calls).toBe(0);
  });
});
