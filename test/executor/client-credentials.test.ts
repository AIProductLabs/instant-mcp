// OAuth client credentials as an upstream credential
// (specs/041-oauth-client-credentials): a token is asked for on first use,
// kept in memory until shortly before it expires, shared by concurrent
// calls, and replaced once after a 401. The client secret and the token
// never reach a log line or a tool result, and the token endpoint is
// reached under the same address rule as the API.
import { afterEach, describe, expect, it } from "vitest";
import type { OAuthClientCredentialsRef } from "../../src/config/index.js";
import {
  ApiExecutor,
  credentialProviderFor,
  OAuthClientCredentialsProvider,
  type ExecutionLogEntry,
} from "../../src/executor/index.js";
import {
  httpSettings,
  operation,
  startServer,
  textOf,
  type Recorded,
  type TestServer,
} from "./helpers.js";
import type http from "node:http";

const CLIENT_ID = "client-id-41";
const CLIENT_SECRET = "client-secret-41-ZZZZ";
const ENV = { TEST_CLIENT_ID: CLIENT_ID, TEST_CLIENT_SECRET: CLIENT_SECRET };

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function server(...args: Parameters<typeof startServer>) {
  const s = await startServer(...args);
  servers.push(s);
  return s;
}

/** A token endpoint that issues access-token-1, access-token-2, ... */
async function tokenEndpoint(
  answer: (
    issued: number,
    req: Recorded,
  ) => {
    status?: number;
    body: unknown;
    headers?: http.OutgoingHttpHeaders;
  } = (issued) => ({
    body: {
      access_token: `access-token-${issued}`,
      token_type: "Bearer",
      expires_in: 3600,
    },
  }),
) {
  let issued = 0;
  const s = await server((req, res) => {
    issued += 1;
    const { status = 200, body, headers = {} } = answer(issued, req);
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  });
  return { ...s, url: `${s.origin}/oauth/token` };
}

function ref(
  tokenUrl: string,
  more: Partial<Pick<OAuthClientCredentialsRef, "scopes" | "audience">> = {},
): OAuthClientCredentialsRef {
  return {
    type: "oauth2-client-credentials",
    tokenUrl,
    clientIdEnv: "TEST_CLIENT_ID",
    clientSecretEnv: "TEST_CLIENT_SECRET",
    scopes: [],
    ...more,
  };
}

/** A clock the test moves. */
function clock(start = 1_000_000) {
  let at = start;
  return { now: () => at, advance: (ms: number) => (at += ms) };
}

function setup(
  baseUrl: string,
  provider: OAuthClientCredentialsProvider | ReturnType<typeof providerFor>,
) {
  const logs: ExecutionLogEntry[] = [];
  const executor = new ApiExecutor({
    baseUrl,
    http: httpSettings(),
    logger: { log: (entry) => logs.push(entry) },
    credentialProvider: provider,
  });
  return { executor, logs };
}

function providerFor(
  credentials: OAuthClientCredentialsRef,
  options: {
    now?: () => number;
    env?: Record<string, string | undefined>;
    allowPrivateNetwork?: boolean;
  } = {},
) {
  return new OAuthClientCredentialsProvider(credentials, options.env ?? ENV, {
    http: httpSettings({
      allowPrivateNetwork: options.allowPrivateNetwork ?? true,
    }),
    ...(options.now !== undefined && { now: options.now }),
  });
}

const read = operation({ operationId: "listItems" });
const write = operation({
  operationId: "createItem",
  method: "POST",
  requestBody: { required: true, contentType: "application/json", schema: {} },
});

/** An API that accepts any bearer token and says which one it was sent. */
const echoing = () =>
  server((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ sent: req.headers.authorization }));
  });

describe("oauth2-client-credentials: obtaining the token", () => {
  it("is the provider credentialProviderFor gives for the type", async () => {
    const tokens = await tokenEndpoint();
    const provider = credentialProviderFor(ref(tokens.url), ENV, undefined, {
      http: httpSettings(),
    });
    expect(provider).toBeInstanceOf(OAuthClientCredentialsProvider);
    expect(
      await provider.resolve({ signal: new AbortController().signal }),
    ).toEqual({ headers: { authorization: "Bearer access-token-1" } });
  });

  it("asks with the client credentials grant, HTTP Basic, the scopes and the audience", async () => {
    const tokens = await tokenEndpoint();
    const api = await echoing();
    const { executor } = setup(
      api.origin,
      providerFor(
        ref(tokens.url, {
          scopes: ["read:items", "read:orders"],
          audience: "https://api.example.com",
        }),
        {
          env: { TEST_CLIENT_ID: "id with space", TEST_CLIENT_SECRET: "s+/=" },
        },
      ),
    );
    expect((await executor.execute(read, {})).ok).toBe(true);

    expect(tokens.requests).toHaveLength(1);
    const request = tokens.requests[0];
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe("/oauth/token");
    expect(request?.headers["content-type"]).toBe(
      "application/x-www-form-urlencoded",
    );
    // RFC 6749, 2.3.1: id and secret are form-encoded, then joined and encoded.
    expect(request?.headers.authorization).toBe(
      `Basic ${Buffer.from("id+with+space:s%2B%2F%3D").toString("base64")}`,
    );
    // As it was before a signed token could stand in for the secret.
    expect(request?.body).toBe(
      "grant_type=client_credentials&scope=read%3Aitems+read%3Aorders&audience=https%3A%2F%2Fapi.example.com",
    );
    expect(api.requests[0]?.headers.authorization).toBe(
      "Bearer access-token-1",
    );
  });

  it("asks once for several calls, also when they start together", async () => {
    const tokens = await tokenEndpoint();
    const api = await echoing();
    const { executor } = setup(api.origin, providerFor(ref(tokens.url)));

    const together = await Promise.all(
      [1, 2, 3, 4].map(() => executor.execute(read, {})),
    );
    for (const result of together) expect(result.ok).toBe(true);
    expect((await executor.execute(read, {})).ok).toBe(true);

    expect(tokens.requests).toHaveLength(1);
    expect(api.requests.map((r) => r.headers.authorization)).toEqual(
      Array(5).fill("Bearer access-token-1"),
    );
  });

  it("asks again shortly before the token expires, and not earlier", async () => {
    const time = clock();
    const tokens = await tokenEndpoint((issued) => ({
      body: { access_token: `access-token-${issued}`, expires_in: 600 },
    }));
    const api = await echoing();
    const { executor } = setup(
      api.origin,
      providerFor(ref(tokens.url), { now: time.now }),
    );

    await executor.execute(read, {});
    time.advance(500_000);
    await executor.execute(read, {});
    expect(tokens.requests).toHaveLength(1);

    // 600 s of life, replaced 60 s before the end.
    time.advance(45_000);
    await executor.execute(read, {});
    expect(tokens.requests).toHaveLength(2);
    expect(api.requests.map((r) => r.headers.authorization)).toEqual([
      "Bearer access-token-1",
      "Bearer access-token-1",
      "Bearer access-token-2",
    ]);
  });

  it("keeps a token for a minute when the answer does not say how long it lives", async () => {
    const time = clock();
    const tokens = await tokenEndpoint((issued) => ({
      body: { access_token: `access-token-${issued}` },
    }));
    const provider = providerFor(ref(tokens.url), { now: time.now });

    await provider.resolve();
    time.advance(50_000);
    await provider.resolve();
    expect(tokens.requests).toHaveLength(1);
    time.advance(5_000);
    await provider.resolve();
    expect(tokens.requests).toHaveLength(2);
  });

  it("sends the token it has until it expires when it cannot be renewed", async () => {
    const time = clock();
    const tokens = await tokenEndpoint((issued) =>
      issued === 1
        ? { body: { access_token: "access-token-1", expires_in: 600 } }
        : { status: 503, body: {} },
    );
    const provider = providerFor(ref(tokens.url), { now: time.now });

    await provider.resolve();
    time.advance(570_000);
    expect(await provider.resolve()).toEqual({
      headers: { authorization: "Bearer access-token-1" },
    });
    time.advance(40_000);
    expect(await provider.resolve()).toEqual({
      unavailable: "token-endpoint",
      problem: { kind: "status", status: 503 },
    });
  });

  it("counts a token's life from when it was asked for, not from when the answer arrived", async () => {
    const time = clock();
    // The answer takes ten seconds to arrive.
    const tokens = await tokenEndpoint((issued) => {
      time.advance(10_000);
      return {
        body: { access_token: `access-token-${issued}`, expires_in: 60 },
      };
    });
    const provider = providerFor(ref(tokens.url), { now: time.now });

    await provider.resolve();
    // 43 s after it was issued: within its life, less the margin of 6 s.
    time.advance(33_000);
    await provider.resolve();
    expect(tokens.requests).toHaveLength(1);
    // 55 s after it was issued. Counted from the answer it would be 45 s,
    // and the token would be sent until 64 s, after it expired.
    time.advance(12_000);
    expect(await provider.resolve()).toEqual({
      headers: { authorization: "Bearer access-token-2" },
    });
  });

  it("does not send a token that expired before its answer arrived", async () => {
    const time = clock();
    // Eleven seconds on the way, ten seconds of life.
    const tokens = await tokenEndpoint((issued) => {
      if (issued === 1) time.advance(11_000);
      return {
        body: { access_token: `access-token-${issued}`, expires_in: 10 },
      };
    });
    const api = await echoing();
    const provider = providerFor(ref(tokens.url), { now: time.now });
    const { executor } = setup(api.origin, provider);

    const result = await executor.execute(write, { body: { name: "x" } });
    expect(textOf(result)).toBe(
      "Error (credential-unavailable): the upstream credential could not be obtained: the token endpoint's token had already expired when it arrived",
    );
    expect(api.requests).toHaveLength(0);
    // It is not kept either: nothing lists it, and a refused token is not renewed from it.
    expect(provider.secrets()).toEqual([CLIENT_SECRET]);
    expect(await provider.invalidate()).toBe(false);

    // An answer that arrives in time is used.
    time.advance(5_000);
    expect(await provider.resolve()).toEqual({
      headers: { authorization: "Bearer access-token-2" },
    });
  });

  it("does not give a call the token of a request another client id started", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const seen: string[] = [];
    const tokens = await server((req, res) => {
      const client = Buffer.from(
        (req.headers.authorization ?? "").replace("Basic ", ""),
        "base64",
      )
        .toString()
        .split(":")[0];
      seen.push(client ?? "");
      void (seen.length === 1 ? held : Promise.resolve()).then(() => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ access_token: `token-of-${client}` }));
      });
    });
    const env: Record<string, string> = {
      ...ENV,
      TEST_CLIENT_ID: "old-client",
    };
    const provider = providerFor(ref(`${tokens.origin}/token`), { env });

    const before = provider.resolve();
    // The variables change while the first request is on its way.
    await expect.poll(() => seen).toEqual(["old-client"]);
    env["TEST_CLIENT_ID"] = "new-client";
    const after = provider.resolve();
    const again = provider.resolve();
    release();

    expect(await before).toEqual({
      headers: { authorization: "Bearer token-of-old-client" },
    });
    expect(await after).toEqual({
      headers: { authorization: "Bearer token-of-new-client" },
    });
    expect(await again).toEqual(await after);
    // One request at a time, and one for the two calls of the new client.
    expect(seen).toEqual(["old-client", "new-client"]);
  });

  it("asks for a new token when the client id or secret changes", async () => {
    const tokens = await tokenEndpoint();
    const env: Record<string, string> = { ...ENV };
    const provider = providerFor(ref(tokens.url), { env });

    await provider.resolve();
    env["TEST_CLIENT_SECRET"] = "another-secret";
    expect(await provider.resolve()).toEqual({
      headers: { authorization: "Bearer access-token-2" },
    });
  });
});

describe("oauth2-client-credentials: a 401 from the API", () => {
  /** An API that accepts only the token named `good`. */
  const accepting = (good: () => string) =>
    server((req, res) => {
      const ok = req.headers.authorization === `Bearer ${good()}`;
      res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok }));
    });

  it("gets one new token and repeats a read once", async () => {
    const time = clock();
    const tokens = await tokenEndpoint();
    const api = await accepting(() => "access-token-2");
    const { executor, logs } = setup(
      api.origin,
      providerFor(ref(tokens.url), { now: time.now }),
    );
    // The token is obtained, then revoked upstream while it is cached. A
    // token that is refused the moment it was obtained is not sent again.
    const first = await executor.execute(read, {});
    expect(first.ok).toBe(false);
    expect(api.requests).toHaveLength(1);
    time.advance(10_000);

    const result = await executor.execute(read, {});
    expect(result.ok).toBe(true);
    expect(textOf(result)).toContain('{"ok":true}');
    expect(tokens.requests).toHaveLength(2);
    expect(api.requests.map((r) => r.headers.authorization)).toEqual([
      "Bearer access-token-1",
      "Bearer access-token-1",
      "Bearer access-token-2",
    ]);
    expect(logs.at(-1)).toMatchObject({ status: 200, outcome: "ok" });
  });

  it("returns the 401 of a write without sending it again, and has the new token for the next call", async () => {
    const time = clock();
    const tokens = await tokenEndpoint();
    const api = await accepting(() => "access-token-2");
    const provider = providerFor(ref(tokens.url), { now: time.now });
    const { executor } = setup(api.origin, provider);
    await provider.resolve();
    time.advance(10_000);

    const refused = await executor.execute(write, { body: { name: "x" } });
    expect(refused.ok).toBe(false);
    expect(textOf(refused)).toContain("401");
    expect(api.requests).toHaveLength(1);
    expect(tokens.requests).toHaveLength(2);

    const next = await executor.execute(write, { body: { name: "x" } });
    expect(next.ok).toBe(true);
    expect(api.requests).toHaveLength(2);
    expect(tokens.requests).toHaveLength(2);
  });

  it("repeats a read once only, when the new token is refused too", async () => {
    const time = clock();
    const tokens = await tokenEndpoint();
    const api = await accepting(() => "no-token-is-good");
    const provider = providerFor(ref(tokens.url), { now: time.now });
    const { executor } = setup(api.origin, provider);
    await provider.resolve();
    time.advance(10_000);

    const result = await executor.execute(read, {});
    expect(result.ok).toBe(false);
    expect(api.requests).toHaveLength(2);
    expect(tokens.requests).toHaveLength(2);
  });

  it("does not ask the token endpoint on every call of an API that refuses every token", async () => {
    const time = clock();
    const tokens = await tokenEndpoint();
    const api = await accepting(() => "no-token-is-good");
    const { executor } = setup(
      api.origin,
      providerFor(ref(tokens.url), { now: time.now }),
    );

    for (let call = 0; call < 6; call++) {
      await executor.execute(read, {});
      time.advance(500);
    }
    // One token at the start; the 401s within five seconds of it ask for none.
    expect(tokens.requests).toHaveLength(1);
    time.advance(5_000);
    await executor.execute(read, {});
    expect(tokens.requests).toHaveLength(2);
  });

  it("gives concurrent refused calls one new token between them", async () => {
    const time = clock();
    const tokens = await tokenEndpoint();
    const api = await accepting(() => "access-token-2");
    const provider = providerFor(ref(tokens.url), { now: time.now });
    const { executor } = setup(api.origin, provider);
    await provider.resolve();
    time.advance(10_000);

    const results = await Promise.all(
      [1, 2, 3].map(() => executor.execute(read, {})),
    );
    for (const result of results) expect(result.ok).toBe(true);
    expect(tokens.requests).toHaveLength(2);
  });

  // specs/181-refused-credential: the token endpoint here ends the old
  // token with each new one, as GitHub does. A second new token would end
  // the one the first call was just given.
  it("does not replace a token again for a call whose 401 arrives after it was replaced", async () => {
    const time = clock();
    const tokens = await tokenEndpoint();
    let release = () => {};
    const late = new Promise<void>((resolve) => (release = resolve));
    let seen = 0;
    const api = await server((req, res) => {
      const position = ++seen;
      // The first token was ended upstream; after it, only the one issued
      // last is good.
      const ok =
        req.headers.authorization ===
        `Bearer access-token-${Math.max(2, tokens.requests.length)}`;
      const answer = () => {
        res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok }));
      };
      // The second request's 401 is on its way for a long time.
      if (position === 2) void late.then(answer);
      else answer();
    });
    const provider = providerFor(ref(tokens.url), { now: time.now });
    const { executor } = setup(api.origin, provider);
    await provider.resolve();
    time.advance(10_000);

    // Two reads are sent with token 1. One is refused at once, gets token 2
    // and is answered.
    const calls = [executor.execute(read, {}), executor.execute(read, {})];
    expect((await Promise.race(calls)).ok).toBe(true);
    expect(tokens.requests).toHaveLength(2);
    // Long after, the other's 401 arrives. Its token is not the one held.
    time.advance(60_000);
    release();
    for (const call of calls) expect((await call).ok).toBe(true);
    expect(tokens.requests).toHaveLength(2);
    expect(api.requests.map((r) => r.headers.authorization)).toEqual([
      "Bearer access-token-1",
      "Bearer access-token-1",
      "Bearer access-token-2",
      "Bearer access-token-2",
    ]);
  });

  it("is told which token was refused: the one held is replaced, another one is not", async () => {
    const time = clock();
    const tokens = await tokenEndpoint();
    const provider = providerFor(ref(tokens.url), { now: time.now });
    const held = await provider.resolve();
    if (!("headers" in held)) throw new Error("no token");
    const other = { headers: { Authorization: "Bearer access-token-0" } };

    // Obtained a moment ago and refused: asking again would not help.
    expect(await provider.invalidate({ refused: held })).toBe(false);
    // Another token was refused: the one held may work, at any age.
    expect(await provider.invalidate({ refused: other })).toBe(true);
    time.advance(10_000);
    expect(await provider.invalidate({ refused: other })).toBe(true);
    expect(tokens.requests).toHaveLength(1);
    // The one held was refused: it is replaced.
    expect(await provider.invalidate({ refused: held })).toBe(true);
    expect(tokens.requests).toHaveLength(2);
    expect(await provider.resolve()).toEqual({
      headers: { authorization: "Bearer access-token-2" },
    });
    // A caller that does not say which: a new token is taken for the replacement.
    expect(await provider.invalidate()).toBe(true);
    expect(tokens.requests).toHaveLength(2);
  });

  it("sends a write once, with a new token, when the token is about to expire", async () => {
    const time = clock();
    const tokens = await tokenEndpoint();
    const api = await accepting(() => "access-token-2");
    const provider = providerFor(ref(tokens.url), { now: time.now });
    const { executor } = setup(api.origin, provider);
    await provider.resolve();
    // An hour of life: replaced in its last minute, before any 401.
    time.advance(3_600_000 - 30_000);

    const result = await executor.execute(write, { body: { name: "x" } });
    expect(result.ok).toBe(true);
    expect(api.requests.map((r) => r.headers.authorization)).toEqual([
      "Bearer access-token-2",
    ]);
  });
});

describe("oauth2-client-credentials: secrets stay out of results and logs", () => {
  it("redacts the access token and the client secret from what the API sends back", async () => {
    const tokens = await tokenEndpoint();
    // The upstream leaks both: in a redirect path, which is logged, and in
    // the body, which is returned.
    const api = await server((req, res) => {
      const token = (req.headers.authorization ?? "").replace("Bearer ", "");
      if (req.url === "/items") {
        res.writeHead(302, { location: `/items/${token}` });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(
        `token ${token}, header ${req.headers.authorization}, secret ${CLIENT_SECRET}`,
      );
    });
    const { executor, logs } = setup(api.origin, providerFor(ref(tokens.url)));

    const result = await executor.execute(read, {});
    const shown = textOf(result) + JSON.stringify(logs);
    expect(textOf(result)).toContain(
      "token [REDACTED], header [REDACTED], secret [REDACTED]",
    );
    expect(logs[0]?.path).toBe("/items/[REDACTED]");
    expect(shown).not.toContain("access-token-1");
    expect(shown).not.toContain(CLIENT_SECRET);
  });

  it("redacts the client secret a token was asked for with, when the variable changes during the request", async () => {
    const OLD_SECRET = "old-client-secret-156-YYYY";
    const NEW_SECRET = "new-client-secret-156-XXXX";
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let asked = 0;
    const tokens = await server((_req, res) => {
      asked += 1;
      const issued = asked;
      void (issued === 1 ? held : Promise.resolve()).then(() => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ access_token: `access-token-${issued}` }));
      });
    });
    // The upstream leaks the secret the token was asked for with: in a
    // redirect path, which is logged, and in the body, which is returned.
    const api = await server((req, res) => {
      if (req.url === "/items") {
        res.writeHead(302, { location: `/items/${OLD_SECRET}` });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`old ${OLD_SECRET}, new ${NEW_SECRET}`);
    });
    const env: Record<string, string> = {
      ...ENV,
      TEST_CLIENT_SECRET: OLD_SECRET,
    };
    const provider = providerFor(ref(`${tokens.origin}/token`), { env });
    const { executor, logs } = setup(api.origin, provider);

    const call = executor.execute(read, {});
    // The variable changes while the token request is on its way.
    await expect.poll(() => asked).toBe(1);
    env["TEST_CLIENT_SECRET"] = NEW_SECRET;
    expect(provider.secrets()).toEqual([NEW_SECRET, OLD_SECRET]);
    release();

    const result = await call;
    const shown = textOf(result) + JSON.stringify(logs);
    expect(textOf(result)).toContain("old [REDACTED], new [REDACTED]");
    expect(logs[0]?.path).toBe("/items/[REDACTED]");
    expect(shown).not.toContain(OLD_SECRET);
    expect(shown).not.toContain("access-token-1");
    // The old secret is listed for as long as its token is the one served.
    expect(provider.secrets()).toEqual([
      NEW_SECRET,
      "access-token-1",
      OLD_SECRET,
    ]);

    expect(await provider.resolve()).toEqual({
      headers: { authorization: "Bearer access-token-2" },
    });
    expect(provider.secrets()).toEqual([NEW_SECRET, "access-token-2"]);
  });

  it("says only the status and a known error code when the endpoint refuses the client", async () => {
    const tokens = await tokenEndpoint(() => ({
      status: 401,
      body: {
        error: "invalid_client",
        error_description: `bad secret ${CLIENT_SECRET} for ${CLIENT_ID}`,
      },
    }));
    const api = await echoing();
    const { executor, logs } = setup(api.origin, providerFor(ref(tokens.url)));

    const result = await executor.execute(read, {});
    expect(result.ok).toBe(false);
    expect(textOf(result)).toBe(
      "Error (credential-unavailable): the upstream credential could not be obtained: the token endpoint answered 401 (invalid_client)",
    );
    expect(api.requests).toHaveLength(0);
    expect(logs).toEqual([
      expect.objectContaining({
        outcome: "failed",
        errorCode: "credential-unavailable",
      }),
    ]);
    const shown = textOf(result) + JSON.stringify(logs);
    expect(shown).not.toContain(CLIENT_SECRET);
    expect(shown).not.toContain("bad secret");
  });

  it.each([
    ["a code that is not in RFC 6749", { error: "MARKER_code" }],
    ["a code that is not a text", { error: ["invalid_client"] }],
    [
      "an inherited code",
      JSON.parse('{"__proto__":{"error":"invalid_grant"}}'),
    ],
    ["no JSON", "MARKER invalid_client"],
  ] as const)("shows the status alone for %s", async (_name, body) => {
    const tokens = await tokenEndpoint(() => ({ status: 400, body }));
    expect(await providerFor(ref(tokens.url)).resolve()).toEqual({
      unavailable: "token-endpoint",
      problem: { kind: "status", status: 400 },
    });
  });

  it.each([
    ["not JSON", "<html>sign in</html>"],
    ["an array", []],
    ["no access_token", { token_type: "Bearer" }],
    ["a token that is not a string", { access_token: 12 }],
    ["an empty token", { access_token: "" }],
    ["a token with a line break", { access_token: "abc\r\nx-injected: 1" }],
    ["a token with a space", { access_token: "abc def" }],
    [
      "a token type that is not bearer",
      { access_token: "abc", token_type: "mac" },
    ],
    [
      "an inherited access_token",
      JSON.parse('{"__proto__":{"access_token":"abc"}}'),
    ],
  ] as const)("refuses an answer with %s", async (_name, body) => {
    const tokens = await tokenEndpoint(() => ({ body }));
    const api = await echoing();
    const { executor } = setup(api.origin, providerFor(ref(tokens.url)));

    const result = await executor.execute(read, {});
    expect(textOf(result)).toBe(
      "Error (credential-unavailable): the upstream credential could not be obtained: the token endpoint's answer was not a bearer access token",
    );
    expect(api.requests).toHaveLength(0);
  });

  it("does not follow a redirect of the token endpoint", async () => {
    const elsewhere = await tokenEndpoint();
    const tokens = await tokenEndpoint(() => ({
      status: 307,
      body: {},
      headers: { location: elsewhere.url },
    }));
    const provider = providerFor(ref(tokens.url));

    expect(await provider.resolve()).toEqual({
      unavailable: "token-endpoint",
      problem: { kind: "status", status: 307 },
    });
    expect(elsewhere.requests).toHaveLength(0);
  });

  it("does not ask a failing token endpoint again for five seconds", async () => {
    const time = clock();
    const tokens = await tokenEndpoint((issued) =>
      issued === 1
        ? { status: 500, body: {} }
        : { body: { access_token: "access-token-2" } },
    );
    const provider = providerFor(ref(tokens.url), { now: time.now });

    const failure = {
      unavailable: "token-endpoint",
      problem: { kind: "status", status: 500 },
    };
    expect(await provider.resolve()).toEqual(failure);
    time.advance(4_000);
    expect(await provider.resolve()).toEqual(failure);
    expect(tokens.requests).toHaveLength(1);
    time.advance(1_000);
    expect(await provider.resolve()).toEqual({
      headers: { authorization: "Bearer access-token-2" },
    });
  });

  it("lists the client secret and the token as secrets, and never the client id", async () => {
    const tokens = await tokenEndpoint();
    const provider = providerFor(ref(tokens.url));
    expect(provider.secrets()).toEqual([CLIENT_SECRET]);
    await provider.resolve();
    expect(provider.secrets()).toEqual([CLIENT_SECRET, "access-token-1"]);
  });
});

describe("oauth2-client-credentials: what is refused before a token is asked for", () => {
  it.each([
    ["TEST_CLIENT_ID", { TEST_CLIENT_SECRET: CLIENT_SECRET }],
    ["TEST_CLIENT_SECRET", { TEST_CLIENT_ID: CLIENT_ID }],
    [
      "TEST_CLIENT_SECRET",
      { TEST_CLIENT_ID: CLIENT_ID, TEST_CLIENT_SECRET: "" },
    ],
  ])("names %s when it is unset or empty", async (name, env) => {
    const tokens = await tokenEndpoint();
    const api = await echoing();
    const { executor } = setup(
      api.origin,
      providerFor(ref(tokens.url), { env }),
    );

    const result = await executor.execute(read, {});
    expect(textOf(result)).toBe(
      `Error (credential-unavailable): the upstream credential is not available (environment variable ${name} is unset or empty)`,
    );
    expect(tokens.requests).toHaveLength(0);
    expect(api.requests).toHaveLength(0);
  });

  it("refuses a token endpoint on a private address without http.allowPrivateNetwork", async () => {
    const tokens = await tokenEndpoint();
    const api = await echoing();
    const { executor } = setup(
      api.origin,
      providerFor(ref(tokens.url), { allowPrivateNetwork: false }),
    );

    const result = await executor.execute(read, {});
    expect(textOf(result)).toBe(
      "Error (credential-unavailable): the upstream credential could not be obtained: the token endpoint's address is private, loopback, link-local, or reserved; set http.allowPrivateNetwork to allow it",
    );
    // Nothing was sent: not the secret to the endpoint, not a call to the API.
    expect(tokens.requests).toHaveLength(0);
    expect(api.requests).toHaveLength(0);
  });

  it("refuses a token endpoint whose name resolves to a loopback address", async () => {
    const tokens = await tokenEndpoint();
    const provider = providerFor(
      ref(tokens.url.replace("127.0.0.1", "localhost")),
      { allowPrivateNetwork: false },
    );
    expect(await provider.resolve()).toEqual({
      unavailable: "token-endpoint",
      problem: { kind: "unreachable", code: "blocked-destination" },
    });
    expect(tokens.requests).toHaveLength(0);
  });

  it("reaches it with http.allowPrivateNetwork", async () => {
    const tokens = await tokenEndpoint();
    const provider = providerFor(ref(tokens.url), {
      allowPrivateNetwork: true,
    });
    expect(await provider.resolve()).toEqual({
      headers: { authorization: "Bearer access-token-1" },
    });
  });
});
