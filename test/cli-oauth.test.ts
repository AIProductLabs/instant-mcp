// `instant-mcp serve --transport http` with `server.auth.type: oauth`, run in
// process against a local authorization server and a local upstream API.
// Signing keys are generated in the test; nothing leaves the machine.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";
import { run, type CliIo } from "../src/cli/run.js";
import { startServer, textOf, type TestServer } from "./executor/helpers.js";
import {
  hmacToken,
  startAuthServer,
  TEST_AUDIENCE,
  unsignedToken,
  type TestAuthServer,
} from "./helpers/auth-server.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");
const UPSTREAM_TOKEN = "cli-oauth-upstream-secret-41c9";
const ENV = { CLI_OAUTH_UPSTREAM: UPSTREAM_TOKEN };
const METADATA_URL =
  "https://mcp.example.test/.well-known/oauth-protected-resource/mcp";

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (text: string) => void (io.out += text),
    stderr: (text: string) => void (io.err += text),
  };
  return io;
}

const dirs: string[] = [];
let upstream: TestServer | undefined;
let auth: TestAuthServer | undefined;
const stops: AbortController[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) stop.abort();
  await upstream?.close();
  await auth?.close();
  upstream = undefined;
  auth = undefined;
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function writeConfig(
  issuer: string,
  baseUrl: string,
  more: string[] = [],
  scopes = "    requiredScopes: [mcp:tools]",
) {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-cli-oauth-"));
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
      "  listPets:",
      "  showPetById: {}",
      "credentials:",
      "  type: bearer",
      "  env: CLI_OAUTH_UPSTREAM",
      "http:",
      "  allowPrivateNetwork: true",
      "server:",
      "  transport: http",
      "  port: 0",
      "  auth:",
      "    type: oauth",
      `    issuer: ${issuer}`,
      `    audience: ${TEST_AUDIENCE}`,
      scopes,
      "    allowPrivateNetwork: true",
      ...more,
      "",
    ].join("\n"),
  );
  return path;
}

/** Start the authorization server, the upstream API, and `serve`. */
async function serving(more: string[] = [], scopes?: string) {
  auth = await startAuthServer();
  upstream = await startServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end('{"id":1}');
  });
  const io = capture();
  const stop = new AbortController();
  stops.push(stop);
  const exit = run(
    [
      "serve",
      "--config",
      writeConfig(auth.issuer, `${upstream.origin}/v1`, more, scopes),
    ],
    io,
    { env: ENV, signal: stop.signal },
  );
  const listening = /over http at (\S+)\n/;
  await expect
    .poll(() => listening.test(io.err), { timeout: 5_000 })
    .toBe(true);
  const url = listening.exec(io.err)?.[1] ?? "";
  return { io, url, origin: new URL(url).origin, stop, exit, auth, upstream };
}

function post(url: string, token?: string, petId = "1") {
  return fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token !== undefined && { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "showPetById", arguments: { petId } },
    }),
  });
}

function logLines(io: { err: string }): Record<string, unknown>[] {
  return io.err
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("serve --transport http: oauth", () => {
  it("cleans the subject in the log line, where it is only shown", async () => {
    const { io, url, auth, stop, exit } = await serving();
    const token = await auth.sign({
      sub: `  auth0|al\u200bice\n${"x".repeat(300)}`,
    });
    expect((await post(url, token)).status).toBe(200);
    const [line] = logLines(io);
    const subject = line?.["subject"] as string;
    expect(subject.startsWith("auth0|alice x")).toBe(true);
    expect(subject.length).toBeLessThanOrEqual(200);
    stop.abort();
    expect(await exit).toBe(0);
  });

  it("lets a client with a valid token list and call tools", async () => {
    const { io, url, auth, upstream, stop, exit } = await serving();
    expect(io.err).toContain(
      `callers of /mcp must send an access token from ${auth.issuer}\n`,
    );
    // Scopes are required here, so the wider-than-it-looks warning is absent.
    expect(io.err).not.toContain("every token");
    const token = await auth.sign({ sub: "auth0|alice" });

    const client = new Client({ name: "test", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "listPets",
      "showPetById",
    ]);
    const result = await client.callTool({
      name: "showPetById",
      arguments: { petId: "7" },
    });
    expect(textOf(result as { content: unknown[] })).toContain("HTTP 200");
    await client.close();

    // No token passthrough: the upstream call carries the upstream
    // credential, and the access token is nowhere in the request.
    expect(upstream.requests).toHaveLength(1);
    const sent = upstream.requests[0];
    expect(sent?.headers.authorization).toBe(`Bearer ${UPSTREAM_TOKEN}`);
    expect(JSON.stringify(sent)).not.toContain(token);
    expect(JSON.stringify(sent)).not.toContain(token.split(".")[2]);

    // The subject is in the log line; nothing else of the token is.
    expect(logLines(io)).toEqual([
      expect.objectContaining({
        event: "tool-call",
        operationId: "showPetById",
        outcome: "ok",
        subject: "auth0|alice",
      }),
    ]);
    stop.abort();
    expect(await exit).toBe(0);
    for (const part of token.split(".")) expect(io.err).not.toContain(part);
    expect(io.err).not.toContain(UPSTREAM_TOKEN);
    expect(io.out).toBe("");
  });

  it("says that every token for the audience is accepted when no scope is required", async () => {
    const { io, url, auth, stop, exit } = await serving(
      [],
      "    requiredScopes: []",
    );
    await expect
      .poll(() => io.err.includes("no requiredScopes"), { timeout: 5_000 })
      .toBe(true);
    expect(io.err).toContain(
      `instant-mcp serve: no requiredScopes: every token ${auth.issuer} issues for ${TEST_AUDIENCE} is accepted; restrict who can sign in at the identity provider\n`,
    );
    // And it is: a token without any scope calls a tool.
    const res = await post(
      url,
      await auth.sign({ sub: "auth0|anyone", scope: "" }),
    );
    expect(res.status).toBe(200);
    stop.abort();
    expect(await exit).toBe(0);
  });

  it("refuses every other caller with the right status and challenge", async () => {
    const { io, url, auth, upstream } = await serving();
    const exp = Math.floor(Date.now() / 1000) + 300;
    const cases: [string, string | undefined, number, string | undefined][] = [
      ["no token", undefined, 401, undefined],
      [
        "expired",
        await auth.sign({}, { expiresIn: -300 }),
        401,
        "the token has expired",
      ],
      [
        "wrong issuer",
        await auth.sign({ iss: "https://evil.example.test" }),
        401,
        "the token is from another issuer",
      ],
      [
        "wrong audience",
        await auth.sign({ aud: "https://other-service.example.test" }),
        401,
        "the token was not issued for this server",
      ],
      [
        "bad signature",
        await auth.sign(
          {},
          { key: await auth.foreignKey(auth.currentKey.kid) },
        ),
        401,
        "the token's signature is not valid",
      ],
      [
        "alg none",
        unsignedToken({ iss: auth.issuer, aud: TEST_AUDIENCE, exp }),
        401,
        "the token's signing algorithm is not accepted",
      ],
      [
        "HMAC",
        await hmacToken(auth, {}),
        401,
        "the token's signing algorithm is not accepted",
      ],
      [
        "missing scope",
        await auth.sign({ scope: "openid profile" }),
        403,
        "the token does not carry a required scope",
      ],
    ];
    for (const [name, token, status, description] of cases) {
      const res = await post(url, token);
      expect(res.status, name).toBe(status);
      const challenge = res.headers.get("www-authenticate") ?? "";
      const error = status === 403 ? "insufficient_scope" : "invalid_token";
      expect(challenge, name).toBe(
        "Bearer " +
          (description === undefined
            ? ""
            : `error="${error}", error_description="${description}", `) +
          `scope="mcp:tools", resource_metadata="${METADATA_URL}"`,
      );
      expect(await res.json(), name).toEqual({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: status === 403 ? "forbidden" : "unauthorized",
        },
        id: null,
      });
    }
    // A token in the query string does not count.
    const valid = await auth.sign();
    expect((await post(`${url}?access_token=${valid}`)).status).toBe(401);

    expect(upstream.requests).toHaveLength(0);
    expect(logLines(io)).toEqual([]);
  });

  it("serves the protected resource metadata without a token", async () => {
    const { origin, auth, upstream } = await serving();
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
    ]) {
      const res = await fetch(`${origin}${path}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("application/json");
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(await res.json()).toEqual({
        resource: TEST_AUDIENCE,
        authorization_servers: [auth.issuer],
        bearer_methods_supported: ["header"],
        scopes_supported: ["mcp:tools"],
      });
    }
    const posted = await fetch(
      `${origin}/.well-known/oauth-protected-resource`,
      { method: "POST" },
    );
    expect(posted.status).toBe(405);
    expect(
      (await fetch(`${origin}/.well-known/oauth-authorization-server`)).status,
    ).toBe(404);
    expect((await fetch(`${origin}/healthz`)).status).toBe(200);
    expect(upstream.requests).toHaveLength(0);
  });

  it("picks up a key rotation without a restart", async () => {
    const { url, auth } = await serving();
    expect((await post(url, await auth.sign())).status).toBe(200);
    await auth.rotate();
    expect((await post(url, await auth.sign())).status).toBe(200);
    expect(auth.jwksRequests()).toBe(2);
  });

  it("redacts the access token when a caller passes it as an argument", async () => {
    const { io, url, auth, upstream } = await serving();
    upstream.requests.length = 0;
    const token = await auth.sign();
    const res = await post(url, token, token);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(token);
    expect(io.err).toContain("[REDACTED]");
    expect(io.err).not.toContain(token);
  });

  it("listens on 0.0.0.0, since callers are authenticated", async () => {
    auth = await startAuthServer();
    const io = capture();
    const stop = new AbortController();
    stops.push(stop);
    const exit = run(
      [
        "serve",
        "--config",
        writeConfig(auth.issuer, "https://api.example.com/v1"),
        "--host",
        "0.0.0.0",
      ],
      io,
      { env: ENV, signal: stop.signal },
    );
    await expect
      .poll(() => io.err.includes("over http at http://0.0.0.0:"), {
        timeout: 5_000,
      })
      .toBe(true);
    stop.abort();
    expect(await exit).toBe(0);
  });

  it("does not start when the issuer cannot be read", async () => {
    upstream = await startServer((_req, res) => {
      res.statusCode = 404;
      res.end();
    });
    const io = capture();
    const code = await run(
      [
        "serve",
        "--config",
        writeConfig(upstream.origin, "https://api.example.com/v1"),
      ],
      io,
      { env: ENV },
    );
    expect(code).toBe(1);
    expect(io.err).toContain(
      "instant-mcp serve: cannot read the authorization server's metadata: " +
        `${upstream.origin}/.well-known/oauth-authorization-server: answered HTTP 404`,
    );
    expect(io.err).not.toContain("over http at");
  });

  it("does not contact the issuer over stdio or for validate", async () => {
    auth = await startAuthServer();
    const config = writeConfig(auth.issuer, "https://api.example.com/v1");
    const io = capture();
    expect(
      await run(["serve", "--config", config, "--transport", "stdio"], io, {
        env: ENV,
        transport: () => ({
          serve: () => Promise.resolve(),
          close: () => Promise.resolve(),
        }),
      }),
    ).toBe(0);
    expect(
      await run(["validate", "--config", config], capture(), { env: ENV }),
    ).toBe(0);
    expect(auth.server.requests).toHaveLength(0);
  });
});
