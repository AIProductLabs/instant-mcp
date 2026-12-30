import { parse } from "yaml";
import http from "node:http";
import { performance } from "node:perf_hooks";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { validateConfig, createRuntime } from "../../dist/index.js";
import { createMcpServer } from "../../dist/transport/server.js";
import { HttpTransportAdapter } from "../../dist/transport/http.js";
import { argumentsFrom, waitCall } from "./wait.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const listen = (s) =>
  new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)));

async function api({ takesMs, retryAfter }) {
  const seen = { starts: 0, checks: 0, times: [] };
  const jobs = new Map();
  const server = http.createServer((req, res) => {
    const json = (status, body, headers = {}) =>
      res
        .writeHead(status, { "content-type": "application/json", ...headers })
        .end(typeof body === "string" ? body : JSON.stringify(body));
    if (req.method === "POST") {
      const id = `job-${++seen.starts}`;
      jobs.set(id, performance.now());
      return json(
        202,
        { id, status: "queued" },
        { location: `/v1/exports/${id}` },
      );
    }
    if (req.url === "/v1/big")
      return json(200, '{"id":12345678901234567890,"status":"queued"}');
    const id = req.url.split("/").pop();
    seen.checks++;
    seen.times.push(Math.round(performance.now()));
    const over = performance.now() - jobs.get(id) >= takesMs;
    json(
      200,
      { id, status: over ? "succeeded" : "running" },
      !over && retryAfter ? { "retry-after": retryAfter } : {},
    );
  });
  const port = await listen(server);
  const loaded = await validateConfig(
    parse(`
version: 1
api: { baseUrl: "http://127.0.0.1:${port}/v1" }
http: { allowPrivateNetwork: true, timeoutMs: 1000 }
operations:
  createExport:
    description: Starts an export.
    allowWrite: true
    request: { method: POST, path: /exports }
    response: { headers: [Location] }
  getExport:
    description: The state of an export.
    request: { method: GET, path: "/exports/{id}", inputs: { id: { type: string } } }
    response: { headers: [Retry-After] }
  big:
    description: A long number.
    request: { method: GET, path: /big }
`),
    {},
  );
  const config = loaded.config ?? loaded;
  if (loaded.issues?.length) throw new Error(JSON.stringify(loaded.issues));
  return {
    seen,
    runtime: await createRuntime(config),
    close: () => server.close(),
  };
}
const rule = {
  state: "status",
  finished: ["succeeded"],
  failed: ["failed"],
  everyMs: 200,
  maxMs: 1000,
};

/** The runtime with a wait in the status call, or in the start call. */
const waiting = (runtime, r, inStart) =>
  new Proxy(runtime, {
    get(t, k) {
      if (k !== "callTool") {
        const v = Reflect.get(t, k, t);
        return typeof v === "function" ? v.bind(t) : v;
      }
      return async (name, args, options) => {
        const check = (id) =>
          waitCall(
            (signal) => t.callTool("getExport", { id }, { ...options, signal }),
            r,
            options.signal,
          );
        if (name === "getExport") {
          const { result, why, checks } = await check(args.id);
          return {
            ...result,
            body: `${result.body}\n[${why} after ${checks} checks]`,
          };
        }
        const started = await t.callTool(name, args, options);
        return inStart
          ? (await check(JSON.parse(started.body).id)).result
          : started;
      };
    },
  });
async function connect(runtime) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(runtime, { version: "0" }).connect(b);
  const client = new Client({ name: "prototype", version: "0" });
  await client.connect(a);
  return client;
}
const text = (r) => r.content[0].text.replace(/\s+/g, " ");

const experiments = {
  async "P1 wait inside the start call; the client gives up at 1 s and the agent tries again"() {
    const a = await api({ takesMs: 3000 });
    const c = await connect(waiting(a.runtime, { ...rule, maxMs: 5000 }, true));
    const said = [];
    for (let i = 0; i < 2; i++)
      await c
        .callTool({ name: "createExport", arguments: {} }, undefined, {
          timeout: 1000,
        })
        .then(
          (r) => said.push(text(r)),
          (e) => said.push(e.message),
        );
    await sleep(500);
    const before = a.seen.checks;
    await sleep(500);
    return {
      said,
      starts: a.seen.starts,
      checksAfterTheEnd: a.seen.checks - before,
    };
  },
  async "P2 start answers at once, wait in the status call (1 s each); job takes 2.5 s"() {
    const a = await api({ takesMs: 2500 });
    const c = await connect(waiting(a.runtime, rule));
    const said = [
      text(await c.callTool({ name: "createExport", arguments: {} })),
    ];
    do
      said.push(
        text(
          await c.callTool({ name: "getExport", arguments: { id: "job-1" } }),
        ),
      );
    while (!said.at(-1).includes("succeeded"));
    return { said, ...a.seen, times: undefined };
  },
  async "P3 client gives up during the status wait, then calls again"() {
    const a = await api({ takesMs: 1500 });
    const c = await connect(waiting(a.runtime, { ...rule, maxMs: 4000 }));
    await c.callTool({ name: "createExport", arguments: {} });
    const first = await c
      .callTool({ name: "getExport", arguments: { id: "job-1" } }, undefined, {
        timeout: 600,
      })
      .catch((e) => e.message);
    await sleep(100);
    const at = a.seen.checks;
    await sleep(600);
    const after = a.seen.checks - at;
    return {
      first,
      checksAfterCancel: after,
      second: text(
        await c.callTool({ name: "getExport", arguments: { id: "job-1" } }),
      ),
      starts: a.seen.starts,
    };
  },
  async "P4 Retry-After: 2, with everyMs 200"() {
    const out = {};
    for (const maxMs of [1000, 5000]) {
      const a = await api({ takesMs: 1900, retryAfter: "2" });
      await a.runtime.callTool("createExport", {});
      const t = performance.now();
      const r = await waitCall(
        () => a.runtime.callTool("getExport", { id: "job-1" }),
        { ...rule, maxMs },
      );
      out[`max ${maxMs}`] = {
        why: r.why,
        checks: r.checks,
        ms: Math.round(performance.now() - t),
      };
    }
    return out;
  },
  async "P5 HTTP transport with today's request limit (here 1.5 s), wait of 3 s"() {
    const a = await api({ takesMs: 2500 });
    await a.runtime.callTool("createExport", {});
    const w = waiting(a.runtime, { ...rule, maxMs: 3000 });
    const adapter = new HttpTransportAdapter({
      port: 0,
      requestTimeoutMs: 1500,
      info: { version: "0", toolCount: 1 },
      createServer: () => createMcpServer(w, { version: "0" }),
    });
    const url = `${(await adapter.listen()).replace(/\/mcp$/, "")}/mcp`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "getExport", arguments: { id: "job-1" } },
      }),
    });
    const out = { status: res.status, body: (await res.text()).slice(0, 160) };
    await (adapter.close ?? adapter.stop)?.call(adapter);
    return out;
  },
  async "P6 progress notifications: SDK transport with JSON answers, and with a stream"() {
    const out = {};
    for (const enableJsonResponse of [true, false]) {
      const srv = http.createServer(async (req, res) => {
        const s = new Server(
          { name: "p", version: "0" },
          { capabilities: { tools: {} } },
        );
        s.setRequestHandler(CallToolRequestSchema, async (r, extra) => {
          for (let i = 0; i < 5; i++) {
            await sleep(200);
            await extra.sendNotification({
              method: "notifications/progress",
              params: {
                progressToken: r.params._meta.progressToken,
                progress: i,
              },
            });
          }
          return { content: [{ type: "text", text: "done" }] };
        });
        const t = new StreamableHTTPServerTransport({ enableJsonResponse });
        await s.connect(t);
        await t.handleRequest(req, res);
      });
      const port = await listen(srv);
      const c = new Client({ name: "p", version: "0" });
      await c.connect(
        new StreamableHTTPClientTransport(
          new URL(`http://127.0.0.1:${port}/mcp`),
        ),
      );
      let n = 0;
      const said = await c
        .callTool({ name: "x", arguments: {} }, undefined, {
          timeout: 500,
          resetTimeoutOnProgress: true,
          onprogress: () => n++,
        })
        .then(text, (e) => e.message);
      out[enableJsonResponse ? "json" : "stream"] = { said, progress: n };
      await c.close();
      srv.closeAllConnections();
      srv.close();
    }
    return out;
  },
  async "P7 an id over 2^53"() {
    const a = await api({ takesMs: 0 });
    const { body } = await a.runtime.callTool("big", {});
    return {
      sent: body,
      parsed: String(JSON.parse(body).id),
      asJson: JSON.stringify(JSON.parse(body).id),
      safe: Number.isSafeInteger(JSON.parse(body).id),
    };
  },
  async "P8 arguments out of an address"() {
    const b = "https://api.example.com/v1",
      t = "/exports/{id}";
    const cases = [
      "/v1/exports/42",
      "https://api.example.com/v1/exports/42?api-version=2026-01-01",
      "https://evil.example/v1/exports/42",
      "//evil.example/v1/exports/42",
      "https://api.example.com@evil.example/v1/exports/42",
      "http://api.example.com/v1/exports/42",
      "https://api.example.com/v1/exports/a%2Fb",
      "/v1/exports/42/../../admin/1",
      "/v1/exports/%2e%2e",
      "/v1/other/42",
      "42",
      "javascript:alert(1)",
    ];
    return Object.fromEntries(
      cases.map((c) => [c, argumentsFrom(c, b, t, ["api-version"]) ?? "none"]),
    );
  },
};
const results = await Promise.all(
  Object.entries(experiments).map(async ([k, f]) => [
    k,
    await f().catch((e) => e.stack),
  ]),
);
for (const [k, v] of results)
  console.log(
    `\n## ${k}\n${typeof v === "string" ? v : JSON.stringify(v, null, 1)}`,
  );
process.exit(0);
