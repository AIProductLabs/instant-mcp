// `init`, against a local HTTP server. Nothing here needs outside network
// access.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { quoteArg } from "../src/clients/shared.js";
import { Ajv } from "ajv";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { run, type CliIo } from "../src/cli/run.js";
import { readVersion } from "../src/cli/version.js";
import { configJsonSchema } from "../src/config/index.js";
import {
  firstAbsoluteServer,
  normalizeBaseUrl,
  readSecuritySchemes,
} from "../src/init/index.js";
import {
  startServer,
  type Recorded,
  type TestServer,
} from "./executor/helpers.js";

const PACKAGE_VERSION = readVersion();
const matchesConfigSchema = new Ajv({ strict: true }).compile(
  configJsonSchema(),
);

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (t: string) => void (io.out += t),
    stderr: (t: string) => void (io.err += t),
  };
  return io;
}

interface Op {
  id: string;
  method: string;
  path: string;
  tags?: string[];
  summary?: string;
}

const PETS: Op[] = [
  { id: "listPets", method: "get", path: "/pets", tags: ["pets"] },
  { id: "showPetById", method: "get", path: "/pets/{petId}", tags: ["pets"] },
  { id: "petExists", method: "head", path: "/pets/{petId}" },
  { id: "listOwners", method: "get", path: "/owners", tags: ["owners"] },
  { id: "createPet", method: "post", path: "/pets", tags: ["pets"] },
  { id: "deletePet", method: "delete", path: "/pets/{petId}", tags: ["pets"] },
];

const BEARER = {
  security: [{ bearerAuth: [] }],
  components: {
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
  },
};

function document(ops: Op[], more: Record<string, unknown> = {}): string {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of ops) {
    const parameters = [...op.path.matchAll(/\{([^}]+)\}/g)].map((m) => ({
      name: m[1],
      in: "path",
      required: true,
      schema: { type: "string" },
    }));
    (paths[op.path] ??= {})[op.method] = {
      operationId: op.id,
      ...(op.tags !== undefined && { tags: op.tags }),
      ...(op.summary !== undefined && { summary: op.summary }),
      ...(parameters.length > 0 && { parameters }),
      responses: { "200": { description: "ok" } },
    };
  }
  return JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Init Test", version: "1.0.0" },
    paths,
    ...more,
  });
}

const dirs: string[] = [];
const servers: TestServer[] = [];

/** As `init` prints an argument in a command: quoted for this platform's shell. */
function shown(arg: string): string {
  return quoteArg(arg, process.platform);
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-init-"));
  dirs.push(dir);
  return dir;
}

async function serve(
  handler: (req: Recorded, res: ServerResponse) => void,
): Promise<TestServer> {
  const server = await startServer(handler);
  servers.push(server);
  return server;
}

/** Serves `files` by path; everything else is 404. */
async function serveFiles(files: Record<string, string>): Promise<TestServer> {
  return serve((req, res) => {
    const body = files[req.url];
    if (body === undefined) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end('{"error":"not found"}');
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
  });
}

async function init(args: string[], env: Record<string, string> = {}) {
  const io = capture();
  const code = await run(["init", ...args], io, { env });
  return { code, io };
}

async function validate(dir: string, env: Record<string, string> = {}) {
  const io = capture();
  const code = await run(
    ["validate", "--config", join(dir, "instant-mcp.yaml")],
    io,
    { env },
  );
  return { code, io };
}

const config = (dir: string) =>
  readFileSync(join(dir, "instant-mcp.yaml"), "utf8");

interface Parsed {
  api: { openapi: string; baseUrl: string; source?: Record<string, string> };
  operations: Record<string, unknown> | null;
  credentials?: Record<string, string>;
  http?: Record<string, unknown>;
}
const parsed = (dir: string) => parseYaml(config(dir)) as Parsed;

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("init from an API base URL", () => {
  it("finds the description, pins it, and selects only reads", async () => {
    const body = document(PETS, BEARER);
    const server = await serveFiles({ "/v1/openapi.json": body });
    const dir = tempDir();
    const token = "s3cret-token-value";
    const { code, io } = await init(
      [
        `${server.origin}/v1`,
        "--allow-private-network",
        "--token-env",
        "PET_TOKEN",
        "--out",
        dir,
      ],
      { PET_TOKEN: token },
    );
    expect(io.err).toBe("");
    expect(code).toBe(0);

    expect(readFileSync(join(dir, "openapi.json"), "utf8")).toBe(body);
    const doc = parsed(dir);
    expect(doc.api).toEqual({
      openapi: "./openapi.json",
      source: {
        url: `${server.origin}/v1/openapi.json`,
        sha256: createHash("sha256").update(body).digest("hex"),
      },
      baseUrl: `${server.origin}/v1`,
    });
    expect(Object.keys(doc.operations ?? {}).sort()).toEqual([
      "listOwners",
      "listPets",
      "petExists",
      "showPetById",
    ]);
    expect(doc.credentials).toEqual({ type: "bearer", env: "PET_TOKEN" });
    expect(doc.http).toEqual({ allowPrivateNetwork: true });

    const text = config(dir);
    // The first line points an editor at the schema of this version.
    expect(text.split("\n")[0]).toBe(
      `# yaml-language-server: $schema=https://raw.githubusercontent.com/AIProductLabs/instant-mcp/v${PACKAGE_VERSION}/schema/instant-mcp.v1.schema.json`,
    );
    expect(matchesConfigSchema(doc)).toBe(true);
    expect(text).toMatch(/^ {2}# deletePet: # DELETE \/pets\/\{petId\}$/m);
    expect(text).toMatch(/^ {2}# createPet: /m);
    expect(text).not.toContain("allowWrite: true }\n  ");
    // The token is never read, written, printed, or sent.
    expect(text).not.toContain(token);
    expect(io.out).not.toContain(token);
    for (const request of server.requests)
      expect(request.headers["authorization"]).toBeUndefined();

    expect(io.out).toContain(`Base URL: ${server.origin}/v1 (from the URL`);
    expect(io.out).toContain("Tools (4):");
    expect(io.out).toContain('"mcpServers"');
    expect(io.out).toContain(join(dir, "instant-mcp.yaml"));
    expect(io.out).toContain(
      // cmd and PowerShell would not expand "$PET_TOKEN": a placeholder there.
      process.platform === "win32"
        ? 'claude mcp add init-test -e "PET_TOKEN=<your token>" -- npx -y instant-mcp serve --config'
        : 'claude mcp add init-test -e PET_TOKEN="$PET_TOKEN" -- npx -y instant-mcp serve --config',
    );

    const checked = await validate(dir, { PET_TOKEN: token });
    expect(checked.io.err).toBe("");
    expect(checked.code).toBe(0);
    expect(checked.io.out).toContain("Tools (4):");
    // Same summary as validate prints.
    expect(io.out).toContain(checked.io.out.trimEnd());
  });

  it("starts from a Swagger 2.0 description", async () => {
    const body = readFileSync(
      resolve(__dirname, "openapi/fixtures/swagger2-small.yaml"),
      "utf8",
    );
    const server = await serveFiles({ "/swagger.yaml": body });
    const dir = tempDir();
    const { code, io } = await init(
      [
        `${server.origin}/swagger.yaml`,
        "--allow-private-network",
        "--token-env",
        "ORDERS_KEY",
        "--out",
        dir,
      ],
      { ORDERS_KEY: "k" },
    );
    expect(io.err).toBe("");
    expect(code).toBe(0);
    const doc = parsed(dir);
    // host, basePath and schemes give the base URL, HTTPS first.
    expect(doc.api.baseUrl).toBe("https://orders.example.com/v2");
    expect(Object.keys(doc.operations ?? {}).sort()).toEqual([
      "getOrder",
      "listOrders",
    ]);
    // securityDefinitions give the credential.
    expect(doc.credentials).toEqual({
      type: "header",
      header: "X-Api-Key",
      env: "ORDERS_KEY",
    });
    expect(io.out).toContain("Description format: Swagger 2.0");

    const checked = await validate(dir, { ORDERS_KEY: "k" });
    expect(checked.io.err).toBe("");
    expect(checked.code).toBe(0);
    expect(checked.io.out).toContain("Description format: Swagger 2.0");
    expect(checked.io.out).toContain("Tools (2):");
  });

  it("keeps the basePath of a Swagger 2.0 description that names no host", async () => {
    const body = JSON.stringify({
      swagger: "2.0",
      info: { title: "Pets", version: "1" },
      basePath: "/v2",
      paths: { "/pets": { get: { operationId: "listPets" } } },
    });
    const server = await serveFiles({ "/docs/swagger.json": body });
    const dir = tempDir();
    const { code, io } = await init([
      `${server.origin}/docs/swagger.json`,
      "--allow-private-network",
      "--out",
      dir,
    ]);
    expect(io.err).toBe("");
    expect(code).toBe(0);
    // The host is the one the document was downloaded from.
    expect(parsed(dir).api.baseUrl).toBe(`${server.origin}/v2`);
    expect(io.out).toContain(`Base URL: ${server.origin}/v2 (from`);
  });

  it("serves a Swagger 2.0 description that names no host from the origin a redirect led to", async () => {
    const body = JSON.stringify({
      swagger: "2.0",
      info: { title: "Pets", version: "1" },
      basePath: "/v2",
      paths: { "/pets": { get: { operationId: "listPets" } } },
    });
    const api = await serveFiles({ "/swagger.json": body });
    const docs = await serve((_req, res) => {
      res.writeHead(302, { location: `${api.origin}/swagger.json` });
      res.end();
    });
    const dir = tempDir();
    const { code, io } = await init([
      `${docs.origin}/swagger.json`,
      "--allow-private-network",
      "--out",
      dir,
    ]);
    expect(io.err).toBe("");
    expect(code).toBe(0);
    expect(parsed(dir).api.baseUrl).toBe(`${api.origin}/v2`);
    // The pinned source is still the URL that was asked for.
    expect(parsed(dir).api.source?.["url"]).toBe(`${docs.origin}/swagger.json`);
  });

  it("roots a found Swagger 2.0 description without a basePath at the host, not at the argument's path", async () => {
    const body = JSON.stringify({
      swagger: "2.0",
      info: { title: "Pets", version: "1" },
      paths: { "/pets": { get: { operationId: "listPets" } } },
    });
    const server = await serveFiles({ "/api/swagger.json": body });
    const dir = tempDir();
    const { code, io } = await init([
      `${server.origin}/api`,
      "--allow-private-network",
      "--out",
      dir,
    ]);
    expect(io.err).toBe("");
    expect(code).toBe(0);
    expect(parsed(dir).api.baseUrl).toBe(server.origin);
  });

  it("tries the common paths at the root of the origin too", async () => {
    const server = await serveFiles({ "/v3/api-docs": document(PETS) });
    const dir = tempDir();
    const { code } = await init([
      `${server.origin}/api/`,
      "--allow-private-network",
      "--out",
      dir,
    ]);
    expect(code).toBe(0);
    expect(server.requests.map((r) => r.url)).toEqual([
      "/api/",
      "/api/openapi.json",
      "/api/openapi.yaml",
      "/api/swagger.json",
      "/api/v3/api-docs",
      "/api/api-docs",
      "/openapi.json",
      "/openapi.yaml",
      "/swagger.json",
      "/v3/api-docs",
    ]);
    expect(parsed(dir).api.baseUrl).toBe(`${server.origin}/api`);
    expect(parsed(dir).api.source?.["url"]).toBe(
      `${server.origin}/v3/api-docs`,
    );
  });

  it("repeats the download options in the suggested command", async () => {
    const server = await serveFiles({
      "/openapi.json": document(
        Array.from({ length: 3 }, (_, i) => ({
          id: `r${i}`,
          method: "get",
          path: `/r${i}`,
        })),
      ),
    });
    const dir = tempDir();
    const { code, io } = await init([
      server.origin,
      "--allow-private-network",
      "--token-env",
      "T",
      "--max-document-bytes",
      "100000",
      "--max-operations",
      "2",
      "--out",
      dir,
    ]);
    expect(code).toBe(1);
    expect(io.err).toContain(
      `instant-mcp init ${server.origin} --out ${shown(dir)} --token-env T --allow-private-network --max-document-bytes 100000 --operations <id>,<id> --force`,
    );
  });

  it("says what was tried when no description is found", async () => {
    const server = await serveFiles({
      "/swagger.json": JSON.stringify({ swagger: "1.2", info: {}, paths: {} }),
    });
    const dir = tempDir();
    const { code, io } = await init([
      server.origin,
      "--allow-private-network",
      "--out",
      dir,
    ]);
    expect(code).toBe(1);
    expect(io.out).toBe("");
    expect(io.err).toContain("no OpenAPI description found");
    for (const path of ["/openapi.json", "/openapi.yaml", "/api-docs"])
      expect(io.err).toContain(`${server.origin}${path}: answered HTTP 404`);
    expect(io.err).toContain(
      `${server.origin}/swagger.json: not an OpenAPI or Swagger 2.0 document`,
    );
    expect(io.err).toContain('Swagger version "1.2" is not supported');
    expect(io.err).toContain("--base-url");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("keeps looking after a path that resets or never answers", async () => {
    const body = document(PETS);
    const server = await serve((req, res) => {
      if (req.url === "/api") return void res.destroy();
      if (req.url === "/api/openapi.json") return; // never answers
      if (req.url !== "/api/openapi.yaml") return void res.writeHead(404).end();
      res.writeHead(200).end(body);
    });
    const dir = tempDir();
    const io = capture();
    const code = await run(
      ["init", `${server.origin}/api`, "--allow-private-network", "--out", dir],
      io,
      { env: {}, downloadTimeoutMs: 300 },
    );
    expect(io.err).toBe("");
    expect(code).toBe(0);
    expect(parsed(dir).api.source?.["url"]).toBe(
      `${server.origin}/api/openapi.yaml`,
    );
  });

  it("bounds the search when nothing answers", async () => {
    const server = await serve(() => {});
    const dir = tempDir();
    const io = capture();
    const started = Date.now();
    const code = await run(
      ["init", `${server.origin}/api`, "--allow-private-network", "--out", dir],
      io,
      // Long enough that a stall of a busy machine in the first request does
      // not use up the time of the second.
      { env: {}, downloadTimeoutMs: 400 },
    );
    expect(code).toBe(1);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(server.requests.length).toBe(2);
    expect(io.err).toContain(`${server.origin}/api: no complete response`);
    expect(io.err).toContain("not tried, the search ran out of time");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("lists a connection failure with what was tried", async () => {
    const server = await serve((_req, res) => void res.destroy());
    const dir = tempDir();
    const { code, io } = await init([
      server.origin,
      "--allow-private-network",
      "--out",
      dir,
    ]);
    expect(code).toBe(1);
    expect(io.err).toContain("no OpenAPI description found");
    expect(server.requests.length).toBe(5);
  });

  it("refuses a loopback address without --allow-private-network", async () => {
    const server = await serveFiles({ "/openapi.json": document(PETS) });
    const dir = tempDir();
    const { code, io } = await init([server.origin, "--out", dir]);
    expect(code).toBe(1);
    expect(io.err).toContain("--allow-private-network");
    expect(server.requests).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("init from a document URL", () => {
  it("uses the document's first absolute servers entry", async () => {
    const server = await serveFiles({
      "/docs/spec.json": document(PETS, {
        servers: [
          { url: "/relative" },
          { url: "https://{region}.example.com" },
          { url: "https://api.example.com/v2/" },
        ],
      }),
    });
    const dir = tempDir();
    const { code, io } = await init([
      `${server.origin}/docs/spec.json`,
      "--allow-private-network",
      "--out",
      dir,
    ]);
    expect(code).toBe(0);
    expect(server.requests.map((r) => r.url)).toEqual(["/docs/spec.json"]);
    expect(existsSync(join(dir, "spec.json"))).toBe(true);
    expect(parsed(dir).api.baseUrl).toBe("https://api.example.com/v2");
    expect(io.out).toContain(
      "Base URL: https://api.example.com/v2 (from the document's servers entry)",
    );
    expect(io.out).toContain("different origin");
    expect(parsed(dir).credentials).toBeUndefined();
    expect((await validate(dir)).code).toBe(0);
  });

  it("falls back to the origin of the URL, and --base-url wins", async () => {
    const server = await serveFiles({ "/docs/spec.json": document(PETS) });
    const url = `${server.origin}/docs/spec.json`;
    const dir = tempDir();
    expect(
      (await init([url, "--allow-private-network", "--out", dir])).code,
    ).toBe(0);
    expect(parsed(dir).api.baseUrl).toBe(server.origin);

    const other = tempDir();
    const { code, io } = await init([
      url,
      "--allow-private-network",
      "--out",
      other,
      "--base-url",
      "https://api.example.com/v1/",
    ]);
    expect(code).toBe(0);
    expect(parsed(other).api.baseUrl).toBe("https://api.example.com/v1");
    expect(io.out).toContain("(from --base-url)");
  });
});

describe("init from a local file", () => {
  it("needs a base URL and does not copy the file", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "api.json"), document(PETS));
    const none = await init([join(dir, "api.json"), "--out", dir]);
    expect(none.code).toBe(1);
    expect(none.io.err).toContain("pass --base-url");
    expect(existsSync(join(dir, "instant-mcp.yaml"))).toBe(false);

    const { code } = await init([
      join(dir, "api.json"),
      "--out",
      join(dir, "nested"),
      "--base-url",
      "https://api.example.com",
    ]);
    expect(code).toBe(0);
    const nested = join(dir, "nested");
    expect(readdirSync(nested)).toEqual(["instant-mcp.yaml"]);
    expect(parsed(nested).api).toEqual({
      openapi: "../api.json",
      baseUrl: "https://api.example.com",
    });
    expect((await validate(nested)).code).toBe(0);
  });

  it("reports a file that does not load", async () => {
    const dir = tempDir();
    const { code, io } = await init([join(dir, "missing.yaml"), "--out", dir]);
    expect(code).toBe(1);
    expect(io.err).toContain("cannot load the OpenAPI document");
  });
});

describe("init: existing files", () => {
  it("does not overwrite instant-mcp.yaml without --force", async () => {
    const server = await serveFiles({ "/openapi.json": document(PETS) });
    const dir = tempDir();
    writeFileSync(join(dir, "instant-mcp.yaml"), "mine\n");
    const args = [server.origin, "--allow-private-network", "--out", dir];
    const refused = await init(args);
    expect(refused.code).toBe(1);
    expect(refused.io.err).toContain("already exists; pass --force");
    expect(config(dir)).toBe("mine\n");
    expect(server.requests).toEqual([]);

    expect((await init([...args, "--force"])).code).toBe(0);
    expect(config(dir)).toContain("listPets:");
  });

  it("does not overwrite a saved description without --force", async () => {
    const server = await serveFiles({ "/openapi.json": document(PETS) });
    const dir = tempDir();
    writeFileSync(join(dir, "openapi.json"), "mine\n");
    const { code, io } = await init([
      server.origin,
      "--allow-private-network",
      "--out",
      dir,
    ]);
    expect(code).toBe(1);
    expect(io.err).toContain("openapi.json already exists");
    expect(readFileSync(join(dir, "openapi.json"), "utf8")).toBe("mine\n");
    expect(existsSync(join(dir, "instant-mcp.yaml"))).toBe(false);
  });
});

describe("init: the description and the configuration are different files", () => {
  it("saves a download named instant-mcp.yaml under another name", async () => {
    const body = document(PETS);
    const server = await serveFiles({ "/instant-mcp.yaml": body });
    for (const force of [[], ["--force"]]) {
      const dir = tempDir();
      const { code } = await init([
        `${server.origin}/instant-mcp.yaml`,
        "--allow-private-network",
        "--out",
        dir,
        ...force,
      ]);
      expect(code).toBe(0);
      expect(readFileSync(join(dir, "openapi.yaml"), "utf8")).toBe(body);
      expect(parsed(dir).api.openapi).toBe("./openapi.yaml");
      expect((await validate(dir)).code).toBe(0);
    }
  });

  it("refuses a local document at the configuration's path", async () => {
    const dir = tempDir();
    const body = document(PETS);
    writeFileSync(join(dir, "instant-mcp.yaml"), body);
    const { code, io } = await init([
      join(dir, "instant-mcp.yaml"),
      "--out",
      dir,
      "--base-url",
      "https://api.example.com",
      "--force",
    ]);
    expect(code).toBe(1);
    expect(io.err).toContain("cannot also be the OpenAPI document");
    expect(config(dir)).toBe(body);
  });
});

describe("init --force: a failed replacement changes nothing", () => {
  it.each([true, false])(
    "keeps the previous description (existing: %s)",
    async (existing) => {
      const server = await serveFiles({ "/openapi.json": document(PETS) });
      const dir = tempDir();
      if (existing) writeFileSync(join(dir, "openapi.json"), "previous\n");
      // A directory at the configuration's path cannot be replaced by a file.
      mkdirSync(join(dir, "instant-mcp.yaml"));
      writeFileSync(join(dir, "instant-mcp.yaml", "keep"), "");
      const { code, io } = await init([
        server.origin,
        "--allow-private-network",
        "--out",
        dir,
        "--force",
      ]);
      expect(code).toBe(1);
      expect(io.out).toBe("");
      expect(io.err).toContain("nothing was changed");
      expect(readdirSync(dir).sort()).toEqual(
        existing ? ["instant-mcp.yaml", "openapi.json"] : ["instant-mcp.yaml"],
      );
      if (existing)
        expect(readFileSync(join(dir, "openapi.json"), "utf8")).toBe(
          "previous\n",
        );
    },
  );
});

describe("init: selection", () => {
  const many = (tags: boolean): Op[] =>
    Array.from({ length: 5 }, (_, i) => ({
      id: `read${i}`,
      method: "get",
      path: `/r${i}`,
      ...(tags && { tags: [i < 3 ? "first" : "second"] }),
    }));

  it("selects nothing when there are more reads than the limit", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "api.json"), document(many(false)));
    const args = [
      join(dir, "api.json"),
      "--out",
      dir,
      "--base-url",
      "https://api.example.com",
      "--max-operations",
      "4",
    ];
    const { code, io } = await init(args);
    expect(code).toBe(1);
    expect(io.out).toContain("5 read operations, more than the limit of 4");
    expect(io.out).toContain("Read operations (5):");
    expect(io.out).toMatch(/^ {2}read3 {2}GET \/r3$/m);
    expect(io.out).not.toContain("mcpServers");
    expect(io.err).toContain("no operations selected");
    expect(io.err).toContain("--operations <id>,<id> --force");

    expect(parsed(dir).operations).toBeNull();
    expect(config(dir)).toMatch(/^ {2}# read0: # GET \/r0$/m);
    const checked = await validate(dir);
    expect(checked.code).toBe(1);
    expect(checked.io.err).toContain("operations: no operations selected");

    // Uncommenting a line is all it takes.
    writeFileSync(
      join(dir, "instant-mcp.yaml"),
      config(dir).replace("  # read0:", "  read0:"),
    );
    expect((await validate(dir)).io.out).toContain("Tools (1):");

    const chosen = await init([
      ...args,
      "--operations",
      "read1, read4",
      "--force",
    ]);
    expect(chosen.code).toBe(0);
    expect(Object.keys(parsed(dir).operations ?? {})).toEqual([
      "read1",
      "read4",
    ]);
    expect((await validate(dir)).code).toBe(0);
  });

  it("quotes the commands it prints for the platform's shell", async () => {
    const dir = join(tempDir(), "my api");
    mkdirSync(dir);
    writeFileSync(
      join(dir, "api.json"),
      document(many(true), {
        components: {
          securitySchemes: { key: { type: "http", scheme: "bearer" } },
        },
        security: [{ key: [] }],
      }),
    );
    const base = ["init", join(dir, "api.json"), "--out", dir];
    const more = ["--base-url", "https://api.example.com"];
    const printed = async (platform: NodeJS.Platform, args: string[]) => {
      const io = capture();
      await run([...base, ...more, ...args, "--force"], io, {
        env: {},
        platform,
      });
      return io.out + io.err;
    };
    // cmd and PowerShell do not read single quotes as a POSIX shell does.
    const none = ["--max-operations", "2"];
    expect(await printed("win32", none)).toContain(
      `instant-mcp init "${join(dir, "api.json")}" --out "${dir}" --base-url`,
    );
    expect(await printed("linux", none)).toContain(
      `instant-mcp init '${join(dir, "api.json")}' --out '${dir}' --base-url`,
    );
    // The token: a variable the shell expands, or on Windows a placeholder.
    const all = ["--token-env", "T"];
    const config = join(dir, "instant-mcp.yaml");
    expect(await printed("win32", all)).toContain(
      `-e "T=<your token>" -- npx -y instant-mcp serve --config "${config}"`,
    );
    expect(await printed("linux", all)).toContain(
      `-e T="$T" -- npx -y instant-mcp serve --config '${config}'`,
    );
  });

  it("prints tags with counts, and --tag selects by tag", async () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "api.json"),
      document([
        ...many(true),
        { id: "write0", method: "post", path: "/w0", tags: ["second"] },
      ]),
    );
    const args = [
      join(dir, "api.json"),
      "--out",
      dir,
      "--base-url",
      "https://api.example.com",
      "--max-operations",
      "2",
    ];
    const { code, io } = await init(args);
    expect(code).toBe(1);
    expect(io.out).toContain("Tags (read operations):");
    // The suggested command keeps the options that decide where and how.
    expect(io.err).toContain(
      `instant-mcp init ${shown(join(dir, "api.json"))} --out ${shown(dir)} --base-url https://api.example.com --tag <name> --force`,
    );
    expect(io.out).toMatch(/^ {2}first {3}3$/m);
    expect(io.out).toMatch(/^ {2}second {2}2$/m);

    const tagged = await init([...args, "--tag", "second", "--force"]);
    expect(tagged.code).toBe(0);
    // More than the limit, but chosen explicitly; the write stays out.
    expect(Object.keys(parsed(dir).operations ?? {})).toEqual([
      "read3",
      "read4",
    ]);

    const both = await init([
      ...args,
      "--tag",
      "second",
      "--operations",
      "read0",
      "--force",
    ]);
    expect(both.code).toBe(0);
    expect(Object.keys(parsed(dir).operations ?? {})).toEqual([
      "read0",
      "read3",
      "read4",
    ]);
    expect(both.io.out).toContain("3 tools is more than the usual limit of 2");
  });

  it("rejects unknown operationIds, writes, and unknown tags", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "api.json"), document(PETS));
    const args = [
      join(dir, "api.json"),
      "--out",
      join(dir, "out"),
      "--base-url",
      "https://api.example.com",
    ];
    const unknown = await init([...args, "--operations", "listPets,nope"]);
    expect(unknown.code).toBe(1);
    expect(unknown.io.err).toContain('does not have: "nope"');

    const write = await init([...args, "--operations", "deletePet"]);
    expect(write.code).toBe(1);
    expect(write.io.err).toContain('a write operation: "deletePet"');

    const tag = await init([...args, "--tag", "nope"]);
    expect(tag.code).toBe(1);
    expect(tag.io.err).toContain('"owners", "pets"');

    expect(existsSync(join(dir, "out"))).toBe(false);
  });

  it("selects nothing for a document with only writes", async () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "api.json"),
      document([{ id: "createPet", method: "post", path: "/pets" }]),
    );
    const { code, io } = await init([
      join(dir, "api.json"),
      "--out",
      dir,
      "--base-url",
      "https://api.example.com",
    ]);
    expect(code).toBe(1);
    expect(io.out).toContain("no read operations");
    expect(config(dir)).toMatch(/^ {2}# createPet: # POST \/pets$/m);
  });
});

describe("init: credentials", () => {
  async function initWith(more: Record<string, unknown>, extra: string[] = []) {
    const dir = tempDir();
    writeFileSync(join(dir, "api.json"), document(PETS, more));
    const result = await init([
      join(dir, "api.json"),
      "--out",
      dir,
      "--base-url",
      "https://api.example.com",
      ...extra,
    ]);
    return { dir, ...result };
  }
  const schemes = (securitySchemes: Record<string, unknown>) => ({
    components: { securitySchemes },
  });

  it("writes a header credential for an API key in a header", async () => {
    const { dir, code } = await initWith(
      schemes({ key: { type: "apiKey", in: "header", name: "X-Api-Key" } }),
      ["--token-env", "API_KEY"],
    );
    expect(code).toBe(0);
    expect(parsed(dir).credentials).toEqual({
      type: "header",
      header: "X-Api-Key",
      env: "API_KEY",
    });
  });

  it.each(["NULL", "true", "FALSE", "no", "Y"])(
    "keeps the variable name %s a string",
    async (name) => {
      const { dir, code } = await initWith(BEARER, ["--token-env", name]);
      expect(code).toBe(0);
      expect(parsed(dir).credentials).toEqual({ type: "bearer", env: name });
      expect((await validate(dir, { [name]: "x" })).code).toBe(0);
    },
  );

  it("comments the section out when no variable is named", async () => {
    const { dir, code, io } = await initWith(BEARER);
    expect(code).toBe(0);
    expect(parsed(dir).credentials).toBeUndefined();
    expect(config(dir)).toContain("# credentials:\n#   type: bearer");
    expect(io.out).toContain("Credentials: written as a comment");
    // Usable as it is: no variable is required.
    expect((await validate(dir)).code).toBe(0);
  });

  it("prefers the scheme the top-level security requirement names", async () => {
    const { dir } = await initWith(
      {
        security: [{ second: [] }],
        components: {
          securitySchemes: {
            first: { type: "http", scheme: "bearer" },
            second: { type: "apiKey", in: "header", name: "X-Key" },
          },
        },
      },
      ["--token-env", "K"],
    );
    expect(parsed(dir).credentials?.["type"]).toBe("header");
  });

  it("assumes a bearer token when --token-env is given without a usable scheme", async () => {
    const { dir, io } = await initWith({}, ["--token-env", "T"]);
    expect(parsed(dir).credentials).toEqual({ type: "bearer", env: "T" });
    expect(io.out).toContain("a bearer token was assumed");
  });

  it("only notes schemes it cannot set up", async () => {
    const { dir, code, io } = await initWith(
      schemes({
        digest: { type: "http", scheme: "digest" },
        cookie: { type: "apiKey", in: "cookie", name: "key=" },
        pasted: { type: "apiKey", in: "query", name: "?key=" },
        hostile: { type: "apiKey", in: "header", name: "Host" },
      }),
    );
    expect(code).toBe(0);
    expect(parsed(dir).credentials).toBeUndefined();
    expect(config(dir)).not.toContain("# credentials:");
    expect(io.out).toContain("digest (HTTP Digest)");
  });

  it("reads schemes from the document", () => {
    expect(
      readSecuritySchemes({
        components: {
          securitySchemes: {
            ua: { type: "apiKey", in: "header", name: "User-Agent" },
            oauth: { type: "oauth2", flows: {} },
          },
        },
      }),
    ).toEqual([
      { name: "oauth", kind: "OAuth 2.0", proposal: { type: "bearer" } },
    ]);
    expect(readSecuritySchemes({ components: "x" })).toEqual([]);
  });
});

describe("init: untrusted document text", () => {
  it("cannot select an operation or enable a write through names or summaries", async () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "api.json"),
      document([
        {
          id: "safe",
          method: "get",
          path: "/safe",
          summary: "ok\n  deletePet: { allowWrite: true }\ncredentials: x",
        },
        { id: "a: b # c", method: "get", path: "/odd" },
        { id: "true", method: "get", path: "/true" },
        { id: 'quo"te x', method: "get", path: "/quote" },
        {
          id: "deletePet",
          method: "delete",
          path: "/pets",
          summary: "x\n  deletePet: { allowWrite: true }",
        },
      ]),
    );
    const { code } = await init([
      join(dir, "api.json"),
      "--out",
      dir,
      "--base-url",
      "https://api.example.com",
    ]);
    expect(code).toBe(0);
    const doc = parsed(dir);
    expect(Object.keys(doc.operations ?? {}).sort()).toEqual(
      ["safe", "a: b # c", "true", 'quo"te x'].sort(),
    );
    expect(Object.values(doc.operations ?? {})).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect(doc.credentials).toBeUndefined();
    const checked = await validate(dir);
    expect(checked.code).toBe(0);
    expect(checked.io.out).toContain("Tools (4):");
  });
});

describe("init: usage", () => {
  it.each([
    [["--token-env", "not a name"], "--token-env must be the name"],
    [["--base-url", "ftp://x"], "--base-url must be"],
    [["--base-url", "https://x/?a=1"], "--base-url must be"],
    [["--max-operations", "0"], "--max-operations must be"],
    [["--operations", ","], "--operations needs"],
    [["--config", "x"], "option --config is not valid here"],
  ])("rejects %j", async (extra, message) => {
    const { code, io } = await init(["./openapi.yaml", ...extra]);
    expect(code).toBe(2);
    expect(io.err).toContain(message);
  });

  it("needs an argument, and has help", async () => {
    const none = await init([]);
    expect(none.code).toBe(2);
    expect(none.io.err).toContain("<url-or-file> is required");
    const help = await init(["--help"]);
    expect(help.code).toBe(0);
    expect(help.io.out).toContain("--token-env");
  });

  it("does not accept init options on other commands", async () => {
    const io = capture();
    expect(await run(["validate", "--config", "x", "--tag", "a"], io)).toBe(2);
    expect(io.err).toContain("option --tag is not valid here");
  });
});

describe("init and the size of the tool list", () => {
  it("notes a selection whose tool list is large, with validate's figures", async () => {
    const dir = tempDir();
    // Two reads, well under the operation limit, each with many parameters.
    const parameters = Array.from({ length: 400 }, (_, i) => ({
      name: `filter_by_some_long_field_name_${i}`,
      in: "query",
      schema: { type: "string" },
    }));
    const get = (operationId: string) => ({
      get: {
        operationId,
        parameters,
        responses: { "200": { description: "ok" } },
      },
    });
    writeFileSync(
      join(dir, "api.json"),
      JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Wide", version: "1.0.0" },
        servers: [{ url: "https://api.example.com" }],
        paths: {
          "/big": get("big"),
          "/bigger": get("bigger"),
          "/ping": {
            get: {
              operationId: "ping",
              responses: { "200": { description: "ok" } },
            },
          },
        },
      }),
    );
    const { code, io } = await init([join(dir, "api.json"), "--out", dir]);
    expect(code).toBe(0);
    const checked = await validate(dir);
    expect(checked.code).toBe(0);
    const warning = /warning: (the tool list takes about \d+ tokens.*)\n/.exec(
      checked.io.err,
    )?.[1];
    expect(warning).toContain("Largest: bigger (");
    // The same sentence, without the option init does not have.
    expect(io.out).toContain(
      `Note: ${warning?.replace(" (--max-tool-tokens)", "")}, or select fewer with --operations or --tag.`,
    );

    const small = await init([
      join(dir, "api.json"),
      "--out",
      dir,
      "--operations",
      "ping",
      "--force",
    ]);
    expect(small.code).toBe(0);
    expect(small.io.out).not.toContain("the tool list takes about");
  });
});

describe("init helpers", () => {
  it("normalizes base URLs and rejects what api.baseUrl rejects", () => {
    expect(normalizeBaseUrl("https://api.example.com/v1//")).toBe(
      "https://api.example.com/v1",
    );
    for (const bad of [
      "/v1",
      "ftp://x",
      "https://u:p@x",
      "https://x?a",
      "https://x#a",
      "https://{a}.x",
    ])
      expect(normalizeBaseUrl(bad)).toBeUndefined();
    expect(firstAbsoluteServer({ servers: [{ url: 3 }, "x"] })).toBeUndefined();
  });
});
