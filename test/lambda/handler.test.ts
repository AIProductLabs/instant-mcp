// The AWS Lambda adapter (specs/038-lambda-adapter), in process: the handler
// is called with the events a function URL and an API Gateway HTTP API send,
// and answers what the HTTP transport answers. The events are the examples
// of the AWS documentation (test/fixtures/lambda). Nothing here needs an AWS
// account or outside network access.
import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_RESULT_BYTES } from "../../src/lambda/event.js";
import {
  createLambdaFunction,
  NOT_STARTED_MESSAGE,
  RETRY_AFTER_MS,
  type LambdaHandler,
} from "../../src/lambda/handler.js";
import type {
  LambdaContext,
  LambdaHttpEvent,
  LambdaHttpResult,
} from "../../src/lambda/index.js";
import { sha256Hex } from "../../src/openapi/index.js";
import {
  startServer,
  textOf,
  type Recorded,
  type TestServer,
} from "../executor/helpers.js";

const ROOT = resolve(__dirname, "../..");
const PETSTORE_PATH = join(ROOT, "examples/petstore/openapi.yaml");
const PETSTORE_SHA256 = sha256Hex(readFileSync(PETSTORE_PATH));
const UPSTREAM_TOKEN = "lambda-upstream-secret-5d0c";
const SERVER_TOKEN = "lambda-inbound-token-0123456789abcdef";

const fixture = (name: string) =>
  JSON.parse(
    readFileSync(join(ROOT, "test/fixtures/lambda", name), "utf8"),
  ) as LambdaHttpEvent;

/** The two triggers the adapter supports, as AWS documents their events. */
const TRIGGERS = [
  ["a function URL", fixture("function-url.json")],
  ["an API Gateway HTTP API", fixture("api-gateway-http.json")],
] as const;
const FUNCTION_URL = TRIGGERS[0][1];

const MCP_HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};
const AUTHORIZED = { ...MCP_HEADERS, authorization: `Bearer ${SERVER_TOKEN}` };

/** The documented event, as one request: only what a request changes. */
function event(
  template: LambdaHttpEvent,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
): LambdaHttpEvent {
  const context = template.requestContext ?? {};
  return {
    ...template,
    rawPath: path,
    rawQueryString: "",
    headers: { host: context.domainName, ...headers },
    requestContext: { ...context, http: { ...context.http, method } },
    body: body ?? null,
    isBase64Encoded: false,
  };
}

const rpc = (method: string, params: unknown = {}, id = 1) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params });
const callShow = (petId: string) =>
  rpc("tools/call", { name: "showPetById", arguments: { petId } });

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

/** A local API in place of the pet store: it answers a caller with the token. */
async function upstream(
  answer: (req: Recorded, raw: IncomingMessage) => string | undefined = () =>
    '{"id":1,"name":"Rex"}',
): Promise<TestServer> {
  const server = await startServer((req, res, raw) => {
    const ok = req.headers.authorization === `Bearer ${UPSTREAM_TOKEN}`;
    const body = ok ? answer(req, raw) : '{"error":"no token"}';
    // No answer: the test decides when the request ends.
    if (body === undefined) return;
    res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
    res.end(body);
  });
  servers.push(server);
  return server;
}

/** The variables of a function that serves the pet store from `api`. */
function variables(api: TestServer): Record<string, string> {
  return {
    INSTANT_MCP_API: PETSTORE_PATH,
    INSTANT_MCP_API_SHA256: PETSTORE_SHA256,
    INSTANT_MCP_BASE_URL: `${api.origin}/v1`,
    INSTANT_MCP_ALLOW_PRIVATE_NETWORK: "true",
    INSTANT_MCP_OPERATIONS: "listPets,showPetById",
    INSTANT_MCP_TOKEN: UPSTREAM_TOKEN,
    INSTANT_MCP_SERVER_TOKEN: SERVER_TOKEN,
  };
}

interface Started {
  handler: LambdaHandler;
  /** Everything the function logged. */
  log: () => string;
  api: TestServer;
}

async function start(
  change: (env: Record<string, string>) => void = () => undefined,
  api?: TestServer,
  now?: () => number,
): Promise<Started> {
  const served = api ?? (await upstream());
  const env = variables(served);
  change(env);
  let text = "";
  const lambda = createLambdaFunction({
    env,
    log: (line) => void (text += line),
    ...(now !== undefined && { now }),
  });
  await lambda.started;
  return { handler: lambda.handler, log: () => text, api: served };
}

const json = (result: LambdaHttpResult) =>
  JSON.parse(result.body) as Record<string, unknown>;

/**
 * `fetch` for the SDK's client: each request becomes an event for the
 * handler, as the trigger would make it, and the result becomes the
 * response.
 */
function invoking(
  handler: LambdaHandler,
  template: LambdaHttpEvent,
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input as string | URL, init);
    const headers: Record<string, string> = {};
    request.headers.forEach((value, name) => (headers[name] = value));
    const text = await request.text();
    const result = await handler(
      event(
        template,
        request.method,
        new URL(request.url).pathname,
        headers,
        text === "" ? undefined : text,
      ),
    );
    return new Response(result.body === "" ? null : result.body, {
      status: result.statusCode,
      headers: result.headers,
    });
  };
}

describe.each(TRIGGERS)("the Lambda handler behind %s", (_name, template) => {
  it("lists and calls tools with the SDK client", async () => {
    const { handler, api } = await start();
    const client = new Client({ name: "test", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(
        // The host is not read: the event carries the name the trigger has.
        new URL("https://function.example/mcp"),
        {
          fetch: invoking(handler, template),
          requestInit: { headers: { authorization: `Bearer ${SERVER_TOKEN}` } },
        },
      ),
    );
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "listPets",
        "showPetById",
      ]);
      const result = await client.callTool({
        name: "showPetById",
        arguments: { petId: "1" },
      });
      expect(textOf(result as { content: unknown[] })).toContain(
        '{"id":1,"name":"Rex"}',
      );
      // An operation that was not selected is not a tool.
      await expect(
        client.callTool({ name: "createPet", arguments: {} }),
      ).rejects.toThrow(/createPet/);
    } finally {
      await client.close();
    }
    // The API got its own credential, never the token the caller sent.
    const call = api.requests.find((r) => r.url === "/v1/pets/1");
    expect(call?.headers.authorization).toBe(`Bearer ${UPSTREAM_TOKEN}`);
    expect(JSON.stringify(api.requests)).not.toContain(SERVER_TOKEN);
  });

  it("is stateless: a call needs no initialize and gets no session id", async () => {
    const { handler } = await start();
    const result = await handler(
      event(template, "POST", "/mcp", AUTHORIZED, callShow("1")),
    );
    expect(result.statusCode).toBe(200);
    expect(result.isBase64Encoded).toBe(false);
    expect(result.headers["content-type"]).toBe("application/json");
    expect(result.headers["mcp-session-id"]).toBeUndefined();
    expect(result.body).toContain("Rex");
  });

  it("answers /healthz without a token and without calling the API", async () => {
    const { handler, api } = await start();
    const result = await handler(event(template, "GET", "/healthz"));
    expect(result.statusCode).toBe(200);
    expect(json(result)).toMatchObject({ status: "ok", tools: 2 });
    const head = await handler(event(template, "HEAD", "/healthz"));
    expect(head).toMatchObject({ statusCode: 200, body: "" });
    expect(api.requests).toEqual([]);
  });

  it("answers 401 without the token and runs no tool", async () => {
    const { handler, api } = await start();
    for (const headers of [
      MCP_HEADERS,
      {
        ...MCP_HEADERS,
        authorization: "Bearer wrong-token-0123456789abcdef-0000",
      },
    ]) {
      const result = await handler(
        event(template, "POST", "/mcp", headers, callShow("1")),
      );
      expect(result.statusCode).toBe(401);
      expect(result.headers["www-authenticate"]).toMatch(/^Bearer/);
      expect(json(result)).toMatchObject({
        error: { message: "unauthorized" },
      });
    }
    expect(api.requests).toEqual([]);
  });

  it("answers 404 for another path and 405 for another method", async () => {
    const { handler } = await start();
    expect(
      (await handler(event(template, "GET", "/", AUTHORIZED))).statusCode,
    ).toBe(404);
    const get = await handler(event(template, "GET", "/mcp", AUTHORIZED));
    expect(get.statusCode).toBe(405);
    expect(get.headers["allow"]).toBe("POST");
  });

  it("logs a tool call with the id of the request, and no token", async () => {
    const { handler, log } = await start();
    const result = await handler(
      event(template, "POST", "/mcp", AUTHORIZED, callShow("1")),
    );
    const requestId = result.headers["x-request-id"];
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    const line = log()
      .split("\n")
      .find((l) => l.startsWith("{"));
    expect(JSON.parse(line ?? "{}")).toMatchObject({
      event: "tool-call",
      operationId: "showPetById",
      status: 200,
      requestId,
    });
    expect(log()).not.toContain(SERVER_TOKEN);
    expect(log()).not.toContain(UPSTREAM_TOKEN);
  });

  it("redacts the caller's token from a tool result and from the log", async () => {
    const { handler, log } = await start(
      undefined,
      // An API that repeats the path it was asked for.
      await upstream((req) => JSON.stringify({ asked: req.url })),
    );
    const result = await handler(
      event(template, "POST", "/mcp", AUTHORIZED, callShow(SERVER_TOKEN)),
    );
    expect(result.statusCode).toBe(200);
    expect(result.body).toContain("[REDACTED]");
    expect(result.body).not.toContain(SERVER_TOKEN);
    expect(log()).not.toContain(SERVER_TOKEN);
  });

  it("reads a body that arrives base64-encoded", async () => {
    const { handler } = await start();
    const result = await handler({
      ...event(template, "POST", "/mcp", AUTHORIZED),
      body: Buffer.from(callShow("1")).toString("base64"),
      isBase64Encoded: true,
    });
    expect(result.statusCode).toBe(200);
    expect(result.body).toContain("Rex");
  });
});

describe("the Lambda handler: limits", () => {
  it("refuses a body over the size cap", async () => {
    const { handler, api } = await start();
    const result = await handler(
      event(
        FUNCTION_URL,
        "POST",
        "/mcp",
        AUTHORIZED,
        callShow("x".repeat(4 * 1024 * 1024)),
      ),
    );
    expect(result.statusCode).toBe(413);
    expect(api.requests).toEqual([]);
  });

  it("refuses a body that is not JSON", async () => {
    const { handler } = await start();
    const result = await handler(
      event(FUNCTION_URL, "POST", "/mcp", AUTHORIZED, "{not json"),
    );
    expect(result.statusCode).toBe(400);
    expect(json(result)).toMatchObject({ error: { code: -32700 } });
  });

  it("answers 504 before Lambda's own time limit, and stops the upstream request", async () => {
    let closed: (() => void) | undefined;
    const upstreamClosed = new Promise<void>((done) => (closed = done));
    // The API never answers.
    const api = await upstream((_req, raw) => {
      raw.socket.once("close", () => closed?.());
      return undefined;
    });
    const { handler } = await start(undefined, api);
    const context: LambdaContext = {
      // One second is kept back for the answer, which leaves 150 ms.
      getRemainingTimeInMillis: () => 1_150,
    };
    const started = Date.now();
    const result = await handler(
      event(FUNCTION_URL, "POST", "/mcp", AUTHORIZED, callShow("1")),
      context,
    );
    expect(result.statusCode).toBe(504);
    expect(json(result)).toMatchObject({
      error: { message: "request timed out" },
    });
    expect(Date.now() - started).toBeLessThan(1_000);
    // The call was cancelled, so nothing is left running in the function.
    await upstreamClosed;
  });

  it("answers at once when Lambda leaves no time", async () => {
    const { handler, api } = await start();
    const result = await handler(
      event(FUNCTION_URL, "POST", "/mcp", AUTHORIZED, callShow("1")),
      { getRemainingTimeInMillis: () => 200 },
    );
    expect(result.statusCode).toBe(504);
    expect(api.requests).toEqual([]);
  });

  it("says so when a result is larger than a function can return", async () => {
    // Quotes are escaped once in the tool result and once more when Lambda
    // serializes the function's result: 2 MB of them is over the limit.
    const big = '"'.repeat(2 * 1024 * 1024);
    const { handler, log } = await start(
      (env) => (env["INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES"] = "5242880"),
      await upstream(() => big),
    );
    const result = await handler(
      event(FUNCTION_URL, "POST", "/mcp", AUTHORIZED, callShow("1")),
    );
    expect(result.statusCode).toBe(500);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(
      MAX_RESULT_BYTES,
    );
    expect(json(result)).toMatchObject({
      error: {
        message: expect.stringContaining(
          "INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES",
        ) as unknown,
      },
    });
    expect(result.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(log()).toContain("more than a function can return");
  });
});

describe("the Lambda handler: events", () => {
  it("removes the stage of an API Gateway API from the path", async () => {
    const { handler } = await start();
    const template = TRIGGERS[1][1];
    const staged: LambdaHttpEvent = {
      ...template,
      requestContext: { ...template.requestContext, stage: "prod" },
    };
    expect(
      (await handler(event(staged, "GET", "/prod/healthz"))).statusCode,
    ).toBe(200);
    expect(
      (
        await handler(
          event(staged, "POST", "/prod/mcp", AUTHORIZED, callShow("1")),
        )
      ).statusCode,
    ).toBe(200);
    // Without the stage in the path, the path is used as it is.
    expect((await handler(event(staged, "GET", "/healthz"))).statusCode).toBe(
      200,
    );
    // A stage named like the endpoint does not take the endpoint away.
    const named: LambdaHttpEvent = {
      ...template,
      requestContext: { ...template.requestContext, stage: "healthz" },
    };
    expect((await handler(event(named, "GET", "/healthz"))).statusCode).toBe(
      200,
    );
  });

  it("ignores a token in the query string", async () => {
    const { handler } = await start();
    const result = await handler({
      ...event(FUNCTION_URL, "POST", "/mcp", MCP_HEADERS, callShow("1")),
      rawQueryString: `authorization=${SERVER_TOKEN}&token=${SERVER_TOKEN}`,
    });
    expect(result.statusCode).toBe(401);
  });

  it.each([
    ["a test event", { key1: "value1" }],
    ["nothing", null],
    ["payload format 1.0", { version: "1.0", httpMethod: "GET", path: "/" }],
    [
      "a method that cannot be a request",
      event(FUNCTION_URL, "NOT A METHOD", "/healthz"),
    ],
    [
      "a header that cannot be one",
      event(FUNCTION_URL, "GET", "/healthz", { "bad name": "x" }),
    ],
  ])("answers 400 to %s", async (_what, invalid) => {
    const { handler, log } = await start();
    const result = await handler(invalid as LambdaHttpEvent);
    expect(result.statusCode).toBe(400);
    expect(json(result)).toMatchObject({
      error: { message: expect.stringContaining("2.0") as unknown },
    });
    expect(log()).toContain("payload format version 2.0");
  });
});

describe("the Lambda handler: a function that cannot start", () => {
  /** Every invocation is answered 503, and the reason is only in the log. */
  async function refused(
    change: (env: Record<string, string>) => void,
    api?: TestServer,
  ): Promise<string> {
    const { handler, log } = await start(change, api);
    for (const request of [
      event(FUNCTION_URL, "GET", "/healthz"),
      event(FUNCTION_URL, "POST", "/mcp", AUTHORIZED, callShow("1")),
    ]) {
      const result = await handler(request);
      expect(result.statusCode).toBe(503);
      expect(json(result)).toEqual({
        jsonrpc: "2.0",
        error: { code: -32000, message: NOT_STARTED_MESSAGE },
        id: null,
      });
    }
    expect(log()).not.toContain(SERVER_TOKEN);
    expect(log()).not.toContain(UPSTREAM_TOKEN);
    return log();
  }

  it("without inbound authentication", async () => {
    const log = await refused((env) => delete env["INSTANT_MCP_SERVER_TOKEN"]);
    expect(log).toContain("refusing to serve: without inbound authentication");
    expect(log).toContain("INSTANT_MCP_SERVER_TOKEN");
    expect(log).not.toContain("serving");
  });

  it("with a description that would be downloaded", async () => {
    const api = await upstream();
    const log = await refused(
      (env) => (env["INSTANT_MCP_API"] = `${api.origin}/v1/openapi.yaml`),
      api,
    );
    expect(log).toContain(
      "INSTANT_MCP_API must be the path of a file in the function's package, not a URL",
    );
    // Nothing was downloaded to find that out.
    expect(api.requests).toEqual([]);
  });

  it("without the hash of the description", async () => {
    const log = await refused((env) => delete env["INSTANT_MCP_API_SHA256"]);
    expect(log).toContain("INSTANT_MCP_API_SHA256 is not set");
  });

  it("with a description that is not the one that was pinned", async () => {
    const log = await refused(
      (env) => (env["INSTANT_MCP_API_SHA256"] = "0".repeat(64)),
    );
    expect(log).toContain(
      `the API description does not match INSTANT_MCP_API_SHA256: expected SHA-256 ${"0".repeat(64)}, actual ${PETSTORE_SHA256}`,
    );
  });

  it("without a description", async () => {
    expect(await refused((env) => delete env["INSTANT_MCP_API"])).toContain(
      "INSTANT_MCP_API is not set",
    );
    expect(
      await refused((env) => (env["INSTANT_MCP_API"] = "no-such-file.yaml")),
    ).toContain("no-such-file.yaml");
  });

  it("with a token that is too short, without printing it", async () => {
    const log = await refused(
      (env) => (env["INSTANT_MCP_SERVER_TOKEN"] = "short-token"),
    );
    expect(log).toContain("INSTANT_MCP_SERVER_TOKEN");
    expect(log).not.toContain("short-token");
  });

  it("with both a shared token and OAuth", async () => {
    const log = await refused((env) => {
      env["INSTANT_MCP_OAUTH_ISSUER"] = "https://idp.example.com/";
      env["INSTANT_MCP_OAUTH_AUDIENCE"] = "https://mcp.example.com/mcp";
    });
    expect(log).toContain("not both");
  });

  it("with OAuth below an API Gateway stage, where the sign-in metadata cannot be reached", async () => {
    const log = await refused((env) => {
      delete env["INSTANT_MCP_SERVER_TOKEN"];
      env["INSTANT_MCP_OAUTH_ISSUER"] = "https://idp.example.com/";
      env["INSTANT_MCP_OAUTH_AUDIENCE"] =
        "https://abc.execute-api.us-east-1.amazonaws.com/prod/mcp";
    });
    expect(log).toContain("INSTANT_MCP_OAUTH_AUDIENCE must end in /mcp");
    expect(log).toContain('"/prod/mcp"');
    expect(log).toContain("named API Gateway stage");
  });

  it("answers 503 at once when a start is not over in the time Lambda leaves", async () => {
    const api = await upstream();
    let text = "";
    const lambda = createLambdaFunction({
      env: variables(api),
      log: (line) => void (text += line),
    });
    // Not awaited: the start is still running.
    const result = await lambda.handler(
      event(FUNCTION_URL, "GET", "/healthz"),
      {
        getRemainingTimeInMillis: () => 500,
      },
    );
    expect(result.statusCode).toBe(503);
    expect(json(result)).toMatchObject({
      error: { message: NOT_STARTED_MESSAGE },
    });
    // The start went on, and the next invocation is served.
    await lambda.started;
    expect(
      (await lambda.handler(event(FUNCTION_URL, "GET", "/healthz"))).statusCode,
    ).toBe(200);
  });

  it("without the API's credential", async () => {
    const log = await refused((env) => delete env["INSTANT_MCP_TOKEN"]);
    expect(log).toContain("INSTANT_MCP_TOKEN is not set");
  });

  it("with an operation that is a write", async () => {
    const log = await refused(
      (env) => (env["INSTANT_MCP_OPERATIONS"] = "createPet"),
    );
    expect(log).toContain("createPet");
  });

  it("tries again after a while, not on every invocation", async () => {
    let time = 1_000_000;
    const api = await upstream();
    const env = variables(api);
    delete env["INSTANT_MCP_SERVER_TOKEN"];
    let text = "";
    const lambda = createLambdaFunction({
      env,
      log: (line) => void (text += line),
      now: () => time,
    });
    await lambda.started;
    const health = () => lambda.handler(event(FUNCTION_URL, "GET", "/healthz"));
    expect((await health()).statusCode).toBe(503);

    // What was wrong is put right, as when an identity provider is back.
    env["INSTANT_MCP_SERVER_TOKEN"] = SERVER_TOKEN;
    time += RETRY_AFTER_MS - 1;
    expect((await health()).statusCode).toBe(503);
    expect(text.match(/refusing to serve/g)).toHaveLength(1);

    time += 1;
    expect((await health()).statusCode).toBe(200);
    expect(text).toContain("serving 2 tool(s)");
  });
});

describe("the Lambda handler: what it says when it starts", () => {
  it("names the description, its hash, the tools and the check on callers", async () => {
    const { log } = await start((env) => {
      env["INSTANT_MCP_TRANSPORT"] = "http";
      env["INSTANT_MCP_HOST"] = "0.0.0.0";
      env["PORT"] = "8080";
    });
    const lines = log().trimEnd().split("\n");
    expect(lines.every((l) => l.startsWith("instant-mcp lambda: "))).toBe(true);
    expect(log()).toContain(`SHA-256 ${PETSTORE_SHA256}`);
    expect(log()).toContain("the description matches INSTANT_MCP_API_SHA256");
    expect(log()).toContain("serving 2 tool(s) to each invocation");
    expect(log()).toContain("callers of /mcp must send a bearer token");
    for (const name of ["INSTANT_MCP_TRANSPORT", "INSTANT_MCP_HOST", "PORT"])
      expect(log()).toContain(`${name} is set and not read`);
    expect(log()).not.toContain(SERVER_TOKEN);
    expect(log()).not.toContain(UPSTREAM_TOKEN);
  });

  it("writes nothing to disk: the working directory may be read-only", async () => {
    // The cache directory is one that cannot be made.
    const { handler } = await start(
      (env) => (env["INSTANT_MCP_CACHE_DIR"] = "/dev/null/instant-mcp"),
    );
    expect(
      (await handler(event(FUNCTION_URL, "GET", "/healthz"))).statusCode,
    ).toBe(200);
  });
});
