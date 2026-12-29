// `response.stream` (specs/312-streamed-answers): an answer that arrives in
// pieces is read up to a limit, and its items are one JSON list.
import type http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  ApiExecutor,
  type ExecutionLogEntry,
  type HttpClient,
} from "../src/executor/index.js";
import type { ResponseOptions } from "../src/response/index.js";
import {
  httpSettings,
  operation,
  startServer,
  textOf,
  type TestServer,
} from "./executor/helpers.js";

const EVENTS = "text/event-stream";
const LINES = "application/x-ndjson";

const servers: TestServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

interface Setup {
  readonly response?: ResponseOptions;
  readonly http?: Parameters<typeof httpSettings>[0];
  readonly method?: "GET" | "POST";
  readonly secret?: string;
  readonly signal?: AbortSignal;
  readonly status?: number;
  readonly httpClient?: HttpClient;
}

/** Calls an operation of an API that answers with `type` and `write`. */
async function call(
  type: string,
  write: (res: http.ServerResponse) => void,
  setup: Setup = {},
) {
  let dropped: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => (dropped = resolve));
  const server = await startServer((_req, res) => {
    res.on("close", dropped);
    res.writeHead(setup.status ?? 200, { "content-type": type });
    write(res);
  });
  servers.push(server);
  const entries: ExecutionLogEntry[] = [];
  const { secret } = setup;
  const executor = new ApiExecutor({
    baseUrl: server.origin,
    http: httpSettings(setup.http),
    responses: new Map([["testOp", setup.response ?? { stream: {} }]]),
    logger: { log: (entry) => entries.push(entry) },
    ...(setup.httpClient !== undefined && { httpClient: setup.httpClient }),
    ...(secret !== undefined && {
      credentialProvider: {
        resolve: () => Promise.resolve({ headers: { "x-api-key": secret } }),
        secrets: () => [secret],
        invalidate: () => Promise.resolve(true),
      },
    }),
  });
  const result = await executor.execute(
    operation({ method: setup.method ?? "GET" }),
    {},
    setup.signal === undefined ? {} : { signal: setup.signal },
  );
  return { result, entries, requests: server.requests, closed };
}

/** The list in a result, without the notes after it. */
const list = (body: string) =>
  JSON.parse(body.split("\n\n")[0] ?? "") as unknown;

describe("a stream that ends", () => {
  it("gives server-sent events as a JSON list", async () => {
    const { result, entries, requests } = await call(EVENTS, (res) => {
      res.write(': hello\n\nid: 1\ndata: {"a":1}\n\n');
      // No blank line after the last one: the body ended, so it is whole.
      res.end("event: note\ndata: plain\ndata: text");
    });
    expect(result).toMatchObject({
      ok: true,
      status: 200,
      contentType: "application/json",
      body: '[{"a":1},"plain\\ntext"]',
      truncated: false,
    });
    expect(textOf(result)).toContain("Content-Type: application/json\n\n[");
    expect(requests[0]?.headers.accept).toBe(
      "text/event-stream, application/x-ndjson, application/jsonl, application/json, */*;q=0.5",
    );
    expect(entries).toMatchObject([
      { outcome: "ok", status: 200, truncated: false, responseBytes: 64 },
    ]);
  });

  it.each([
    LINES,
    "application/ndjson; charset=utf-8",
    "application/jsonl",
    "application/stream+json",
  ])("gives the lines of %s as a JSON list", async (type) => {
    const { result } = await call(type, (res) => {
      // An item in two pieces, a blank line, and a number a double rounds.
      res.write('{"id":123456789');
      setTimeout(() => res.end('01234567890}\r\n\n[1]\nnot json\n"last"'), 20);
    });
    expect(result.body).toBe(
      '[{"id":12345678901234567890},[1],"not json","last"]',
    );
  });

  it("keeps the spaces of events that are text", async () => {
    const { result } = await call(EVENTS, (res) =>
      res.end("data: one\n\ndata:  two\n\ndata:  \n\n"),
    );
    expect(result.body).toBe('["one"," two"," "]');
  });

  it("is complete when it closes on the last item allowed", async () => {
    const { result } = await call(LINES, (res) => res.end("1\n2"), {
      response: { stream: { maxItems: 2 } },
    });
    expect(result).toMatchObject({ body: "[1,2]", truncated: false });
  });

  it("gives an empty list for a stream without items", async () => {
    const { result } = await call(LINES, (res) => res.end());
    expect(result).toMatchObject({ ok: true, body: "[]", truncated: false });
  });

  it("ends at the marker the operator names, without returning it", async () => {
    const { result, closed } = await call(
      EVENTS,
      (res) => res.write("data: 1\n\ndata: [DONE]\n\ndata: 2\n\n"),
      { response: { stream: { endData: "[DONE]" } } },
    );
    expect(result).toMatchObject({ body: "[1]", truncated: false });
    await closed;
  });

  it.each([
    ["with data", "event: done\ndata: 2\n\n", "[1,2]"],
    ["without data", "event: done\n\n", "[1]"],
  ])("ends at the event the operator names, %s", async (_name, last, body) => {
    const { result, closed } = await call(
      EVENTS,
      (res) => res.write(`data: 1\n\n${last}`),
      { response: { stream: { endEvent: "done" } } },
    );
    expect(result).toMatchObject({ body, truncated: false });
    await closed;
  });

  it("is shaped as a list, and the log has both sizes", async () => {
    const { result, entries } = await call(
      LINES,
      (res) => res.end('{"a":1,"b":2}\n{"a":3,"b":4}\n'),
      { response: { stream: { maxItems: 2 }, select: ["[].a"] } },
    );
    expect(result.body).toBe(
      '[{"a":1},{"a":3}]\n\n[stream stopped at response.stream.maxItems; 2 complete items read, and there may be more]\n[response shaped by the server configuration: fields were left out; 17 of 29 bytes returned]',
    );
    expect(entries).toMatchObject([{ returnedBytes: 17 }]);
  });

  it("is cut at maxBytes", async () => {
    const { result } = await call(LINES, (res) => res.end("1\n2\n"), {
      response: { stream: {}, maxBytes: 2 },
    });
    expect(result.body).toMatch(
      /^\[1\n\n\[response shaped .* cut to its first 2/,
    );
  });
});

describe("a stream that never ends", () => {
  /** Writes one item every few milliseconds until the client leaves. */
  const forever = (res: http.ServerResponse) => {
    let n = 0;
    const timer = setInterval(() => res.write(`data: ${n++}\n\n`), 5);
    res.on("close", () => clearInterval(timer));
  };

  it("stops at maxItems and drops the connection", async () => {
    const { result, closed } = await call(EVENTS, forever, {
      response: { stream: { maxItems: 3 } },
    });
    await closed;
    expect(list(result.body)).toEqual([0, 1, 2]);
    expect(result).toMatchObject({ ok: true, truncated: true });
    expect(result.body).toContain("there may be more]");
  });

  it.each([
    ["response.stream.maxMs", { maxMs: 100 }, 2000],
    ["http.timeoutMs", {}, 300],
    ["http.timeoutMs", { maxMs: 60_000 }, 300],
  ])("returns what it has at %s", async (name, stream, timeoutMs) => {
    const { result, entries, closed } = await call(EVENTS, forever, {
      response: { stream },
      http: { timeoutMs },
    });
    await closed;
    expect((list(result.body) as unknown[]).slice(0, 2)).toEqual([0, 1]);
    expect(result).toMatchObject({ ok: true, truncated: true });
    expect(result.body).toContain(`[stream stopped at ${name}; `);
    expect(entries).toMatchObject([{ outcome: "ok", truncated: true }]);
  });

  it("returns an empty list when nothing arrived in time", async () => {
    const { result } = await call(EVENTS, (res) => res.flushHeaders(), {
      response: { stream: { maxMs: 50 } },
    });
    expect(result.body).toBe(
      "[]\n\n[stream stopped at response.stream.maxMs; 0 complete items read, and there may be more]",
    );
  });

  it("is an error when the caller cancels", async () => {
    const stop = new AbortController();
    const { result, closed } = await call(
      EVENTS,
      (res) => {
        res.write("data: 1\n\n");
        setTimeout(() => stop.abort(), 30);
      },
      { signal: stop.signal },
    );
    await closed;
    expect(result).toMatchObject({ ok: false, errorCode: "cancelled" });
  });
});

describe("a stream that breaks", () => {
  it.each(["GET", "POST"] as const)(
    "returns the items so far as an error, and %s is sent once",
    async (method) => {
      const { result, entries, requests } = await call(
        LINES,
        (res) => {
          res.write('{"a":1}\n{"a":');
          setTimeout(() => res.destroy(), 30);
        },
        { method, secret: "k-123456" },
      );
      expect(result).toMatchObject({ ok: false, status: 200, truncated: true });
      expect(result.body).toBe(
        '[{"a":1}]\n\n[stream broke: the connection failed before its end, and the request was not sent again; 1 complete item read, and there may be more]',
      );
      expect(requests).toHaveLength(1);
      expect(entries).toMatchObject([
        { outcome: "failed", errorCode: "network", status: 200 },
      ]);
    },
  );
});

describe("an item over the size limit", () => {
  it("is left out, and the items before it are returned", async () => {
    const { result, closed } = await call(
      LINES,
      (res) => res.write(`"first"\n"${"x".repeat(5000)}"\n"after"\n`),
      { http: { maxResponseBytes: 1000 } },
    );
    await closed;
    expect(result.body).toBe(
      '["first"]\n\n[stream stopped at http.maxResponseBytes; 1 complete item read, and there may be more]',
    );
    expect(result.truncated).toBe(true);
  });
});

describe("a secret in a stream", () => {
  const secret = "sk-0123456789";
  const send = (type: string, body: string[]) =>
    call(
      type,
      (res) => {
        const next = () => {
          const piece = body.shift();
          if (piece === undefined) return res.end();
          res.write(piece);
          setTimeout(next, 10);
        };
        next();
      },
      { secret },
    );

  it("is found when the connection splits it", async () => {
    const { result } = await send(LINES, ['{"t":"a sk-01234', '56789 b"}\n']);
    expect(result.body).toBe('[{"t":"a [REDACTED] b"}]');
  });

  it("is found when the API splits it between items", async () => {
    const delta = (text: string) =>
      `data: ${JSON.stringify({ d: [{ text }], n: 1.0 })}\n\n`;
    const { result } = await send(EVENTS, [
      delta("key sk-0"),
      "data: 7\n\n",
      delta("12345"),
      delta("6789, twice sk-01"),
      delta("23456789."),
    ]);
    expect(list(result.body)).toEqual([
      { d: [{ text: "key [REDACTED]" }], n: 1 },
      7,
      { d: [{ text: "" }], n: 1 },
      { d: [{ text: ", twice [REDACTED]" }], n: 1 },
      { d: [{ text: "." }], n: 1 },
    ]);
  });

  it("is found between items that are plain text", async () => {
    const { result } = await send(LINES, ["sk-01234\n", "56789\n"]);
    expect(result.body).toBe('["[REDACTED]",""]');
  });

  it("is found inside an item nested too deeply to rewrite", async () => {
    const deep = `${"[".repeat(5000)}"${secret}"${"]".repeat(5000)}`;
    const { result } = await call(LINES, (res) => res.end(`${deep}\n1\n`), {
      secret,
      http: { maxResponseBytes: 20_000 },
    });
    expect(result.body).not.toContain(secret);
    expect(list(result.body)).toEqual([deep.replace(secret, "[REDACTED]"), 1]);
  });
});

describe("what is not a stream", () => {
  it("is returned as without the option", async () => {
    const { result } = await call("application/json", (res) =>
      res.end('{"a":1}'),
    );
    expect(result).toMatchObject({ body: '{"a":1}', truncated: false });
  });

  it("keeps the size limit", async () => {
    const { result } = await call("text/plain", (res) => res.end("abcdef"), {
      http: { maxResponseBytes: 3 },
    });
    expect(result.body).toMatch(/^abc\n\n\[response truncated/);
  });

  it("includes an error, whatever its type", async () => {
    const { result } = await call(EVENTS, (res) => res.end("data: no\n\n"), {
      status: 500,
    });
    expect(result).toMatchObject({ ok: false, body: "data: no\n\n" });
  });

  it("is a stream without the option, which is read as before", async () => {
    const lines = await call(LINES, (res) => res.end("1\n"), { response: {} });
    expect(lines.result.body).toBe("(binary body of 2 bytes omitted)");
    expect(lines.requests[0]?.headers.accept).toBe(
      "application/json, */*;q=0.5",
    );
  });

  it("is an answer that never came: the timeout is an error", async () => {
    const { result } = await call("text/plain", (res) => res.write("a"), {
      http: { timeoutMs: 100 },
    });
    expect(result).toMatchObject({ ok: false, errorCode: "timeout" });
  });
});

describe("a client that cannot hand over a body as it arrives", () => {
  const client = (
    type: string,
    body: string,
    truncated = false,
  ): HttpClient => ({
    send: () =>
      Promise.resolve({
        status: 200,
        statusText: "",
        headers: { "content-type": type },
        body: new TextEncoder().encode(body),
        truncated,
      }),
  });
  const run = async (httpClient: HttpClient) =>
    (await call(LINES, (res) => res.end(), { httpClient })).result.body;

  it("gives the items of the whole body", async () => {
    expect(await run(client(LINES, "1\n2"))).toBe("[1,2]");
    expect(await run(client(LINES, "1\n2", true))).toMatch(
      /^\[1\]\n\n\[stream stopped at http.maxResponseBytes/,
    );
    expect(await run(client("text/plain", "1\n2"))).toBe("1\n2");
  });
});
