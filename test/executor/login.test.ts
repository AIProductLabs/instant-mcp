// `credentials.type: login` as an upstream credential
// (specs/315-login-call): one login for calls that arrive together, a new one
// when the token ends, none after a refused one, and no write sent twice.
import type http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseConfig,
  type LoginCredentialsRef,
} from "../../src/config/index.js";
import {
  ApiExecutor,
  EnvCredentialProvider,
  KeychainCredentialProvider,
  LoginProvider,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import type { Keychain } from "../../src/keychain/index.js";
import {
  httpSettings,
  operation,
  startServer,
  textOf,
  type Recorded,
  type TestServer,
} from "./helpers.js";

const PASSWORD = "p&ss=1\"w0rd'315-ZZZZ";
const USER = "agent-315@example.com";

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

type Reply = {
  status?: number;
  headers?: http.OutgoingHttpHeaders;
  body?: unknown;
};

interface Api {
  readonly origin: string;
  readonly logins: Recorded[];
  readonly calls: Recorded[];
  /** Ends every session. */
  end(): void;
  password: string;
}

/**
 * An API that checks: a call needs a token of a login that was not ended.
 * `login` makes the answer of a login; `sent` reads the token of a call.
 */
async function api(
  login: (n: number, ok: boolean, req: Recorded) => Reply,
  sent: (req: Recorded) => string | undefined,
  call: (req: Recorded, signedIn: boolean) => Reply = (req, signedIn) =>
    signedIn
      ? { body: { path: req.url } }
      : { status: 401, body: { error: "sign in" } },
): Promise<Api> {
  const logins: Recorded[] = [];
  const calls: Recorded[] = [];
  let live: string | undefined;
  const reply = (res: http.ServerResponse, r: Reply) => {
    res.writeHead(r.status ?? 200, {
      "content-type": "application/json",
      ...r.headers,
    });
    res.end(typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? {}));
  };
  const s = await startServer((req, res) => {
    if (req.url.startsWith("/login")) {
      logins.push(req);
      const n = logins.length;
      const ok = given(req) === state.password;
      if (ok) live = `token-${n}`;
      // Late, so that calls which arrive together all wait.
      setTimeout(() => reply(res, login(n, ok, req)), 15);
      return;
    }
    calls.push(req);
    reply(res, call(req, live !== undefined && sent(req) === live));
  });
  servers.push(s);
  const state: Api = {
    origin: s.origin,
    logins,
    calls,
    end: () => (live = undefined),
    password: PASSWORD,
  };
  return state;
}

function given(req: Recorded): unknown {
  if (req.headers["content-type"]?.includes("json") === true)
    return (JSON.parse(req.body) as { password?: unknown }).password;
  return new URLSearchParams(req.body).get("password");
}

const TOKEN = {
  request: {
    path: "/login",
    body: { json: { user: "{user}", password: "{password}" } },
  },
  secrets: { user: { env: "API_USER" }, password: { env: "API_PASSWORD" } },
  tokens: [{ from: { json: "data.token" }, to: { header: "X-Session" } }],
};
const COOKIE = {
  request: {
    path: "/login",
    body: { form: { user: "{user}", password: "{password}" } },
  },
  secrets: TOKEN.secrets,
  tokens: [{ from: { cookie: "SID" } }],
};

const tokenApi = (more: Record<string, unknown> = {}) =>
  api(
    (n, ok) =>
      ok
        ? { body: { data: { token: `token-${n}`, ...more } } }
        : { status: 401, body: { error: `wrong: ${PASSWORD}` } },
    (req) => req.headers["x-session"] as string | undefined,
  );
const cookieApi = (attributes = "", refused = 401) =>
  api(
    (n, ok) =>
      ok
        ? {
            status: 204,
            headers: {
              "set-cookie": [
                "theme=dark; Expires=Wed, 30 Dec 2099 11:58:41 GMT; Path=/",
                `SID=token-${n}; HttpOnly; Domain=example.com; Path=/${attributes}`,
              ],
            },
            body: "",
          }
        : { status: 401 },
    (req) => /(?:^|; )SID=([^;]*)/.exec(req.headers.cookie ?? "")?.[1],
    (req, signedIn) =>
      signedIn ? { body: { path: req.url } } : { status: refused },
  );

/** A clock the test moves. */
function clock() {
  let at = Date.now();
  return { now: () => at, advance: (ms: number) => (at += ms) };
}

const ENV = { API_USER: USER, API_PASSWORD: PASSWORD };

function client(
  origin: string,
  login: Record<string, unknown>,
  options: {
    env?: Record<string, string>;
    keychain?: Keychain;
    now?: () => number;
    headers?: Record<string, string>;
    baseUrl?: string;
    timeoutMs?: number;
  } = {},
) {
  const env = options.env ?? { ...ENV };
  const baseUrl = options.baseUrl ?? origin;
  const config = parseConfig(
    {
      version: 1,
      api: { openapi: "./x.yaml", baseUrl },
      operations: { listItems: null },
      http: { allowPrivateNetwork: true },
      credentials: { type: "login", ...login },
    },
    { source: "/etc/x.yaml", env, requireCredentialEnv: false },
  );
  const logs: ExecutionLogEntry[] = [];
  const now = options.now ?? Date.now;
  const provider = new LoginProvider(
    config.credentials as LoginCredentialsRef,
    (source) =>
      source.keychain !== undefined
        ? new KeychainCredentialProvider(
            { type: "header", header: "part", keychain: source.keychain },
            options.keychain,
            { now },
          )
        : new EnvCredentialProvider(
            { type: "header", header: "part", env: source.env },
            env,
          ),
    {
      http: {
        ...httpSettings(),
        ...(options.timeoutMs !== undefined && {
          timeoutMs: options.timeoutMs,
        }),
      },
      baseUrl,
      now,
      ...(options.headers !== undefined && { headers: options.headers }),
    },
  );
  const executor = new ApiExecutor({
    baseUrl,
    http: httpSettings(),
    logger: { log: (entry) => logs.push(entry) },
    credentialProvider: provider,
  });
  const call = async (op = read) => {
    const result = await executor.execute(op, {});
    return {
      status: result.status,
      code: result.errorCode,
      text: textOf(result),
    };
  };
  const many = (n: number, op = read) =>
    Promise.all(Array.from({ length: n }, () => call(op)));
  return { call, many, logs, env, executor, provider };
}

const read = operation({ operationId: "listItems" });
const write = operation({ operationId: "createItem", method: "POST" });
const statuses = (results: { status?: number | undefined }[]) => [
  ...new Set(results.map(({ status }) => status)),
];

describe.each([
  ["a token", tokenApi, TOKEN],
  ["a cookie", () => cookieApi(), COOKIE],
] as const)("%s", (_name, makeApi, login) => {
  it("comes from one login for calls that arrive together, and is used again", async () => {
    const a = await makeApi();
    const { call, many } = client(a.origin, login);
    expect(a.logins).toHaveLength(0);
    expect(statuses(await many(10))).toEqual([200]);
    expect((await call()).status).toBe(200);
    expect(a.logins).toHaveLength(1);
    expect(a.calls).toHaveLength(11);
  });

  it("is replaced with one login when the session ended, and a read is sent again", async () => {
    const a = await makeApi();
    const { call, many } = client(a.origin, login);
    await call();
    a.end();
    expect(statuses(await many(10))).toEqual([200]);
    expect(a.logins).toHaveLength(2);
  });

  it("is replaced after a refused write, which is sent once", async () => {
    const a = await makeApi();
    const { call } = client(a.origin, login);
    await call();
    a.end();
    expect((await call(write)).status).toBe(401);
    expect(a.calls.filter((r) => r.method === "POST")).toHaveLength(1);
    expect((await call(write)).status).toBe(200);
    expect(a.logins).toHaveLength(2);
  });

  it("is replaced before the end of lifetimeSeconds, so that a write is not refused", async () => {
    const a = await makeApi();
    const time = clock();
    const { call } = client(
      a.origin,
      { ...login, lifetimeSeconds: 600 },
      { now: time.now },
    );
    await call();
    time.advance(530_000);
    await call();
    expect(a.logins).toHaveLength(1);
    time.advance(20_000);
    expect((await call(write)).status).toBe(200);
    expect(a.logins).toHaveLength(2);
    expect(a.calls.filter((r) => r.method === "POST")).toHaveLength(1);
  });

  it("is not asked for again after a refused login, and nothing is sent to the API", async () => {
    const a = await makeApi();
    a.password = "another";
    const time = clock();
    const { call, many, logs } = client(a.origin, login, { now: time.now });
    const results = await many(50);
    for (let i = 0; i < 50; i++) {
      time.advance(3_600_000);
      results.push(await call());
    }
    expect(a.logins).toHaveLength(1);
    expect(a.calls).toHaveLength(0);
    expect(new Set(results.map(({ code }) => code))).toEqual(
      new Set(["credential-unavailable"]),
    );
    expect(results[0]?.text).toContain(
      "the API refused the login (401). It is not tried again, because that can lock the account. Check API_USER and API_PASSWORD and restart the server",
    );
    expect(JSON.stringify([results, logs])).not.toMatch(/ZZZZ|wrong/);
  });
});

describe("what a login sends", () => {
  it("encodes each secret as one value, in JSON and in a form", async () => {
    for (const [make, login] of [
      [tokenApi, TOKEN],
      [cookieApi, COOKIE],
    ] as const) {
      const a = await make();
      await client(a.origin, login).call();
      const [sent] = a.logins;
      const body =
        login === TOKEN
          ? (JSON.parse(sent?.body ?? "") as unknown)
          : Object.fromEntries(new URLSearchParams(sent?.body));
      expect(body).toEqual({ user: USER, password: PASSWORD });
      expect(sent?.method).toBe("POST");
    }
  });

  it("sends HTTP Basic, fixed text, secret headers, and api.headers over them", async () => {
    const a = await api(
      () => ({ body: '"token-1"' }),
      () => "token-1",
    );
    await client(
      a.origin,
      {
        request: {
          method: "GET",
          path: "/login",
          query: { app: "agent 1" },
          headers: { "X-Key": "{user}", "X-Kind": "own" },
          basic: { username: "admin", password: "{password}" },
        },
        secrets: TOKEN.secrets,
        tokens: [{ from: { body: true } }],
      },
      { headers: { "X-Tenant": "7", "x-kind": "every call" } },
    ).call();
    const [sent] = a.logins;
    expect(sent?.url).toBe("/login?app=agent+1");
    expect(sent?.headers).toMatchObject({
      authorization: `Basic ${Buffer.from(`admin:${PASSWORD}`).toString("base64")}`,
      "x-key": USER,
      "x-tenant": "7",
      "x-kind": "own",
    });
    expect(a.calls[0]?.headers.authorization).toBe("Bearer token-1");
  });

  it("goes to another host without api.headers, and the token goes to the API only", async () => {
    const accounts = await tokenApi();
    const a = await tokenApi();
    await client(
      a.origin,
      {
        ...TOKEN,
        request: {
          ...TOKEN.request,
          path: undefined,
          url: `${accounts.origin}/login`,
        },
      },
      { headers: { "X-Tenant": "7" } },
    ).call();
    expect(accounts.logins).toHaveLength(1);
    expect(accounts.logins[0]?.headers).not.toHaveProperty("x-tenant");
    expect(accounts.calls).toHaveLength(0);
    expect(a.calls[0]?.headers["x-session"]).toBe("token-1");
  });
});

describe("where the token is, and where it goes", () => {
  const goes = async (
    reply: Reply,
    tokens: unknown[],
  ): Promise<Recorded | string> => {
    const a = await api(
      () => reply,
      () => "",
      () => ({}),
    );
    const { call } = client(a.origin, { ...TOKEN, tokens });
    const { text } = await call();
    return a.calls[0] ?? text;
  };

  it.each([
    [
      "a header, as it is",
      { headers: { "X-Auth": "Bearer abc" } },
      { header: "X-Auth" },
      { header: "Authorization" },
      "Bearer abc",
    ],
    [
      "a header, as a bearer token",
      { headers: { "X-Auth": "abc" } },
      { header: "x-auth" },
      undefined,
      "Bearer abc",
    ],
    [
      "JSON, with a scheme",
      { body: { key: "abc" } },
      { json: "key" },
      { header: "authorization", scheme: "Splunk" },
      "Splunk abc",
    ],
    [
      "the whole answer, as text",
      { body: " abc\n" },
      { body: true },
      undefined,
      "Bearer abc",
    ],
    [
      "the whole answer, as digits",
      { body: "12345678901234567890" },
      { body: true },
      undefined,
      "Bearer 12345678901234567890",
    ],
  ])("takes it from %s", async (_name, reply, from, to, sent) => {
    const got = await goes(reply, [{ from, ...(to && { to }) }]);
    expect((got as Recorded).headers.authorization).toBe(sent);
  });

  it("sends several, in a cookie, a header and the query", async () => {
    const got = await goes({ body: { d: { a: "A=1", b: "B", c: "C+c" } } }, [
      { from: { json: "d.a" }, to: { cookie: "Ticket" } },
      { from: { json: "d.b" }, to: { header: "X-CSRF" } },
      { from: { json: "d.c" }, to: { query: "_sid" } },
    ]);
    expect(got).toMatchObject({
      url: "/items?_sid=C%2Bc",
      headers: { cookie: "Ticket=A=1", "x-csrf": "B" },
    });
  });

  it.each([
    [
      "one of two",
      { body: { a: "A" } },
      [{ from: { json: "a" } }, { from: { json: "b" }, to: { header: "X-B" } }],
      "without b.",
    ],
    ["a number", { body: { a: 1 } }, [{ from: { json: "a" } }], "without a."],
    [
      "an inherited member",
      { body: {} },
      [{ from: { json: "constructor.name" } }],
      "without constructor.name.",
    ],
    [
      "a line break",
      { body: { a: "x\ny" } },
      [{ from: { json: "a" } }],
      "without a.",
    ],
    [
      "';' for a cookie",
      { body: { a: "x; b=1" } },
      [{ from: { json: "a" }, to: { cookie: "c" } }],
      "without a.",
    ],
    [
      "an object for a text",
      { body: { error: "no" } },
      [{ from: { body: true } }],
      "without a token.",
    ],
    [
      "a page for a text",
      { body: "<p>Wrong password</p>" },
      [{ from: { body: true } }],
      "without a token.",
    ],
    [
      "a deleted cookie",
      { headers: { "set-cookie": "SID=x; Max-Age=0" } },
      [{ from: { cookie: "SID" } }],
      "without the cookie SID.",
    ],
    [
      "an expired cookie",
      {
        headers: {
          "set-cookie": "SID=x; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
        },
      },
      [{ from: { cookie: "SID" } }],
      "without the cookie SID.",
    ],
    [
      "a cookie set and then deleted",
      { headers: { "set-cookie": ["SID=x", "SID=; Path=/"] } },
      [{ from: { cookie: "SID" } }],
      "without the cookie SID.",
    ],
  ])("counts %s as a refused login", async (_name, reply, tokens, text) => {
    const got = await goes(reply, tokens);
    expect(got).toContain(`the login answered 200 ${text}`);
    expect(got).toContain("It is not tried again");
  });
});

describe("how long a token is used", () => {
  const loginsAfter = async (
    a: Api,
    login: Record<string, unknown>,
    ms: number,
  ) => {
    const time = clock();
    const { call } = client(a.origin, login, { now: time.now });
    await call();
    time.advance(ms);
    await call();
    return a.logins.length;
  };

  it.each([
    ["Max-Age", "; Max-Age=600"],
    ["Expires", `; Expires=${new Date(Date.now() + 600_000).toUTCString()}`],
    [
      "Max-Age before Expires",
      "; Expires=Wed, 30 Dec 2099 11:58:41 GMT; max-age=600",
    ],
  ])("follows the cookie's %s", async (_name, attributes) => {
    expect(
      await loginsAfter(await cookieApi(attributes), COOKIE, 500_000),
    ).toBe(1);
    expect(
      await loginsAfter(await cookieApi(attributes), COOKIE, 560_000),
    ).toBe(2);
  });

  it("follows expiresIn, and lifetimeSeconds before it", async () => {
    const login = { ...TOKEN, expiresIn: "data.life" };
    expect(
      await loginsAfter(await tokenApi({ life: 600 }), login, 500_000),
    ).toBe(1);
    expect(
      await loginsAfter(await tokenApi({ life: "600" }), login, 560_000),
    ).toBe(2);
    expect(
      await loginsAfter(
        await tokenApi({ life: 600 }),
        { ...login, lifetimeSeconds: 6000 },
        560_000,
      ),
    ).toBe(1);
  });

  it("is without end when nothing says it", async () => {
    const year = 365 * 24 * 3_600_000;
    expect(await loginsAfter(await tokenApi(), TOKEN, year)).toBe(1);
    expect(await loginsAfter(await cookieApi(), COOKIE, year)).toBe(1);
    expect(
      await loginsAfter(
        await tokenApi({ life: -1 }),
        { ...TOKEN, expiresIn: "data.life" },
        year,
      ),
    ).toBe(1);
  });
});

describe("a login that is refused or not answered", () => {
  const answering = (reply: (n: number) => Reply) =>
    api(
      (n) => reply(n),
      () => undefined,
    );

  it.each([
    [
      "a redirect",
      {
        status: 302,
        headers: { location: "/login?again", "set-cookie": "SID=x" },
      },
      "the login answered with a redirect (302), which is not followed",
    ],
    [
      "a 200 without the token",
      { body: { success: false } },
      "the login answered 200 without data.token",
    ],
    ["a 403", { status: 403 }, "the API refused the login (403)"],
  ])("makes no second login after %s", async (_name, reply, text) => {
    const a = await answering(() => reply);
    const time = clock();
    const { call } = client(a.origin, TOKEN, { now: time.now });
    expect((await call()).text).toContain(text);
    time.advance(24 * 3_600_000);
    await call();
    expect(a.logins).toHaveLength(1);
    expect(a.calls).toHaveLength(0);
  });

  it("logs in again once the keychain entry is corrected", async () => {
    const a = await tokenApi();
    const time = clock();
    let stored = "wrong-315";
    const keychain = {
      get: () => Promise.resolve(stored),
    } as unknown as Keychain;
    const { call } = client(
      a.origin,
      {
        ...TOKEN,
        secrets: {
          user: { env: "API_USER" },
          password: { keychain: "api/agent" },
        },
      },
      { now: time.now, keychain },
    );
    expect((await call()).code).toBe("credential-unavailable");
    time.advance(31_000);
    expect((await call()).code).toBe("credential-unavailable");
    expect(a.logins).toHaveLength(1);
    stored = PASSWORD;
    time.advance(31_000);
    expect((await call()).status).toBe(200);
    expect(a.logins).toHaveLength(2);
  });

  it.each([
    ["without Retry-After", {}, 59_000, 2_000, "60 seconds"],
    [
      "with Retry-After",
      { "retry-after": "120" },
      119_000,
      2_000,
      "120 seconds",
    ],
    [
      "with a short Retry-After",
      { "retry-after": "1" },
      59_000,
      2_000,
      "60 seconds",
    ],
    [
      "with a long Retry-After",
      { "retry-after": "86400" },
      899_000,
      2_000,
      "900 seconds",
    ],
  ])("waits after a 429 %s", async (_name, headers, before, more, text) => {
    const a = await answering((n) =>
      n === 1 ? { status: 429, headers } : { body: { data: { token: "t" } } },
    );
    const time = clock();
    const { call } = client(a.origin, TOKEN, { now: time.now });
    expect((await call()).text).toContain(
      `the API accepts no login for now (429). The next one is made in ${text} or later`,
    );
    time.advance(before);
    expect((await call()).text).toContain("in 1 second or later");
    expect(a.logins).toHaveLength(1);
    time.advance(more);
    await call();
    expect(a.logins).toHaveLength(2);
  });

  it.each([
    ["malformed JSON", { body: '{"data":{"token":"tok' }],
    ["a cut-off answer", { body: `{"a":"${"x".repeat(300 * 1024)}"}` }],
  ])("tries again after a pause when it reads %s", async (_name, reply) => {
    const a = await answering((n) =>
      n === 1 ? reply : { body: { data: { token: "t" } } },
    );
    const time = clock();
    const { call } = client(a.origin, TOKEN, { now: time.now });
    const { text } = await call();
    expect(text).toContain("the login's answer could not be read");
    expect(text).not.toContain('tok"');
    time.advance(4_999);
    await call();
    expect(a.logins).toHaveLength(1);
    time.advance(1);
    await call();
    expect(a.logins).toHaveLength(2);
    expect(a.calls).toHaveLength(1);
  });

  it.each([
    [
      "a page in place of JSON",
      { headers: { "content-type": "text/html" }, body: "<p>Wrong</p>" },
      TOKEN.tokens,
    ],
    [
      "broken JSON beside a missing cookie",
      { body: "{" },
      [...TOKEN.tokens, { from: { cookie: "SID" } }],
    ],
  ])("is refused by %s", async (_name, reply, tokens) => {
    const a = await answering(() => reply);
    const time = clock();
    const { call } = client(a.origin, { ...TOKEN, tokens }, { now: time.now });
    expect((await call()).text).toContain("It is not tried again");
    time.advance(24 * 3_600_000);
    await call();
    expect(a.logins).toHaveLength(1);
  });

  it("waits twice as long after each 503, up to five minutes", async () => {
    const a = await answering(() => ({ status: 503 }));
    const time = clock();
    const { call } = client(a.origin, TOKEN, { now: time.now });
    const pauses = [5, 10, 20, 40, 80, 160, 300, 300];
    for (const [i, pause] of pauses.entries()) {
      expect((await call()).text).toContain(
        `the login answered 503. The next one is made in ${pause} seconds or later`,
      );
      time.advance(pause * 1000 - 1);
      await call();
      expect(a.logins).toHaveLength(i + 1);
      time.advance(1);
    }
  });

  it("uses the old token to its end when the renewal is refused", async () => {
    const a = await tokenApi();
    const time = clock();
    const { call } = client(
      a.origin,
      { ...TOKEN, lifetimeSeconds: 600 },
      { now: time.now },
    );
    await call();
    a.password = "changed";
    time.advance(550_000);
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    expect(a.logins).toHaveLength(2);
    time.advance(60_000);
    expect((await call()).code).toBe("credential-unavailable");
    expect(a.logins).toHaveLength(2);
  });
});

describe("calls that the API refuses", () => {
  it("cause no login for a token that no call was accepted with", async () => {
    // A cookie is set on a failed login too.
    const a = await api(
      () => ({ headers: { "set-cookie": "SID=anonymous" } }),
      () => undefined,
    );
    const time = clock();
    const { call, many } = client(a.origin, COOKIE, { now: time.now });
    expect(statuses(await many(20))).toEqual([401]);
    time.advance(24 * 3_600_000);
    expect((await call()).status).toBe(401);
    expect(a.logins).toHaveLength(1);
  });

  it("cause at most one login a minute beside an operation that works", async () => {
    const a = await api(
      (n) => ({ body: { data: { token: `token-${n}` } } }),
      () => "",
      (req) => (req.method === "POST" ? { status: 401 } : {}),
    );
    const time = clock();
    const { call } = client(a.origin, TOKEN, { now: time.now });
    for (let second = 0; second < 180; second += 5) {
      await call();
      await call(write);
      time.advance(5_000);
    }
    // The first one, and one in each of the three minutes.
    expect(a.logins).toHaveLength(4);
  });

  it("are a 403 only when refusedStatus says so", async () => {
    const ended = async (login: Record<string, unknown>) => {
      const a = await cookieApi("", 403);
      const { call } = client(a.origin, login);
      await call();
      a.end();
      return [(await call()).status, a.logins.length];
    };
    expect(await ended(COOKIE)).toEqual([403, 1]);
    expect(await ended({ ...COOKIE, refusedStatus: [401, 403] })).toEqual([
      200, 2,
    ]);
  });
});

describe("what is never shown", () => {
  it("redacts the secrets and every token from results and the log", async () => {
    const a = await api(
      (n) => ({
        body: { data: { token: `tok/${n}+secret=` } },
      }),
      () => "",
      (req) =>
        req.method === "POST"
          ? {
              status: 401,
              body: `${String(req.headers["x-session"])} ${PASSWORD}`,
            }
          : {
              status: req.url === "/items" ? 302 : 200,
              headers: {
                location: `/seen/${encodeURIComponent(PASSWORD)}/${encodeURIComponent(String(req.headers["x-session"]))}`,
              },
              body: { sent: req.headers, password: PASSWORD, user: USER },
            },
    );
    const { call, logs } = client(a.origin, TOKEN);
    const results = [await call(), await call(write), await call()];
    expect(a.logins).toHaveLength(2);
    expect(results[0]?.text).toContain("[REDACTED]");
    expect(JSON.stringify([results, logs])).not.toMatch(
      /ZZZZ|tok\/|tok%2F|agent-315/i,
    );
  });

  it.each([
    [307, "POST", "POST"],
    [308, "POST", "POST"],
    [302, "GET", "GET"],
    [303, "POST", "GET"],
  ] as const)(
    "does not follow a %i of a %s to a %s login",
    async (status, method, loginMethod) => {
      const a = await api(
        () => ({ body: { data: { token: "leaked-315" } } }),
        () => "",
        () => ({ status, headers: { location: "/login/" } }),
      );
      const executor = new ApiExecutor({
        baseUrl: a.origin,
        http: httpSettings(),
        login: {
          login: { method: loginMethod, url: new URL(`${a.origin}/login`) },
        },
      });
      const result = await executor.execute(operation({ method }), {});
      expect(result.errorCode).toBe("redirect-refused");
      expect(textOf(result)).not.toContain("leaked-315");
      expect(a.logins).toHaveLength(0);
      expect(a.calls).toHaveLength(1);
    },
  );

  it("refuses a call that would be the login", async () => {
    const a = await tokenApi();
    const executor = new ApiExecutor({
      baseUrl: a.origin,
      http: httpSettings(),
      login: {
        login: { method: "POST", url: new URL(`${a.origin}/login`) },
        logout: { method: "POST", url: new URL(`${a.origin}/logout`) },
      },
    });
    const op = operation({
      method: "POST",
      pathTemplate: "/{name}",
      parameters: [
        {
          name: "name",
          in: "path",
          required: true,
          style: "simple",
          explode: false,
          schema: { type: "string" },
        },
      ],
    });
    const result = await executor.execute(op, { path: { name: "login" } });
    expect(result.errorCode).toBe("request-rejected");
    expect(a.logins).toHaveLength(0);
    const logout = await executor.execute(op, { path: { name: "logout" } });
    expect(textOf(logout)).toContain("this is the logout");
    expect(a.calls).toHaveLength(0);
    await executor.execute(op, { path: { name: "items" } });
    expect(a.calls).toHaveLength(1);
  });
});

describe("logout", () => {
  const LOGOUT = { ...TOKEN, logout: { path: "/logout" } };
  const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

  /** An API with sessions of its own, which counts what ends them. */
  async function sessions(
    options: {
      token?: (n: number) => string;
      loginMs?: number;
      logout?: (res: http.ServerResponse) => void;
    } = {},
  ) {
    const open = new Set<string>();
    const state = {
      open,
      logins: 0,
      logouts: [] as Recorded[],
      refuse: false,
      origin: "",
    };
    const s = await startServer((req, res) => {
      const sent = String(req.headers["x-session"]);
      if (req.url === "/login") {
        const n = ++state.logins;
        const token = options.token?.(n) ?? `session-${n}`;
        open.add(token);
        setTimeout(
          () => res.end(JSON.stringify({ data: { token } })),
          options.loginMs ?? 0,
        );
        return;
      }
      if (req.url.startsWith("/logout")) {
        state.logouts.push(req);
        open.delete(sent);
        if (options.logout !== undefined) options.logout(res);
        else res.writeHead(204).end();
        return;
      }
      res.writeHead(open.has(sent) && !state.refuse ? 200 : 401).end("{}");
    });
    servers.push(s);
    state.origin = s.origin;
    return state;
  }

  it("is sent once with the token when the executor is closed", async () => {
    const a = await sessions();
    const { call, executor, provider } = client(a.origin, LOGOUT, {
      headers: { "X-App": "agent" },
    });
    expect((await call()).status).toBe(200);
    await Promise.all([executor.close(), executor.close()]);
    expect(a.logouts).toHaveLength(1);
    expect(a.logouts[0]).toMatchObject({
      method: "POST",
      headers: { "x-session": "session-1", "x-app": "agent" },
    });
    expect(a.open.size).toBe(0);
    expect(provider.logoutStatus).toBe(204);
    // No session is made after it.
    expect((await call()).code).toBe("credential-unavailable");
    expect(a.logins).toBe(1);
  });

  it("carries every token in its place, and its own fixed text", async () => {
    const a = await sessions();
    const { call, provider } = client(a.origin, {
      ...TOKEN,
      tokens: [
        ...TOKEN.tokens,
        { from: { json: "data.token" }, to: { cookie: "SID" } },
        { from: { json: "data.token" }, to: { query: "sid" } },
        { from: { json: "data.token" } },
      ],
      logout: {
        method: "PUT",
        path: "/logout",
        query: { all: "no" },
        headers: { "X-Reason": "stop" },
        body: { json: { reason: "{{stop}}" } },
      },
    });
    await call();
    await provider.close();
    expect(a.logouts).toHaveLength(1);
    expect(a.logouts[0]).toMatchObject({
      method: "PUT",
      url: "/logout?all=no&sid=session-1",
      headers: {
        "x-session": "session-1",
        "x-reason": "stop",
        cookie: "SID=session-1",
        authorization: "Bearer session-1",
        "content-type": "application/json",
      },
      body: '{"reason":"{stop}"}',
    });
  });

  it("is not sent without a token, nor without the setting", async () => {
    const a = await sessions();
    await client(a.origin, LOGOUT).executor.close();
    const { call, executor } = client(a.origin, TOKEN);
    await call();
    await executor.close();
    expect(a.logouts).toHaveLength(0);
    expect((await call()).status).toBe(200);
  });

  it("is sent for a replaced token after the time limit of a call", async () => {
    const a = await sessions();
    const { call, provider } = client(a.origin, LOGOUT, { timeoutMs: 300 });
    await call();
    a.refuse = true;
    await call(write);
    a.refuse = false;
    expect((await call()).status).toBe(200);
    expect(a.logins).toBe(2);
    expect(a.logouts).toHaveLength(0);
    await sleep(100);
    expect(a.logouts).toHaveLength(0);
    await expect.poll(() => a.logouts.length).toBe(1);
    expect(a.logouts[0]?.headers["x-session"]).toBe("session-1");
    expect([...a.open]).toEqual(["session-2"]);
    await provider.close();
    expect(a.open.size).toBe(0);
    expect(a.logouts).toHaveLength(2);
  });

  it("is sent for a replaced token at once when the server stops before", async () => {
    const a = await sessions();
    const time = clock();
    const { call, provider } = client(
      a.origin,
      { ...LOGOUT, lifetimeSeconds: 60 },
      { now: time.now },
    );
    await call();
    time.advance(59_000);
    await call();
    expect(a.logins).toBe(2);
    await provider.close();
    expect(a.logouts.map(({ headers }) => headers["x-session"]).sort()).toEqual(
      ["session-1", "session-2"],
    );
  });

  it("does not end the held session when the API gave the same token again", async () => {
    const a = await sessions({ token: () => "the-one" });
    const time = clock();
    const { call, provider } = client(
      a.origin,
      { ...LOGOUT, lifetimeSeconds: 60 },
      { now: time.now, timeoutMs: 100 },
    );
    await call();
    time.advance(59_000);
    await call();
    expect(a.logins).toBe(2);
    await sleep(250);
    expect(a.logouts).toHaveLength(0);
    expect((await call()).status).toBe(200);
    await provider.close();
    expect(a.logouts).toHaveLength(1);
  });

  it("ends the session of a login that is on its way, and starts no other", async () => {
    const a = await sessions({ loginMs: 150 });
    const { call, provider } = client(a.origin, LOGOUT);
    const under = call();
    await expect.poll(() => a.logins).toBe(1);
    await provider.close();
    // The call that waited for it is not sent.
    expect((await under).code).toBe("credential-unavailable");
    expect(a.logouts).toHaveLength(1);
    expect(a.open.size).toBe(0);
    expect((await call()).code).toBe("credential-unavailable");
    expect(a.logins).toBe(1);
  });

  it("gives no credential to a call that was reading its secret meanwhile", async () => {
    const a = await sessions();
    let release = () => {};
    let reads = 0;
    const time = clock();
    const { call, provider, logs } = client(
      a.origin,
      {
        ...LOGOUT,
        secrets: { ...TOKEN.secrets, password: { keychain: "a/b" } },
      },
      {
        now: time.now,
        keychain: {
          get: async () => {
            if (++reads > 1)
              await new Promise<void>((done) => (release = done));
            return PASSWORD;
          },
        } as unknown as Keychain,
      },
    );
    expect((await call()).status).toBe(200);
    // The entry is read again once its cache has ended.
    time.advance(31_000);
    const late = call(write);
    await expect.poll(() => reads).toBe(2);
    await provider.close();
    expect(a.logouts).toHaveLength(1);
    release();
    expect((await late).code).toBe("credential-unavailable");
    expect(logs.filter(({ status }) => status !== undefined)).toHaveLength(1);
    expect(a.logins).toBe(1);
    expect(
      await provider.invalidate({
        refused: { headers: {} },
        signal: AbortSignal.timeout(1_000),
      }),
    ).toBe(false);
  });

  it("is ignored when it fails, and is not redirected", async () => {
    const a = await sessions({
      logout: (res) => res.writeHead(302, { location: "/logout" }).end(),
    });
    const one = client(a.origin, LOGOUT);
    await one.call();
    await one.provider.close();
    expect(a.logouts).toHaveLength(1);

    const b = await sessions({ logout: (res) => res.destroy() });
    const two = client(b.origin, LOGOUT);
    await two.call();
    await expect(two.provider.close()).resolves.toBeUndefined();
    expect(two.provider.logoutStatus).toBeUndefined();
  });

  it("holds the server for five seconds at most", async () => {
    const a = await sessions({ logout: () => undefined });
    const { call, provider } = client(a.origin, LOGOUT, { timeoutMs: 30_000 });
    await call();
    const started = Date.now();
    await provider.close();
    const took = Date.now() - started;
    expect(took).toBeGreaterThan(4_500);
    expect(took).toBeLessThan(6_500);
  }, 10_000);
});
