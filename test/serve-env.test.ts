// `serve` configured from environment variables alone, and `env --config`,
// against a local HTTP server. Nothing here needs outside network access:
// the descriptions are the copies in examples/.
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { run, type CliIo } from "../src/cli/run.js";
import { readServeEnv } from "../src/cli/serve-env.js";
import { sha256Hex } from "../src/openapi/index.js";
import type { TransportAdapter } from "../src/transport/index.js";
import {
  startServer,
  textOf,
  type Recorded,
  type TestServer,
} from "./executor/helpers.js";

const ROOT = resolve(__dirname, "..");
const NWS = readFileSync(join(ROOT, "examples/nws/openapi.json"), "utf8");
const PETSTORE_PATH = join(ROOT, "examples/petstore/openapi.yaml");
const PETSTORE = readFileSync(PETSTORE_PATH, "utf8");
const PETSTORE_SHA256 = sha256Hex(Buffer.from(PETSTORE, "utf8"));
const TOKEN = "serve-env-upstream-secret-77b1";
const SERVER_TOKEN = "serve-env-inbound-0123456789abcdef";
const PETSTORE_READS = [
  "get_health",
  "listPets",
  "petExists",
  "petOptions",
  "showPetById",
];

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (t: string) => void (io.out += t),
    stderr: (t: string) => void (io.err += t),
  };
  return io;
}

const dirs: string[] = [];
const servers: TestServer[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-serve-env-"));
  dirs.push(dir);
  return dir;
}

/** Serves `files` by path without a token; everything else is the API. */
async function api(
  files: Record<string, string>,
  upstream: (req: Recorded, res: ServerResponse) => void = (_req, res) => {
    res.writeHead(404, { "content-type": "application/json" });
    res.end('{"error":"not found"}');
  },
): Promise<TestServer> {
  const started = await startServer((req, res) => {
    const body = files[req.url];
    if (body === undefined) return upstream(req, res);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
  });
  servers.push(started);
  return started;
}

/** The offline pet store: the description without a token, the API with one. */
function petstore(): Promise<TestServer> {
  return api({ "/v1/openapi.yaml": PETSTORE }, (req, res) => {
    const ok = req.headers.authorization === `Bearer ${TOKEN}`;
    res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
    res.end(ok ? '{"id":1,"name":"Rex"}' : '{"error":"no token"}');
  });
}

/** The variables every test sets: a cache of its own, and a local API. */
function base(apiUrl: string): Record<string, string> {
  return {
    INSTANT_MCP_CACHE_DIR: tempDir(),
    INSTANT_MCP_ALLOW_PRIVATE_NETWORK: "true",
    INSTANT_MCP_API: apiUrl,
  };
}

interface Started {
  code: number;
  io: ReturnType<typeof capture>;
  /** The name the server gave in initialize. */
  name: string | undefined;
  /** Tool names the server listed; undefined when it did not start. */
  tools: string[] | undefined;
}

/** Runs `serve` over stdio with an in-memory client in place of the pipe. */
async function start(
  env: Record<string, string>,
  args: string[] = [],
  use?: (client: Client) => Promise<void>,
): Promise<Started> {
  const io = capture();
  let tools: string[] | undefined;
  let name: string | undefined;
  const transport: TransportAdapter = {
    serve: async (mcp) => {
      const client = new Client({ name: "test", version: "0" });
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await mcp.connect(serverSide);
      await client.connect(clientSide);
      name = client.getServerVersion()?.name;
      tools = (await client.listTools()).tools.map((t) => t.name).sort();
      await use?.(client);
      await client.close();
    },
    close: () => Promise.resolve(),
  };
  const code = await run(["serve", ...args], io, {
    env,
    cwd: tempDir(),
    transport: () => transport,
    downloadTimeoutMs: 2_000,
  });
  return { code, io, tools, name };
}

/** Starts `serve` over HTTP and waits until it listens. */
async function serving(env: Record<string, string>, args: string[] = []) {
  const io = capture();
  const stop = new AbortController();
  const exit = run(["serve", ...args], io, {
    env,
    cwd: tempDir(),
    signal: stop.signal,
    downloadTimeoutMs: 2_000,
    platform: "linux",
  });
  const listening = /over http at (\S+)\n/;
  await expect
    .poll(() => listening.test(io.err), { timeout: 5_000 })
    .toBe(true);
  const url = listening.exec(io.err)?.[1] ?? "";
  return { io, url, stop, exit };
}

function rpc(
  url: string,
  method: string,
  params: unknown,
  headers: Record<string, string> = {},
) {
  return fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

/** The configuration files `serve --config` and `env --config` read. */
function writeConfig(lines: string[]): string {
  const path = join(tempDir(), "instant-mcp.yaml");
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}

function petstoreConfig(baseUrl: string, more: string[] = []): string[] {
  return [
    "version: 1",
    "api:",
    `  openapi: ${JSON.stringify(PETSTORE_PATH)}`,
    `  baseUrl: ${baseUrl}`,
    "operations:",
    "  listPets:",
    "  showPetById: {}",
    "credentials:",
    "  type: bearer",
    "  env: PETSTORE_TOKEN",
    "http:",
    "  allowPrivateNetwork: true",
    ...more,
  ];
}

/** The NAME=value lines `env` prints. */
function parseEnv(text: string): Record<string, string> {
  return Object.fromEntries(
    text
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at), line.slice(at + 1)];
      }),
  );
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("serve from the environment: what is exposed", () => {
  it("serves exactly the named operations over http, to callers with the token", async () => {
    const pets = await petstore();
    const { io, url, stop, exit } = await serving({
      ...base(`${pets.origin}/v1/openapi.yaml`),
      INSTANT_MCP_OPERATIONS: "listPets, showPetById",
      INSTANT_MCP_TOKEN: TOKEN,
      INSTANT_MCP_TRANSPORT: "http",
      INSTANT_MCP_SERVER_TOKEN: SERVER_TOKEN,
      PORT: "0",
    });
    const auth = { authorization: `Bearer ${SERVER_TOKEN}` };

    expect((await rpc(url, "tools/list", {})).status).toBe(401);
    const listed = (await (await rpc(url, "tools/list", {}, auth)).json()) as {
      result: { tools: { name: string }[] };
    };
    expect(listed.result.tools.map((t) => t.name).sort()).toEqual([
      "listPets",
      "showPetById",
    ]);

    const called = (await (
      await rpc(
        url,
        "tools/call",
        { name: "showPetById", arguments: { petId: "1" } },
        auth,
      )
    ).json()) as { result: { content: unknown[]; isError?: boolean } };
    expect(called.result.isError).not.toBe(true);
    expect(textOf(called.result)).toContain("Rex");
    // The API's credential went upstream; the callers' token did not.
    expect(pets.requests.at(-1)?.headers.authorization).toBe(`Bearer ${TOKEN}`);

    stop.abort();
    expect(await exit).toBe(0);
    expect(io.err).toContain("serving 2 tool(s) over http");
    expect(io.err).toContain("callers of /mcp must send a bearer token");
    // No file states the authentication, so the command does.
    expect(io.err).toMatch(/instant-mcp connect --url \S+ --auth bearer\n/);
    expect(io.err).not.toContain("--config");
    expect(io.err).not.toContain(TOKEN);
    expect(io.err).not.toContain(SERVER_TOKEN);
    expect(io.out).toBe("");
  });

  it("serves over stdio by default, and every read operation of a small API", async () => {
    const pets = await petstore();
    const { code, io, tools } = await start({
      ...base(`${pets.origin}/v1/openapi.yaml`),
      INSTANT_MCP_TOKEN: TOKEN,
    });
    expect(code).toBe(0);
    expect(tools).toEqual(PETSTORE_READS);
    expect(io.err).toContain("over stdio");
  });

  it("selects by tag", async () => {
    const tagged = PETSTORE.replace(
      "      operationId: listPets\n",
      "      operationId: listPets\n      tags: [browse]\n",
    );
    expect(tagged).not.toBe(PETSTORE);
    const pets = await api({ "/v1/openapi.yaml": tagged });
    const { code, tools } = await start({
      ...base(`${pets.origin}/v1/openapi.yaml`),
      INSTANT_MCP_TAGS: "browse",
      INSTANT_MCP_TOKEN: TOKEN,
    });
    expect(code).toBe(0);
    expect(tools).toEqual(["listPets"]);
  });

  it("stops when the API has more read operations than the limit and nothing is selected", async () => {
    const nws = await api({ "/openapi.json": NWS });
    const { code, io, tools } = await start(base(nws.origin));
    expect(code).toBe(1);
    expect(tools).toBeUndefined();
    expect(io.err).toMatch(
      /the API has \d+ read operations, more than the limit of 20, and a server configured from the environment does not pick a subset/,
    );
    expect(io.err).toContain("INSTANT_MCP_OPERATIONS=<id>,<id>,<id>");
    expect(io.err).toContain("INSTANT_MCP_TAGS=<name>,<name>");
    expect(io.err).not.toContain("--operations");
  });

  it.each([
    ["createPet", "names a write operation"],
    ["listPets,deletePet", "names a write operation"],
    ["noSuchOperation", "names an operationId the document does not have"],
  ])(
    "never exposes a write: INSTANT_MCP_OPERATIONS=%s",
    async (ids, message) => {
      const pets = await petstore();
      const { code, io, tools } = await start({
        ...base(`${pets.origin}/v1/openapi.yaml`),
        INSTANT_MCP_OPERATIONS: ids,
        INSTANT_MCP_TOKEN: TOKEN,
      });
      expect(code).toBe(1);
      expect(tools).toBeUndefined();
      expect(io.err).toContain(`INSTANT_MCP_OPERATIONS ${message}`);
    },
  );

  it("has no variable that turns a write on", async () => {
    const pets = await petstore();
    const { code, tools } = await start({
      ...base(`${pets.origin}/v1/openapi.yaml`),
      INSTANT_MCP_TOKEN: TOKEN,
      // Names a reader might try. None exists.
      INSTANT_MCP_ALLOW_WRITE: "true",
      INSTANT_MCP_ALLOW_WRITES: "true",
      INSTANT_MCP_WRITE_OPERATIONS: "createPet",
    });
    expect(code).toBe(0);
    expect(tools).toEqual(PETSTORE_READS);
  });

  it("stops when the API declares a credential and INSTANT_MCP_TOKEN is not set", async () => {
    const pets = await petstore();
    const { code, io } = await start(base(`${pets.origin}/v1/openapi.yaml`));
    expect(code).toBe(1);
    expect(io.err).toContain(
      "the environment variable INSTANT_MCP_TOKEN is not set",
    );
    expect(io.err).toContain("Set it in the service's environment");
    expect(io.err).not.toContain("--token-env");
  });

  it("refuses a private address without INSTANT_MCP_ALLOW_PRIVATE_NETWORK", async () => {
    const pets = await petstore();
    const { code, io } = await start({
      INSTANT_MCP_CACHE_DIR: tempDir(),
      INSTANT_MCP_API: `${pets.origin}/v1/openapi.yaml`,
      INSTANT_MCP_TOKEN: TOKEN,
    });
    expect(code).toBe(1);
    expect(io.err).toContain("INSTANT_MCP_ALLOW_PRIVATE_NETWORK=true");
    expect(io.err).not.toContain("--allow-private-network");
    expect(pets.requests).toHaveLength(0);
  });
});

describe("serve from the environment: the description's pin", () => {
  it("prints the hash at every start, and says how to pin it", async () => {
    const pets = await petstore();
    const { code, io } = await start({
      ...base(`${pets.origin}/v1/openapi.yaml`),
      INSTANT_MCP_TOKEN: TOKEN,
    });
    expect(code).toBe(0);
    expect(io.err).toContain(`SHA-256 ${PETSTORE_SHA256}`);
    expect(io.err).toContain(`Set INSTANT_MCP_API_SHA256=${PETSTORE_SHA256}`);
  });

  it("starts when the description has the pinned hash, in either case", async () => {
    const pets = await petstore();
    const { code, io, tools } = await start({
      ...base(`${pets.origin}/v1/openapi.yaml`),
      INSTANT_MCP_API_SHA256: PETSTORE_SHA256.toUpperCase(),
      INSTANT_MCP_TOKEN: TOKEN,
    });
    expect(code).toBe(0);
    expect(tools).toEqual(PETSTORE_READS);
    expect(io.err).toContain("the description matches INSTANT_MCP_API_SHA256");
  });

  it("stops on another hash, shows both, and saves nothing", async () => {
    const pets = await petstore();
    const wrong = "0".repeat(64);
    const cache = tempDir();
    const env = {
      ...base(`${pets.origin}/v1/openapi.yaml`),
      INSTANT_MCP_CACHE_DIR: cache,
      INSTANT_MCP_API_SHA256: wrong,
      INSTANT_MCP_TOKEN: TOKEN,
    };
    const { code, io, tools } = await start(env);
    expect(code).toBe(1);
    expect(tools).toBeUndefined();
    expect(io.err).toContain(
      `does not match INSTANT_MCP_API_SHA256: expected SHA-256 ${wrong}, actual ${PETSTORE_SHA256}`,
    );
    expect(readdirSync(cache, { recursive: true })).toEqual([]);
  });

  it("pins a local file too", async () => {
    const { code, io } = await start({
      INSTANT_MCP_CACHE_DIR: tempDir(),
      INSTANT_MCP_API: PETSTORE_PATH,
      INSTANT_MCP_BASE_URL: "https://api.example.com/v1",
      INSTANT_MCP_API_SHA256: "1".repeat(64),
      INSTANT_MCP_TOKEN: TOKEN,
    });
    expect(code).toBe(1);
    expect(io.err).toContain(`actual ${PETSTORE_SHA256}`);
  });

  it("asks for INSTANT_MCP_BASE_URL when a local file has no servers entry", async () => {
    const { code, io } = await start({
      INSTANT_MCP_CACHE_DIR: tempDir(),
      INSTANT_MCP_API: PETSTORE_PATH,
      INSTANT_MCP_TOKEN: TOKEN,
    });
    expect(code).toBe(1);
    expect(io.err).toContain("set INSTANT_MCP_BASE_URL to it");
    expect(io.err).not.toContain("--base-url");
  });

  it("downloads the description again at every start", async () => {
    let body = PETSTORE;
    const pets = await startServer((req, res) => {
      res.writeHead(200, { "content-type": "application/yaml" });
      res.end(req.url === "/v1/openapi.yaml" ? body : "{}");
    });
    servers.push(pets);
    const env = {
      ...base(`${pets.origin}/v1/openapi.yaml`),
      INSTANT_MCP_API_SHA256: PETSTORE_SHA256,
      INSTANT_MCP_TOKEN: TOKEN,
    };
    expect((await start(env)).code).toBe(0);

    // The published description changes: the next start sees it, and the
    // pin stops it.
    body = PETSTORE.replace("title: Petstore", "title: Petstore 2");
    const second = await start(env);
    expect(second.code).toBe(1);
    expect(second.io.err).toContain("does not match INSTANT_MCP_API_SHA256");
    expect(
      pets.requests.filter((r) => r.url === "/v1/openapi.yaml"),
    ).toHaveLength(2);
  });

  it("rejects a pin that is not a hash without printing it", async () => {
    const pets = await petstore();
    const { code, io } = await start({
      ...base(`${pets.origin}/v1/openapi.yaml`),
      INSTANT_MCP_API_SHA256: "not-a-hash-but-maybe-a-secret",
    });
    expect(code).toBe(1);
    expect(io.err).toContain(
      "INSTANT_MCP_API_SHA256 must be a SHA-256 hash: 64 hexadecimal characters",
    );
    expect(io.err).not.toContain("maybe-a-secret");
    expect(pets.requests).toHaveLength(0);
  });
});

describe("serve from the environment: one place decides", () => {
  it("fails and names the conflict when --config and INSTANT_MCP_API are both given", async () => {
    const pets = await petstore();
    const config = writeConfig(petstoreConfig(pets.origin));
    const { code, io, tools } = await start(
      {
        ...base(`${pets.origin}/v1/openapi.yaml`),
        PETSTORE_TOKEN: TOKEN,
      },
      ["--config", config],
    );
    expect(code).toBe(1);
    expect(tools).toBeUndefined();
    expect(io.err).toContain(
      "--config and the environment variable INSTANT_MCP_API cannot be used together",
    );
    expect(pets.requests).toHaveLength(0);
  });

  it("fails the same way with --api", async () => {
    const pets = await petstore();
    const { code, io } = await start(base(`${pets.origin}/v1/openapi.yaml`), [
      "--api",
      `${pets.origin}/v1/openapi.yaml`,
    ]);
    expect(code).toBe(1);
    expect(io.err).toContain(
      "--api and the environment variable INSTANT_MCP_API cannot be used together",
    );
  });

  it("does not let the other variables change what a file exposes", async () => {
    const pets = await petstore();
    const config = writeConfig(petstoreConfig(pets.origin));
    const { code, io, tools } = await start(
      {
        PETSTORE_TOKEN: TOKEN,
        INSTANT_MCP_OPERATIONS: "petExists",
        INSTANT_MCP_TAGS: "anything",
        INSTANT_MCP_TRANSPORT: "http",
        INSTANT_MCP_HOST: "0.0.0.0",
        INSTANT_MCP_API_SHA256: "0".repeat(64),
        INSTANT_MCP_ALLOW_PRIVATE_NETWORK: "false",
        INSTANT_MCP_TOKEN: "not-the-credential",
      },
      ["--config", config],
      async (client) => {
        const result = await client.callTool({
          name: "showPetById",
          arguments: { petId: "1" },
        });
        expect(result.isError).not.toBe(true);
      },
    );
    expect(code).toBe(0);
    // Still stdio, still the file's allowlist, credential and private network.
    expect(tools).toEqual(["listPets", "showPetById"]);
    expect(pets.requests.at(-1)?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(io.err).toContain(
      "INSTANT_MCP_OPERATIONS, INSTANT_MCP_TAGS, INSTANT_MCP_API_SHA256, INSTANT_MCP_ALLOW_PRIVATE_NETWORK, INSTANT_MCP_TRANSPORT, INSTANT_MCP_HOST are set and not read: with --config, the file decides",
    );
  });

  it("refuses the --api options, which the variables replace", async () => {
    const pets = await petstore();
    const { code, io } = await start(base(`${pets.origin}/v1/openapi.yaml`), [
      "--operations",
      "listPets",
    ]);
    expect(code).toBe(2);
    expect(io.err).toContain("--operations is only used with --api");
  });

  it("still asks for a source when there is none", async () => {
    const { code, io } = await start({ INSTANT_MCP_OPERATIONS: "listPets" });
    expect(code).toBe(2);
    expect(io.err).toContain(
      "--config or --api is required, or the environment variable INSTANT_MCP_API",
    );
  });
});

describe("serve from the environment: transport and inbound authentication", () => {
  it("lets the command line win over the variables", async () => {
    const pets = await petstore();
    const { io, url, stop, exit } = await serving(
      {
        ...base(`${pets.origin}/v1/openapi.yaml`),
        INSTANT_MCP_TOKEN: TOKEN,
        PORT: "1",
      },
      ["--transport", "http", "--port", "0"],
    );
    expect((await fetch(new URL("/healthz", url))).status).toBe(200);
    stop.abort();
    expect(await exit).toBe(0);
    // No authentication: loopback only, and the command says none.
    expect(io.err).toMatch(/instant-mcp connect --url \S+\n/);
  });

  it("does not listen beyond loopback without inbound authentication", async () => {
    const pets = await petstore();
    const { code, io } = await start({
      ...base(`${pets.origin}/v1/openapi.yaml`),
      INSTANT_MCP_TOKEN: TOKEN,
      INSTANT_MCP_TRANSPORT: "http",
      INSTANT_MCP_HOST: "0.0.0.0",
      PORT: "0",
    });
    expect(code).toBe(1);
    expect(io.err).toContain("refusing to listen on 0.0.0.0");
    expect(io.err).toContain(
      "INSTANT_MCP_SERVER_TOKEN, or INSTANT_MCP_OAUTH_ISSUER and INSTANT_MCP_OAUTH_AUDIENCE",
    );
  });

  it("stops on a short inbound token", async () => {
    const pets = await petstore();
    const { code, io } = await start({
      ...base(`${pets.origin}/v1/openapi.yaml`),
      INSTANT_MCP_TOKEN: TOKEN,
      INSTANT_MCP_TRANSPORT: "http",
      INSTANT_MCP_SERVER_TOKEN: "too-short",
      PORT: "0",
    });
    expect(code).toBe(1);
    expect(io.err).toContain("INSTANT_MCP_SERVER_TOKEN is shorter than 32");
    expect(io.err).not.toContain("too-short");
  });

  const API = { INSTANT_MCP_API: "https://api.example.com" };

  it("reads OAuth from the issuer and the audience", () => {
    const read = readServeEnv({
      ...API,
      INSTANT_MCP_TRANSPORT: "http",
      INSTANT_MCP_HOST: "0.0.0.0",
      INSTANT_MCP_OAUTH_ISSUER: "https://login.example.com/",
      INSTANT_MCP_OAUTH_AUDIENCE: "https://mcp.example.com/mcp",
    });
    expect(read).toEqual({
      ok: true,
      value: {
        source: "https://api.example.com",
        operations: [],
        tags: [],
        allowPrivateNetwork: false,
        server: {
          transport: "http",
          host: "0.0.0.0",
          port: 3000,
          auth: {
            type: "oauth",
            issuer: "https://login.example.com/",
            audience: "https://mcp.example.com/mcp",
            resource: "https://mcp.example.com/mcp",
            requiredScopes: [],
            writeScopes: [],
            impliedScopes: {},
            allowPrivateNetwork: false,
          },
        },
      },
    });
  });

  it("reads a shared token as server.auth, by name and never by value", () => {
    const read = readServeEnv({
      ...API,
      INSTANT_MCP_SERVER_TOKEN: SERVER_TOKEN,
    });
    expect(read.ok && read.value.server).toEqual({
      transport: "stdio",
      host: "127.0.0.1",
      port: 3000,
      auth: { type: "bearer", env: ["INSTANT_MCP_SERVER_TOKEN"] },
    });
    expect(JSON.stringify(read)).not.toContain(SERVER_TOKEN);
  });

  it.each([
    [
      { INSTANT_MCP_OAUTH_ISSUER: "https://login.example.com/" },
      "INSTANT_MCP_OAUTH_AUDIENCE is not set: OAuth needs both",
    ],
    [
      { INSTANT_MCP_OAUTH_AUDIENCE: "https://mcp.example.com/mcp" },
      "INSTANT_MCP_OAUTH_ISSUER is not set: OAuth needs both",
    ],
    [
      {
        INSTANT_MCP_SERVER_TOKEN: SERVER_TOKEN,
        INSTANT_MCP_OAUTH_ISSUER: "https://login.example.com/",
        INSTANT_MCP_OAUTH_AUDIENCE: "https://mcp.example.com/mcp",
      },
      "not both",
    ],
    [
      {
        INSTANT_MCP_OAUTH_ISSUER: "http://login.example.com/",
        INSTANT_MCP_OAUTH_AUDIENCE: "https://mcp.example.com/mcp",
      },
      "INSTANT_MCP_OAUTH_ISSUER: must use https; an identity provider on plain http needs a configuration file",
    ],
    [
      {
        INSTANT_MCP_OAUTH_ISSUER: "https://login.example.com/",
        INSTANT_MCP_OAUTH_AUDIENCE: "api",
      },
      "INSTANT_MCP_OAUTH_AUDIENCE: must be an absolute https URL",
    ],
    [
      { INSTANT_MCP_TRANSPORT: "sse" },
      "INSTANT_MCP_TRANSPORT: must be 'stdio' or 'http'",
    ],
    [
      { INSTANT_MCP_HOST: "not a host" },
      "INSTANT_MCP_HOST: must be a host name or IP address",
    ],
    [
      { INSTANT_MCP_OPERATIONS: " , " },
      "INSTANT_MCP_OPERATIONS needs at least one operationId",
    ],
    [{ INSTANT_MCP_TAGS: "," }, "INSTANT_MCP_TAGS needs at least one tag"],
    [
      { INSTANT_MCP_BASE_URL: "https://user:pw@api.example.com" },
      "INSTANT_MCP_BASE_URL must be an http(s) URL without credentials",
    ],
    [
      { INSTANT_MCP_ALLOW_PRIVATE_NETWORK: "yes" },
      "INSTANT_MCP_ALLOW_PRIVATE_NETWORK must be true or false",
    ],
    [
      { INSTANT_MCP_MAX_DOCUMENT_BYTES: "5MB" },
      "INSTANT_MCP_MAX_DOCUMENT_BYTES must be an integer from 1 to",
    ],
  ])("rejects %j", (more, message) => {
    const read = readServeEnv({ ...API, ...more });
    expect(read.ok).toBe(false);
    expect(!read.ok && read.message).toContain(message);
    expect(!read.ok && read.message).not.toContain(SERVER_TOKEN);
  });

  it("treats an empty variable as unset", () => {
    const read = readServeEnv({
      ...API,
      INSTANT_MCP_OPERATIONS: "",
      INSTANT_MCP_API_SHA256: "",
      INSTANT_MCP_OAUTH_ISSUER: "",
      INSTANT_MCP_TRANSPORT: "",
    });
    expect(read.ok && read.value.operations).toEqual([]);
    expect(read.ok && read.value.server.auth).toBeUndefined();
  });

  it("names the server instant-mcp, or what INSTANT_MCP_NAME says", async () => {
    const pets = await petstore();
    const env = {
      ...base(`${pets.origin}/v1/openapi.yaml`),
      INSTANT_MCP_TOKEN: TOKEN,
    };
    expect((await start(env)).name).toBe("instant-mcp");
    expect((await start({ ...env, INSTANT_MCP_NAME: "" })).name).toBe(
      "instant-mcp",
    );
    const named = await start({ ...env, INSTANT_MCP_NAME: "weather" });
    expect(named.code).toBe(0);
    expect(named.name).toBe("weather");
    expect(named.tools).toEqual(PETSTORE_READS);
  });

  it("stops on a name that is not plain, and names the variable", async () => {
    const read = readServeEnv({ ...API, INSTANT_MCP_NAME: "weather api" });
    expect(read).toEqual({
      ok: false,
      message:
        "INSTANT_MCP_NAME: must be 1 to 64 letters, digits, '-' or '_', and start with a letter or digit",
    });
    const pets = await petstore();
    const { code, io, tools } = await start({
      ...base(`${pets.origin}/v1/openapi.yaml`),
      INSTANT_MCP_TOKEN: TOKEN,
      INSTANT_MCP_NAME: "weather api",
    });
    expect(code).toBe(1);
    expect(tools).toBeUndefined();
    expect(io.err).toContain("INSTANT_MCP_NAME: must be");
  });

  it("reads INSTANT_MCP_NAME with --config and with --api too", async () => {
    const pets = await petstore();
    const config = writeConfig(
      petstoreConfig(pets.origin, ["server:", "  name: pets"]),
    );
    const env = { PETSTORE_TOKEN: TOKEN };
    expect((await start(env, ["--config", config])).name).toBe("pets");
    expect(
      (
        await start({ ...env, INSTANT_MCP_NAME: "weather" }, [
          "--config",
          config,
        ])
      ).name,
    ).toBe("weather");
    const { INSTANT_MCP_API: source, ...rest } = base(
      `${pets.origin}/v1/openapi.yaml`,
    );
    const fromApi = await start(
      { ...rest, INSTANT_MCP_TOKEN: TOKEN, INSTANT_MCP_NAME: "weather" },
      ["--api", source ?? "", "--allow-private-network"],
    );
    expect(fromApi.io.err).not.toContain("error");
    expect(fromApi.name).toBe("weather");
  });

  it("applies INSTANT_MCP_MAX_DOCUMENT_BYTES to the download", async () => {
    const pets = await petstore();
    const { code, io } = await start({
      ...base(`${pets.origin}/v1/openapi.yaml`),
      INSTANT_MCP_MAX_DOCUMENT_BYTES: "100",
      INSTANT_MCP_TOKEN: TOKEN,
    });
    expect(code).toBe(1);
    expect(io.err).toContain("100-byte limit");
    expect(io.err).toContain("INSTANT_MCP_MAX_DOCUMENT_BYTES");
  });
});

describe("env --config", () => {
  async function env(config: string, more: Record<string, string> = {}) {
    const io = capture();
    const code = await run(["env", "--config", config], io, {
      env: more,
      cwd: tempDir(),
    });
    return { code, io, vars: parseEnv(io.out) };
  }

  it("prints variables that serve the same tools as the file", async () => {
    const pets = await petstore();
    const config = writeConfig(
      petstoreConfig(pets.origin, [
        "server:",
        "  transport: http",
        "  port: 0",
        "  auth:",
        "    type: bearer",
        "    env: MY_SERVER_TOKEN",
      ]),
    );
    // The secrets are not needed to print the variables, and are not read.
    const { code, io, vars } = await env(config, {
      PETSTORE_TOKEN: TOKEN,
      MY_SERVER_TOKEN: SERVER_TOKEN,
    });
    expect(code).toBe(0);
    expect(vars).toEqual({
      INSTANT_MCP_API: PETSTORE_PATH,
      INSTANT_MCP_API_SHA256: PETSTORE_SHA256,
      INSTANT_MCP_BASE_URL: pets.origin,
      INSTANT_MCP_OPERATIONS: "listPets,showPetById",
      INSTANT_MCP_ALLOW_PRIVATE_NETWORK: "true",
      INSTANT_MCP_TRANSPORT: "http",
      PORT: "0",
    });
    expect(io.out + io.err).not.toContain(TOKEN);
    expect(io.out + io.err).not.toContain(SERVER_TOKEN);
    expect(io.err).toContain(
      "Set INSTANT_MCP_TOKEN to it, as a secret (the file reads it from PETSTORE_TOKEN)",
    );
    expect(io.err).toContain(
      "Set INSTANT_MCP_SERVER_TOKEN to it, as a secret (the file reads it from MY_SERVER_TOKEN)",
    );

    // Started from those variables and the two secrets, it is the same server.
    const { url, stop, exit } = await serving({
      ...vars,
      INSTANT_MCP_CACHE_DIR: tempDir(),
      INSTANT_MCP_TOKEN: TOKEN,
      INSTANT_MCP_SERVER_TOKEN: SERVER_TOKEN,
    });
    const listed = (await (
      await rpc(
        url,
        "tools/list",
        {},
        { authorization: `Bearer ${SERVER_TOKEN}` },
      )
    ).json()) as { result: { tools: { name: string }[] } };
    expect(listed.result.tools.map((t) => t.name).sort()).toEqual([
      "listPets",
      "showPetById",
    ]);
    stop.abort();
    expect(await exit).toBe(0);
  });

  it("names the description's URL when the file records one", async () => {
    const pets = await petstore();
    const url = `${pets.origin}/v1/openapi.yaml`;
    const lines = petstoreConfig(pets.origin);
    lines.splice(
      4,
      0,
      "  source:",
      `    url: ${url}`,
      `    sha256: ${PETSTORE_SHA256}`,
    );
    const { code, vars } = await env(writeConfig(lines));
    expect(code).toBe(0);
    expect(vars["INSTANT_MCP_API"]).toBe(url);
    expect(vars["INSTANT_MCP_API_SHA256"]).toBe(PETSTORE_SHA256);

    const started = await start({
      ...vars,
      INSTANT_MCP_CACHE_DIR: tempDir(),
      INSTANT_MCP_TOKEN: TOKEN,
    });
    expect(started.code).toBe(0);
    expect(started.tools).toEqual(["listPets", "showPetById"]);
  });

  it("accepts a name that is the one the operation has without it", async () => {
    const config = writeConfig(
      petstoreConfig("https://api.example.com/v1").flatMap((line) =>
        /^ {2}listPets:/.test(line)
          ? ["  listPets:", "    name: listPets"]
          : [line],
      ),
    );
    const { code, vars } = await env(config);
    expect(code).toBe(0);
    expect(vars["INSTANT_MCP_OPERATIONS"]).toContain("listPets");
  });

  it("refuses tools.names: strict only where it changes a name", async () => {
    const lines = petstoreConfig("https://api.example.com/v1");
    const same = await env(
      writeConfig([...lines, "tools:", "  names: strict"]),
    );
    expect(same.code).toBe(0);

    const document = join(tempDir(), "dotted.yaml");
    writeFileSync(
      document,
      readFileSync(PETSTORE_PATH, "utf8").replace(
        "operationId: listPets",
        "operationId: pets.list",
      ),
    );
    const dotted = await env(
      writeConfig([
        ...lines.map((line) =>
          line
            .replace(PETSTORE_PATH, document)
            .replace(/^ {2}listPets:/, "  pets.list:"),
        ),
        "tools:",
        "  names: strict",
      ]),
    );
    expect(dotted.code).toBe(1);
    expect(dotted.io.out).toBe("");
    expect(dotted.io.err).toContain(
      '"pets_list" because of tools.names: strict',
    );
  });

  it("prints OAuth settings and non-default limits", async () => {
    const config = writeConfig([
      ...petstoreConfig("https://api.example.com/v1"),
      "  timeoutMs: 5000",
      "server:",
      "  name: weather",
      "  transport: http",
      "  host: 0.0.0.0",
      "  auth:",
      "    type: oauth",
      "    issuer: https://login.example.com/",
      "    audience: https://mcp.example.com/mcp",
    ]);
    const { code, vars } = await env(config);
    expect(code).toBe(0);
    expect(vars).toMatchObject({
      INSTANT_MCP_NAME: "weather",
      INSTANT_MCP_HTTP_TIMEOUT_MS: "5000",
      INSTANT_MCP_TRANSPORT: "http",
      INSTANT_MCP_HOST: "0.0.0.0",
      INSTANT_MCP_OAUTH_ISSUER: "https://login.example.com/",
      INSTANT_MCP_OAUTH_AUDIENCE: "https://mcp.example.com/mcp",
    });
    expect(vars).not.toHaveProperty("PORT");
  });

  it("refuses access: read, which no variable can say", async () => {
    // The file exposes both; the description alone says that one is a write.
    const document = join(tempDir(), "api.json");
    writeFileSync(
      document,
      JSON.stringify({
        openapi: "3.2.0",
        info: { title: "t", version: "1" },
        paths: {
          "/a": {
            get: { operationId: "listPets" },
            additionalOperations: { PROPFIND: { operationId: "findPets" } },
          },
        },
      }),
    );
    const config = writeConfig([
      "version: 1",
      "api:",
      `  openapi: ${JSON.stringify(document)}`,
      "  baseUrl: https://api.example.com/v1",
      "operations:",
      "  listPets: {}",
      "  findPets: { access: read }",
    ]);
    const { code, io } = await env(config);
    expect(code).toBe(1);
    expect(io.out).toBe("");
    expect(io.err).toContain('"findPets" has access: read');
  });

  it.each([
    [
      "an operation with allowWrite",
      ["operations:", "  listPets:", "  createPet:", "    allowWrite: true"],
      '"createPet" has allowWrite: true',
    ],
    [
      "an operation with a response section",
      ["operations:", "  listPets:", "    response:", "      maxBytes: 4000"],
      '"listPets" has a response section',
    ],
    [
      "an operation with a wait section",
      ["operations:", "  listPets:", "    wait: { runningStatus: [202] }"],
      '"listPets" has a wait section',
    ],
    [
      "an operation with a continuesIn section",
      [
        "operations:",
        "  listPets:",
        "    continuesIn: { operation: getPet, arguments: { petId: { json: id } } }",
        "  getPet:",
      ],
      '"listPets" has a continuesIn section',
    ],
    [
      "an operation with its own Accept header",
      ["operations:", "  listPets:", "    accept: application/json"],
      '"listPets" has accept',
    ],
    [
      "an operation with a name",
      ["operations:", "  listPets:", "    name: all_pets"],
      '"listPets" has the name "all_pets"',
    ],
    [
      "server.cors",
      ["server:", "  cors:", "    allowedOrigins: [https://app.example.com]"],
      "server.cors",
    ],
    [
      "OAuth scopes, which narrow who may call",
      [
        "server:",
        "  transport: http",
        "  auth:",
        "    type: oauth",
        "    issuer: https://login.example.com/",
        "    audience: https://mcp.example.com/mcp",
        "    requiredScopes: [pets.read]",
      ],
      "server.auth.requiredScopes",
    ],
    [
      "shared tokens beside OAuth",
      [
        "server:",
        "  transport: http",
        "  auth:",
        "    type: oauth",
        "    issuer: https://login.example.com/",
        "    audience: https://mcp.example.com/mcp",
        "    tokens: { env: CI_TOKEN }",
      ],
      "server.auth.tokens",
    ],
    [
      "an OAuth scope for writes",
      [
        "server:",
        "  transport: http",
        "  auth:",
        "    type: oauth",
        "    issuer: https://login.example.com/",
        "    audience: https://mcp.example.com/mcp",
        "    writeScopes: [pets.write]",
      ],
      "server.auth.writeScopes",
    ],
    [
      "who may call with OAuth",
      [
        "server:",
        "  transport: http",
        "  auth:",
        "    type: oauth",
        "    issuer: https://login.example.com/",
        "    audience: https://mcp.example.com/mcp",
        "    allow:",
        "      subjects: ['1']",
      ],
      "server.auth.allow",
    ],
    [
      "an OAuth scope hierarchy",
      [
        "server:",
        "  transport: http",
        "  auth:",
        "    type: oauth",
        "    issuer: https://login.example.com/",
        "    audience: https://mcp.example.com/mcp",
        "    impliedScopes:",
        "      pets.admin: [pets.read]",
      ],
      "server.auth.impliedScopes",
    ],
    [
      "two inbound tokens",
      [
        "server:",
        "  transport: http",
        "  auth:",
        "    type: bearer",
        "    env: [TOKEN_A, TOKEN_B]",
      ],
      "server.auth.env names 2 variables",
    ],
    [
      "a credential sent another way than the description declares",
      ["credentials:", "  type: header", "  header: X-Api-Key", "  env: KEY"],
      "credentials: the file sends the x-api-key header, and a server configured from the environment sends a bearer token",
    ],
    [
      "a token obtained with OAuth client credentials",
      [
        "credentials:",
        "  type: oauth2-client-credentials",
        "  tokenUrl: https://auth.example.com/token",
        "  clientIdEnv: CLIENT_ID",
        "  clientSecretEnv: CLIENT_SECRET",
      ],
      "credentials: no variable states a token endpoint",
    ],
  ])("refuses %s and prints nothing", async (_what, section, message) => {
    const key = section[0] ?? "";
    // Replace the section of the same name, if the base file has one.
    const lines = petstoreConfig("https://api.example.com/v1");
    const from = lines.indexOf(key);
    if (from !== -1) {
      let to = from + 1;
      while (to < lines.length && lines[to]?.startsWith(" ")) to++;
      lines.splice(from, to - from);
    }
    const { code, io } = await env(writeConfig([...lines, ...section]));
    expect(code).toBe(1);
    expect(io.out).toBe("");
    expect(io.err).toContain("cannot be expressed in environment variables");
    expect(io.err).toContain(message);
  });

  it("leaves out a write the file does not expose", async () => {
    const lines = petstoreConfig("https://api.example.com/v1");
    lines.splice(lines.indexOf("operations:") + 1, 0, "  deletePet:");
    const { code, io, vars } = await env(writeConfig(lines));
    expect(code).toBe(0);
    expect(vars["INSTANT_MCP_OPERATIONS"]).toBe("listPets,showPetById");
    expect(io.err).toContain('"deletePet" is a write operation');
  });

  it("requires --config and reports a file that does not load", async () => {
    const none = capture();
    expect(await run(["env"], none)).toBe(2);
    expect(none.err).toContain("--config is required");

    const { code, io } = await env(join(tempDir(), "missing.yaml"));
    expect(code).toBe(1);
    expect(io.err).toContain("file not found");
  });
});
