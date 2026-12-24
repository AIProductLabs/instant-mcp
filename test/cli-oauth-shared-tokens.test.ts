// `server.auth.tokens` beside `type: oauth` (specs/254-shared-tokens-beside-
// sign-in): a caller with a shared token is served without signing in. Run in
// process against a local authorization server and a local upstream API.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run, type CliIo } from "../src/cli/run.js";
import { startServer, type TestServer } from "./executor/helpers.js";
import {
  startAuthServer,
  TEST_AUDIENCE,
  type TestAuthServer,
} from "./helpers/auth-server.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");
const CI = "ci-shared-token-0123456789-abcdefghijkl";
const NEXT = "next-shared-token-0123456789-abcdefghij";
const ENV = { UPSTREAM: "shared-tokens-upstream-secret-5d1f", CI_TOKEN: CI };
const METADATA_URL =
  "https://mcp.example.test/.well-known/oauth-protected-resource/mcp";

const dirs: string[] = [];
const servers: { close(): Promise<void> }[] = [];
const stops: AbortController[] = [];
const exits: Promise<number>[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) stop.abort();
  await Promise.all(exits.splice(0));
  for (const server of servers.splice(0)) await server.close();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function writeConfig(issuer: string, baseUrl: string, more: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-shared-tokens-"));
  dirs.push(dir);
  const path = join(dir, "config.yaml");
  writeFileSync(
    path,
    [
      "version: 1",
      "api:",
      `  openapi: ${JSON.stringify(PETSTORE)}`,
      `  baseUrl: ${baseUrl}`,
      "operations:",
      "  showPetById: {}",
      "  deletePet: { allowWrite: true }",
      "credentials:",
      "  type: bearer",
      "  env: UPSTREAM",
      "http:",
      "  allowPrivateNetwork: true",
      "server:",
      "  transport: http",
      "  port: 0",
      "  auth:",
      "    type: oauth",
      `    issuer: ${issuer}`,
      `    audience: ${TEST_AUDIENCE}`,
      "    allowPrivateNetwork: true",
      ...more,
      "",
    ].join("\n"),
  );
  return path;
}

const TOKENS = ["    tokens:", "      env: [CI_TOKEN, CI_TOKEN_NEXT]"];
const SCOPES = [
  "    requiredScopes: [mcp:tools]",
  "    writeScopes: [mcp:write]",
];

/** `serve`, until it listens or exits. */
async function start(
  issuer: string,
  more: string[] = TOKENS,
  env: Record<string, string> = ENV,
) {
  const upstream: TestServer = await startServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end('{"id":1}');
  });
  servers.push(upstream);
  const io = {
    err: "",
    stdout: () => undefined,
    stderr: (text: string) => void (io.err += text),
  } satisfies CliIo & { err: string };
  const stop = new AbortController();
  stops.push(stop);
  let code: number | undefined;
  const exit = run(
    ["serve", "--config", writeConfig(issuer, `${upstream.origin}/v1`, more)],
    io,
    { env, signal: stop.signal },
  );
  exits.push(exit);
  void exit.then((value) => (code = value));
  const listening = /over http at (\S+)\n/;
  await expect
    .poll(() => listening.test(io.err) || code !== undefined, {
      timeout: 5_000,
    })
    .toBe(true);
  return { io, upstream, url: listening.exec(io.err)?.[1] ?? "", exit };
}

async function identityProvider(): Promise<TestAuthServer> {
  const auth = await startAuthServer();
  servers.push(auth);
  return auth;
}

const call = (name: string, petId = "7") => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: { petId } },
});

function post(url: string, token: string | undefined, body: unknown) {
  return fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token !== undefined && { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });
}

const logLines = (io: { err: string }) =>
  io.err
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>);

describe("serve: shared tokens beside oauth", () => {
  it("accepts a shared token and an access token, and refuses any other", async () => {
    const auth = await identityProvider();
    const { io, url, upstream } = await start(auth.issuer, [
      "    requiredScopes: [mcp:tools]",
      ...TOKENS,
    ]);
    expect(io.err).toContain(
      `callers of /mcp must send an access token from ${auth.issuer}; 1 shared token is accepted too, and may call every tool\n`,
    );
    // The shared token carries no scope and passes requiredScopes.
    expect((await post(url, CI, call("showPetById"))).status).toBe(200);
    expect(
      (await post(url, await auth.sign(), call("showPetById"))).status,
    ).toBe(200);
    // Only the signed-in caller has a subject in the log.
    expect(logLines(io).map((line) => line["subject"])).toEqual([
      undefined,
      "user-123",
    ]);

    for (const token of [undefined, `${CI}x`, CI.slice(0, -1)]) {
      const refused = await post(url, token, call("showPetById"));
      expect(refused.status).toBe(401);
      expect(refused.headers.get("www-authenticate")).toContain(
        `resource_metadata="${METADATA_URL}"`,
      );
    }
    const other = await auth.sign({ scope: "other" });
    expect((await post(url, other, call("showPetById"))).status).toBe(403);
    // Neither inbound token went to the API.
    expect(upstream.requests.map((r) => r.headers["authorization"])).toEqual([
      `Bearer ${ENV.UPSTREAM}`,
      `Bearer ${ENV.UPSTREAM}`,
    ]);
    // The metadata still tells a client where to sign in.
    const metadata = await fetch(
      `${new URL(url).origin}/.well-known/oauth-protected-resource`,
    );
    expect(await metadata.json()).toMatchObject({
      authorization_servers: [auth.issuer],
    });
  });

  it("accepts a shared token whatever allow says, and only the people it admits", async () => {
    const auth = await identityProvider();
    const { io, url } = await start(auth.issuer, [
      "    allow: { subjects: [alice] }",
      ...TOKENS,
    ]);
    expect(io.err).toContain(
      "and only those server.auth.allow admits are served; 1 shared token is accepted too, and may call every tool\n",
    );
    expect((await post(url, CI, call("showPetById"))).status).toBe(200);
    for (const [sub, status] of [
      ["alice", 200],
      ["mallory", 403],
    ] as const)
      expect(
        (await post(url, await auth.sign({ sub }), call("showPetById"))).status,
      ).toBe(status);
  });

  it("accepts each of several tokens, for rotation", async () => {
    const auth = await identityProvider();
    const { io, url } = await start(auth.issuer, TOKENS, {
      ...ENV,
      CI_TOKEN_NEXT: NEXT,
    });
    expect(io.err).toContain("2 shared tokens are accepted too");
    for (const token of [CI, NEXT])
      expect((await post(url, token, call("showPetById"))).status).toBe(200);
  });

  it("does not log or return a shared token", async () => {
    const auth = await identityProvider();
    const { io, url } = await start(auth.issuer);
    const res = await post(url, CI, call("showPetById", CI));
    expect(await res.text()).not.toContain(CI);
    const unknown = await post(url, CI, call(CI));
    expect(await unknown.text()).not.toContain(CI);
    expect(logLines(io)).toHaveLength(2);
    expect(io.err).not.toContain(CI);
  });

  it.each([
    [{ UPSTREAM: ENV.UPSTREAM }, "none of the environment variables"],
    [{ ...ENV, CI_TOKEN: "short-value" }, "shorter than 32 characters"],
  ])("does not start without a usable token", async (env, message) => {
    const auth = await identityProvider();
    const { io, exit } = await start(auth.issuer, TOKENS, env);
    expect(await exit).toBe(1);
    expect(io.err).toContain(message);
    expect(io.err).toContain("CI_TOKEN");
    expect(io.err).not.toContain("short-value");
  });

  it("keeps a shared token from the write tools when writeScopes is set", async () => {
    const auth = await identityProvider();
    const { io, url, upstream } = await start(auth.issuer, [
      ...SCOPES,
      ...TOKENS,
    ]);
    expect(io.err).toContain(
      "1 shared token is accepted too, and may not call a write tool\n",
    );
    expect((await post(url, CI, call("showPetById"))).status).toBe(200);
    const refused = await post(url, CI, call("deletePet"));
    expect(refused.status).toBe(403);
    expect(refused.headers.get("www-authenticate")).toBe(
      'Bearer error="insufficient_scope", ' +
        'error_description="a shared token may not call write operations", ' +
        `scope="mcp:tools mcp:write", resource_metadata="${METADATA_URL}"`,
    );
    expect(upstream.requests.map((r) => r.method)).toEqual(["GET"]);
  });

  it("lets a shared token write with allowWrite, and still not an access token without the scope", async () => {
    const auth = await identityProvider();
    const { io, url, upstream } = await start(auth.issuer, [
      ...SCOPES,
      ...TOKENS,
      "      allowWrite: true",
    ]);
    expect(io.err).toContain("and may call every tool\n");
    expect((await post(url, CI, call("deletePet"))).status).toBe(200);
    expect((await post(url, await auth.sign(), call("deletePet"))).status).toBe(
      403,
    );
    expect(upstream.requests.map((r) => r.method)).toEqual(["DELETE"]);
  });

  it("serves the shared token while the identity provider is down, and access tokens once it is back", async () => {
    // The issuer is an address in front of the authorization server.
    let up = false;
    let metadata = "";
    const front = await startServer((_req, res) => {
      res.statusCode = up ? 200 : 503;
      res.setHeader("content-type", "application/json");
      res.end(up ? metadata : "{}");
    });
    servers.push(front);
    const auth = await identityProvider();
    metadata = JSON.stringify({
      issuer: front.origin,
      jwks_uri: auth.jwksUri,
    });
    const { io, url } = await start(front.origin);
    expect(io.err).toContain(
      "warning: access tokens are refused until the identity provider's keys are loaded: cannot read the authorization server's metadata",
    );
    expect((await post(url, CI, call("showPetById"))).status).toBe(200);
    // Asking without a token sends nothing to the provider.
    const asked = front.requests.length;
    expect((await post(url, undefined, call("showPetById"))).status).toBe(401);
    expect(front.requests).toHaveLength(asked);

    up = true;
    const token = await auth.sign({ iss: front.origin });
    expect((await post(url, token, call("showPetById"))).status).toBe(200);
    expect(io.err).toContain(
      `the keys of ${front.origin} are loaded; its access tokens are accepted now\n`,
    );
  });

  it("does not start when the issuer is wrong, or is down and there are no shared tokens", async () => {
    const auth = await identityProvider();
    const wrong = await start(`${auth.issuer}/`);
    expect(await wrong.exit).toBe(1);
    expect(wrong.io.err).toContain("server.auth.issuer must be that value");

    const down = await startServer((_req, res) => {
      res.statusCode = 503;
      res.end();
    });
    servers.push(down);
    const alone = await start(down.origin, []);
    expect(await alone.exit).toBe(1);
    expect(alone.io.err).toContain("answered HTTP 503");
  });
});
