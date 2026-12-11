// The network rules of the upstream MCP connection (specs/137-mcp-upstream,
// "Network rules"; constitution II and VI), each with the case that is
// allowed and the case that is refused: a private address, one destination,
// redirects, and the limits of size and time.
import { afterEach, describe, expect, it } from "vitest";
import {
  ANSWER_ALLOWANCE_BYTES,
  MAX_REDIRECTS,
  UpstreamError,
} from "../../src/mcp-upstream/index.js";
import type { McpUpstreamClient } from "../../src/transport/upstream/index.js";
import {
  rpcId,
  startUpstream,
  writeEventStream,
  type TestUpstream,
} from "../helpers/mcp-upstream.js";
import {
  bearer,
  clientFor,
  failure,
  httpSettings,
  read,
  textOf,
  write,
} from "./helpers.js";

const upstreams: TestUpstream[] = [];
const clients: McpUpstreamClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const upstream of upstreams.splice(0)) await upstream.close();
});

async function upstreamOf(options: Parameters<typeof startUpstream>[0] = {}) {
  const upstream = await startUpstream(options);
  upstreams.push(upstream);
  return upstream;
}

function connect(
  upstream: Pick<TestUpstream, "url">,
  more: Parameters<typeof clientFor>[1] = {},
) {
  const client = clientFor(upstream, more);
  clients.push(client);
  return client;
}

describe("a private address", () => {
  const strict = { http: httpSettings({ allowPrivateNetwork: false }) };

  it.each([
    ["a loopback address", (port: string) => `https://127.0.0.1:${port}/mcp`],
    ["an IPv6 loopback address", (port: string) => `https://[::1]:${port}/mcp`],
    [
      "a name that resolves to loopback",
      (port: string) => `https://localhost:${port}/mcp`,
    ],
    ["the metadata address", () => "https://169.254.169.254/mcp"],
    ["a private address", () => "https://10.0.0.1/mcp"],
  ])(
    "is refused for %s: no connection, for the list and for a call",
    async (_name, url) => {
      const upstream = await upstreamOf();
      const client = connect({ url: url(new URL(upstream.url).port) }, strict);
      const listed = await failure(client.listTools());
      expect(listed.code).toBe("blocked-destination");
      expect(listed.message).toContain("http.allowPrivateNetwork");
      const called = await failure(
        client.callTool(write("delete_item", { id: "1" })),
      );
      expect(called.code).toBe("blocked-destination");
      expect(upstream.requests).toHaveLength(0);
    },
  );

  it("is reached when the operator allows it", async () => {
    const upstream = await upstreamOf();
    const client = connect(upstream);
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    expect(upstream.requests.length).toBeGreaterThan(0);
  });
});

describe("one destination", () => {
  it("is where every request goes, whatever the arguments say", async () => {
    const upstream = await upstreamOf();
    const other = await upstreamOf();
    const client = connect(upstream);
    const hostile = {
      url: other.url,
      host: new URL(other.url).host,
      Host: new URL(other.url).host,
      path: "/../admin",
      "mcp-session-id": "forged",
      authorization: "Bearer forged",
      headers: { Host: new URL(other.url).host, "X-Forwarded-Host": "evil" },
      __proto__: { polluted: true },
    };
    await client.callTool(read("whoami", hostile));
    await client.callTool(read(other.url, hostile));
    await client.listTools();

    expect(other.requests).toHaveLength(0);
    expect(upstream.requests.length).toBeGreaterThanOrEqual(5);
    for (const request of upstream.requests) {
      expect(request.method).toBe("POST");
      expect(request.url).toBe("/mcp");
      expect(request.headers["host"]).toBe(new URL(upstream.url).host);
      expect(request.headers["authorization"]).toBeUndefined();
      expect(request.headers["x-forwarded-host"]).toBeUndefined();
      expect(request.headers["mcp-session-id"]).not.toBe("forged");
    }
    // The arguments travelled, in the body.
    expect(upstream.calls[0]?.arguments).toMatchObject({ url: other.url });
  });
});

describe("a redirect", () => {
  /** Redirects the first `hops` requests of each chain to the next hop. */
  function redirecting(
    upstream: TestUpstream,
    status: number,
    hops: number,
    target: (hop: number) => string = (hop) => `/mcp?hop=${hop}`,
  ) {
    upstream.switches.intercept = (request, res) => {
      const at = Number(
        new URL(request.url, upstream.origin).searchParams.get("hop") ?? 0,
      );
      if (at >= hops) return false;
      res.writeHead(status, { location: target(at + 1) }).end("moved");
      return true;
    };
  }

  it.each([307, 308])(
    "to the same origin that keeps the request is followed (%i), with the credential",
    async (status) => {
      const upstream = await upstreamOf({ token: "tok-A1b2C3d4" });
      redirecting(upstream, status, 1);
      const client = connect(upstream, {
        credentialProvider: bearer("tok-A1b2C3d4"),
      });
      const result = await client.callTool(read("get_item", { id: "7" }));
      expect(textOf(result)).toContain('"id":"7"');
      const calls = upstream.rpc("tools/call");
      expect(calls.map((r) => r.url)).toEqual(["/mcp", "/mcp?hop=1"]);
      expect(calls[1]?.method).toBe("POST");
      expect(calls[1]?.body).toBe(calls[0]?.body);
      expect(calls[1]?.headers["authorization"]).toBe("Bearer tok-A1b2C3d4");
      expect(calls[1]?.headers["mcp-session-id"]).toBe(upstream.sessions[0]);
      expect(upstream.calls).toHaveLength(1);
    },
  );

  it("to another origin is refused, and nothing is sent there", async () => {
    const upstream = await upstreamOf({ token: "tok-A1b2C3d4" });
    const other = await upstreamOf();
    const client = connect(upstream, {
      credentialProvider: bearer("tok-A1b2C3d4"),
    });
    await client.listTools();
    redirecting(upstream, 307, 1, () => other.url);
    for (const call of [read("get_item", { id: "1" }), write("delete_item")]) {
      const error = await failure(client.callTool(call));
      expect(error.code).toBe("redirect-refused");
      expect(error.message).not.toContain(other.origin);
    }
    expect((await failure(client.listTools())).code).toBe("redirect-refused");
    expect(other.requests).toHaveLength(0);
    expect(upstream.calls).toHaveLength(0);
  });

  it("to another origin is refused during the handshake too", async () => {
    const upstream = await upstreamOf();
    const other = await upstreamOf();
    redirecting(upstream, 308, 1, () => other.url);
    const client = connect(upstream);
    expect((await failure(client.listTools())).code).toBe("redirect-refused");
    expect(other.requests).toHaveLength(0);
    expect(upstream.requests).toHaveLength(1);
  });

  it.each([301, 302, 303])(
    "that turns the POST into a GET is refused (%i), on the same origin too",
    async (status) => {
      const upstream = await upstreamOf();
      const client = connect(upstream);
      await client.listTools();
      redirecting(upstream, status, 1);
      const error = await failure(
        client.callTool(read("get_item", { id: "1" })),
      );
      expect(error.code).toBe("redirect-refused");
      expect(upstream.requests.some((r) => r.method === "GET")).toBe(false);
      expect(upstream.rpc("tools/call")).toHaveLength(1);
    },
  );

  it.each([
    ["with user info", (u: TestUpstream) => u.url.replace("//", "//user:pw@")],
    [
      "to the same host on another port",
      (u: TestUpstream) => u.url.replace(/:\d+/, ":1"),
    ],
    [
      "to another scheme",
      (u: TestUpstream) => u.url.replace("http:", "https:"),
    ],
    ["to a URL that is not one", () => "http://[not-a-host"],
  ])("%s is refused", async (_name, target) => {
    const upstream = await upstreamOf();
    const client = connect(upstream);
    await client.listTools();
    redirecting(upstream, 307, 1, () => target(upstream));
    const error = await failure(client.callTool(read("get_item", { id: "1" })));
    expect(error.code).toBe("redirect-refused");
    expect(upstream.rpc("tools/call")).toHaveLength(1);
  });

  it("is followed five times and no more", async () => {
    const upstream = await upstreamOf();
    const client = connect(upstream);
    await client.listTools();
    redirecting(upstream, 307, MAX_REDIRECTS);
    expect(
      textOf(await client.callTool(read("get_item", { id: "5" }))),
    ).toContain('"id":"5"');
    expect(upstream.rpc("tools/call")).toHaveLength(MAX_REDIRECTS + 1);

    redirecting(upstream, 307, MAX_REDIRECTS + 1);
    const error = await failure(client.callTool(read("get_item", { id: "6" })));
    expect(error.code).toBe("too-many-redirects");
    expect(upstream.calls).toHaveLength(1);
  });

  it("without a Location is an HTTP error, not a redirect", async () => {
    const upstream = await upstreamOf();
    const client = connect(upstream);
    await client.listTools();
    upstream.switches.intercept = (_request, res) => {
      res.writeHead(304).end();
      return true;
    };
    const error = await failure(client.callTool(read("get_item", { id: "1" })));
    expect(error.code).toBe("upstream-http");
    expect(error.status).toBe(304);
  });
});

describe("the size limit", () => {
  it.each([
    ["an event stream", false],
    ["JSON", true],
  ])("lets through an answer within it, as %s", async (_name, json) => {
    const upstream = await upstreamOf({ json });
    const client = connect(upstream, {
      http: httpSettings({ maxResponseBytes: 4096 }),
    });
    const result = await client.callTool(read("big", { bytes: 4096 }));
    expect(textOf(result)).toHaveLength(4096);
  });

  it.each([
    ["an event stream", false],
    ["JSON", true],
  ])(
    "ends a longer answer with 'response-too-large', as %s",
    async (_name, json) => {
      const upstream = await upstreamOf({ json });
      const client = connect(upstream, {
        http: httpSettings({ maxResponseBytes: 4096 }),
      });
      const error = await failure(
        client.callTool(
          read("big", { bytes: 4096 + ANSWER_ALLOWANCE_BYTES + 1024 }),
        ),
      );
      expect(error.code).toBe("response-too-large");
      expect(error.message).toContain("http.maxResponseBytes");
      // The next call has the whole limit again.
      expect(
        textOf(await client.callTool(read("big", { bytes: 100 }))),
      ).toHaveLength(100);
    },
  );

  it("drops the connection of an answer that does not end", async () => {
    const upstream = await upstreamOf();
    const client = connect(upstream, {
      http: httpSettings({ maxResponseBytes: 1024 }),
    });
    await client.listTools();
    let dropped = false;
    upstream.switches.intercept = (request, res) => {
      if (request.rpcMethod !== "tools/call") return false;
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.on("close", () => {
        dropped = true;
        clearInterval(timer);
      });
      // Notifications without end, and never the answer.
      const timer = setInterval(
        () =>
          res.write(
            `data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "x".repeat(8192) } })}\n\n`,
          ),
        1,
      );
      return true;
    };
    const error = await failure(client.callTool(read("get_item", { id: "1" })));
    expect(error.code).toBe("response-too-large");
    await expect.poll(() => dropped).toBe(true);
  });
});

describe("the time limit", () => {
  it("lets through an answer within it", async () => {
    const upstream = await upstreamOf();
    const client = connect(upstream, {
      http: httpSettings({ timeoutMs: 2000 }),
    });
    expect(textOf(await client.callTool(read("slow", { ms: 50 })))).toBe(
      "late",
    );
  });

  it("ends a slower call with 'timeout' and drops the connection", async () => {
    const upstream = await upstreamOf();
    const client = connect(upstream, {
      http: httpSettings({ timeoutMs: 300 }),
    });
    await client.listTools();
    let dropped = false;
    upstream.switches.intercept = (request, res) => {
      if (request.rpcMethod === "tools/call")
        res.on("close", () => (dropped = true));
      return false;
    };
    const started = Date.now();
    const error = await failure(client.callTool(read("slow", { ms: 5000 })));
    expect(error.code).toBe("timeout");
    expect(error.message).toContain("300 ms");
    expect(error.message).not.toContain("may have run");
    expect(Date.now() - started).toBeLessThan(2000);
    await expect.poll(() => dropped).toBe(true);
  });

  it("does not say of a write that it may have run when it was never sent", async () => {
    const upstream = await upstreamOf();
    // The credential is given for the handshake and the list, and then
    // takes longer than the call may last.
    let stall = false;
    const client = connect(upstream, {
      http: httpSettings({ timeoutMs: 300 }),
      credentialProvider: {
        resolve: () =>
          stall
            ? new Promise(() => undefined)
            : Promise.resolve({ headers: {} }),
        secrets: () => [],
      },
    });
    await client.listTools();
    stall = true;
    let left = false;
    const error = await failure(
      client.callTool(write("delete_item", { id: "1" }), {
        onDispatch: () => (left = true),
      }),
    );
    expect(error.code).toBe("timeout");
    expect(error.message).not.toContain("may have run");
    expect(left).toBe(false);
    expect(upstream.rpc("tools/call")).toHaveLength(0);

    // Once it is sent, the caller is told, and the message says so.
    stall = false;
    upstream.handlers.set("delete_item", () => new Promise(() => undefined));
    const sent = await failure(
      client.callTool(write("delete_item", { id: "2" }), {
        onDispatch: () => (left = true),
      }),
    );
    expect(sent.message).toContain("may have run");
    expect(left).toBe(true);
    expect(upstream.rpc("tools/call")).toHaveLength(1);
  });

  it("asks the caller before each request leaves, after the credential, and sends nothing when it refuses", async () => {
    const upstream = await upstreamOf();
    const order: string[] = [];
    const client = connect(upstream, {
      credentialProvider: {
        resolve: () => {
          order.push("credential");
          return Promise.resolve({ headers: {} });
        },
        secrets: () => [],
      },
    });
    await client.listTools();
    order.length = 0;
    const refusal = new UpstreamError("timeout", "the comparison is too old");
    let left = false;
    const error = await failure(
      client.callTool(write("delete_item", { id: "1" }), {
        beforeDispatch: () => {
          order.push("asked");
          throw refusal;
        },
        onDispatch: () => (left = true),
      }),
    );
    expect(error).toMatchObject({ code: "timeout", message: refusal.message });
    expect(error.message).not.toContain("may have run");
    expect(order).toEqual(["credential", "asked"]);
    expect(left).toBe(false);
    expect(upstream.rpc("tools/call")).toHaveLength(0);

    // Allowed, it is asked once for the one request, and the call is sent.
    let asked = 0;
    await client.callTool(write("delete_item", { id: "2" }), {
      beforeDispatch: () => void asked++,
    });
    expect(asked).toBe(1);
    expect(upstream.rpc("tools/call")).toHaveLength(1);
  });

  it("says of a write that it may have run, and does not send it again", async () => {
    const upstream = await upstreamOf();
    const client = connect(upstream, {
      http: httpSettings({ timeoutMs: 300 }),
    });
    await client.listTools();
    upstream.handlers.set("delete_item", () => new Promise(() => undefined));
    const error = await failure(
      client.callTool(write("delete_item", { id: "1" })),
    );
    expect(error.code).toBe("timeout");
    expect(error.message).toContain("may have run");
    expect(upstream.rpc("tools/call")).toHaveLength(1);
  });

  it("covers an event stream that sends without ever answering", async () => {
    const upstream = await upstreamOf();
    const client = connect(upstream, {
      http: httpSettings({ timeoutMs: 300 }),
    });
    await client.listTools();
    upstream.switches.intercept = (request, res) => {
      if (request.rpcMethod !== "tools/call") return false;
      writeEventStream(res, [], { end: false });
      const timer = setInterval(() => res.write(": keep-alive\n\n"), 20);
      res.on("close", () => clearInterval(timer));
      return true;
    };
    expect(
      (await failure(client.callTool(read("get_item", { id: "1" })))).code,
    ).toBe("timeout");
  });

  it("covers the handshake of the call that needs one", async () => {
    const upstream = await upstreamOf();
    const client = connect(upstream, {
      http: httpSettings({ timeoutMs: 300 }),
    });
    upstream.switches.intercept = (request) =>
      request.rpcMethod === "initialize";
    const started = Date.now();
    const error = await failure(client.callTool(read("get_item", { id: "1" })));
    expect(error.code).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(upstream.rpc("tools/call")).toHaveLength(0);
  });

  it("covers the wait for the credential", async () => {
    const upstream = await upstreamOf();
    const client = connect(upstream, {
      http: httpSettings({ timeoutMs: 200 }),
      credentialProvider: {
        resolve: () => new Promise(() => undefined),
        secrets: () => [],
      },
    });
    expect((await failure(client.listTools())).code).toBe("timeout");
    expect(upstream.requests).toHaveLength(0);
  });

  it("covers every page of a list together", async () => {
    const upstream = await upstreamOf({ pageSize: 1 });
    const client = connect(upstream, {
      http: httpSettings({ timeoutMs: 400 }),
    });
    await client.callTool(read("get_item", { id: "1" }));
    upstream.switches.intercept = async (request) => {
      if (request.rpcMethod === "tools/list")
        await new Promise((resolve) => setTimeout(resolve, 150));
      return false;
    };
    const error = await failure(client.listTools());
    expect(error.code).toBe("timeout");
    expect(upstream.rpc("tools/list").length).toBeLessThan(5);
  });

  it("is 'network' when nothing answers at the address", async () => {
    const upstream = await upstreamOf();
    const client = connect(upstream);
    await upstream.close();
    upstreams.length = 0;
    const error = await failure(client.listTools());
    expect(error.code).toBe("network");
    expect(error.message).toBe("the request to the upstream MCP server failed");
  });

  it("answers a result for another request with 'invalid-response', not a wait", async () => {
    const upstream = await upstreamOf();
    const client = connect(upstream);
    await client.listTools();
    upstream.switches.intercept = (request, res) => {
      if (request.rpcMethod !== "tools/call") return false;
      writeEventStream(
        res,
        [
          {
            jsonrpc: "2.0",
            id: Number(rpcId(request)) + 1000,
            result: { content: [] },
          },
        ],
        { end: false },
      );
      return true;
    };
    const started = Date.now();
    expect(
      (await failure(client.callTool(read("get_item", { id: "1" })))).code,
    ).toBe("invalid-response");
    expect(Date.now() - started).toBeLessThan(1500);
  });
});
