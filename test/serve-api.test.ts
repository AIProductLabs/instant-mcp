// `serve --api`, against a local HTTP server. Nothing here needs outside
// network access: the NWS description is the copy in examples/nws.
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
import { parse as parseYaml } from "yaml";
import { run, type CliIo } from "../src/cli/run.js";
import { cacheRoot } from "../src/cli/serve-api.js";
import {
  chooseCredentialScheme,
  readSecuritySchemes,
  requiresCredential,
} from "../src/init/index.js";
import type { Json } from "../src/openapi/refs.js";
import type { TransportAdapter } from "../src/transport/index.js";
import {
  startServer,
  type Recorded,
  type TestServer,
} from "./executor/helpers.js";

const ROOT = resolve(__dirname, "..");
const NWS = readFileSync(join(ROOT, "examples/nws/openapi.json"), "utf8");
const PETSTORE = readFileSync(
  join(ROOT, "examples/petstore/openapi.yaml"),
  "utf8",
);
const TOKEN = "serve-api-secret-token-41c7";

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
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-serve-api-"));
  dirs.push(dir);
  return dir;
}

async function server(
  handler: (req: Recorded, res: ServerResponse) => void,
): Promise<TestServer> {
  const started = await startServer(handler);
  servers.push(started);
  return started;
}

/** Serves `files` by path without a token; everything else is the API. */
function api(
  files: Record<string, string>,
  upstream: (req: Recorded, res: ServerResponse) => void = (_req, res) => {
    res.writeHead(404, { "content-type": "application/json" });
    res.end('{"error":"not found"}');
  },
): Promise<TestServer> {
  return server((req, res) => {
    const body = files[req.url];
    if (body === undefined) return upstream(req, res);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
  });
}

/** The offline pet store: the description without a token, the API with one. */
function petstore(): Promise<TestServer> {
  return api({ "/v1/openapi.yaml": PETSTORE }, (req, res) => {
    const ok = req.headers.authorization === `Bearer ${TOKEN}`;
    res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
    res.end(ok ? '{"id":1,"name":"Rex"}' : '{"error":"no token"}');
  });
}

interface Started {
  code: number;
  io: ReturnType<typeof capture>;
  /** Tool names the server listed; undefined when it did not start. */
  tools: string[] | undefined;
}

/**
 * Runs `serve --api` with an in-memory client in place of stdio. `use` runs
 * against the connected client before it disconnects.
 */
async function start(
  args: string[],
  env: Record<string, string>,
  use?: (client: Client) => Promise<void>,
  // --print-config saves a copy of the description here.
  cwd: string = tempDir(),
): Promise<Started> {
  const io = capture();
  let tools: string[] | undefined;
  const transport: TransportAdapter = {
    serve: async (mcp) => {
      const client = new Client({ name: "test", version: "0" });
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await mcp.connect(serverSide);
      await client.connect(clientSide);
      tools = (await client.listTools()).tools.map((t) => t.name);
      await use?.(client);
      await client.close();
    },
    close: () => Promise.resolve(),
  };
  const code = await run(["serve", ...args], io, {
    env,
    cwd,
    transport: () => transport,
    downloadTimeoutMs: 2_000,
  });
  return { code, io, tools };
}

/** Every file under `dir`, as text. */
function filesUnder(dir: string): { path: string; text: string }[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return { path, text: readFileSync(path, "utf8") };
    });
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("serve --api: an API with more read operations than the limit", () => {
  it("stops and lists the operationIds when the description has no tags", async () => {
    const nws = await api({ "/openapi.json": NWS });
    const env = { INSTANT_MCP_CACHE_DIR: tempDir() };
    const { code, io, tools } = await start(
      ["--api", nws.origin, "--allow-private-network"],
      env,
    );
    expect(code).toBe(1);
    expect(tools).toBeUndefined();
    expect(io.out).toBe("");
    expect(io.err).toMatch(
      /the API has (\d+) read operations, more than the limit of 20 \(--max-operations\)/,
    );
    expect(io.err).toContain("does not pick a subset");
    expect(io.err).toMatch(/Read operations \(\d+\):/);
    expect(io.err).toMatch(
      /\n {2}point\s+GET \/points\/\{latitude\},\{longitude\}\n/,
    );
    expect(io.err).not.toContain("Tags (read operations)");
    expect(io.err).toContain("--operations <id>,<id>,<id>");
    expect(io.err).toContain("--tag <name>");
    expect(io.err).toContain(`instant-mcp init ${nws.origin}`);
  });

  it("starts with exactly the operations named", async () => {
    const nws = await api({ "/openapi.json": NWS });
    const env = { INSTANT_MCP_CACHE_DIR: tempDir() };
    const { code, io, tools } = await start(
      [
        "--api",
        nws.origin,
        "--operations",
        "point,gridpoint_forecast,alerts_active_area",
        "--allow-private-network",
      ],
      env,
    );
    expect(io.err).toContain("serving 3 tool(s) over stdio");
    expect(code).toBe(0);
    expect([...(tools ?? [])].sort()).toEqual([
      "alerts_active_area",
      "gridpoint_forecast",
      "point",
    ]);
    expect(io.out).toBe("");
    // NWS accepts an API key but asks only for a User-Agent, so no token is
    // needed. The description names its own server, on another origin; with
    // no credential to send, that is said and the server starts.
    expect(io.err).toContain(
      "no credential is sent: the description offers apiKeyAuth (API key in the API-Key header) without requiring it",
    );
    expect(io.err).toContain(
      "the description says the API is served at https://api.weather.gov, a different origin",
    );
  });

  it("lists tags with counts when the description has them, and --tag selects", async () => {
    const paths: Record<string, unknown> = {};
    for (let i = 0; i < 25; i++) {
      paths[`/things/${i}`] = {
        get: {
          operationId: `thing${i}`,
          tags: [i < 3 ? "few" : "many"],
          responses: { "200": { description: "ok" } },
        },
      };
    }
    const tagged = await api({
      "/openapi.json": JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Tagged", version: "1" },
        paths,
      }),
    });
    const env = { INSTANT_MCP_CACHE_DIR: tempDir() };
    const base = ["--api", tagged.origin, "--allow-private-network"];
    const stopped = await start(base, env);
    expect(stopped.code).toBe(1);
    expect(stopped.io.err).toContain("Tags (read operations):");
    expect(stopped.io.err).toMatch(/\n {2}few {3}3\n {2}many {2}22\n/);

    const chosen = await start([...base, "--tag", "few"], env);
    expect(chosen.code).toBe(0);
    expect(chosen.tools).toEqual(["thing0", "thing1", "thing2"]);
    // The first start cached the description; the second did not download.
    expect(tagged.requests).toHaveLength(1);

    const raised = await start([...base, "--max-operations", "25"], env);
    expect(raised.tools).toHaveLength(25);
  });
});

describe("serve --api: the offline pet store", () => {
  it("exposes the reads, never a write, and sends the token", async () => {
    const pets = await petstore();
    const cache = tempDir();
    const env = { INSTANT_MCP_CACHE_DIR: cache, INSTANT_MCP_TOKEN: TOKEN };
    const args = ["--api", `${pets.origin}/v1`, "--allow-private-network"];
    const first = await start(args, env, async (client) => {
      const result = await client.callTool({
        name: "showPetById",
        arguments: { petId: "1" },
      });
      expect(result.isError).not.toBe(true);
      // A write is not a tool, whatever the client asks for.
      const write = await client
        .callTool({ name: "deletePet", arguments: { petId: "1" } })
        .then(
          (r) => r.isError === true,
          () => true,
        );
      expect(write).toBe(true);
    });
    expect(first.code).toBe(0);
    expect(first.tools).toContain("listPets");
    expect(first.tools).toContain("showPetById");
    for (const write of ["deletePet", "createPet", "updatePet", "patchPhotos"])
      expect(first.tools).not.toContain(write);
    const calls = pets.requests.filter((r) => r.url === "/v1/pets/1");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    // The description is downloaded without the token.
    for (const request of pets.requests.filter((r) => r.url !== "/v1/pets/1"))
      expect(request.headers.authorization).toBeUndefined();

    expect(first.io.err).toMatch(
      /API description: http:\/\/127\.0\.0\.1:\d+\/v1\/openapi\.yaml \(SHA-256 [0-9a-f]{64}; downloaded now and cached in /,
    );
    expect(first.io.err).toMatch(/serving \d+ tool\(s\) over stdio/);
    expect(first.io.out).toBe("");

    // The token is nowhere in the cache, and neither is it in the log.
    const cached = filesUnder(cache);
    expect(cached.map((f) => f.path.replace(/^.*[/\\]/, "")).sort()).toEqual(
      expect.arrayContaining(["instant-mcp.yaml", "meta.json"]),
    );
    for (const file of cached) expect(file.text).not.toContain(TOKEN);
    expect(first.io.err).not.toContain(TOKEN);

    // A second start with the network unavailable succeeds from the cache.
    const requests = pets.requests.length;
    await pets.close();
    const second = await start(args, env);
    expect(second.code).toBe(0);
    expect(second.tools).toEqual(first.tools);
    expect(second.io.err).toContain("from the cache in ");
    expect(pets.requests).toHaveLength(requests);
  });

  it("does not start without the token, and names the variable", async () => {
    const pets = await petstore();
    const env = { INSTANT_MCP_CACHE_DIR: tempDir() };
    const args = ["--api", `${pets.origin}/v1`, "--allow-private-network"];
    const unset = await start(args, env);
    expect(unset.code).toBe(1);
    expect(unset.tools).toBeUndefined();
    expect(unset.io.err).toContain(
      "the API description declares bearerAuth (HTTP bearer token), and the environment variable INSTANT_MCP_TOKEN is not set",
    );

    const named = await start([...args, "--token-env", "PETSTORE_TOKEN"], {
      ...env,
      INSTANT_MCP_TOKEN: "not-this-one",
    });
    expect(named.code).toBe(1);
    expect(named.io.err).toContain(
      "the environment variable PETSTORE_TOKEN is not set",
    );

    const set = await start([...args, "--token-env", "PETSTORE_TOKEN"], {
      ...env,
      PETSTORE_TOKEN: TOKEN,
    });
    expect(set.code).toBe(0);
  });

  it("refuses a write named in --operations", async () => {
    const pets = await petstore();
    const env = { INSTANT_MCP_CACHE_DIR: tempDir(), INSTANT_MCP_TOKEN: TOKEN };
    const { code, io, tools } = await start(
      [
        "--api",
        `${pets.origin}/v1`,
        "--allow-private-network",
        "--operations",
        "listPets,deletePet",
      ],
      env,
    );
    expect(code).toBe(1);
    expect(tools).toBeUndefined();
    expect(io.err).toContain("--operations names a write operation");
  });

  it("refuses a loopback address without --allow-private-network", async () => {
    const pets = await petstore();
    const env = { INSTANT_MCP_CACHE_DIR: tempDir(), INSTANT_MCP_TOKEN: TOKEN };
    const { code, tools } = await start(["--api", `${pets.origin}/v1`], env);
    expect(code).toBe(1);
    expect(tools).toBeUndefined();
    expect(pets.requests).toHaveLength(0);
  });

  it("--print-config prints the configuration and needs no token", async () => {
    const pets = await petstore();
    const cache = tempDir();
    const cwd = tempDir();
    const { code, io, tools } = await start(
      [
        "--api",
        `${pets.origin}/v1`,
        "--allow-private-network",
        "--print-config",
      ],
      { INSTANT_MCP_CACHE_DIR: cache },
      undefined,
      cwd,
    );
    expect(code).toBe(0);
    expect(tools).toBeUndefined();
    // The configuration owns a copy of the description, outside the cache.
    expect(io.err).toContain(
      `description saved to ${join(cwd, "openapi.yaml")}`,
    );
    expect(readFileSync(join(cwd, "openapi.yaml"), "utf8")).toBe(PETSTORE);
    const config = parseYaml(io.out) as {
      api: { openapi: string; baseUrl: string; source: Record<string, string> };
      operations: Record<string, unknown>;
      credentials: Record<string, string>;
      http: Record<string, unknown>;
    };
    expect(config.api.openapi).toBe(join(cwd, "openapi.yaml"));
    expect(config.api.baseUrl).toBe(`${pets.origin}/v1`);
    expect(config.api.source["url"]).toBe(`${pets.origin}/v1/openapi.yaml`);
    expect(config.api.source["sha256"]).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(config.operations)).toContain("listPets");
    expect(Object.keys(config.operations)).not.toContain("deletePet");
    for (const policy of Object.values(config.operations))
      expect(policy).toBeNull();
    expect(config.credentials).toEqual({
      type: "bearer",
      env: "INSTANT_MCP_TOKEN",
    });
    expect(config.http).toEqual({ allowPrivateNetwork: true });

    // The printed file is a configuration `validate` accepts as it is.
    const path = join(tempDir(), "instant-mcp.yaml");
    writeFileSync(path, io.out);
    const check = capture();
    expect(
      await run(["validate", "--config", path], check, {
        env: { INSTANT_MCP_TOKEN: TOKEN },
      }),
    ).toBe(0);
    expect(check.out).toContain("listPets");
  });
});

describe("serve --api: the cache", () => {
  const doc = (ids: string[]) =>
    JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Cache Test", version: "1" },
      paths: Object.fromEntries(
        ids.map((id) => [
          `/${id}`,
          {
            get: {
              operationId: id,
              responses: { "200": { description: "ok" } },
            },
          },
        ]),
      ),
    });

  it("keeps the pinned copy until --refresh", async () => {
    const files = { "/openapi.json": doc(["one"]) };
    const source = await api(files);
    const env = { INSTANT_MCP_CACHE_DIR: tempDir() };
    const args = ["--api", source.origin, "--allow-private-network"];
    expect((await start(args, env)).tools).toEqual(["one"]);

    files["/openapi.json"] = doc(["one", "two"]);
    const pinned = await start(args, env);
    expect(pinned.tools).toEqual(["one"]);
    expect(source.requests).toHaveLength(1);

    const refreshed = await start([...args, "--refresh"], env);
    expect(refreshed.tools).toEqual(["one", "two"]);
    expect(refreshed.io.err).toContain("downloaded now");
    expect(source.requests).toHaveLength(2);

    expect((await start(args, env)).tools).toEqual(["one", "two"]);
  });

  it("a printed configuration owns its description, so refreshing it leaves the cache alone", async () => {
    const files = { "/openapi.json": doc(["one"]) };
    const source = await api(files);
    const env = { INSTANT_MCP_CACHE_DIR: tempDir() };
    const args = ["--api", source.origin, "--allow-private-network"];
    const dir = tempDir();
    const printed = await start(
      [...args, "--print-config"],
      env,
      undefined,
      dir,
    );
    expect(printed.code).toBe(0);
    const path = join(dir, "instant-mcp.yaml");
    writeFileSync(path, printed.io.out);
    const exported = join(dir, "openapi.json");
    expect(
      (parseYaml(printed.io.out) as { api: { openapi: string } }).api.openapi,
    ).toBe(exported);
    const cacheBefore = filesUnder(env.INSTANT_MCP_CACHE_DIR);
    expect(cacheBefore.length).toBeGreaterThan(0);

    // The source changes, and the exported configuration is refreshed.
    files["/openapi.json"] = doc(["one", "two"]);
    const refresh = capture();
    expect(
      await run(
        ["refresh", "--config", path, "--write", "--allow-private-network"],
        refresh,
        { env: {} },
      ),
    ).toBe(0);
    expect(readFileSync(exported, "utf8")).toBe(doc(["one", "two"]));

    // Nothing in the cache changed: same files, same bytes, and the hash
    // check of the next start still passes on the pinned description.
    expect(filesUnder(env.INSTANT_MCP_CACHE_DIR)).toEqual(cacheBefore);
    const again = await start(args, env);
    expect(again.code).toBe(0);
    expect(again.tools).toEqual(["one"]);
    expect(again.io.err).toContain("from the cache in ");
    expect(again.io.err).not.toContain("changed since it was downloaded");

    // The refreshed file still loads, from its own document.
    const check = capture();
    expect(await run(["validate", "--config", path], check, { env: {} })).toBe(
      0,
    );
  });

  it("refresh --write refuses to rewrite a document in the cache", async () => {
    const files = { "/openapi.json": doc(["one"]) };
    const source = await api(files);
    const env = { INSTANT_MCP_CACHE_DIR: tempDir() };
    const args = ["--api", source.origin, "--allow-private-network"];
    expect((await start(args, env)).code).toBe(0);
    // The configuration kept in the cache entry points at the cached document.
    const cached = filesUnder(env.INSTANT_MCP_CACHE_DIR).find((f) =>
      f.path.endsWith("instant-mcp.yaml"),
    );
    expect(cached).toBeDefined();
    const before = filesUnder(env.INSTANT_MCP_CACHE_DIR);

    files["/openapi.json"] = doc(["one", "two"]);
    const refresh = capture();
    const code = await run(
      [
        "refresh",
        "--config",
        cached?.path ?? "",
        "--write",
        "--allow-private-network",
      ],
      refresh,
      { env: {} },
    );
    expect(code).toBe(1);
    expect(refresh.err).toContain(
      "is a description in the 'serve --api' cache",
    );
    expect(source.requests).toHaveLength(1);
    expect(filesUnder(env.INSTANT_MCP_CACHE_DIR)).toEqual(before);
    expect((await start(args, env)).tools).toEqual(["one"]);
  });

  it("--print-config does not replace a different file in the directory", async () => {
    const source = await api({ "/openapi.json": doc(["one"]) });
    const env = { INSTANT_MCP_CACHE_DIR: tempDir() };
    const args = [
      "--api",
      source.origin,
      "--allow-private-network",
      "--print-config",
    ];
    const dir = tempDir();
    writeFileSync(join(dir, "openapi.json"), "mine");
    const blocked = await start(args, env, undefined, dir);
    expect(blocked.code).toBe(1);
    expect(blocked.io.out).toBe("");
    expect(blocked.io.err).toContain(
      "already exists and is not this description",
    );
    expect(readFileSync(join(dir, "openapi.json"), "utf8")).toBe("mine");

    // The same document already there is used as it is.
    const other = tempDir();
    expect((await start(args, env, undefined, other)).code).toBe(0);
    expect((await start(args, env, undefined, other)).code).toBe(0);
  });

  it("does not replace the cached copy when --refresh cannot download", async () => {
    const source = await api({ "/openapi.json": doc(["one"]) });
    const env = { INSTANT_MCP_CACHE_DIR: tempDir() };
    const args = ["--api", source.origin, "--allow-private-network"];
    await start(args, env);
    await source.close();
    const failed = await start([...args, "--refresh"], env);
    expect(failed.code).toBe(1);
    expect(failed.io.err).toContain("no OpenAPI description found");
    expect((await start(args, env)).tools).toEqual(["one"]);
  });

  it("refuses a cached description that was changed", async () => {
    const source = await api({ "/openapi.json": doc(["one"]) });
    const env = { INSTANT_MCP_CACHE_DIR: tempDir() };
    const args = ["--api", source.origin, "--allow-private-network"];
    await start(args, env);
    const cached = filesUnder(env.INSTANT_MCP_CACHE_DIR).find((f) =>
      /openapi-[0-9a-f]{16}\.json$/.test(f.path),
    );
    expect(cached).toBeDefined();
    writeFileSync(cached?.path ?? "", doc(["one", "injected"]));
    const { code, io, tools } = await start(args, env);
    expect(code).toBe(1);
    expect(tools).toBeUndefined();
    expect(io.err).toContain("changed since it was downloaded");
    expect(io.err).toContain("--refresh");
    expect((await start([...args, "--refresh"], env)).tools).toEqual(["one"]);
  });

  it("downloads again when the cache record is unreadable", async () => {
    const source = await api({ "/openapi.json": doc(["one"]) });
    const env = { INSTANT_MCP_CACHE_DIR: tempDir() };
    const args = ["--api", source.origin, "--allow-private-network"];
    await start(args, env);
    const meta = filesUnder(env.INSTANT_MCP_CACHE_DIR).find((f) =>
      f.path.endsWith("meta.json"),
    );
    // A record that points outside the entry is not followed.
    writeFileSync(
      meta?.path ?? "",
      (meta?.text ?? "").replace(
        /"document": "[^"]+"/,
        '"document": "../x.json"',
      ),
    );
    expect((await start(args, env)).tools).toEqual(["one"]);
    expect(source.requests).toHaveLength(2);
  });

  it("keeps the origin a redirect led to for a Swagger 2.0 description without a host", async () => {
    const target = await api({
      "/swagger.json": JSON.stringify({
        swagger: "2.0",
        info: { title: "Cache Test", version: "1" },
        basePath: "/v2",
        paths: { "/one": { get: { operationId: "one" } } },
      }),
    });
    const docs = await server((_req, res) => {
      res.writeHead(302, { location: `${target.origin}/swagger.json` });
      res.end();
    });
    const env = { INSTANT_MCP_CACHE_DIR: tempDir() };
    const args = [
      "--api",
      `${docs.origin}/swagger.json`,
      "--allow-private-network",
      "--print-config",
    ];
    const baseUrl = async () => {
      const printed = await start(args, env, undefined, tempDir());
      expect(printed.code).toBe(0);
      return (parseYaml(printed.io.out) as { api: { baseUrl: string } }).api
        .baseUrl;
    };
    expect(await baseUrl()).toBe(`${target.origin}/v2`);
    // The second start reads the cache, and finds the same origin there.
    expect(await baseUrl()).toBe(`${target.origin}/v2`);
    expect(docs.requests).toHaveLength(1);

    // An entry written before the origin was recorded uses the document's URL.
    const meta = filesUnder(env.INSTANT_MCP_CACHE_DIR).find((f) =>
      f.path.endsWith("meta.json"),
    );
    const record = JSON.parse(meta?.text ?? "{}") as Record<string, unknown>;
    expect(record["origin"]).toBe(target.origin);
    delete record["origin"];
    writeFileSync(meta?.path ?? "", JSON.stringify(record));
    expect(await baseUrl()).toBe(`${docs.origin}/v2`);
    expect(docs.requests).toHaveLength(1);
  });

  it("keeps one entry per URL", async () => {
    const a = await api({ "/openapi.json": doc(["a"]) });
    const b = await api({ "/openapi.json": doc(["b"]) });
    const env = { INSTANT_MCP_CACHE_DIR: tempDir() };
    const flags = ["--allow-private-network"];
    expect((await start(["--api", a.origin, ...flags], env)).tools).toEqual([
      "a",
    ]);
    expect((await start(["--api", b.origin, ...flags], env)).tools).toEqual([
      "b",
    ]);
    expect((await start(["--api", a.origin, ...flags], env)).tools).toEqual([
      "a",
    ]);
    expect(readdirSync(env.INSTANT_MCP_CACHE_DIR)).toHaveLength(2);
  });

  it("says where to point the cache when it cannot be written", async () => {
    const source = await api({ "/openapi.json": doc(["one"]) });
    const blocked = join(tempDir(), "a-file");
    writeFileSync(blocked, "");
    const { code, io } = await start(
      ["--api", source.origin, "--allow-private-network"],
      { INSTANT_MCP_CACHE_DIR: blocked },
    );
    expect(code).toBe(1);
    expect(io.err).toContain("cannot write the cache directory");
    expect(io.err).toContain("INSTANT_MCP_CACHE_DIR");
  });

  it("uses the override, then the platform's cache directory", () => {
    expect(cacheRoot({ INSTANT_MCP_CACHE_DIR: "c" }, "/work")).toBe(
      resolve("/work", "c"),
    );
    expect(cacheRoot({}, "/work")).toMatch(/instant-mcp/);
    if (process.platform === "linux") {
      expect(cacheRoot({ XDG_CACHE_HOME: "/xdg" }, "/work")).toBe(
        "/xdg/instant-mcp",
      );
      // A relative XDG_CACHE_HOME is ignored, as the XDG rule says.
      expect(cacheRoot({ XDG_CACHE_HOME: "rel" }, "/work")).toMatch(
        /\.cache[/\\]instant-mcp$/,
      );
    }
  });
});

describe("serve --api: where the credential goes", () => {
  const BEARER = {
    security: [{ bearerAuth: [] }],
    components: {
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
    },
  };
  const doc = (more: Record<string, unknown>) =>
    JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Origin Test", version: "1" },
      paths: {
        "/items": {
          get: {
            operationId: "listItems",
            responses: { "200": { description: "ok" } },
          },
        },
      },
      ...more,
    });

  it("does not send a credential to an origin only the description names", async () => {
    const source = await api({
      "/openapi.json": doc({
        ...BEARER,
        servers: [{ url: "https://elsewhere.example/api" }],
      }),
    });
    const env = { INSTANT_MCP_CACHE_DIR: tempDir(), INSTANT_MCP_TOKEN: TOKEN };
    const args = ["--api", source.origin, "--allow-private-network"];
    const refused = await start(args, env);
    expect(refused.code).toBe(1);
    expect(refused.tools).toBeUndefined();
    expect(refused.io.err).toContain(
      "says the API is served at https://elsewhere.example/api, a different origin, and the credential in INSTANT_MCP_TOKEN would be sent there",
    );
    expect(refused.io.err).toContain(
      "--base-url https://elsewhere.example/api",
    );

    const named = await start(
      [...args, "--base-url", "https://elsewhere.example/api"],
      env,
    );
    expect(named.code).toBe(0);
    expect(named.tools).toEqual(["listItems"]);

    // Printing sends nothing, so the file can be produced for review, with
    // no token set. Where the credential would go is said on stderr.
    const printed = await start([...args, "--print-config"], {
      INSTANT_MCP_CACHE_DIR: env.INSTANT_MCP_CACHE_DIR,
    });
    expect(printed.code).toBe(0);
    expect(printed.tools).toBeUndefined();
    const config = parseYaml(printed.io.out) as {
      api: { baseUrl: string };
      credentials: Record<string, string>;
    };
    expect(config.api.baseUrl).toBe("https://elsewhere.example/api");
    expect(config.credentials["env"]).toBe("INSTANT_MCP_TOKEN");
    expect(printed.io.err).toContain(
      "a different origin from " +
        source.origin +
        "; calls and the credential in INSTANT_MCP_TOKEN go there",
    );
  });

  it("judges the base URL the runtime will use, after INSTANT_MCP_BASE_URL", async () => {
    const items = (_req: Recorded, res: ServerResponse) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
    };
    const source = await api(
      {
        "/openapi.json": doc({
          ...BEARER,
          servers: [{ url: "https://elsewhere.example/api" }],
        }),
      },
      items,
    );
    const env = { INSTANT_MCP_CACHE_DIR: tempDir(), INSTANT_MCP_TOKEN: TOKEN };
    const args = ["--api", source.origin, "--allow-private-network"];
    const call = (client: Client) =>
      client.callTool({ name: "listItems", arguments: {} }).then(() => {});

    // The override brings the base URL back to the origin that was given:
    // the credential never reaches the origin the description names.
    const back = await start(
      args,
      { ...env, INSTANT_MCP_BASE_URL: source.origin },
      call,
    );
    expect(back.code).toBe(0);
    expect(back.io.err).not.toContain("a different origin");
    expect(source.requests.at(-1)?.url).toBe("/items");
    expect(source.requests.at(-1)?.headers.authorization).toBe(
      `Bearer ${TOKEN}`,
    );

    // The override is the operator's, so another origin is allowed, and said.
    const other = await api({}, items);
    const away = await start(
      [...args, "--base-url", source.origin],
      { ...env, INSTANT_MCP_BASE_URL: other.origin },
      call,
    );
    expect(away.code).toBe(0);
    expect(away.io.err).toContain(
      `INSTANT_MCP_BASE_URL sets the base URL to ${other.origin}, a different origin from ${source.origin}; calls and the credential in INSTANT_MCP_TOKEN go there`,
    );
    expect(other.requests.at(-1)?.headers.authorization).toBe(
      `Bearer ${TOKEN}`,
    );

    // An override that is not a base URL stops startup, as with a file.
    const bad = await start(args, {
      ...env,
      INSTANT_MCP_BASE_URL: "gopher://x",
    });
    expect(bad.code).toBe(1);
    expect(bad.tools).toBeUndefined();
    expect(bad.io.err).toContain("api.baseUrl");
  });

  it("sends the credential the way the selected operation takes it", async () => {
    // Bearer for the document, but the selected operation takes an API key.
    const mixed = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Mixed", version: "1" },
      security: [{ bearerAuth: [] }],
      paths: {
        "/items": {
          get: {
            operationId: "listItems",
            security: [{ apiKey: [] }],
            responses: { "200": { description: "ok" } },
          },
        },
        "/users": {
          get: {
            operationId: "listUsers",
            responses: { "200": { description: "ok" } },
          },
        },
      },
      components: {
        securitySchemes: {
          bearerAuth: { type: "http", scheme: "bearer" },
          apiKey: { type: "apiKey", in: "header", name: "X-API-Key" },
        },
      },
    });
    const source = await api({ "/openapi.json": mixed }, (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
    });
    const env = { INSTANT_MCP_CACHE_DIR: tempDir(), INSTANT_MCP_TOKEN: TOKEN };
    const args = ["--api", source.origin, "--allow-private-network"];
    const call = (name: string) => (client: Client) =>
      client.callTool({ name, arguments: {} }).then(() => {});

    const key = await start(
      [...args, "--operations", "listItems"],
      env,
      call("listItems"),
    );
    expect(key.code).toBe(0);
    expect(source.requests.at(-1)?.url).toBe("/items");
    expect(source.requests.at(-1)?.headers["x-api-key"]).toBe(TOKEN);
    expect(source.requests.at(-1)?.headers.authorization).toBeUndefined();

    // The other operation inherits the document's bearer scheme.
    const bearer = await start(
      [...args, "--operations", "listUsers"],
      env,
      call("listUsers"),
    );
    expect(bearer.code).toBe(0);
    expect(source.requests.at(-1)?.headers.authorization).toBe(
      `Bearer ${TOKEN}`,
    );
    expect(source.requests.at(-1)?.headers["x-api-key"]).toBeUndefined();

    // Both together need two credentials; one configuration sends one.
    const both = await start(args, env);
    expect(both.code).toBe(1);
    expect(both.tools).toBeUndefined();
    expect(both.io.err).toContain(
      "the selected operations need different credentials, and one configuration sends one: listItems needs the x-api-key header; listUsers needs a bearer token",
    );
    expect(both.io.err).toContain("--operations or --tag");

    // The missing-token message names the scheme the operation takes.
    const unset = await start([...args, "--operations", "listItems"], {
      INSTANT_MCP_CACHE_DIR: env.INSTANT_MCP_CACHE_DIR,
    });
    expect(unset.code).toBe(1);
    expect(unset.io.err).toContain(
      "declares apiKey (API key in the X-API-Key header)",
    );
  });

  it("does not send INSTANT_MCP_TOKEN to an API that declares no security", async () => {
    const source = await api({ "/openapi.json": doc({}) }, (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
    });
    const env = { INSTANT_MCP_CACHE_DIR: tempDir(), INSTANT_MCP_TOKEN: TOKEN };
    const args = ["--api", source.origin, "--allow-private-network"];
    const call = (client: Client) =>
      client.callTool({ name: "listItems", arguments: {} }).then(() => {});
    const plain = await start(args, env, call);
    expect(plain.code).toBe(0);
    expect(plain.io.err).toContain("INSTANT_MCP_TOKEN is set but not sent");
    expect(source.requests.at(-1)?.url).toBe("/items");
    expect(source.requests.at(-1)?.headers.authorization).toBeUndefined();

    // Naming the variable is how the operator says the API takes a token.
    const named = await start(
      [...args, "--token-env", "INSTANT_MCP_TOKEN"],
      env,
      call,
    );
    expect(named.code).toBe(0);
    expect(source.requests.at(-1)?.headers.authorization).toBe(
      `Bearer ${TOKEN}`,
    );
  });
});

describe("serve --api: whether a credential is required", () => {
  const doc = (top?: Json, own?: Json): Json => ({
    openapi: "3.1.0",
    ...(top !== undefined && { security: top }),
    paths: {
      "/items": {
        get: {
          operationId: "listItems",
          ...(own !== undefined && { security: own }),
        },
      },
    },
    components: {
      securitySchemes: {
        key: { type: "apiKey", in: "header", name: "X-Key" },
        agent: { type: "apiKey", in: "header", name: "User-Agent" },
      },
    },
  });
  const ops = [{ method: "GET", pathTemplate: "/items" }];

  it.each([
    ["no security at all", doc(undefined), false],
    ["an empty list", doc([]), false],
    ["a required key", doc([{ key: [] }]), true],
    ["a key or nothing", doc([{ key: [] }, {}]), false],
    ["a key or a User-Agent", doc([{ agent: [] }, { key: [] }]), false],
    ["a key and a User-Agent", doc([{ agent: [], key: [] }]), true],
    ["a scheme that is not declared", doc([{ other: [] }]), true],
    ["an operation that opts out", doc([{ key: [] }], []), false],
    ["an operation that opts in", doc(undefined, [{ key: [] }]), true],
  ])("%s", (_name, document, expected) => {
    expect(requiresCredential(document, ops)).toBe(expected);
  });

  it("reads an operation through a referenced path item", () => {
    const referenced = (top: Json | undefined, own: Json): Json => ({
      openapi: "3.1.0",
      ...(top !== undefined && { security: top }),
      paths: { "/items": { $ref: "#/components/pathItems/Items" } },
      components: {
        pathItems: {
          Items: { get: { operationId: "listItems", security: own } },
        },
        securitySchemes: {
          key: { type: "apiKey", in: "header", name: "X-Key" },
        },
      },
    });
    // The operation's own security wins in both directions.
    expect(requiresCredential(referenced([{ key: [] }], []), ops)).toBe(false);
    expect(requiresCredential(referenced(undefined, [{ key: [] }]), ops)).toBe(
      true,
    );
  });

  it("reads a security scheme through a reference", () => {
    const document: Json = {
      openapi: "3.1.0",
      security: [{ agent: [] }, { key: [] }],
      paths: { "/items": { get: { operationId: "listItems" } } },
      components: {
        securitySchemes: {
          agent: { $ref: "#/components/securitySchemes/realAgent" },
          realAgent: { type: "apiKey", in: "header", name: "User-Agent" },
          key: { $ref: "#/components/securitySchemes/realKey" },
          realKey: { type: "http", scheme: "bearer" },
        },
      },
    };
    expect(requiresCredential(document, ops)).toBe(false);
    expect(
      readSecuritySchemes(document).find((s) => s.name === "key")?.proposal,
    ).toEqual({ type: "bearer" });
    // A reference that leads nowhere is not a scheme that needs nothing.
    const broken: Json = {
      openapi: "3.1.0",
      security: [{ gone: [] }],
      paths: { "/items": { get: { operationId: "listItems" } } },
      components: {
        securitySchemes: { gone: { $ref: "#/components/securitySchemes/x" } },
      },
    };
    expect(requiresCredential(broken, ops)).toBe(true);
  });

  it("chooses the scheme from the operations, not the declaration order", () => {
    const document = (items: Json, users: Json): Json => ({
      openapi: "3.1.0",
      security: [{ bearer: [] }],
      paths: {
        "/items": { get: { operationId: "listItems", security: items } },
        "/users": { get: { operationId: "listUsers", security: users } },
      },
      components: {
        securitySchemes: {
          bearer: { type: "http", scheme: "bearer" },
          oauth: { type: "oauth2", flows: {} },
          key: { type: "apiKey", in: "header", name: "X-Key" },
          digest: { type: "http", scheme: "digest" },
        },
      },
    });
    const items = { method: "GET", pathTemplate: "/items" };
    const users = { method: "GET", pathTemplate: "/users" };
    const pick = (doc: Json, operations = [items, users]) => {
      const choice = chooseCredentialScheme(doc, operations);
      return choice.ok
        ? { name: choice.scheme?.name, required: choice.required }
        : "refused";
    };
    // One of the alternatives of each operation is the key.
    expect(
      pick(document([{ key: [] }], [{ bearer: [] }, { key: [] }])),
    ).toEqual({ name: "key", required: true });
    // Two schemes that are the same credential on the wire are compatible.
    expect(pick(document([{ oauth: [] }], [{ bearer: [] }]))).toEqual({
      name: "bearer",
      required: true,
    });
    // Different credentials: refused, unless only one operation is selected.
    expect(pick(document([{ key: [] }], [{ bearer: [] }]))).toBe("refused");
    expect(pick(document([{ key: [] }], [{ bearer: [] }]), [users])).toEqual({
      name: "bearer",
      required: true,
    });
    // An alternative that needs two credentials at once cannot be met.
    expect(pick(document([{ key: [], bearer: [] }], []), [items])).toEqual({
      name: "bearer",
      required: false,
    });
    // An operation only a scheme instant-mcp cannot send would satisfy does
    // not decide; nothing is required, and the first usable scheme is offered.
    expect(pick(document([{ digest: [] }], []))).toEqual({
      name: "bearer",
      required: false,
    });
    // Nothing selected: the first usable scheme, as before.
    expect(pick(document([{ key: [] }], []), [])).toEqual({
      name: "bearer",
      required: false,
    });
  });

  it("looks only at the operations given", () => {
    expect(requiresCredential(doc([{ key: [] }]), [])).toBe(false);
    expect(
      requiresCredential(doc([{ key: [] }]), [
        { method: "GET", pathTemplate: "__proto__" },
      ]),
    ).toBe(true);
  });
});

describe("serve --api: a local file", () => {
  it("reads the file on every start and caches no copy", async () => {
    const dir = tempDir();
    const cache = tempDir();
    const file = join(dir, "openapi.yaml");
    writeFileSync(file, PETSTORE);
    const env = { INSTANT_MCP_CACHE_DIR: cache, INSTANT_MCP_TOKEN: TOKEN };
    const none = await start(["--api", file], env);
    expect(none.code).toBe(1);
    expect(none.io.err).toContain("pass --base-url <url>");

    const args = ["--api", file, "--base-url", "https://pets.example/v1"];
    const started = await start(args, env);
    expect(started.code).toBe(0);
    expect(started.tools).toContain("listPets");
    expect(started.tools).not.toContain("deletePet");
    expect(started.io.err).toContain("a local file, read on every start");
    expect(
      filesUnder(cache).filter((f) => !f.path.endsWith("instant-mcp.yaml")),
    ).toEqual([]);

    const refresh = await start([...args, "--refresh"], env);
    expect(refresh.code).toBe(1);
    expect(refresh.io.err).toContain("--api names a local file");
  });
});

describe("serve --api: usage", () => {
  const usage = async (args: string[]) => {
    const io = capture();
    const code = await run(["serve", ...args], io, { env: {} });
    return { code, err: io.err, out: io.out };
  };

  it("cannot be combined with --config", async () => {
    const { code, err, out } = await usage([
      "--api",
      "https://api.example.com",
      "--config",
      "instant-mcp.yaml",
    ]);
    expect(code).toBe(2);
    expect(err).toContain("--api and --config cannot be used together");
    expect(out).toBe("");
  });

  it("keeps the flags that decide exposure away from a configuration file", async () => {
    for (const flag of [
      ["--operations", "listPets"],
      ["--tag", "pets"],
      ["--max-operations", "50"],
      ["--token-env", "TOKEN"],
      ["--base-url", "https://api.example.com"],
      ["--allow-private-network"],
      ["--refresh"],
      ["--print-config"],
    ]) {
      const { code, err } = await usage(["--config", "x.yaml", ...flag]);
      expect(code).toBe(2);
      expect(err).toContain(`${flag[0]} is only used with --api`);
    }
  });

  it("serves over stdio only", async () => {
    const http = await usage([
      "--api",
      "https://api.example.com",
      "--transport",
      "http",
    ]);
    expect(http.code).toBe(2);
    expect(http.err).toContain("--api serves over stdio only");
    const port = await usage([
      "--api",
      "https://api.example.com",
      "--port",
      "1",
    ]);
    expect(port.code).toBe(2);
    expect(port.err).toContain("--port is not used with --api");
  });

  it("checks the option values before anything is downloaded", async () => {
    const api = ["--api", "https://api.example.com"];
    expect((await usage([...api, "--token-env", "not a name"])).code).toBe(2);
    expect((await usage([...api, "--max-operations", "0"])).code).toBe(2);
    expect((await usage([...api, "--operations", ","])).code).toBe(2);
    expect((await usage(["--api", ""])).code).toBe(2);
  });

  it("is in the help", async () => {
    const io = capture();
    expect(await run(["serve", "--help"], io)).toBe(0);
    expect(io.out).toContain("--api <url-or-file>");
    expect(io.out).toContain("--print-config");
    expect(io.out).toContain("INSTANT_MCP_TOKEN");
  });
});
