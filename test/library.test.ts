// The library entry of the package (specs/129-library-entry-point,
// docs/library.md): what `import { ... } from "instant-mcp"` gives a program.
// The names it exports are compared with test/library-exports.json, so that
// adding or removing one is a decision and not an accident.
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import * as library from "../src/index.js";
import {
  buildCatalog,
  CatalogError,
  createHttpHandler,
  createMcpServer,
  createRuntime,
  DescriptionFetchError,
  InboundAuthError,
  loadApiDescription,
  loadConfig,
  OpenApiLoadError,
  UnknownToolError,
  validateConfig,
  type HttpHandler,
  type HttpHandlerOptions,
  type RuntimeConfig,
  type ToolCallLogEntry,
} from "../src/index.js";
import { startServer, textOf, type TestServer } from "./executor/helpers.js";

const ROOT = resolve(__dirname, "..");
const PETSTORE = join(ROOT, "test/openapi/fixtures/petstore.yaml");
const NWS = join(ROOT, "examples/nws/instant-mcp.yaml");
const EXPORTS = JSON.parse(
  readFileSync(join(ROOT, "test/library-exports.json"), "utf8"),
) as { values: string[]; types: string[] };
const UPSTREAM_TOKEN = "library-upstream-token-4c1e";
const SERVER_TOKEN = "library-server-token-0123456789abcdef-77aa";

const closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** A configuration document for the pet store fixture. */
function document(more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    api: { openapi: PETSTORE, baseUrl: "https://api.example.com/v1" },
    operations: { listPets: null, showPetById: {} },
    ...more,
  };
}

function valid(doc: unknown, options = {}): RuntimeConfig {
  const result = validateConfig(doc, options);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.config;
}

async function upstreamApi(): Promise<TestServer> {
  const upstream = await startServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ method: req.method, url: req.url }));
  });
  closers.push(() => upstream.close());
  return upstream;
}

/** A configuration that calls a mock API on this machine with a credential. */
function localConfig(
  upstream: TestServer,
  more: Record<string, unknown> = {},
): RuntimeConfig {
  return valid(
    document({
      api: { openapi: PETSTORE, baseUrl: `${upstream.origin}/v1` },
      credentials: { type: "bearer", env: "LIBRARY_API_TOKEN" },
      http: { timeoutMs: 5000, allowPrivateNetwork: true },
      ...more,
    }),
  );
}

/** Listen with a handler on a free loopback port. */
async function listen(
  handler: http.RequestListener,
): Promise<{ origin: string; url: string }> {
  const server = http.createServer(handler);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closers.push(
    () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(done);
      }),
  );
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { origin, url: `${origin}/mcp` };
}

const HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};
const callShow = (petId: string) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "showPetById", arguments: { petId } },
  });

describe("the exported names", () => {
  it("are the values listed in test/library-exports.json", () => {
    expect(Object.keys(library).sort()).toEqual([...EXPORTS.values].sort());
  });

  it("are the types listed there too", () => {
    const entry = join(ROOT, "src/index.ts");
    const config = ts.readConfigFile(join(ROOT, "tsconfig.json"), (path) =>
      ts.sys.readFile(path),
    );
    const { options } = ts.parseJsonConfigFileContent(
      config.config,
      ts.sys,
      ROOT,
    );
    const program = ts.createProgram([entry], { ...options, noEmit: true });
    const checker = program.getTypeChecker();
    const source = program.getSourceFile(entry);
    const symbol = source && checker.getSymbolAtLocation(source);
    const names = (symbol ? checker.getExportsOfModule(symbol) : [])
      .map((s) => s.getName())
      .sort();
    expect(names).toEqual([...EXPORTS.values, ...EXPORTS.types].sort());
  }, 60_000);

  it("give every error class a code", () => {
    expect(new CatalogError(["x"]).code).toBe("invalid-catalog");
    expect(new InboundAuthError("x").code).toBe("invalid-server-auth");
    expect(new UnknownToolError("x").code).toBe("unknown-tool");
    expect(new OpenApiLoadError("too-large", "x").code).toBe("too-large");
    expect(new DescriptionFetchError("timeout", "x").code).toBe("timeout");
  });
});

describe("the CLI", () => {
  it("loads the configuration and builds the runtime through the public functions", () => {
    const run = readFileSync(join(ROOT, "src/cli/run.ts"), "utf8");
    const imported = /import \{([^}]*)\} from "\.\.\/index\.js";/.exec(
      run,
    )?.[1];
    expect(imported).toContain("loadConfig");
    expect(imported).toContain("createRuntime");
    // And through nothing else: the internal forms are not imported.
    expect(run).not.toContain("LocalFileConfigProvider");
    expect(run).not.toMatch(
      /import \{[^}]*\bcreateRuntime\b[^}]*\} from "\.\.\/runtime\/index\.js"/,
    );
  });
});

describe("validateConfig", () => {
  it("returns the normalized configuration", () => {
    const result = validateConfig(document());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.api.baseUrl).toBe("https://api.example.com/v1");
    expect([...result.config.operations.keys()]).toEqual([
      "listPets",
      "showPetById",
    ]);
    // Defaults are filled in.
    expect(result.config.http.allowPrivateNetwork).toBe(false);
    expect(result.config.server.transport).toBe("stdio");
  });

  it("returns every problem and does not throw", () => {
    for (const input of [undefined, null, 42, "text", [], {}]) {
      const result = validateConfig(input);
      expect(result.ok).toBe(false);
    }
    const result = validateConfig(
      document({ api: { openapi: PETSTORE, baseUrl: "ftp://x" }, extra: 1 }),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining(["api.baseUrl", ""]),
    );
    expect(result.source).toBe(resolve("instant-mcp.yaml"));
  });

  it("resolves a relative api.openapi from the directory of `path`", () => {
    const config = valid(
      document({
        api: { openapi: "./openapi.json", baseUrl: "https://a.test" },
      }),
      { path: "/srv/app/instant-mcp.yaml" },
    );
    expect(config.source).toBe(resolve("/srv/app/instant-mcp.yaml"));
    expect(config.api.openapi).toBe(resolve("/srv/app/openapi.json"));
  });

  it("does not read process.env unless it is passed", () => {
    const before = process.env["INSTANT_MCP_BASE_URL"];
    process.env["INSTANT_MCP_BASE_URL"] = "https://from-process-env.test";
    try {
      expect(valid(document()).api.baseUrl).toBe("https://api.example.com/v1");
      expect(valid(document(), { env: process.env }).api.baseUrl).toBe(
        "https://from-process-env.test",
      );
      expect(
        valid(document(), {
          env: { INSTANT_MCP_BASE_URL: "https://passed.test" },
        }).api.baseUrl,
      ).toBe("https://passed.test");
    } finally {
      if (before === undefined) delete process.env["INSTANT_MCP_BASE_URL"];
      else process.env["INSTANT_MCP_BASE_URL"] = before;
    }
  });

  it("checks that the credential's variable is set only against a passed env", () => {
    const doc = document({ credentials: { type: "bearer", env: "API_TOKEN" } });
    expect(validateConfig(doc).ok).toBe(true);
    const missing = validateConfig(doc, { env: {} });
    expect(missing.ok).toBe(false);
    if (!missing.ok)
      expect(missing.issues).toEqual([
        {
          path: "credentials.env",
          message: "environment variable API_TOKEN is not set",
        },
      ]);
    expect(validateConfig(doc, { env: { API_TOKEN: "t" } }).ok).toBe(true);
    expect(
      validateConfig(doc, { env: {}, requireCredentialEnv: false }).ok,
    ).toBe(true);
  });
});

describe("loadConfig", () => {
  it("reads a file", async () => {
    const result = await loadConfig("examples/nws/instant-mcp.yaml", {
      cwd: ROOT,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.source).toBe(NWS);
    expect(result.config.api.openapi).toBe(
      join(ROOT, "examples/nws/openapi.json"),
    );
  });

  it("reports a file that cannot be read as a problem", async () => {
    const result = await loadConfig("no-such-file.yaml", { cwd: ROOT });
    expect(result).toEqual({
      ok: false,
      source: join(ROOT, "no-such-file.yaml"),
      issues: [{ path: "", message: "file not found" }],
    });
  });

  it("reads the text of a configuration, as YAML or JSON", async () => {
    const yaml = [
      "version: 1",
      "api:",
      "  openapi: ./openapi.json",
      "  baseUrl: https://api.example.com",
      "operations:",
      "  listPets:",
      "",
    ].join("\n");
    const fromYaml = await loadConfig({ text: yaml, path: "/srv/a/c.yaml" });
    expect(fromYaml.ok).toBe(true);
    if (fromYaml.ok)
      expect(fromYaml.config.api.openapi).toBe(resolve("/srv/a/openapi.json"));

    const fromJson = await loadConfig({ text: JSON.stringify(document()) });
    expect(fromJson.ok).toBe(true);
  });

  it("reports text that does not parse, without quoting it", async () => {
    const result = await loadConfig({ text: "version: 1\n  secret: [oops" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]?.message).toMatch(/^invalid YAML at line \d+/);
    expect(JSON.stringify(result.issues)).not.toContain("oops");
    const json = await loadConfig({ text: '{"version": 1,, }' });
    expect(json.ok).toBe(false);
    if (!json.ok) expect(json.issues[0]?.message).toMatch(/^invalid JSON/);
  });
});

describe("loadApiDescription", () => {
  it("loads a file", async () => {
    const description = await loadApiDescription(
      "test/openapi/fixtures/petstore.yaml",
      { cwd: ROOT },
    );
    expect(description.format).toBe("OpenAPI 3.0");
    expect(description.operations.map((op) => op.operationId)).toContain(
      "showPetById",
    );
    expect(Array.isArray(description.warnings)).toBe(true);
  });

  it("loads the text of a document, as YAML or JSON", async () => {
    const text = readFileSync(PETSTORE, "utf8");
    const fromYaml = await loadApiDescription({ text });
    const fromJson = await loadApiDescription({
      text: readFileSync(
        join(ROOT, "test/openapi/fixtures/petstore.json"),
        "utf8",
      ),
    });
    expect(fromYaml.operations.length).toBeGreaterThan(0);
    expect(fromJson.operations.length).toBeGreaterThan(0);
  });

  it("refuses a document over the size limit, from text and from a file", async () => {
    const text = readFileSync(PETSTORE, "utf8");
    for (const source of [{ text }, PETSTORE]) {
      const error = await loadApiDescription(source, {
        maxDocumentBytes: 100,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(OpenApiLoadError);
      expect((error as OpenApiLoadError).code).toBe("too-large");
    }
    await expect(
      loadApiDescription(PETSTORE, { maxDocumentBytes: 0 }),
    ).rejects.toBeInstanceOf(RangeError);
  });

  it("reports a file that is missing or is not a description, with a code", async () => {
    const missing = await loadApiDescription(join(ROOT, "nope.yaml")).catch(
      (e: unknown) => e,
    );
    expect((missing as OpenApiLoadError).code).toBe("file-not-found");
    const notOne = await loadApiDescription({ text: "hello: world" }).catch(
      (e: unknown) => e,
    );
    expect(notOne).toBeInstanceOf(OpenApiLoadError);
  });

  it("checks the pinned hash", async () => {
    const pinned = (await loadConfig(NWS)) as { config: RuntimeConfig };
    const sha256 = pinned.config.api.source?.sha256 ?? "";
    const description = await loadApiDescription(
      pinned.config.api.openapi ?? "",
      {
        sha256: sha256.toUpperCase(),
      },
    );
    expect(description.operations.length).toBe(69);
    const error = await loadApiDescription(PETSTORE, { sha256 }).catch(
      (e: unknown) => e,
    );
    expect((error as OpenApiLoadError).code).toBe("hash-mismatch");
  });

  it("refuses a URL on this machine or on plain http unless that is allowed", async () => {
    const text = readFileSync(PETSTORE, "utf8");
    const server = await startServer((_req, res) => res.end(text));
    closers.push(() => server.close());
    const url = `${server.origin}/openapi.yaml`;

    const plain = await loadApiDescription(url).catch((e: unknown) => e);
    expect(plain).toBeInstanceOf(DescriptionFetchError);
    expect((plain as DescriptionFetchError).code).toBe("insecure-url");
    expect(server.requests).toHaveLength(0);

    const description = await loadApiDescription(new URL(url), {
      allowPrivateNetwork: true,
    });
    expect(description.operations.map((op) => op.operationId)).toContain(
      "listPets",
    );
    expect(server.requests).toHaveLength(1);
    // Nothing of the caller's goes with the download.
    expect(server.requests[0]?.headers.authorization).toBeUndefined();

    const scheme = await loadApiDescription("file:///etc/passwd").catch(
      (e: unknown) => e,
    );
    expect((scheme as DescriptionFetchError).code).toBe("invalid-url");
  });

  it("rejects a source that is none of the three", async () => {
    await expect(
      loadApiDescription(42 as unknown as string),
    ).rejects.toBeInstanceOf(TypeError);
  });
});

describe("buildCatalog", () => {
  it("lists the NWS tools of the example configuration", async () => {
    const loaded = await loadConfig(NWS);
    if (!loaded.ok) throw new Error("the example does not load");
    const description = await loadApiDescription(
      loaded.config.api.openapi ?? "",
    );
    const catalog = buildCatalog(loaded.config, description);
    expect(catalog.mode).toBe("direct");
    expect(catalog.tools.map((tool) => tool.name)).toEqual([
      "alerts_active_area",
      "gridpoint_forecast",
      "point",
    ]);
    expect(catalog.tools[2]).toMatchObject({
      operation: { operationId: "point", method: "GET", isWrite: false },
      inputSchema: { type: "object", additionalProperties: false },
      annotations: { readOnlyHint: true },
    });
    expect(catalog.searchable).toEqual([]);
    expect(catalog.excluded).toEqual([]);
  });

  it("leaves a write out unless it is allowed, and says why", async () => {
    const description = await loadApiDescription(PETSTORE);
    const closed = buildCatalog(
      valid(document({ operations: { listPets: {}, deletePet: {} } })),
      description,
    );
    expect(closed.tools.map((tool) => tool.name)).toEqual(["listPets"]);
    expect(closed.excluded).toEqual([
      { operationId: "deletePet", reason: "write-not-allowed" },
    ]);
    const open = buildCatalog(
      valid(
        document({
          operations: { listPets: {}, deletePet: { allowWrite: true } },
        }),
      ),
      description,
    );
    expect(open.tools.map((tool) => tool.name)).toEqual([
      "deletePet",
      "listPets",
    ]);
    expect(open.tools[0]?.operation?.isWrite).toBe(true);
  });

  it("shows search mode as the three tools plus what they reach", async () => {
    const description = await loadApiDescription(PETSTORE);
    const catalog = buildCatalog(
      valid(document({ tools: { mode: "search" } })),
      description,
    );
    expect(catalog.mode).toBe("search");
    expect(catalog.tools.map((tool) => tool.name)).toEqual([
      "search_operations",
      "describe_operation",
      "call_operation",
    ]);
    expect(catalog.tools[0]?.operation).toBeUndefined();
    expect(catalog.searchable.map((tool) => tool.name)).toEqual([
      "listPets",
      "showPetById",
    ]);
  });

  it("throws CatalogError for an operation the description does not have", async () => {
    const description = await loadApiDescription(PETSTORE);
    const config = valid(document({ operations: { noSuchOperation: {} } }));
    let error: unknown;
    try {
      buildCatalog(config, description);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(CatalogError);
    expect((error as CatalogError).code).toBe("invalid-catalog");
    expect((error as CatalogError).issues).toHaveLength(1);
  });

  it("takes only a description that loadApiDescription returned", async () => {
    const description = await loadApiDescription(PETSTORE);
    const config = valid(document());
    // A copy was not validated: its text could be anything.
    expect(() => buildCatalog(config, { ...description })).toThrow(TypeError);
    await expect(
      createRuntime(config, { description: { ...description } }),
    ).rejects.toBeInstanceOf(TypeError);
  });
});

describe("createRuntime", () => {
  it("calls the upstream API with the credential from the passed env", async () => {
    const upstream = await upstreamApi();
    const entries: ToolCallLogEntry[] = [];
    const runtime = await createRuntime(localConfig(upstream), {
      env: { LIBRARY_API_TOKEN: UPSTREAM_TOKEN },
      logger: { log: (entry) => entries.push(entry) },
    });
    expect(runtime.tools.map((tool) => tool.name)).toEqual([
      "listPets",
      "showPetById",
    ]);
    const result = await runtime.callTool("showPetById", { petId: "42" });
    expect(result.ok).toBe(true);
    expect(textOf(result)).toContain('"url":"/v1/pets/42"');
    expect(upstream.requests[0]?.headers.authorization).toBe(
      `Bearer ${UPSTREAM_TOKEN}`,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      operationId: "showPetById",
      outcome: "ok",
      status: 200,
    });
    expect(JSON.stringify(entries)).not.toContain(UPSTREAM_TOKEN);
  });

  it("does not take the credential from process.env", async () => {
    const upstream = await upstreamApi();
    process.env["LIBRARY_API_TOKEN"] = UPSTREAM_TOKEN;
    try {
      const runtime = await createRuntime(localConfig(upstream));
      const result = await runtime.callTool("showPetById", { petId: "42" });
      expect(result.ok).toBe(false);
      expect(textOf(result)).toContain("credential-unavailable");
      expect(upstream.requests).toHaveLength(0);
    } finally {
      delete process.env["LIBRARY_API_TOKEN"];
    }
  });

  it("keeps the configuration's safety rules", async () => {
    const upstream = await upstreamApi();
    const env = { LIBRARY_API_TOKEN: UPSTREAM_TOKEN };
    // Not listed, and a write that is listed without allowWrite.
    const runtime = await createRuntime(
      localConfig(upstream, {
        operations: { showPetById: {}, deletePet: {} },
      }),
      { env },
    );
    expect(runtime.tools.map((tool) => tool.name)).toEqual(["showPetById"]);
    for (const name of ["listPets", "deletePet"]) {
      const error = await runtime
        .callTool(name, { petId: "1" })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(UnknownToolError);
      expect((error as UnknownToolError).code).toBe("unknown-tool");
    }
    // An argument cannot change where the request goes.
    const moved = await runtime.callTool("showPetById", {
      petId: "../../admin",
    });
    expect(moved.ok).toBe(false);
    expect(upstream.requests).toHaveLength(0);

    // The mock API is on a loopback address: without
    // http.allowPrivateNetwork the request is not sent.
    const closed = await createRuntime(
      valid(
        document({
          api: { openapi: PETSTORE, baseUrl: `${upstream.origin}/v1` },
        }),
      ),
    );
    const refused = await closed.callTool("showPetById", { petId: "1" });
    expect(refused.ok).toBe(false);
    expect(upstream.requests).toHaveLength(0);
  });

  it("uses a description that was loaded from somewhere else", async () => {
    const upstream = await upstreamApi();
    const description = await loadApiDescription({
      text: readFileSync(PETSTORE, "utf8"),
    });
    const runtime = await createRuntime(
      localConfig(upstream, {
        api: {
          openapi: "/no/such/file.yaml",
          baseUrl: `${upstream.origin}/v1`,
        },
      }),
      { description, env: { LIBRARY_API_TOKEN: UPSTREAM_TOKEN } },
    );
    expect(runtime.description).toBe(description);
    expect(runtime.tools).toHaveLength(2);
  });

  it("rejects with OpenApiLoadError when the description is missing", async () => {
    const config = valid(
      document({
        api: { openapi: "/no/such.yaml", baseUrl: "https://a.test" },
      }),
    );
    const error = await createRuntime(config).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OpenApiLoadError);
    expect((error as OpenApiLoadError).code).toBe("file-not-found");
  });
});

describe("createMcpServer", () => {
  it("serves the runtime's tools over a transport the host supplies", async () => {
    const upstream = await upstreamApi();
    const entries: ToolCallLogEntry[] = [];
    const runtime = await createRuntime(localConfig(upstream), {
      env: { LIBRARY_API_TOKEN: UPSTREAM_TOKEN },
      logger: { log: (entry) => entries.push(entry) },
    });
    const secret = "host-transport-token-123456";
    const server = createMcpServer(runtime, {
      name: "embedded",
      version: "1.2.3",
      redact: [secret],
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "library-test", version: "0.0.0" });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    closers.push(() => client.close());
    expect(client.getServerVersion()).toMatchObject({
      name: "embedded",
      version: "1.2.3",
    });
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["listPets", "showPetById"]);
    const result = await client.callTool({
      name: "showPetById",
      arguments: { petId: secret },
    });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(JSON.stringify(result)).toContain("[REDACTED]");
    // The argument is in the logged path: the host's token is kept out of
    // the log entry as it is kept out of the result.
    expect(entries).toHaveLength(1);
    expect(JSON.stringify(entries)).not.toContain(secret);
    expect(entries[0]?.path).toContain("[REDACTED]");
  });

  it("names itself instant-mcp with the package's version by default", async () => {
    const runtime = await createRuntime(valid(document()));
    const server = createMcpServer(runtime);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "library-test", version: "0.0.0" });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    closers.push(() => client.close());
    const { version } = JSON.parse(
      readFileSync(join(ROOT, "package.json"), "utf8"),
    ) as { version: string };
    expect(client.getServerVersion()).toMatchObject({
      name: "instant-mcp",
      version,
    });
  });
});

describe("createMcpServer: server.name", () => {
  it("takes its name from the configuration, and the option wins", async () => {
    const config = valid(document({ server: { name: "weather" } }));
    const named = async (options?: { name: string }) => {
      const runtime = await createRuntime(config);
      const server = createMcpServer(runtime, options);
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "library-test", version: "0.0.0" });
      await Promise.all([
        server.connect(serverSide),
        client.connect(clientSide),
      ]);
      closers.push(() => client.close());
      return client.getServerVersion()?.name;
    };
    expect(await named()).toBe("weather");
    expect(await named({ name: "embedded" })).toBe("embedded");
  });
});

describe("createHttpHandler", () => {
  async function serve(
    more: Record<string, unknown> = {},
    options: HttpHandlerOptions = {},
    wrap: (handler: HttpHandler) => http.RequestListener = (h) => h,
  ) {
    const upstream = await upstreamApi();
    const entries: ToolCallLogEntry[] = [];
    const runtime = await createRuntime(localConfig(upstream, more), {
      env: { LIBRARY_API_TOKEN: UPSTREAM_TOKEN },
      logger: { log: (entry) => entries.push(entry) },
    });
    const handler = await createHttpHandler(runtime, options);
    return { upstream, entries, ...(await listen(wrap(handler))) };
  }

  /** As if the connection had arrived on another address of the machine. */
  const fromNetwork =
    (handler: HttpHandler): http.RequestListener =>
    (req, res) => {
      Object.defineProperty(req.socket, "localAddress", {
        value: "192.0.2.10",
        configurable: true,
      });
      handler(req, res);
    };

  const AUTH = {
    server: { auth: { type: "bearer", env: "LIBRARY_SERVER_TOKEN" } },
  };
  const AUTH_ENV = { env: { LIBRARY_SERVER_TOKEN: SERVER_TOKEN } };

  it("answers /mcp, /healthz and nothing else", async () => {
    const served = await serve();
    const client = new Client({ name: "library-test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(served.url)),
    );
    closers.push(() => client.close());
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["listPets", "showPetById"]);
    const result = await client.callTool({
      name: "showPetById",
      arguments: { petId: "42" },
    });
    expect(result.isError).toBeFalsy();
    expect(served.entries.at(-1)?.requestId).toMatch(/^[0-9a-f-]{36}$/);

    const health = await fetch(`${served.origin}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: "ok", tools: 2 });
    expect((await fetch(`${served.origin}/other`)).status).toBe(404);
    expect((await fetch(served.url)).status).toBe(405);
  });

  it("without server.auth, answers a loopback connection only", async () => {
    const served = await serve({}, {}, fromNetwork);
    for (const path of ["/mcp", "/healthz"]) {
      const res = await fetch(`${served.origin}${path}`, {
        method: "POST",
        headers: HEADERS,
        body: callShow("42"),
      });
      expect(res.status).toBe(403);
      expect(await res.text()).toContain("no inbound authentication");
    }
    expect(served.upstream.requests).toHaveLength(0);
  });

  it("answers other connections when the host says callers are already checked", async () => {
    const served = await serve({}, { allowUnauthenticated: true }, fromNetwork);
    const res = await fetch(served.url, {
      method: "POST",
      headers: HEADERS,
      body: callShow("42"),
    });
    expect(res.status).toBe(200);
    expect(served.upstream.requests).toHaveLength(1);
  });

  it("with server.auth, refuses a caller without the token on any connection", async () => {
    for (const wrap of [(h: HttpHandler) => h, fromNetwork]) {
      const served = await serve(AUTH, AUTH_ENV, wrap);
      for (const [target, headers] of [
        [served.url, {}],
        [served.url, { authorization: `Bearer ${UPSTREAM_TOKEN}` }],
        [`${served.url}?access_token=${SERVER_TOKEN}`, {}],
      ] as const) {
        const res = await fetch(target, {
          method: "POST",
          headers: { ...HEADERS, ...headers },
          body: callShow("42"),
        });
        expect(res.status).toBe(401);
        expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
      }
      expect(served.upstream.requests).toHaveLength(0);

      const ok = await fetch(served.url, {
        method: "POST",
        headers: { ...HEADERS, authorization: `Bearer ${SERVER_TOKEN}` },
        body: callShow("42"),
      });
      expect(ok.status).toBe(200);
      // The upstream gets its own credential, never the caller's token.
      expect(served.upstream.requests.at(-1)?.headers.authorization).toBe(
        `Bearer ${UPSTREAM_TOKEN}`,
      );
    }
  });

  it("reads the inbound token from the passed env, not from process.env", async () => {
    const upstream = await upstreamApi();
    const runtime = await createRuntime(localConfig(upstream, AUTH));
    process.env["LIBRARY_SERVER_TOKEN"] = SERVER_TOKEN;
    try {
      const error = await createHttpHandler(runtime).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(InboundAuthError);
      expect((error as InboundAuthError).code).toBe("invalid-server-auth");
      expect((error as Error).message).toContain("LIBRARY_SERVER_TOKEN");
    } finally {
      delete process.env["LIBRARY_SERVER_TOKEN"];
    }
  });

  it("keeps the inbound token out of the result and the log", async () => {
    const served = await serve(AUTH, AUTH_ENV);
    const res = await fetch(served.url, {
      method: "POST",
      headers: { ...HEADERS, authorization: `Bearer ${SERVER_TOKEN}` },
      body: callShow(SERVER_TOKEN),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(SERVER_TOKEN);
    expect(served.entries).toHaveLength(1);
    expect(JSON.stringify(served.entries)).not.toContain(SERVER_TOKEN);
    expect(served.entries[0]?.path).toContain("[REDACTED]");
  });

  it("refuses a foreign Host or Origin on a loopback connection", async () => {
    const served = await serve();
    const post = (headers: Record<string, string>) =>
      new Promise<number>((done, fail) => {
        const { hostname, port } = new URL(served.url);
        const req = http.request(
          {
            hostname,
            port,
            path: "/mcp",
            method: "POST",
            headers: { ...HEADERS, ...headers },
          },
          (res) => {
            res.resume();
            done(res.statusCode ?? 0);
          },
        );
        req.on("error", fail);
        req.end(callShow("42"));
      });
    expect(await post({ origin: "https://evil.test" })).toBe(403);
    expect(await post({ host: "evil.test" })).toBe(403);
    expect(served.upstream.requests).toHaveLength(0);
    expect(await post({ origin: served.origin })).toBe(200);
  });

  it("accepts a host name the host lists", async () => {
    const served = await serve({}, { allowedHosts: ["mcp.example.com"] });
    const { hostname, port } = new URL(served.url);
    const status = await new Promise<number>((done, fail) => {
      const req = http.request(
        {
          hostname,
          port,
          path: "/mcp",
          method: "POST",
          headers: { ...HEADERS, host: "mcp.example.com" },
        },
        (res) => {
          res.resume();
          done(res.statusCode ?? 0);
        },
      );
      req.on("error", fail);
      req.end(callShow("42"));
    });
    expect(status).toBe(200);
  });

  it("answers a browser page on an origin listed in server.cors", async () => {
    const served = await serve({
      server: { cors: { allowedOrigins: ["https://app.example.com"] } },
    });
    const preflight = await fetch(served.url, {
      method: "OPTIONS",
      headers: {
        origin: "https://app.example.com",
        "access-control-request-method": "POST",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(
      "https://app.example.com",
    );
    const other = await fetch(served.url, {
      method: "POST",
      headers: { ...HEADERS, origin: "https://other.example.com" },
      body: callShow("42"),
    });
    expect(other.status).toBe(403);
  });

  it("refuses a body over the limit", async () => {
    const served = await serve({}, { maxRequestBytes: 64 });
    const res = await fetch(served.url, {
      method: "POST",
      headers: HEADERS,
      body: callShow("x".repeat(200)),
    });
    expect(res.status).toBe(413);
  });

  it("takes only a runtime that createRuntime returned", async () => {
    await expect(
      createHttpHandler({} as unknown as library.Runtime),
    ).rejects.toBeInstanceOf(TypeError);
    expect(() => createMcpServer({} as unknown as library.Runtime)).toThrow(
      TypeError,
    );
  });
});
