// Response shaping in the executor: which responses it applies to, where it
// sits relative to the size limit and redaction, and what the log records.
import { afterEach, describe, expect, it } from "vitest";
import {
  ApiExecutor,
  EnvCredentialProvider,
  type ApiExecutorOptions,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import {
  httpSettings,
  operation,
  startServer,
  textOf,
  type TestServer,
} from "./helpers.js";

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function respond(
  status: number,
  contentType: string | undefined,
  body: string,
): Promise<TestServer> {
  const s = await startServer((_req, res) => {
    res.writeHead(status, contentType ? { "content-type": contentType } : {});
    res.end(body);
  });
  servers.push(s);
  return s;
}

const getForecast = operation({ operationId: "forecast" });
const other = operation({ operationId: "other", pathTemplate: "/other" });

const SELECT = {
  select: ["properties.periods[].name"],
} as const;

const BODY = JSON.stringify({
  geometry: { coordinates: [1, 2, 3, 4, 5, 6, 7, 8] },
  properties: { periods: [{ name: "Tonight", icon: "https://x/y.png" }] },
});
const SHAPED = '{"properties":{"periods":[{"name":"Tonight"}]}}';

function setup(
  origin: string,
  more: Partial<ApiExecutorOptions> = {},
): { executor: ApiExecutor; entries: ExecutionLogEntry[] } {
  const entries: ExecutionLogEntry[] = [];
  const executor = new ApiExecutor({
    baseUrl: origin,
    http: httpSettings({ maxResponseBytes: 4096 }),
    responses: new Map([["forecast", SELECT]]),
    logger: { log: (entry) => entries.push(entry) },
    ...more,
  });
  return { executor, entries };
}

describe("ApiExecutor: response shaping", () => {
  it("returns only the selected fields, says so, and logs both sizes", async () => {
    const s = await respond(200, "application/geo+json", BODY);
    const { executor, entries } = setup(s.origin);
    const result = await executor.execute(getForecast, {});
    expect(result.isError).toBeUndefined();
    expect(textOf(result)).toBe(
      `HTTP 200 OK\nContent-Type: application/geo+json\n\n${SHAPED}\n\n` +
        `[response shaped by the server configuration: fields were left out; ${SHAPED.length} of ${BODY.length} bytes returned]`,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      operationId: "forecast",
      outcome: "ok",
      responseBytes: BODY.length,
      returnedBytes: SHAPED.length,
    });
  });

  it("leaves an operation without a response section exactly as before", async () => {
    const s = await respond(200, "application/json", BODY);
    const { executor, entries } = setup(s.origin);
    const result = await executor.execute(other, {});
    expect(textOf(result)).toBe(
      `HTTP 200 OK\nContent-Type: application/json\n\n${BODY}`,
    );
    expect(entries[0]).not.toHaveProperty("returnedBytes");
  });

  it("returns an error response unshaped", async () => {
    const error =
      '{"properties":{"periods":[]},"detail":"Not found","type":"x"}';
    const s = await respond(404, "application/problem+json", error);
    const { executor, entries } = setup(s.origin, {
      responses: new Map([["forecast", { ...SELECT, maxBytes: 5 }]]),
    });
    const result = await executor.execute(getForecast, {});
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe(
      `HTTP 404 Not Found\nContent-Type: application/problem+json\n\n${error}`,
    );
    expect(entries[0]).toMatchObject({ outcome: "http-error" });
    expect(entries[0]).not.toHaveProperty("returnedBytes");
  });

  it.each([
    ["text/plain; charset=utf-8", BODY],
    ["text/html", "<p>hello</p>"],
    [undefined, BODY],
  ])("passes a %s response through unchanged", async (type, body) => {
    const s = await respond(200, type, body);
    const { executor, entries } = setup(s.origin, {
      responses: new Map([["forecast", { ...SELECT, maxBytes: 5 }]]),
    });
    const result = await executor.execute(getForecast, {});
    expect(textOf(result).endsWith(`\n\n${body}`)).toBe(true);
    expect(entries[0]).not.toHaveProperty("returnedBytes");
  });

  it("leaves an empty body alone", async () => {
    const s = await respond(200, "application/json", "");
    const { executor, entries } = setup(s.origin);
    const result = await executor.execute(getForecast, {});
    expect(textOf(result)).toBe(
      "HTTP 200 OK\nContent-Type: application/json\n\n(empty body)",
    );
    expect(entries[0]).not.toHaveProperty("returnedBytes");
  });

  it("cuts the result to maxBytes after selecting", async () => {
    const s = await respond(200, "application/json", BODY);
    const { executor, entries } = setup(s.origin, {
      responses: new Map([["forecast", { ...SELECT, maxBytes: 20 }]]),
    });
    const result = await executor.execute(getForecast, {});
    expect(textOf(result)).toBe(
      `HTTP 200 OK\nContent-Type: application/json\n\n${SHAPED.slice(0, 20)}\n\n` +
        `[response shaped by the server configuration: fields were left out and the result was cut to its first 20 bytes; 20 of ${BODY.length} bytes returned]`,
    );
    expect(entries[0]).toMatchObject({ returnedBytes: 20 });
  });

  it("adds no note when maxBytes alone is not exceeded", async () => {
    const s = await respond(200, "application/json", BODY);
    const { executor, entries } = setup(s.origin, {
      responses: new Map([["forecast", { maxBytes: 4000 }]]),
    });
    const result = await executor.execute(getForecast, {});
    expect(textOf(result)).toBe(
      `HTTP 200 OK\nContent-Type: application/json\n\n${BODY}`,
    );
    expect(entries[0]).toMatchObject({ returnedBytes: BODY.length });
  });

  it("does not select from a body the size limit cut off, and says so", async () => {
    const s = await respond(200, "application/json", BODY);
    const { executor, entries } = setup(s.origin, {
      http: httpSettings({ maxResponseBytes: 30 }),
    });
    const text = textOf(await executor.execute(getForecast, {}));
    expect(text).toContain(`\n\n${BODY.slice(0, 30)}\n\n`);
    expect(text).toContain(
      "[response truncated: only the first 30 bytes are shown]",
    );
    expect(text).toContain(
      "[response not shaped: the body is not valid JSON, so no fields were left out]",
    );
    expect(entries[0]).toMatchObject({ truncated: true, returnedBytes: 30 });
  });

  it("redacts the credential before and after shaping", async () => {
    const secret = "s3cr3t-token-value";
    // The second copy is escaped, so only parsing the body reveals it.
    const escaped = [...secret]
      .map((ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`)
      .join("");
    const s = await respond(
      200,
      "application/json",
      `{"plain":"Bearer ${secret}","escaped":"${escaped}","dropped":1}`,
    );
    const { executor } = setup(s.origin, {
      credentialProvider: new EnvCredentialProvider(
        { type: "bearer", env: "TOKEN" },
        { TOKEN: secret },
      ),
      responses: new Map([["forecast", { omit: ["dropped"] }]]),
    });
    const text = textOf(await executor.execute(getForecast, {}));
    expect(text).not.toContain(secret);
    expect(text).toContain('{"plain":"[REDACTED]","escaped":"[REDACTED]"}');
  });

  // The credential arrives escaped, so it is only found after the body has
  // been written back; the limit and the size are those of what is returned.
  const ESCAPED = `{"x":"${"\\u0061bc123".repeat(10)}","dropped":1}`;
  const withKey = {
    credentialProvider: new EnvCredentialProvider(
      { type: "header", header: "X-Api-Key", env: "KEY" },
      { KEY: "abc123" },
    ),
  } as const;

  it("holds maxBytes, and logs the size, of the redacted body", async () => {
    const s = await respond(200, "application/json", ESCAPED);
    const { executor, entries } = setup(s.origin, {
      ...withKey,
      responses: new Map([["forecast", { select: ["x"], maxBytes: 70 }]]),
    });
    const text = textOf(await executor.execute(getForecast, {}));
    const [, body = "", note = ""] = text.split("\n\n");
    expect(body).toBe(`{"x":"${"[REDACTED]".repeat(6)}[RED`);
    expect(Buffer.byteLength(body)).toBe(70);
    expect(note).toContain(
      `the result was cut to its first 70 bytes; 70 of ${ESCAPED.length} bytes returned`,
    );
    expect(entries[0]).toMatchObject({ returnedBytes: 70 });
  });

  it("logs the size of the redacted body when nothing is cut", async () => {
    const s = await respond(200, "application/json", ESCAPED);
    const { executor, entries } = setup(s.origin, {
      ...withKey,
      responses: new Map([["forecast", { select: ["x"] }]]),
    });
    const text = textOf(await executor.execute(getForecast, {}));
    const [, body = "", note = ""] = text.split("\n\n");
    expect(body).toBe(`{"x":"${"[REDACTED]".repeat(10)}"}`);
    expect(note).toContain(`108 of ${ESCAPED.length} bytes returned`);
    expect(entries[0]).toMatchObject({ returnedBytes: 108 });
  });
});
