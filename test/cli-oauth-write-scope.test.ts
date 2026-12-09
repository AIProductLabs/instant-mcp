// `server.auth.writeScopes` (specs/091-write-scope): with inbound OAuth, a
// token needs more scopes to call a tool whose operation is a write. Run in
// process against a local authorization server and a local upstream API.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run, type CliIo } from "../src/cli/run.js";
import { createRuntime } from "../src/runtime/index.js";
import { loadConfigFile } from "../src/config/index.js";
import { callRuntimeTool } from "../src/transport/index.js";
import {
  setRequestCaller,
  withRequestId,
} from "../src/transport/request-context.js";
import { startServer, type TestServer } from "./executor/helpers.js";
import {
  startAuthServer,
  TEST_AUDIENCE,
  type TestAuthServer,
} from "./helpers/auth-server.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");
const UPSTREAM_TOKEN = "cli-write-scope-upstream-secret-7be2";
const ENV = { CLI_WRITE_SCOPE_UPSTREAM: UPSTREAM_TOKEN };
const METADATA_URL =
  "https://mcp.example.test/.well-known/oauth-protected-resource/mcp";
const WRITE_CHALLENGE =
  'Bearer error="insufficient_scope", ' +
  'error_description="the token does not carry a scope required for write operations", ' +
  `scope="mcp:tools mcp:write", resource_metadata="${METADATA_URL}"`;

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

function writeConfig(baseUrl: string, server: string[], more: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-write-scope-"));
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
      "  env: CLI_WRITE_SCOPE_UPSTREAM",
      "http:",
      "  allowPrivateNetwork: true",
      ...more,
      "server:",
      "  transport: http",
      "  port: 0",
      ...server,
      "",
    ].join("\n"),
  );
  return path;
}

const oauth = (issuer: string, scopes: string[]) => [
  "  auth:",
  "    type: oauth",
  `    issuer: ${issuer}`,
  `    audience: ${TEST_AUDIENCE}`,
  "    allowPrivateNetwork: true",
  ...scopes,
];

const SCOPES = [
  "    requiredScopes: [mcp:tools]",
  "    writeScopes: [mcp:write]",
];

/** Start the authorization server, the upstream API, and `serve`. */
async function serving(
  scopes: string[] = SCOPES,
  more: string[] = [],
  env: Record<string, string> = ENV,
  server?: string[],
) {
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
      writeConfig(
        `${upstream.origin}/v1`,
        server ?? oauth(auth.issuer, scopes),
        more,
      ),
    ],
    io,
    { env, signal: stop.signal },
  );
  const listening = /over http at (\S+)/;
  await expect
    .poll(() => listening.test(io.err), { timeout: 5_000 })
    .toBe(true);
  const url = listening.exec(io.err)?.[1] ?? "";
  return { io, url, origin: new URL(url).origin, stop, exit, auth, upstream };
}

const call = (name: string, id = 1) => ({
  jsonrpc: "2.0",
  id,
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

describe("serve --transport http: oauth write scopes", () => {
  it("lets a token without the write scope list every tool and call the read tools", async () => {
    const { io, url, auth, upstream } = await serving();
    expect(io.err).toContain(
      `callers of /mcp must send an access token from ${auth.issuer}; a write tool also needs scope mcp:write\n`,
    );
    const token = await auth.sign({ sub: "auth0|reader" });

    const listed = await post(url, token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    expect(listed.status).toBe(200);
    const { result } = (await listed.json()) as {
      result: { tools: { name: string }[] };
    };
    // The list is the same for every caller: the write tool is in it.
    expect(result.tools.map((tool) => tool.name).sort()).toEqual([
      "deletePet",
      "listPets",
      "showPetById",
    ]);

    const read = await post(url, token, call("showPetById"));
    expect(read.status).toBe(200);
    expect(read.headers.get("www-authenticate")).toBeNull();
    expect(upstream.requests.map((r) => r.method)).toEqual(["GET"]);
  });

  it("refuses a write tool with 403 and a challenge that names the scopes", async () => {
    const { io, url, auth, upstream, stop, exit } = await serving();
    const token = await auth.sign({ sub: "auth0|reader" });

    const res = await post(url, token, call("deletePet"));
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate")).toBe(WRITE_CHALLENGE);
    expect(await res.json()).toEqual({
      jsonrpc: "2.0",
      error: { code: -32000, message: "forbidden" },
      id: null,
    });
    // Nothing ran.
    expect(upstream.requests).toHaveLength(0);

    // The line names who was refused and which tool, and no token.
    expect(logLines(io)).toEqual([
      {
        event: "tool-call",
        tool: "deletePet",
        operationId: "deletePet",
        method: "DELETE",
        outcome: "rejected",
        errorCode: "insufficient-scope",
        durationMs: 0,
        requestId: res.headers.get("x-request-id"),
        subject: "auth0|reader",
      },
    ]);
    stop.abort();
    expect(await exit).toBe(0);
    for (const part of token.split(".")) expect(io.err).not.toContain(part);
  });

  it("lets a token with the write scope call the write tool", async () => {
    const { io, url, auth, upstream } = await serving();
    const token = await auth.sign({
      sub: "auth0|writer",
      scope: "mcp:tools mcp:write",
    });
    const res = await post(url, token, call("deletePet"));
    expect(res.status).toBe(200);
    expect(upstream.requests.map((r) => r.method)).toEqual(["DELETE"]);
    expect(logLines(io)).toEqual([
      expect.objectContaining({
        operationId: "deletePet",
        outcome: "ok",
        subject: "auth0|writer",
      }),
    ]);
  });

  it("counts a broader scope that implies the write scope", async () => {
    const { url, auth, upstream } = await serving([
      ...SCOPES,
      "    impliedScopes:",
      "      mcp:admin: [mcp:tools, mcp:write]",
    ]);
    const token = await auth.sign({ scope: "mcp:admin" });
    expect((await post(url, token, call("deletePet"))).status).toBe(200);
    expect(upstream.requests).toHaveLength(1);
  });

  it("refuses a whole batch that holds a write call, and runs none of it", async () => {
    const { io, url, auth, upstream } = await serving();
    const token = await auth.sign();
    const res = await post(url, token, [
      call("showPetById", 1),
      call("deletePet", 2),
    ]);
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate")).toBe(WRITE_CHALLENGE);
    expect(upstream.requests).toHaveLength(0);
    expect(logLines(io).map((line) => line["tool"])).toEqual(["deletePet"]);
  });

  it("answers a name that is not a write tool as it does without write scopes", async () => {
    const { url, auth, upstream } = await serving();
    const token = await auth.sign();
    for (const name of ["noSuchTool", "createPet", "__proto__"]) {
      const res = await post(url, token, call(name));
      expect(res.status, name).toBe(200);
      const body = (await res.json()) as { error?: { message: string } };
      expect(body.error?.message, name).toContain("unknown tool");
    }
    expect(upstream.requests).toHaveLength(0);
  });

  it("refuses a write tool in search mode, where a write stays a tool of its own", async () => {
    const { url, auth, upstream } = await serving(SCOPES, [
      "tools:",
      "  mode: search",
    ]);
    const token = await auth.sign();
    expect((await post(url, token, call("deletePet"))).status).toBe(403);
    // A write cannot be reached through call_operation, with any token.
    const through = await post(url, token, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "call_operation",
        arguments: { operation: "deletePet", arguments: { petId: "7" } },
      },
    });
    expect(through.status).toBe(200);
    expect(JSON.stringify(await through.json())).toContain(
      "is a tool of its own",
    );
    expect(upstream.requests).toHaveLength(0);
  });

  it("lets every accepted token call a write tool when no write scope is set", async () => {
    const { io, url, auth, upstream } = await serving([
      "    requiredScopes: [mcp:tools]",
    ]);
    expect(io.err).not.toContain("a write tool also needs");
    const res = await post(url, await auth.sign(), call("deletePet"));
    expect(res.status).toBe(200);
    expect(upstream.requests.map((r) => r.method)).toEqual(["DELETE"]);
  });

  it("lists the write scopes in the protected resource metadata", async () => {
    const { origin } = await serving();
    const res = await fetch(`${origin}/.well-known/oauth-protected-resource`);
    expect(
      ((await res.json()) as Record<string, unknown>)["scopes_supported"],
    ).toEqual(["mcp:tools", "mcp:write"]);
  });

  it("does not apply to a shared token", async () => {
    const shared = "shared-token-for-write-scope-tests-0123456789";
    const { url, upstream } = await serving(
      [],
      [],
      { ...ENV, WRITE_SCOPE_SHARED: shared },
      ["  auth:", "    type: bearer", "    env: WRITE_SCOPE_SHARED"],
    );
    expect((await post(url, shared, call("deletePet"))).status).toBe(200);
    expect(upstream.requests.map((r) => r.method)).toEqual(["DELETE"]);
  });
});

describe("the MCP server, for a caller who may not write", () => {
  async function runtimeWithLog() {
    const loaded = await loadConfigFile(
      writeConfig("https://api.example.test/v1", []),
      { env: ENV },
    );
    const entries: unknown[] = [];
    const runtime = await createRuntime({
      config: loaded,
      logger: { log: (entry) => entries.push(entry) },
      executor: {
        execute: () =>
          Promise.resolve({
            ok: true,
            status: 200,
            body: "ran",
            truncated: false,
          }),
      },
    });
    return { runtime, entries };
  }
  const signal = new AbortController().signal;

  it("answers a write tool with a tool error and runs nothing", async () => {
    const { runtime, entries } = await runtimeWithLog();
    const result = await withRequestId("r-1", () => {
      setRequestCaller({ subject: "alice", writeChallenge: "Bearer x" });
      return callRuntimeTool(
        runtime,
        { name: "deletePet", arguments: { petId: "7" } },
        signal,
        [],
      );
    });
    expect(result).toEqual({
      isError: true,
      content: [
        {
          type: "text",
          text: "Error (insufficient-scope): the access token does not carry a scope that server.auth.writeScopes requires for write operations",
        },
      ],
    });
    expect(entries).toEqual([
      expect.objectContaining({
        tool: "deletePet",
        outcome: "rejected",
        errorCode: "insufficient-scope",
      }),
    ]);
  });

  it("runs a read tool for that caller, and a write tool for any other", async () => {
    const { runtime } = await runtimeWithLog();
    const read = await withRequestId("r-2", () => {
      setRequestCaller({ writeChallenge: "Bearer x" });
      return callRuntimeTool(
        runtime,
        { name: "showPetById", arguments: { petId: "7" } },
        signal,
        [],
      );
    });
    expect(read.isError).toBeUndefined();
    // Over stdio, and for a caller with the scope, there is no challenge.
    const write = await callRuntimeTool(
      runtime,
      { name: "deletePet", arguments: { petId: "7" } },
      signal,
      [],
    );
    expect(write.isError).toBeUndefined();
  });
});
