// `server.auth.allow` with `type: oauth` (specs/253-oauth-allow): only the
// callers it admits are served. Run in process against a local authorization
// server and a local upstream API.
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
const UPSTREAM_TOKEN = "cli-allow-upstream-secret-7be2";
const ENV = { CLI_ALLOW_UPSTREAM: UPSTREAM_TOKEN };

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

function writeConfig(baseUrl: string, server: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-allow-"));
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
      "  deletePet: { allowWrite: true }",
      "credentials:",
      "  type: bearer",
      "  env: CLI_ALLOW_UPSTREAM",
      "http:",
      "  allowPrivateNetwork: true",
      "server:",
      "  transport: http",
      "  port: 0",
      ...server,
      "",
    ].join("\n"),
  );
  return path;
}

const oauth = (issuer: string, settings: string[]) => [
  "  auth:",
  "    type: oauth",
  `    issuer: ${issuer}`,
  `    audience: ${TEST_AUDIENCE}`,
  "    allowPrivateNetwork: true",
  ...settings,
];

/** Start the authorization server, the upstream API, and `serve`. */
async function serving(settings: string[]) {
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
      writeConfig(`${upstream.origin}/v1`, oauth(auth.issuer, settings)),
    ],
    io,
    { env: ENV, signal: stop.signal },
  );
  const listening = /over http at (\S+)/;
  await expect
    .poll(() => listening.test(io.err), { timeout: 5_000 })
    .toBe(true);
  const url = listening.exec(io.err)?.[1] ?? "";
  return { io, url, origin: new URL(url).origin, stop, exit, auth, upstream };
}

const call = (name: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: { petId: "7" } },
});

function post(url: string, token: string, body: unknown) {
  return fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
}

function logLines(io: { err: string }): Record<string, unknown>[] {
  return io.err
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("serve --transport http: oauth with allow", () => {
  const ORG = ["    allow:", "      claims:", "        org_id: org_123"];

  it("serves a caller it admits", async () => {
    const { io, url, auth, upstream } = await serving(ORG);
    expect(io.err).toContain(
      `callers of /mcp must send an access token from ${auth.issuer}, and only those server.auth.allow admits are served\n`,
    );
    expect(io.err).not.toContain("no requiredScopes");
    const token = await auth.sign({ sub: "auth0|in", org_id: "org_123" });
    expect((await post(url, token, call("showPetById"))).status).toBe(200);
    expect(upstream.requests).toHaveLength(1);
    expect(logLines(io)).toEqual([
      expect.objectContaining({ outcome: "ok", subject: "auth0|in" }),
    ]);
  });

  it("answers any other with 403 and no challenge, and logs it without saying who", async () => {
    const { io, url, auth, upstream, stop, exit } = await serving(ORG);
    const token = await auth.sign({ sub: "auth0|out", org_id: "org_999" });
    // Every request is refused, not only a call.
    const res = await post(url, token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate")).toBeNull();
    expect(await res.json()).toEqual({
      jsonrpc: "2.0",
      error: { code: -32000, message: "forbidden" },
      id: null,
    });
    expect(upstream.requests).toHaveLength(0);
    expect(logLines(io)).toEqual([
      {
        event: "tool-call",
        outcome: "rejected",
        errorCode: "caller-not-allowed",
        durationMs: 0,
        requestId: res.headers.get("x-request-id"),
      },
    ]);
    stop.abort();
    expect(await exit).toBe(0);
    expect(io.err).not.toContain("auth0|out");
    expect(io.err).not.toContain("org_999");
    for (const part of token.split(".")) expect(io.err).not.toContain(part);
  });

  it("does not log a request without a token as one that is not allowed", async () => {
    const { io, url } = await serving(ORG);
    const res = await fetch(url, { method: "POST" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
    expect(logLines(io)).toEqual([]);
  });

  it("warns when anyone is admitted, and without allow as before", async () => {
    const open = await serving(["    allow: { anyone: true }"]);
    expect(open.io.err).toContain(
      `server.auth.allow.anyone: everyone ${open.auth.issuer} gives a token for ${TEST_AUDIENCE} is admitted`,
    );
    expect(open.io.err).not.toContain("no requiredScopes");
    const res = await post(
      open.url,
      await open.auth.sign(),
      call("showPetById"),
    );
    expect(res.status).toBe(200);
    await open.auth.close();
    await open.upstream.close();

    const none = await serving([]);
    expect(none.io.err).toContain("no requiredScopes: every token");
  });
});
