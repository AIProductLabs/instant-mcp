// `credentials.type: aws-sigv4` in the executor (specs/276-signed-requests),
// against a local server that checks what arrives by signing it again: what is
// signed, when a request is repeated, what an error says and what is redacted.
import type http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AwsCredentialsRef } from "../../src/config/index.js";
import {
  authorize,
  canonicalPath,
  sha256Hex,
} from "../../src/executor/aws-sigv4.js";
import { clockNote } from "../../src/executor/exchange.js";
import {
  ApiExecutor,
  credentialProviderFor,
  KEYCHAIN_REREAD_MS,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import { GraphqlExecutor } from "../../src/graphql/executor.js";
import type { NormalizedOperation } from "../../src/openapi/index.js";
import { MemoryKeychain } from "../helpers/keychain.js";
import {
  httpSettings,
  operation,
  param,
  startServer,
  textOf,
  type Recorded,
  type TestServer,
} from "./helpers.js";

const SECRET = "aws-secret-276+QQQQ/abcd";
const TOKEN = "aws-token-276//WWWW+efgh==";
const ID = "AKIAIOSFODNN7EXAMPLE";
const SCOPE = { region: "eu-west-1", service: "execute-api" };
const REF: AwsCredentialsRef = {
  type: "aws-sigv4",
  ...SCOPE,
  accessKeyIdEnv: "ID",
  env: "SECRET",
};
const WITH_TOKEN: AwsCredentialsRef = { ...REF, sessionTokenEnv: "TOKEN" };
const ENV = { ID, SECRET, TOKEN };

const servers: TestServer[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
async function serve(
  handler: (req: Recorded, res: http.ServerResponse) => void,
): Promise<TestServer> {
  const s = await startServer(handler);
  servers.push(s);
  return s;
}
const refuse =
  (status: number, headers: Record<string, string> = {}, body = "no") =>
  (_req: Recorded, res: http.ServerResponse) => {
    res.writeHead(status, headers);
    res.end(body);
  };

/** Whether what arrived is what was signed, with `secret`. */
function isSigned(req: Recorded | undefined, secret = SECRET): boolean {
  if (req === undefined) return false;
  const sent = req.headers.authorization ?? "";
  const names = /SignedHeaders=([^,]+)/.exec(sent)?.[1]?.split(";") ?? [];
  const url = new URL(req.url, "http://x");
  const { authorization } = authorize(
    {
      method: req.method,
      path: canonicalPath(url.pathname, { encodeAgain: true, normalize: true }),
      query: url.search.slice(1),
      headers: names.map((name) => [name, String(req.headers[name])]),
      bodyHash: sha256Hex(req.body),
    },
    { accessKeyId: ID, secretAccessKey: secret },
    SCOPE,
    String(req.headers["x-amz-date"]),
  );
  return authorization === sent;
}

function caller(
  api: TestServer,
  ref: AwsCredentialsRef = REF,
  env: Record<string, string> = ENV,
  keychain?: MemoryKeychain,
) {
  const log: ExecutionLogEntry[] = [];
  const executor = new ApiExecutor({
    baseUrl: api.origin,
    headers: { "X-Amz-Meta-Fixed": "a  b" },
    http: httpSettings({ maxResponseBytes: 8_192 }),
    credentialProvider: credentialProviderFor(ref, env, keychain),
    logger: { log: (entry) => void log.push(entry) },
  });
  return {
    log,
    call: async (op: NormalizedOperation = operation(), args = {}) =>
      textOf(await executor.execute(op, args)),
  };
}
const WRITE = operation({
  method: "POST",
  requestBody: {
    required: true,
    contentType: "application/json",
    schema: { type: "object" },
  },
} as Partial<NormalizedOperation>);
const BODY = { body: { text: "é (*)" } };

describe("a request", () => {
  it("is signed as it arrives, with a fixed header", async () => {
    const api = await serve((_req, res) => res.end("ok"));
    const op = operation({
      pathTemplate: "/items/{key}",
      parameters: [param("key", "path"), param("q", "query")],
    });
    const text = await caller(api).call(op, {
      path: { key: "a b+*(é)" },
      query: { q: "x*(1) +&=" },
    });
    expect(text).toContain("ok");
    const [req] = api.requests;
    expect(isSigned(req)).toBe(true);
    expect(isSigned(req, "another secret")).toBe(false);
    expect(req?.headers.authorization).toContain("x-amz-meta-fixed");
    expect(req?.headers).not.toHaveProperty("x-amz-security-token");
  });

  it("is signed with its body, and with the session token", async () => {
    const api = await serve((_req, res) => res.end("ok"));
    await caller(api, WITH_TOKEN).call(WRITE, BODY);
    const [req] = api.requests;
    expect(isSigned(req)).toBe(true);
    expect(req?.headers["x-amz-security-token"]).toBe(TOKEN);
    expect(req?.headers.authorization).toContain(
      "SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-meta-fixed;x-amz-security-token,",
    );
  });

  it.each([307, 303])(
    "that is redirected with %i is signed again",
    async (status) => {
      const api = await serve((req, res) => {
        if (req.url !== "/items") return void res.end("moved");
        res.writeHead(status, { location: "/other/a%20b?z=1&a=(2)" });
        res.end();
      });
      expect(await caller(api, WITH_TOKEN).call(WRITE, BODY)).toContain(
        "moved",
      );
      const [first, second] = api.requests;
      expect(api.requests).toHaveLength(2);
      expect(isSigned(first) && isSigned(second)).toBe(true);
      expect(second?.method).toBe(status === 303 ? "GET" : "POST");
      expect(second?.body === "").toBe(status === 303);
      expect(second?.headers.authorization).not.toBe(
        first?.headers.authorization,
      );
    },
  );

  it("is not sent to another origin", async () => {
    const other = await serve((_req, res) => res.end("no"));
    const api = await serve(refuse(307, { location: `${other.origin}/x` }));
    expect(await caller(api).call()).toContain("redirect-refused");
    expect(other.requests).toHaveLength(0);
  });

  it("is signed in GraphQL too, and says when the clocks differ", async () => {
    const api = await serve(
      refuse(403, { date: new Date(Date.now() + 600_000).toUTCString() }),
    );
    const executor = new GraphqlExecutor({
      url: `${api.origin}/graphql`,
      http: httpSettings(),
      credentialProvider: credentialProviderFor(REF, ENV),
    });
    const result = await executor.execute(
      {
        kind: "graphql",
        operationId: "Q",
        operationType: "query",
        document: "query Q { a }",
        isWrite: false,
        inputSchema: { type: "object" },
      } as unknown as Parameters<GraphqlExecutor["execute"]>[0],
      {},
    );
    expect(isSigned(api.requests[0])).toBe(true);
    expect(result.body).toContain("clock is 10 minutes behind");
  });
});

describe("a refused request", () => {
  it.each([401, 403])(
    "is sent once when the keys are the same (%i)",
    async (status) => {
      const api = await serve(refuse(status));
      expect(await caller(api).call()).toContain(String(status));
      expect(api.requests).toHaveLength(1);
    },
  );

  it("is repeated once, for a read, when the keys changed", async () => {
    const env = { ...ENV };
    const api = await serve((req, res) => {
      if (isSigned(req, "new-secret")) return void res.end("ok");
      env.SECRET = "new-secret";
      refuse(403)(req, res);
    });
    expect(await caller(api, REF, env).call()).toContain("ok");
    expect(api.requests).toHaveLength(2);
  });

  it("is never repeated for a write", async () => {
    const env = { ...ENV };
    const api = await serve((req, res) => {
      env.SECRET = "new-secret";
      refuse(403)(req, res);
    });
    expect(await caller(api, REF, env).call(WRITE, BODY)).toContain("403");
    expect(api.requests).toHaveLength(1);
  });

  it("is not repeated when the changed keys cannot be used", async () => {
    const env: Record<string, string> = { ...ENV };
    const api = await serve((req, res) => {
      env["SECRET"] = "";
      refuse(403)(req, res);
    });
    expect(await caller(api, REF, env).call()).toContain("403");
    expect(api.requests).toHaveLength(1);
  });

  it("reads the secret from the keychain again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const keychain = new MemoryKeychain({ "aws/secret": SECRET });
    const { accessKeyIdEnv, type, region, service } = REF as {
      accessKeyIdEnv: string;
    } & AwsCredentialsRef;
    const api = await serve((req, res) =>
      isSigned(req, "new-secret") ? void res.end("ok") : refuse(403)(req, res),
    );
    const { call } = caller(
      api,
      { type, region, service, accessKeyIdEnv, keychain: "aws/secret" },
      ENV,
      keychain,
    );
    expect(await call()).toContain("403");
    await keychain.set({ service: "aws", account: "secret" }, "new-secret");
    vi.advanceTimersByTime(KEYCHAIN_REREAD_MS);
    expect(await call()).toContain("ok");
    expect(api.requests).toHaveLength(3);
  });
});

describe("clocks that differ", () => {
  const minutes = (n: number) =>
    new Date(Date.now() + n * 60_000).toUTCString();

  it.each([
    [400, 20, "clock is 20 minutes behind the API's"],
    [401, -20, "clock is 20 minutes ahead of the API's"],
    [403, 60 * 5, "clock is 5 hours behind the API's"],
  ])("are named beside the answer (%i, %i min)", async (status, off, line) => {
    const api = await serve(
      refuse(status, { date: minutes(off) }, "Signature expired"),
    );
    const text = await caller(api).call();
    expect(text).toContain("Signature expired");
    expect(text).toContain(line);
    expect(text).toContain("a signature is only valid for a short time");
  });

  it.each([
    ["the API accepted it", 200, 20],
    ["the refusal is of another kind", 404, 20],
    ["they are close", 403, 0],
  ])("are not named when %s", async (_why, status, off) => {
    const api = await serve(refuse(status, { date: minutes(off) }));
    expect(await caller(api).call()).not.toContain("clock");
  });

  it("are compared with the time the request took", () => {
    const applied = {
      headers: {},
      perRequest: { usesClock: true as const, send: () => Promise.reject() },
    };
    const note = (date: string | undefined, sentAt: number, at: number) =>
      clockNote(
        applied,
        { status: 403, headers: date === undefined ? {} : { date } },
        sentAt,
        at,
      );
    const date = new Date(1_000_000_000).toUTCString();
    // The answer was written early, and took a minute to arrive.
    expect(note(date, 999_990_000, 1_000_060_000)).toBeUndefined();
    expect(note(date, 1_000_030_000, 1_000_030_000)).toBeUndefined();
    expect(note(date, 1_000_031_000, 1_000_031_000)).toContain("31 seconds");
    expect(note(date, 1_000_000_000 + 3 * 86_400_000, 2e12)).toContain(
      "3 days",
    );
    expect(note(undefined, 0, 0)).toBeUndefined();
    expect(note("soon", 0, 0)).toBeUndefined();
    expect(
      clockNote({ headers: {} }, { status: 403, headers: { date } }, 0, 0),
    ).toBeUndefined();
  });
});

describe("what is never shown", () => {
  it("is redacted from an answer that repeats it, and from the log", async () => {
    const api = await serve((req, res) => {
      const auth = req.headers.authorization ?? "";
      const signature = auth.split("Signature=")[1] ?? "";
      res.writeHead(403, { "content-type": "application/xml" });
      res.end(
        `<E><A>${auth}</A><B>${signature}</B><C>x-amz-security-token:${String(req.headers["x-amz-security-token"])}</C><D>${SECRET}</D></E>`,
      );
    });
    const { call, log } = caller(api, WITH_TOKEN);
    const text = await call();
    const auth = api.requests[0]?.headers.authorization ?? "";
    expect(auth).toContain("Signature=");
    const all = text + JSON.stringify(log);
    for (const secret of [
      SECRET,
      TOKEN,
      auth,
      auth.split("Signature=")[1] ?? "",
    ])
      expect(all).not.toContain(secret);
    expect(text.match(/\[REDACTED\]/g)).toHaveLength(4);
  });

  it("is redacted for both requests of a redirect", async () => {
    let first = "";
    const api = await serve((req, res) => {
      if (req.url === "/items") {
        first = req.headers.authorization ?? "";
        return refuse(307, { location: "/b" })(req, res);
      }
      res.end(`${first} ${req.headers.authorization ?? ""}`);
    });
    const text = await caller(api).call();
    expect(text).not.toContain("Signature=");
  });
});

describe("keys that are missing or cannot be used", () => {
  it.each([
    [{ ...ENV, SECRET: "" }, "environment variable SECRET is unset or empty"],
    [{ ...ENV, ID: "" }, "environment variable ID is unset or empty"],
    [{ ...ENV, TOKEN: "" }, "environment variable TOKEN is unset or empty"],
    [{ ...ENV, SECRET: "hunter2\n" }, "a character an AWS key does not have"],
    [{ ...ENV, ID: "hunter2, x" }, "a character an AWS key does not have"],
    [{ ...ENV, TOKEN: "hunter2 x" }, "a character an AWS key does not have"],
  ])("send nothing: %#", async (env, message) => {
    const api = await serve((_req, res) => res.end("ok"));
    const text = await caller(api, WITH_TOKEN, env).call();
    expect(text).toContain("credential-unavailable");
    expect(text).toContain(message);
    expect(text).not.toContain("hunter2");
    expect(api.requests).toHaveLength(0);
  });

  it("are told apart by the keychain entry's name", async () => {
    const api = await serve((_req, res) => res.end("ok"));
    const ref: AwsCredentialsRef = {
      type: "aws-sigv4",
      ...SCOPE,
      accessKeyId: ID,
      keychain: "aws/secret",
    };
    const text = await caller(
      api,
      ref,
      {},
      new MemoryKeychain({ "aws/secret": "hunter2 x" }),
    ).call();
    expect(text).toContain("the keychain entry aws/secret has a character");
    expect(text).not.toContain("hunter2");
  });
});
