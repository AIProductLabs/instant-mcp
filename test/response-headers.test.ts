// `response.headers`: which headers of an answer the agent is given, and what
// is done to their values.
import { describe, expect, it } from "vitest";
import { ApiExecutor, type ExecutionLogEntry } from "../src/executor/index.js";
import type { ResponseOptions } from "../src/response/index.js";
import type { Runtime } from "../src/runtime/index.js";
import { callRuntimeTool, toMcpToolResult } from "../src/transport/index.js";
import { httpSettings, operation } from "./executor/helpers.js";

const NEXT = '<https://api.example.com/items?page=2>; rel="next"';

async function call(
  headers: Record<string, string>,
  response: ResponseOptions | undefined,
  answer: { status?: number; secret?: string } = {},
) {
  const entries: ExecutionLogEntry[] = [];
  const urls: string[] = [];
  const { secret } = answer;
  const executor = new ApiExecutor({
    baseUrl: "https://api.example.com",
    http: httpSettings(),
    ...(response !== undefined && {
      responses: new Map([["testOp", response]]),
    }),
    logger: { log: (entry) => entries.push(entry) },
    ...(secret !== undefined && {
      credentialProvider: {
        resolve: () => Promise.resolve({ headers: { "x-api-key": secret } }),
        secrets: () => [secret],
      },
    }),
    httpClient: {
      send: (request) => {
        urls.push(request.url.href);
        return Promise.resolve({
          status: answer.status ?? 200,
          statusText: "",
          headers: { "content-type": "application/json", ...headers },
          body: new TextEncoder().encode('{"a":1}'),
          truncated: false,
        });
      },
    },
  });
  const result = await executor.execute(operation(), {});
  return { result, entries, urls };
}

const text = (result: Parameters<typeof toMcpToolResult>[0]) =>
  toMcpToolResult(result).content[0];

describe("response.headers", () => {
  it("returns a listed header, and no other", async () => {
    const { result, urls, entries } = await call(
      { link: NEXT, "x-other": "SENTINEL" },
      { headers: ["Link", "X-Absent"] },
    );
    expect(result.headers).toEqual({ Link: NEXT });
    expect(text(result)).toEqual({
      type: "text",
      text: `HTTP 200\nContent-Type: application/json\nLink: ${NEXT}\n\n{"a":1}`,
    });
    // The address in it is not followed, and the log does not have it.
    expect(urls).toHaveLength(1);
    expect(JSON.stringify(entries)).not.toContain("page=2");
  });

  it.each([undefined, { maxBytes: 100 }, { headers: ["X-Absent"] }])(
    "returns none with %j",
    async (response) => {
      const { result } = await call({ link: NEXT }, response);
      expect(result).not.toHaveProperty("headers");
      expect(JSON.stringify(text(result))).not.toContain("page=2");
    },
  );

  it("returns them for an error too", async () => {
    const { result } = await call(
      { "retry-after": "30" },
      { headers: ["Retry-After"] },
      { status: 429 },
    );
    expect(result).toMatchObject({
      ok: false,
      headers: { "Retry-After": "30" },
    });
  });

  it("does not take a name from the prototype of an object", async () => {
    const { result } = await call({}, { headers: ["__proto__", "toString"] });
    expect(result).not.toHaveProperty("headers");
  });

  it("cuts a value to one line without hidden characters", async () => {
    const { result } = await call(
      { "x-next": " a\r\n\r\nb\u202e\u200b\tc " },
      { headers: ["X-Next"] },
    );
    expect(result.headers).toEqual({ "X-Next": "a b c" });
  });

  it("limits the length of a value", async () => {
    const of = async (length: number) =>
      (await call({ "x-next": "a".repeat(length) }, { headers: ["X-Next"] }))
        .result.headers?.["X-Next"];
    expect(await of(4096)).toBe("a".repeat(4096));
    expect(await of(4097)).toBe(`${"a".repeat(4095)}\u2026`);
  });
});

describe("a credential in a listed header", () => {
  const secret = "s3cret/value";

  it.each([
    ["as it is", secret],
    ["percent-encoded", encodeURIComponent(secret)],
    ["with a hidden character in it", "s3cret\u200b/value"],
  ])("is redacted %s", async (_how, written) => {
    const { result } = await call(
      { link: `<https://api.example.com/?key=${written}&page=2>` },
      { headers: ["Link"] },
      { secret },
    );
    expect(result.headers).toEqual({
      Link: "<https://api.example.com/?key=[REDACTED]&page=2>",
    });
  });

  it("leaves no part of itself where the value is cut", async () => {
    const { result } = await call(
      { "x-next": "a".repeat(4090) + secret + "b".repeat(20) },
      { headers: ["X-Next"] },
      { secret },
    );
    expect(result.headers?.["X-Next"]).toBe(`${"a".repeat(4090)}[REDA\u2026`);
  });

  it("is redacted when it is the caller's token", async () => {
    const { result } = await call(
      { location: "/items/token" },
      { headers: ["Location"] },
    );
    const given = await callRuntimeTool(
      { callTool: () => Promise.resolve(result) } as unknown as Runtime,
      { name: "x" },
      new AbortController().signal,
      ["token"],
    );
    expect(given.content[0]).toMatchObject({
      text: expect.stringContaining("Location: /items/[REDACTED]\n") as string,
    });
  });
});
