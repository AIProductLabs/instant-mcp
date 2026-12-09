import { afterEach, describe, expect, it } from "vitest";
import {
  ApiExecutor,
  EnvCredentialProvider,
  type ApiExecutorOptions,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import type { NormalizedOperation } from "../../src/openapi/index.js";
import {
  httpSettings,
  operation,
  param,
  startServer,
  textOf,
  type TestServer,
} from "./helpers.js";

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function server(...args: Parameters<typeof startServer>) {
  const s = await startServer(...args);
  servers.push(s);
  return s;
}

const SECRET = "s3cr3t-token-value";

function executor(
  baseUrl: string,
  more: Partial<ApiExecutorOptions> = {},
): ApiExecutor {
  return new ApiExecutor({ baseUrl, http: httpSettings(), ...more });
}

const getItem = operation({
  operationId: "getItem",
  pathTemplate: "/items/{id}",
  parameters: [
    param("id", "path"),
    param("tags", "query", { schema: { type: "array" } }),
    param("X-Request-Id", "header"),
  ],
});

const createItem: NormalizedOperation = operation({
  operationId: "createItem",
  method: "POST",
  requestBody: { required: true, contentType: "application/json", schema: {} },
});

describe("ApiExecutor: requests and results", () => {
  it("builds the request and returns a JSON body as text", async () => {
    const s = await server((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"id":"1"}');
    });
    const result = await executor(`${s.origin}/v1`).execute(getItem, {
      path: { id: "1" },
      query: { tags: ["a", "b"] },
      header: { "X-Request-Id": "r1" },
    });
    expect(result.isError).toBeUndefined();
    expect(textOf(result)).toBe(
      'HTTP 200 OK\nContent-Type: application/json\n\n{"id":"1"}',
    );
    expect(s.requests[0]?.url).toBe("/v1/items/1?tags=a&tags=b");
    expect(s.requests[0]?.headers["x-request-id"]).toBe("r1");
    expect(s.requests[0]?.headers["user-agent"]).toMatch(/^instant-mcp\//);
  });

  it("sends a JSON body for writes", async () => {
    const s = await server((_req, res) => {
      res.writeHead(201);
      res.end();
    });
    const result = await executor(s.origin).execute(createItem, {
      body: { name: "x" },
    });
    expect(textOf(result)).toBe("HTTP 201 Created\n\n(empty body)");
    expect(s.requests[0]).toMatchObject({
      method: "POST",
      body: '{"name":"x"}',
    });
    expect(s.requests[0]?.headers["content-type"]).toBe("application/json");
  });

  it("marks non-2xx responses as tool errors", async () => {
    const s = await server((_req, res) => {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("nope");
    });
    const result = await executor(s.origin).execute(getItem, {
      path: { id: "1" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("HTTP 404 Not Found");
    expect(textOf(result)).toContain("nope");
  });

  it("summarizes a binary body instead of returning it", async () => {
    const s = await server((_req, res) => {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from([1, 2, 3]));
    });
    const result = await executor(s.origin).execute(getItem, {
      path: { id: "1" },
    });
    expect(textOf(result)).toContain("(binary body of 3 bytes omitted)");
  });

  it("rejects invalid arguments before any request", async () => {
    const s = await server((_req, res) => res.end());
    const result = await executor(s.origin).execute(getItem, {
      path: { id: "1" },
      url: "http://evil.test/",
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid-arguments");
    expect(s.requests).toHaveLength(0);
  });

  it.each([
    ["path traversal", { path: { id: "../../admin" } }],
    ["an encoded-slash attempt", { path: { id: "..%2fadmin" } }],
  ])("refuses %s without sending a request", async (_name, args) => {
    const s = await server((_req, res) => res.end());
    const result = await executor(`${s.origin}/v1`).execute(getItem, args);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("invalid-arguments");
    expect(s.requests).toHaveLength(0);
  });

  it("keeps the request on the configured origin for authority-like values", async () => {
    const s = await server((_req, res) => res.end("ok"));
    const result = await executor(`${s.origin}/v1`).execute(getItem, {
      path: { id: "@evil.test:80" },
      query: { tags: ["http://evil.test/"] },
    });
    expect(result.isError).toBeUndefined();
    expect(s.requests[0]?.url).toBe(
      "/v1/items/%40evil.test%3A80?tags=http%3A%2F%2Fevil.test%2F",
    );
  });
});

describe("ApiExecutor: limits", () => {
  it("times out a slow upstream", async () => {
    const s = await server(() => {
      /* never respond */
    });
    const result = await executor(s.origin, {
      http: httpSettings({ timeoutMs: 100 }),
    }).execute(getItem, { path: { id: "1" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Error (timeout)");
  });

  it("times out a body that never finishes", async () => {
    const s = await server((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("partial");
    });
    const result = await executor(s.origin, {
      http: httpSettings({ timeoutMs: 100 }),
    }).execute(getItem, { path: { id: "1" } });
    expect(textOf(result)).toContain("Error (timeout)");
  });

  it("truncates a body over the size cap", async () => {
    const s = await server((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("x".repeat(5_000));
    });
    const result = await executor(s.origin, {
      http: httpSettings({ maxResponseBytes: 100 }),
    }).execute(getItem, { path: { id: "1" } });
    const text = textOf(result);
    expect(text).toContain(`\n\n${"x".repeat(100)}\n\n[response truncated`);
    expect(text).not.toContain("x".repeat(101));
  });

  it("does not retry a failed write", async () => {
    const s = await server((_req, res) => res.socket?.destroy());
    const result = await executor(s.origin).execute(createItem, {
      body: { name: "x" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Error (network)");
    expect(s.requests).toHaveLength(1);
  });
});

describe("ApiExecutor: redirects", () => {
  it("follows a redirect within the base path", async () => {
    const s = await server((req, res) => {
      if (req.url === "/v1/items/1") {
        res.writeHead(302, { location: "/v1/items/2" });
        res.end();
      } else res.end(`at ${req.url}`);
    });
    const result = await executor(`${s.origin}/v1`).execute(getItem, {
      path: { id: "1" },
    });
    expect(textOf(result)).toContain("at /v1/items/2");
  });

  it("refuses a redirect to another origin without contacting it", async () => {
    const other = await server((_req, res) => res.end("other"));
    const s = await server((_req, res) => {
      res.writeHead(307, { location: `${other.origin}/items/1` });
      res.end();
    });
    const result = await executor(s.origin, {
      credentialProvider: new EnvCredentialProvider(
        { type: "bearer", env: "TOKEN" },
        { TOKEN: SECRET },
      ),
    }).execute(getItem, { path: { id: "1" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("redirect-refused");
    expect(other.requests).toHaveLength(0);
  });

  it("refuses a redirect outside the base path", async () => {
    const s = await server((_req, res) => {
      res.writeHead(301, { location: "/admin" });
      res.end();
    });
    const result = await executor(`${s.origin}/v1`).execute(getItem, {
      path: { id: "1" },
    });
    expect(textOf(result)).toContain("redirect-refused");
    expect(s.requests).toHaveLength(1);
  });

  it("refuses a same-origin redirect that carries userinfo", async () => {
    const s = await server((_req, res) => {
      const { host } = new URL(s.origin);
      res.writeHead(302, { location: `http://user:pw@${host}/items/2` });
      res.end();
    });
    const result = await executor(s.origin).execute(getItem, {
      path: { id: "1" },
    });
    expect(textOf(result)).toContain("redirect-refused");
    expect(s.requests).toHaveLength(1);
  });

  it("shares one timeout budget across the redirect chain", async () => {
    let hop = 0;
    const s = await server((_req, res) => {
      hop++;
      setTimeout(() => {
        res.writeHead(302, { location: `/items/${hop}` });
        res.end();
      }, 60);
    });
    const result = await executor(s.origin, {
      http: httpSettings({ timeoutMs: 150 }),
    }).execute(getItem, { path: { id: "1" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Error (timeout)");
    expect(textOf(result)).toContain("within 150 ms");
    expect(s.requests.length).toBeLessThanOrEqual(3);
  });

  it("does not follow a redirect once the timeout budget is spent", async () => {
    const sent: string[] = [];
    const result = await executor("http://api.test", {
      http: httpSettings({ timeoutMs: 20 }),
      httpClient: {
        async send(request) {
          sent.push(request.url.pathname);
          // The response arrives in time, but uses up the whole budget.
          await new Promise((resolve) => setTimeout(resolve, 40));
          return {
            status: 302,
            statusText: "Found",
            headers: { location: "/items/next" },
            body: new Uint8Array(),
            truncated: false,
          };
        },
      },
    }).execute(getItem, { path: { id: "1" } });
    expect(textOf(result)).toContain("Error (timeout)");
    expect(textOf(result)).toContain("within 20 ms");
    expect(sent).toEqual(["/items/1"]);
  });

  it("stops after too many redirects", async () => {
    const s = await server((_req, res) => {
      res.writeHead(302, { location: "/items/1" });
      res.end();
    });
    const result = await executor(s.origin, { maxRedirects: 2 }).execute(
      getItem,
      { path: { id: "1" } },
    );
    expect(textOf(result)).toContain("too-many-redirects");
    expect(s.requests).toHaveLength(3);
  });

  it("turns a 303 after a write into a GET without a body", async () => {
    const s = await server((req, res) => {
      if (req.method === "POST") {
        res.writeHead(303, { location: "/items/9" });
        res.end();
      } else res.end("done");
    });
    await executor(s.origin).execute(createItem, { body: { name: "x" } });
    expect(s.requests.map((r) => [r.method, r.body])).toEqual([
      ["POST", '{"name":"x"}'],
      ["GET", ""],
    ]);
  });
});

describe("ApiExecutor: destination safety", () => {
  it.each([
    ["rewritten by the URL parser", "/items/../../admin"],
    ["with an unbound variable", "/items/{missing}"],
  ])("sends nothing for a request URL %s", async (_name, pathTemplate) => {
    const s = await server((_req, res) => res.end());
    const logs: ExecutionLogEntry[] = [];
    const result = await executor(`${s.origin}/v1`, {
      logger: { log: (entry) => logs.push(entry) },
    }).execute(operation({ pathTemplate }), {});
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Error (request-rejected)");
    expect(s.requests).toHaveLength(0);
    expect(logs).toMatchObject([
      { outcome: "failed", errorCode: "request-rejected" },
    ]);
  });

  it.each(["127.0.0.1", "localhost"])(
    "blocks %s unless allowPrivateNetwork is set",
    async (host) => {
      const s = await server((_req, res) => res.end("reached"));
      const port = new URL(s.origin).port;
      const result = await executor(`http://${host}:${port}`, {
        http: httpSettings({ allowPrivateNetwork: false }),
      }).execute(getItem, { path: { id: "1" } });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("blocked-destination");
      expect(s.requests).toHaveLength(0);
    },
  );

  it("blocks the cloud metadata address", async () => {
    const result = await executor("http://169.254.169.254", {
      http: httpSettings({ allowPrivateNetwork: false }),
    }).execute(getItem, { path: { id: "1" } });
    expect(textOf(result)).toContain("blocked-destination");
  });
});

describe("ApiExecutor: credentials and logging", () => {
  it("sends the credential, keeps it out of output and logs, and lets it win over a header argument", async () => {
    const s = await server((req, res) => res.end(`seen ${req.url}`));
    const logs: ExecutionLogEntry[] = [];
    const op = operation({
      operationId: "withKey",
      parameters: [param("X-Api-Key", "header")],
    });
    const result = await executor(s.origin, {
      credentialProvider: new EnvCredentialProvider(
        { type: "header", env: "KEY", header: "X-Api-Key" },
        { KEY: SECRET },
      ),
      logger: { log: (e) => logs.push(e) },
    }).execute(op, { header: { "X-Api-Key": "attacker" } });
    expect(s.requests[0]?.headers["x-api-key"]).toBe(SECRET);
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(JSON.stringify(logs)).not.toContain(SECRET);
    expect(logs).toEqual([
      expect.objectContaining({
        operationId: "withKey",
        method: "GET",
        path: "/items",
        status: 200,
        outcome: "ok",
      }),
    ]);
  });

  it.each([
    ["a bearer token", { type: "bearer", env: "TOKEN" }],
    [
      "an API-key header",
      { type: "header", env: "TOKEN", header: "X-Api-Key" },
    ],
  ] as const)(
    "redacts %s that the upstream echoes back",
    async (_name, credentials) => {
      const s = await server((req, res) => {
        res.writeHead(401, `Bad ${req.headers.authorization ?? "-"}`, {
          "content-type": "application/json",
        });
        res.end(
          JSON.stringify({
            authorization: req.headers.authorization,
            key: req.headers["x-api-key"],
            raw: SECRET,
          }),
        );
      });
      const result = await executor(s.origin, {
        credentialProvider: new EnvCredentialProvider(credentials, {
          TOKEN: SECRET,
        }),
      }).execute(getItem, { path: { id: "1" } });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain(SECRET);
      expect(textOf(result)).toContain("[REDACTED]");
    },
  );

  it.each([
    ["followed", "ok", (p: string) => p],
    ["rejected", "too-many-redirects", (p: string) => p],
    ["percent-encoded", "ok", (p: string) => p.replace(/s/g, "%73")],
  ] as const)(
    "redacts the credential from a %s redirect path in the log",
    async (_name, outcome, encode) => {
      const s = await server((req, res) => {
        if (req.url?.startsWith("/items/1") === true) {
          res.writeHead(302, { location: encode(`/items/${SECRET}`) });
          res.end();
        } else if (outcome === "ok") res.end("done");
        else {
          res.writeHead(302, { location: encode(`/items/${SECRET}`) });
          res.end();
        }
      });
      const logs: ExecutionLogEntry[] = [];
      await executor(s.origin, {
        credentialProvider: new EnvCredentialProvider(
          { type: "bearer", env: "TOKEN" },
          { TOKEN: SECRET },
        ),
        logger: { log: (e) => logs.push(e) },
        maxRedirects: 2,
      }).execute(getItem, { path: { id: "1" } });
      expect(logs).toHaveLength(1);
      expect(logs[0]?.path).toBeDefined();
      expect(logs[0]?.path).toContain("[REDACTED]");
      expect(decodeURIComponent(JSON.stringify(logs))).not.toContain(SECRET);
    },
  );

  it("sends a bearer token", async () => {
    const s = await server((_req, res) => res.end());
    await executor(s.origin, {
      credentialProvider: new EnvCredentialProvider(
        { type: "bearer", env: "TOKEN" },
        { TOKEN: SECRET },
      ),
    }).execute(getItem, { path: { id: "1" } });
    expect(s.requests[0]?.headers.authorization).toBe(`Bearer ${SECRET}`);
  });

  it("reads the credential at invocation time", async () => {
    const s = await server((_req, res) => res.end());
    const env: NodeJS.ProcessEnv = {};
    const exec = executor(s.origin, {
      credentialProvider: new EnvCredentialProvider(
        { type: "bearer", env: "TOKEN" },
        env,
      ),
    });
    const missing = await exec.execute(getItem, { path: { id: "1" } });
    expect(textOf(missing)).toContain("credential-unavailable");
    expect(s.requests).toHaveLength(0);
    env["TOKEN"] = SECRET;
    await exec.execute(getItem, { path: { id: "1" } });
    expect(s.requests[0]?.headers.authorization).toBe(`Bearer ${SECRET}`);
  });

  it("does not log query strings", async () => {
    const s = await server((_req, res) => res.end());
    const logs: ExecutionLogEntry[] = [];
    await executor(s.origin, { logger: { log: (e) => logs.push(e) } }).execute(
      getItem,
      { path: { id: "1" }, query: { tags: ["private-value"] } },
    );
    expect(JSON.stringify(logs)).not.toContain("private-value");
  });
});

describe("ApiExecutor: cancellation", () => {
  it("drops the upstream request when the signal is aborted", async () => {
    let upstreamClosed = false;
    const s = await server((_req, _res, raw) => {
      /* never respond */
      raw.socket.once("close", () => (upstreamClosed = true));
    });
    const logs: ExecutionLogEntry[] = [];
    const cancel = new AbortController();
    const started = Date.now();
    const pending = executor(s.origin, {
      http: httpSettings({ timeoutMs: 30_000 }),
      logger: { log: (entry) => logs.push(entry) },
    }).execute(getItem, { path: { id: "1" } }, { signal: cancel.signal });
    await expect.poll(() => s.requests.length).toBe(1);
    cancel.abort();

    const result = await pending;
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Error (cancelled)");
    // Long before the 30 s timeout, and nothing is left running.
    expect(Date.now() - started).toBeLessThan(5_000);
    await expect.poll(() => upstreamClosed).toBe(true);
    expect(logs).toMatchObject([{ outcome: "failed", errorCode: "cancelled" }]);
  });

  it("sends nothing when the signal is already aborted", async () => {
    const s = await server((_req, res) => res.end("{}"));
    const result = await executor(s.origin).execute(
      getItem,
      { path: { id: "1" } },
      { signal: AbortSignal.abort() },
    );
    expect(textOf(result)).toContain("Error (cancelled)");
    expect(s.requests).toHaveLength(0);
  });

  it("does not follow a redirect after the signal is aborted", async () => {
    const cancel = new AbortController();
    const s = await server((_req, res) => {
      cancel.abort();
      res.writeHead(302, { location: "/items/2" });
      res.end();
    });
    const result = await executor(s.origin).execute(
      getItem,
      { path: { id: "1" } },
      { signal: cancel.signal },
    );
    expect(textOf(result)).toContain("Error (cancelled)");
    expect(s.requests).toHaveLength(1);
  });
});
