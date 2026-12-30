// `operations.<id>.wait` (specs/313-finish-later): one call of a status
// operation checks until the work is done. Against a local API with jobs.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { responsePathWarnings } from "../src/cli/response-check.js";
import { ConfigError, parseConfig } from "../src/config/index.js";
import type { ExecutionLogEntry } from "../src/executor/index.js";
import { createHttpHandler, createRuntime } from "../src/index.js";
import type { ApiDescription } from "../src/openapi/index.js";
import { McpRequestHandler, requestTimeoutFor } from "../src/transport/http.js";
import { startServer, textOf, type TestServer } from "./executor/helpers.js";

const cleanup: (() => Promise<unknown>)[] = [];
// The tests that wait run side by side, so nothing is closed before the last.
afterAll(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

const load = (text: string, env: Record<string, string> = {}) =>
  parseConfig(parse(text), { source: "/x/instant-mcp.yaml", env });

const issuesOf = (text: string) => {
  try {
    load(text);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).issues;
  }
  throw new Error("expected ConfigError");
};

/** A document with one described GET and `lines` in its entry. */
const doc = (lines: string, origin = "https://api.example.com", more = "") => `
version: 1
api: { baseUrl: "${origin}" }
http: { allowPrivateNetwork: true${more} }
operations:
  getExport:
    description: The state of an export.
    request: { method: GET, path: "/exports/{id}", inputs: { id: { type: string } } }
${lines
  .split("\n")
  .map((line) => `    ${line}`)
  .join("\n")}
`;

const STATE =
  "wait: { state: status, finished: [succeeded], failed: [failed], everySeconds: 1, maxSeconds: 5 }";

type Reply = {
  status?: number;
  body?: unknown;
  type?: string;
  headers?: Record<string, string>;
  hold?: boolean;
};

/** An API that gives `replies` in turn, the last one again and again. */
async function api(replies: Reply[]): Promise<TestServer & { at: number[] }> {
  const at: number[] = [];
  const server = await startServer((_req, res) => {
    const reply = replies[Math.min(at.length, replies.length - 1)] ?? {};
    at.push(performance.now());
    if (reply.hold === true) return;
    res.writeHead(reply.status ?? 200, {
      "content-type": reply.type ?? "application/json",
      ...reply.headers,
    });
    res.end(
      typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body),
    );
  });
  cleanup.push(() => server.close());
  return Object.assign(server, { at });
}

async function setup(replies: Reply[], lines = STATE, more = "") {
  const upstream = await api(replies);
  const entries: ExecutionLogEntry[] = [];
  const config = load(doc(lines, upstream.origin, more));
  const runtime = await createRuntime(config, {
    logger: { log: (entry) => entries.push(entry) },
  });
  return { upstream, entries, config, runtime };
}

const running = { body: { id: 42, status: "running" } };
const done = { body: { id: 42, status: "succeeded", url: "u" } };

describe.concurrent("a call that waits", () => {
  it("returns the final answer, shaped, in one call with one log entry", async () => {
    const { runtime, upstream, entries } = await setup(
      [running, done],
      // The state is read although it is left out of the answer.
      `${STATE}\nresponse: { select: [url] }`,
    );
    const result = await runtime.callTool("getExport", { id: "42" });
    expect(result.ok).toBe(true);
    expect(result.body).toMatch(/^\{"url":"u"\}\n\n\[response shaped/);
    expect(result.body).not.toContain("Not finished");
    expect(upstream.requests.map((r) => r.url)).toEqual([
      "/exports/42",
      "/exports/42",
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ outcome: "ok", status: 200, checks: 2 });
  });

  it.each([
    ["the operation's", `${STATE}\naccept: application/vnd.example.v2+json`],
    ["the API's", STATE],
  ])("sends %s Accept header with each check", async (whose, lines) => {
    const upstream = await api([running, running, done]);
    const runtime = await createRuntime(
      load(
        doc(lines, upstream.origin).replace(
          "api: {",
          "api: { accept: application/json,",
        ),
      ),
    );
    expect((await runtime.callTool("getExport", { id: "42" })).ok).toBe(true);
    const accept =
      whose === "the API's"
        ? "application/json"
        : "application/vnd.example.v2+json";
    expect(upstream.requests.map((r) => r.headers.accept)).toEqual([
      accept,
      accept,
      accept,
    ]);
  });

  it("returns a failed state as an error with the whole answer", async () => {
    const { runtime, entries } = await setup(
      [{ body: { status: "failed", reason: "disk" } }],
      `${STATE}\nresponse: { select: [url] }`,
    );
    const result = await runtime.callTool("getExport", { id: "42" });
    expect(result).toMatchObject({ ok: false, status: 200 });
    expect(result.body).toBe(
      '{"status":"failed","reason":"disk"}\n\n[The work failed: status is "failed".]',
    );
    expect(entries).toMatchObject([
      { outcome: "failed", errorCode: "work-failed", status: 200, checks: 1 },
    ]);
  });

  it("returns the last answer with a note when the time is over", async () => {
    const { runtime } = await setup(
      [running],
      STATE.replace("maxSeconds: 5", "maxSeconds: 2"),
    );
    const started = performance.now();
    const result = await runtime.callTool("getExport", { id: "42" });
    expect(performance.now() - started).toBeLessThan(2000);
    expect(result.ok).toBe(true);
    expect(result.body).toBe(
      '{"id":42,"status":"running"}\n\n[Not finished after 1 second and 2 checks: status is "running". Call getExport again with the same arguments.]',
    );
  });

  it("drops a check that does not answer in time", async () => {
    const { runtime, entries } = await setup(
      [running, { hold: true }],
      STATE.replace("maxSeconds: 5", "maxSeconds: 2"),
    );
    const started = performance.now();
    const result = await runtime.callTool("getExport", { id: "42" });
    expect(performance.now() - started).toBeLessThan(2900);
    expect(result.ok).toBe(true);
    expect(result.body).toContain("after 2 seconds and 2 checks");
    expect(entries).toMatchObject([{ outcome: "ok", checks: 2 }]);
  });

  it("follows a finished job to its result", async () => {
    const { runtime } = await setup(
      [
        running,
        { status: 303, headers: { location: "/results/42" }, body: "" },
        { body: { results: [1] } },
      ],
      STATE.replace("state: status", "state: status, whenMissing: running"),
    );
    const result = await runtime.callTool("getExport", { id: "42" });
    expect(result).toMatchObject({ ok: true, body: '{"results":[1]}' });
  });

  it("waits as long as Retry-After asks", async () => {
    const { runtime, upstream } = await setup([
      { ...running, headers: { "retry-after": "2" } },
      done,
    ]);
    await runtime.callTool("getExport", { id: "42" });
    const [first = 0, second = 0] = upstream.at;
    expect(second - first).toBeGreaterThanOrEqual(1990);
  });

  it("returns at once when Retry-After is beyond the end", async () => {
    const { runtime, upstream } = await setup([
      { ...running, headers: { "retry-after": "600" } },
    ]);
    const result = await runtime.callTool("getExport", { id: "42" });
    expect(upstream.at).toHaveLength(1);
    expect(result.body).toContain("The API asks to wait 600 seconds");
  });

  it("reads the status in place of a field", async () => {
    const { runtime, entries } = await setup(
      [{ status: 202, body: "" }, { body: { rows: 3 } }],
      "wait: { runningStatus: [202], everySeconds: 1, maxSeconds: 5 }",
    );
    const result = await runtime.callTool("getExport", { id: "42" });
    expect(result).toMatchObject({ status: 200, body: '{"rows":3}' });
    expect(entries).toMatchObject([{ checks: 2 }]);
  });

  it("reads the state of an XML answer", async () => {
    const xml = (state: string) => ({
      type: "application/xml",
      body: `<job><state>${state}</state></job>`,
    });
    const { runtime } = await setup(
      [xml("running"), xml("succeeded")],
      `${STATE.replace("state: status", "state: job.state")}\nresponse: { xmlToJson: true }`,
    );
    const result = await runtime.callTool("getExport", { id: "42" });
    expect(result.body).toBe('{"job":{"state":"succeeded"}}');
  });

  it("ends at an error, which is returned as it is", async () => {
    const { runtime, entries } = await setup([
      running,
      { status: 500, body: { error: "x" } },
    ]);
    const result = await runtime.callTool("getExport", { id: "42" });
    expect(result).toMatchObject({ ok: false, status: 500 });
    expect(result.body).toBe('{"error":"x"}');
    expect(entries).toMatchObject([{ outcome: "http-error", checks: 2 }]);
  });

  it("counts each check in the call limit, and ends without room", async () => {
    const { runtime, upstream, entries } = await setup(
      [running],
      STATE,
      ", maxCallsPerMinute: 3",
    );
    const result = await runtime.callTool("getExport", { id: "42" });
    expect(upstream.requests).toHaveLength(3);
    expect(result.ok).toBe(true);
    expect(result.body).toContain('"status":"running"');
    expect(result.body).toContain("(http.maxCallsPerMinute) is reached");
    expect(entries).toMatchObject([{ outcome: "ok", checks: 3 }]);
  });

  it("makes no further check once the client cancels", async () => {
    const { runtime, upstream, entries } = await setup([running, done]);
    const client = new AbortController();
    const call = runtime.callTool(
      "getExport",
      { id: "42" },
      { signal: client.signal },
    );
    setTimeout(() => client.abort(), 300);
    expect(await call).toMatchObject({ ok: false, errorCode: "cancelled" });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(upstream.requests).toHaveLength(1);
    expect(entries).toMatchObject([{ errorCode: "cancelled", checks: 1 }]);
    // Nothing was lost: the next call gets the result.
    expect(await runtime.callTool("getExport", { id: "42" })).toMatchObject({
      ok: true,
    });
  });

  it("names call_operation in search mode, and says in the description that it waits", async () => {
    const upstream = await api([running]);
    const runtime = await createRuntime(
      load(
        `${doc(STATE.replace("maxSeconds: 5", "maxSeconds: 1"), upstream.origin)}tools: { mode: search }\n`,
      ),
    );
    const result = await runtime.callTool("call_operation", {
      operation: "getExport",
      arguments: { id: "42" },
    });
    expect(result.body).toContain("Call call_operation again");
    expect(
      (await runtime.callTool("describe_operation", { operation: "getExport" }))
        .body,
    ).toContain("Waits up to 1 second for the work to finish.");
  });

  it("redacts a numeric credential that the API repeats as the state", async () => {
    const upstream = await api([
      { body: { status: 123456 }, headers: { "retry-after": "600" } },
    ]);
    const runtime = await createRuntime(
      load(
        `${doc(STATE, upstream.origin)}credentials: { type: header, header: X-Key, env: KEY }\n`,
        { KEY: "123456" },
      ),
      { env: { KEY: "123456" } },
    );
    const result = await runtime.callTool("getExport", { id: "42" });
    expect(result.body).toContain("status is [REDACTED].");
    expect(result.body).not.toContain("123456");
  });

  it.each([
    [
      "XML",
      {
        type: "application/xml",
        body: "<job><status>failed</status><why>disk</why><token>secret&amp;value</token></job>",
      },
      "xmlToJson: true, select: [job.none]",
      '{"job":{"status":"failed","why":"disk","token":"[REDACTED]"}}',
    ],
    [
      "JSON",
      {
        body: '{"status": "failed", "n": 12345678901234567890, "token": "secret\\u0026value"}',
      },
      "select: [none]",
      '{"status":"failed","n":12345678901234567890,"token":"[REDACTED]"}',
    ],
  ] as [string, Reply, string, string][])(
    "redacts an escaped credential in the whole answer of failed work: %s",
    async (type, reply, response, expected) => {
      const upstream = await api([reply]);
      const env = { KEY: "secret&value" };
      const wait =
        type === "XML"
          ? STATE.replace("state: status", "state: job.status")
          : STATE;
      const runtime = await createRuntime(
        load(
          `${doc(`${wait}\nresponse: { ${response} }`, upstream.origin)}credentials: { type: header, header: X-Key, env: KEY }\n`,
          env,
        ),
        { env },
      );
      const result = await runtime.callTool("getExport", { id: "42" });
      expect(result.ok).toBe(false);
      expect(result.body.split("\n\n")[0]).toBe(expected);
    },
  );

  it("does nothing for an operation without wait", async () => {
    const { runtime, upstream, entries } = await setup([running], "name: get");
    const result = await runtime.callTool("get", { id: "42" });
    expect(result.body).toBe('{"id":42,"status":"running"}');
    expect(upstream.requests).toHaveLength(1);
    expect(entries[0]).not.toHaveProperty("checks");
    expect(runtime.tools[0]?.description).toBe("The state of an export.");
  });
});

describe.concurrent("over HTTP", () => {
  it("answers a wait longer than http.timeoutMs plus 5 seconds", async () => {
    // Eight checks a second apart: 7 seconds, over 1 + 5.
    const { runtime, upstream } = await setup(
      [...Array<Reply>(7).fill(running), done],
      STATE.replace("maxSeconds: 5", "maxSeconds: 10"),
      ", timeoutMs: 1000",
    );
    const server = http.createServer(await createHttpHandler(runtime));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanup.push(
      () =>
        new Promise((resolve) => {
          server.closeAllConnections();
          server.close(resolve);
        }),
    );
    const { port } = server.address() as AddressInfo;
    const client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${port}/mcp`),
      ) as Transport,
    );
    cleanup.push(() => client.close());
    const started = performance.now();
    const result = await client.callTool({
      name: "getExport",
      arguments: { id: "42" },
    });
    expect(performance.now() - started).toBeGreaterThan(6500);
    expect(textOf(result as { content: unknown[] })).toContain("succeeded");
    expect(upstream.requests).toHaveLength(8);
  }, 20_000);

  it("takes the longest wait for the limit of a request", () => {
    const of = (lines: string, more = "") =>
      requestTimeoutFor(load(doc(lines, undefined, more)));
    expect(of("name: a")).toBe(35_000);
    expect(of("wait: { runningStatus: [202] }")).toBe(50_000);
    expect(of(STATE)).toBe(35_000);
    expect(of(STATE, ", timeoutMs: 60000")).toBe(65_000);
  });

  it("ends the wait before the time a platform leaves", async () => {
    const { runtime, upstream } = await setup([running]);
    const { createMcpServer } = await import("../src/index.js");
    const local = { loopback: true, allowedHosts: new Set(["localhost"]) };
    const handler = new McpRequestHandler(
      {
        createServer: () => createMcpServer(runtime),
        info: { version: "1", toolCount: 1 },
        requestTimeoutMs: 10_000,
      },
      () => local,
    );
    const response = await handler.respond(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          host: "localhost",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "getExport", arguments: { id: "42" } },
        }),
      }),
      local,
      { timeoutMs: 3500 },
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Not finished after 1 second");
    expect(upstream.requests).toHaveLength(2);
  });
});

describe("what is refused", () => {
  it.each([
    ["wait: {}", "wait", "must have state and finished, or runningStatus"],
    ["wait: 5", "wait", "must be a mapping"],
    ["wait: { state: s }", "wait.finished", "is required"],
    ["wait: { state: 's[]', finished: [a] }", "wait.state", "without '[]'"],
    ["wait: { state: 's.', finished: [a] }", "wait.state", "not a valid path"],
    ["wait: { state: s, finished: [] }", "wait.finished", "at least one"],
    ["wait: { state: s, finished: [null] }", "wait.finished[0]", "a text"],
    [
      "wait: { state: s, finished: [a, 1], failed: [b, 1] }",
      "wait.failed[1]",
      "is in finished too",
    ],
    [
      "wait: { state: s, finished: [a], whenMissing: failed }",
      "wait.whenMissing",
      "must be finished or running",
    ],
    [
      "wait: { runningStatus: [202], state: s }",
      "wait.state",
      "not used together with runningStatus",
    ],
    ["wait: { runningStatus: [404] }", "wait.runningStatus[0]", "200 to 299"],
    [
      "wait: { runningStatus: [202], everySeconds: 0 }",
      "wait.everySeconds",
      "greater than 0",
    ],
    [
      "wait: { runningStatus: [202], everySeconds: 61 }",
      "wait.everySeconds",
      "at most 60",
    ],
    [
      "wait: { runningStatus: [202], maxSeconds: 241 }",
      "wait.maxSeconds",
      "at most 240",
    ],
    [
      "wait: { runningStatus: [202] }\nresponse: { stream: {} }",
      "wait",
      "response.stream",
    ],
  ])("%s", (lines, path, message) => {
    const issue = issuesOf(doc(lines)).find(
      (one) => one.path === `operations.getExport.${path}`,
    );
    expect(issue?.message).toContain(message);
  });

  it.each([
    ["api.mcp", "mcp: { url: 'https://a.example/mcp', tools: t.json"],
    [
      "api.graphql",
      "graphql: { url: 'https://a.example/g', schema: s.json, documents: d.graphql",
    ],
    ["api.soap", "soap: { url: 'https://a.example/s', wsdl: w.json"],
  ])("with %s", (name, api) => {
    expect(
      issuesOf(`
version: 1
api: { ${api}, sha256: ${"a".repeat(64)} } }
operations: { getExport: { wait: { runningStatus: [202] } } }
`),
    ).toContainEqual({
      path: "operations.getExport.wait",
      message: `is not used with ${name}: only an operation of an HTTP API is checked again`,
    });
  });

  it.each(["false", "true"])(
    "on a write, with allowWrite: %s",
    async (allow) => {
      const config = load(
        doc(`${STATE}\nallowWrite: ${allow}`).replace("GET", "POST"),
      );
      await expect(createRuntime(config)).rejects.toThrow(
        /operations\.getExport\.wait is only used on a read/,
      );
    },
  );
});

it("warns when the description has no such field", () => {
  const config = load(doc(STATE));
  const warnings = (properties: Record<string, unknown>) =>
    responsePathWarnings(config, {
      operations: [
        {
          operationId: "getExport",
          method: "GET",
          pathTemplate: "/exports/{id}",
          parameters: [],
          isWrite: false,
          documentedResponse: {
            document: {},
            schemas: [{ type: "object", properties }],
          },
        },
      ],
    } as unknown as ApiDescription);
  expect(warnings({ state: {} })).toEqual([
    expect.stringContaining('operations.getExport.wait.state: path "status"'),
  ]);
  expect(warnings({ status: {} })).toEqual([]);
});
