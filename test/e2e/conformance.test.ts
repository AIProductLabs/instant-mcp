// Conformance: the built CLI (`instant-mcp serve`, built by
// test/global-setup.ts) runs as a process, and the official MCP SDK client
// drives it over each transport and each way of authenticating a caller:
// stdio, HTTP without authentication, HTTP with a bearer token, and HTTP with
// OAuth access tokens. Every mode must pass the same checks and answer the
// same. This is the automated part of the matrix in docs/clients.md; the
// clients themselves are verified by hand.
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  ErrorCode,
  LATEST_PROTOCOL_VERSION,
  McpError,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, textOf, type TestServer } from "../executor/helpers.js";
import {
  startAuthServer,
  TEST_AUDIENCE,
  type TestAuthServer,
} from "../helpers/auth-server.js";

const ROOT = resolve(__dirname, "../..");
const CLI = join(ROOT, "dist/cli/main.js");
const PETSTORE = join(ROOT, "test/openapi/fixtures/petstore.yaml");
const UPSTREAM_TOKEN = "conformance-upstream-secret-5d2e";
const SERVER_TOKEN = "conformance-server-token-9b7c41d0e2a85f36";

/** The MCP revision after the newest one the bundled SDK speaks. */
const MODERN_REVISION = "2026-07-28";

const MODES = ["stdio", "http", "http-bearer", "http-oauth"] as const;
type Mode = (typeof MODES)[number];

let upstream: TestServer;
let auth: TestAuthServer;
let dir: string;
const children: ChildProcess[] = [];
const clients: Client[] = [];

const ENV = () => ({
  PATH: process.env["PATH"] ?? "",
  CONFORMANCE_UPSTREAM: UPSTREAM_TOKEN,
  CONFORMANCE_SERVER_TOKEN: SERVER_TOKEN,
});

function writeConfig(mode: Mode): string {
  const server =
    mode === "stdio"
      ? []
      : [
          "server:",
          "  transport: http",
          "  port: 0",
          ...(mode === "http-bearer"
            ? [
                "  auth:",
                "    type: bearer",
                "    env: CONFORMANCE_SERVER_TOKEN",
              ]
            : mode === "http-oauth"
              ? [
                  "  auth:",
                  "    type: oauth",
                  `    issuer: ${auth.issuer}`,
                  `    audience: ${TEST_AUDIENCE}`,
                  "    requiredScopes: [mcp:tools]",
                  "    allowPrivateNetwork: true",
                ]
              : []),
        ];
  const path = join(dir, `${mode}.yaml`);
  writeFileSync(
    path,
    [
      "version: 1",
      "api:",
      `  openapi: ${JSON.stringify(PETSTORE)}`,
      `  baseUrl: ${upstream.origin}/v1`,
      "operations:",
      "  listPets:",
      "  showPetById: {}",
      "credentials:",
      "  type: bearer",
      "  env: CONFORMANCE_UPSTREAM",
      "http:",
      "  timeoutMs: 5000",
      "  allowPrivateNetwork: true # the mock API listens on 127.0.0.1",
      ...server,
      "",
    ].join("\n"),
  );
  return path;
}

/** Start `serve` over HTTP and resolve to the URL it prints. */
async function serveHttp(config: string): Promise<string> {
  const child = spawn(process.execPath, [CLI, "serve", "--config", config], {
    env: ENV(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let err = "";
  const exited = once(child, "exit");
  return new Promise<string>((done, reject) => {
    child.stderr.on("data", (chunk: Buffer) => {
      err += chunk.toString("utf8");
      const match = /over http at (\S+)\n/.exec(err);
      if (match?.[1] !== undefined) done(match[1]);
    });
    void exited.then(() => reject(new Error(`serve exited early: ${err}`)));
  });
}

/** What a caller of this mode presents; `undefined` when it presents nothing. */
async function credential(mode: Mode): Promise<string | undefined> {
  if (mode === "http-bearer") return SERVER_TOKEN;
  if (mode === "http-oauth") return auth.sign();
  return undefined;
}

function httpTransport(url: string, token: string | undefined): Transport {
  return new StreamableHTTPClientTransport(
    new URL(url),
    token === undefined
      ? {}
      : { requestInit: { headers: { authorization: `Bearer ${token}` } } },
  );
}

function newClient(): Client {
  const client = new Client({ name: "instant-mcp-conformance", version: "0" });
  clients.push(client);
  return client;
}

/** What each mode answered, to check that they agree. */
const seen = new Map<Mode, { tools: unknown; show: string }>();

beforeAll(async () => {
  upstream = await startServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ method: req.method, url: req.url }));
  });
  auth = await startAuthServer();
  dir = mkdtempSync(join(tmpdir(), "instant-mcp-conformance-"));
}, 60_000);

afterAll(async () => {
  for (const client of clients) await client.close().catch(() => undefined);
  for (const child of children) child.kill("SIGKILL");
  await upstream?.close();
  await auth?.close();
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
});

describe.each(MODES)("conformance with the MCP SDK client: %s", (mode) => {
  let client: Client;
  /** The MCP endpoint; empty over stdio. */
  let url = "";

  beforeAll(async () => {
    const config = writeConfig(mode);
    client = newClient();
    if (mode === "stdio") {
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [CLI, "serve", "--config", config],
          env: ENV(),
          stderr: "ignore",
        }),
      );
      return;
    }
    url = await serveHttp(config);
    await client.connect(httpTransport(url, await credential(mode)));
  }, 30_000);

  it("completes initialize and declares tools", () => {
    expect(client.getServerVersion()).toMatchObject({ name: "instant-mcp" });
    expect(client.getServerCapabilities()?.tools).toBeDefined();
    if (mode !== "stdio") {
      // The version both sides settled on is sent on every later request.
      const transport = client.transport as StreamableHTTPClientTransport;
      expect(transport.protocolVersion).toBe(LATEST_PROTOCOL_VERSION);
    }
  });

  it("answers ping", async () => {
    await expect(client.ping()).resolves.toEqual({});
  });

  it("lists the allowlisted tools with their input schemas", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["listPets", "showPetById"]);
    for (const tool of tools)
      expect(tool.inputSchema).toMatchObject({ type: "object" });
    seen.set(mode, { tools, show: "" });
  });

  it("calls a tool, and the upstream gets the upstream credential only", async () => {
    const before = upstream.requests.length;
    const result = await client.callTool({
      name: "showPetById",
      arguments: { petId: "42" },
    });
    expect(result.isError).toBeFalsy();
    const show = textOf(result as { content: unknown[] });
    expect(show).toContain("HTTP 200");
    expect(show).toContain('"url":"/v1/pets/42"');
    Object.assign(seen.get(mode) ?? {}, { show });
    const sent = upstream.requests.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.headers["authorization"]).toBe(`Bearer ${UPSTREAM_TOKEN}`);
  });

  it("reports invalid arguments as a tool error", async () => {
    const result = await client.callTool({
      name: "showPetById",
      arguments: {},
    });
    expect(result.isError).toBe(true);
  });

  it("refuses a tool that is not listed", async () => {
    const error = await client
      .callTool({ name: "createPet", arguments: {} })
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(error).toBeInstanceOf(McpError);
    expect((error as McpError).code).toBe(ErrorCode.InvalidParams);
  });

  it.runIf(mode === "http")("accepts a caller that sends nothing", async () => {
    const response = await rawInitialize(url);
    expect(response.status).toBe(200);
  });

  it.runIf(mode === "http-bearer" || mode === "http-oauth")(
    "refuses a caller without a token, and one with a wrong token",
    async () => {
      const before = upstream.requests.length;
      for (const token of [
        undefined,
        "not-a-token-the-server-accepts-0123456789",
      ]) {
        const response = await rawInitialize(url, token);
        expect(response.status).toBe(401);
        expect(response.headers.get("www-authenticate")).toMatch(/^Bearer/);
        await expect(
          newClient().connect(httpTransport(url, token)),
        ).rejects.toThrow();
      }
      expect(upstream.requests.length).toBe(before);
    },
  );

  it.runIf(mode === "http-oauth")(
    "tells a client where to sign in",
    async () => {
      const challenge =
        (await rawInitialize(url)).headers.get("www-authenticate") ?? "";
      const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
      expect(metadataUrl).toBeDefined();
      // The challenge names the public address; the document is read from
      // the same path on the address the server listens on.
      const path = new URL(metadataUrl ?? "").pathname;
      const metadata = (await (
        await fetch(new URL(path, url))
      ).json()) as Record<string, unknown>;
      expect(metadata).toMatchObject({
        resource: TEST_AUDIENCE,
        authorization_servers: [auth.issuer],
      });
    },
  );

  // Revision 2026-07-28 has no initialize handshake: every request names its
  // revision. Sign-in does not depend on the revision, because the token is
  // checked before the MCP SDK sees the request. What the SDK then answers
  // is recorded here so that an SDK that starts to speak the revision is
  // noticed; see specs/133-mcp-authorization-2026-07-28.
  it.runIf(mode === "http-oauth")(
    "challenges a client of revision 2026-07-28 the same way, and names the revisions it speaks",
    async () => {
      const modern = (token?: string) =>
        fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": MODERN_REVISION,
            "mcp-method": "tools/list",
            ...(token !== undefined && { authorization: `Bearer ${token}` }),
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/list",
            params: {
              _meta: {
                "io.modelcontextprotocol/protocolVersion": MODERN_REVISION,
                "io.modelcontextprotocol/clientCapabilities": {},
              },
            },
          }),
        });

      const unsigned = await modern();
      expect(unsigned.status).toBe(401);
      expect(unsigned.headers.get("www-authenticate")).toBe(
        (await rawInitialize(url)).headers.get("www-authenticate"),
      );

      expect(SUPPORTED_PROTOCOL_VERSIONS).not.toContain(MODERN_REVISION);
      const signed = await modern(await auth.sign());
      expect(signed.status).toBe(400);
      const body = (await signed.json()) as { error: { message: string } };
      expect(body.error.message).toContain(LATEST_PROTOCOL_VERSION);
    },
  );
});

describe("conformance: the modes agree", () => {
  it("lists the same tools and returns the same result in every mode", () => {
    expect([...seen.keys()]).toEqual([...MODES]);
    const first = seen.get("stdio");
    expect(first?.show).not.toBe("");
    for (const mode of MODES) expect(seen.get(mode)).toEqual(first);
  });
});

function rawInitialize(url: string, token?: string): Promise<Response> {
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
      method: "initialize",
      params: {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "instant-mcp-conformance", version: "0" },
      },
    }),
  });
}
