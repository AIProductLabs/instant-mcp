// `--json` on init, operations, validate, fetch and refresh, `init --dry-run`,
// and the `operations` command (see specs/128-json-output). Every document a
// command prints is checked against schema/cli-output.v1.schema.json. A local
// HTTP server stands in for the API; nothing here needs outside network
// access.
import { createHash } from "node:crypto";
import {
  chmodSync,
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
import { CAN_DENY_ACCESS } from "./helpers/permissions.js";
import { Ajv } from "ajv";
import { afterEach, describe, expect, it } from "vitest";
import { listOperations } from "../src/cli/operations.js";
import { run, type CliIo } from "../src/cli/run.js";
import {
  operation,
  param,
  startServer,
  type Recorded,
  type TestServer,
} from "./executor/helpers.js";

const SCHEMA = JSON.parse(
  readFileSync(
    resolve(__dirname, "../schema/cli-output.v1.schema.json"),
    "utf8",
  ),
) as object;
// Strict, so the schema holds standard draft-07 keywords only. "required" is
// stated apart from "properties" (a result is complete only when ok is true),
// and a field that may be null is a union type.
const matchesSchema = new Ajv({
  strict: true,
  strictRequired: false,
  allowUnionTypes: true,
  allErrors: true,
}).compile(SCHEMA);

const SECRET = "s3cret-token-value";

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (t: string) => void (io.out += t),
    stderr: (t: string) => void (io.err += t),
  };
  return io;
}

const sha256 = (data: string) =>
  createHash("sha256").update(data).digest("hex");

interface Issue {
  code: string;
  message: string;
  [detail: string]: unknown;
}

interface Document {
  ok: boolean;
  command?: string;
  warnings: Issue[];
  errors: Issue[];
  [field: string]: unknown;
}

const dirs: string[] = [];
const servers: TestServer[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-json-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/**
 * Runs a command with --json. stdout must be exactly one JSON document that
 * matches the schema; the credential's value must be nowhere.
 */
async function json(
  args: string[],
  cwd: string = tempDir(),
): Promise<{ code: number; doc: Document; io: ReturnType<typeof capture> }> {
  const io = capture();
  const code = await run([...args, "--json"], io, {
    env: { API_TOKEN: SECRET, INSTANT_MCP_TOKEN: SECRET },
    cwd,
  });
  const doc = JSON.parse(io.out) as Document;
  matchesSchema(doc);
  expect(matchesSchema.errors ?? []).toEqual([]);
  expect(doc.ok).toBe(doc.errors.length === 0);
  expect(io.out + io.err).not.toContain(SECRET);
  return { code, doc, io };
}

/** The same command without --json: its exit status and stdout. */
async function text(args: string[], cwd: string = tempDir()) {
  const io = capture();
  const code = await run(args, io, { env: { API_TOKEN: SECRET }, cwd });
  return { code, io };
}

const PATHS = {
  "/pets": {
    get: {
      operationId: "listPets",
      tags: ["pets"],
      summary: "List‮ pets\u0000 in the\n store",
      responses: { "200": { description: "ok" } },
    },
    post: {
      operationId: "createPet",
      tags: ["pets"],
      responses: { "201": { description: "created" } },
    },
  },
  "/pets/{petId}": {
    get: {
      operationId: "pets/show by id",
      parameters: [
        {
          name: "petId",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
      responses: { "200": { description: "ok" } },
    },
  },
  "/owners": {
    get: {
      operationId: "listOwners",
      tags: ["owners"],
      responses: { "200": { description: "ok" } },
    },
  },
};

function document(more: Record<string, unknown> = {}): string {
  return JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Json Test", version: "1.0.0" },
    security: [{ bearerAuth: [] }],
    components: {
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
    },
    paths: PATHS,
    ...more,
  });
}

const DOCUMENT = document();

/** Serves `files` by path; everything else is 404. */
async function serveFiles(files: Record<string, string>): Promise<TestServer> {
  const server = await startServer((req: Recorded, res: ServerResponse) => {
    const body = files[req.url];
    res.writeHead(body === undefined ? 404 : 200, {
      "content-type": "application/json",
    });
    res.end(body ?? '{"error":"not found"}');
  });
  servers.push(server);
  return server;
}

/** The origin of a server that has stopped: nothing listens there. */
async function closedOrigin(): Promise<string> {
  const server = await startServer((_req, res) => res.end());
  await server.close();
  return server.origin;
}

const PRIVATE = "--allow-private-network";

describe("operations", () => {
  it("lists every operation of an API with what a chooser needs, and writes nothing", async () => {
    const server = await serveFiles({ "/openapi.json": DOCUMENT });
    const cwd = tempDir();
    const { code, doc } = await json(
      ["operations", server.origin, PRIVATE],
      cwd,
    );
    expect(code).toBe(0);
    expect(readdirSync(cwd)).toEqual([]);
    expect(doc).toMatchObject({
      ok: true,
      command: "operations",
      api: { title: "Json Test", version: "1.0.0", format: "OpenAPI 3.1" },
      document: {
        url: `${server.origin}/openapi.json`,
        sha256: sha256(DOCUMENT),
        bytes: Buffer.byteLength(DOCUMENT),
      },
      // No servers entry: the URL argument is the base URL, as for init.
      baseUrl: server.origin,
      baseUrlFrom: "argument",
      credential: {
        scheme: "bearerAuth",
        type: "bearer",
        required: true,
      },
      securitySchemes: [{ name: "bearerAuth", supported: true }],
      counts: { operations: 4, read: 3, write: 1 },
      warnings: [],
      errors: [],
    });
    const operations = doc["operations"] as Record<string, unknown>[];
    expect(operations.map((op) => op["operationId"])).toEqual([
      "listOwners",
      "listPets",
      "createPet",
      "pets/show by id",
    ]);
    const byId = (id: string) =>
      operations.find((op) => op["operationId"] === id);
    expect(byId("listPets")).toMatchObject({
      toolName: "listPets",
      method: "GET",
      path: "/pets",
      tags: ["pets"],
      // Control and direction characters are gone; the line is one line.
      summary: "List pets in the store",
      access: "read",
      exposable: true,
    });
    expect(byId("createPet")).toMatchObject({
      access: "write",
      method: "POST",
    });
    expect(byId("pets/show by id")).toMatchObject({
      toolName: "pets_show_by_id",
      summary: null,
      tags: [],
    });
    for (const op of operations) {
      expect(op["bytes"]).toBeGreaterThan(0);
      expect(op["approxTokens"]).toBe(Math.ceil((op["bytes"] as number) / 4));
    }
  });

  it("gives the size validate gives for the same tool", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "openapi.json"), DOCUMENT);
    writeFileSync(
      join(dir, "instant-mcp.yaml"),
      "version: 1\napi:\n  openapi: ./openapi.json\n  baseUrl: https://api.example.com\noperations:\n  listPets:\n",
    );
    const listed = await json(["operations", "openapi.json"], dir);
    const validated = await json(
      ["validate", "--config", join(dir, "instant-mcp.yaml")],
      dir,
    );
    const op = (listed.doc["operations"] as Record<string, unknown>[]).find(
      (o) => o["operationId"] === "listPets",
    );
    const [tool] = validated.doc["tools"] as Record<string, unknown>[];
    expect(op?.["bytes"]).toBe(tool?.["bytes"]);
    expect(op?.["approxTokens"]).toBe(tool?.["approxTokens"]);
  });

  it("lists a local file whose base URL is unknown, with a warning", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "openapi.json"), DOCUMENT);
    const { code, doc } = await json(["operations", "openapi.json"], dir);
    expect(code).toBe(0);
    expect(doc).toMatchObject({
      ok: true,
      document: { path: join(dir, "openapi.json") },
      baseUrl: null,
      baseUrlFrom: null,
    });
    expect(doc.warnings.map((w) => w.code)).toEqual(["base-url-unknown"]);
    const based = await json(
      [
        "operations",
        "openapi.json",
        "--base-url",
        "https://api.example.com/v1",
      ],
      dir,
    );
    expect(based.doc).toMatchObject({
      baseUrl: "https://api.example.com/v1",
      baseUrlFrom: "--base-url",
      warnings: [],
    });
    expect(readdirSync(dir)).toEqual(["openapi.json"]);
  });

  it("reports the loader's warnings with their codes", async () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "openapi.json"),
      document({
        paths: {
          ...PATHS,
          "/unnamed": {
            get: {
              operationId: "",
              responses: { "200": { description: "ok" } },
            },
          },
        },
      }),
    );
    const { doc, io } = await json(["operations", "openapi.json"], dir);
    expect(doc.warnings).toContainEqual(
      expect.objectContaining({
        code: "invalid-operation-id",
        operation: "GET /unnamed",
      }),
    );
    expect(io.err).toContain("warning:");
    expect((doc["counts"] as { operations: number }).operations).toBe(4);
  });

  it("says when no tool can be made from an operation, and when two share a tool name", () => {
    const listed = listOperations([
      operation({ operationId: "a b" }),
      operation({ operationId: "a/b" }),
      // The query parameter takes the name the path parameter is given when
      // two parameters share a name.
      operation({
        operationId: "clash",
        pathTemplate: "/x/{id}",
        parameters: [
          param("id", "path"),
          param("id", "query"),
          param("path.id", "query"),
        ],
      }),
    ]);
    expect(listed[0]).toMatchObject({
      toolName: "a_b",
      exposable: true,
      toolNameSharedWith: ["a/b"],
    });
    expect(listed[1]?.toolNameSharedWith).toEqual(["a b"]);
    expect(listed[2]).toMatchObject({
      exposable: false,
      bytes: null,
      approxTokens: null,
    });
    expect(listed[2]?.reason).toContain("more than one argument");
    expect(listed[2]).not.toHaveProperty("toolNameSharedWith");
  });

  it("prints a table for a person without --json", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "openapi.json"), DOCUMENT);
    const { code, io } = await text(
      ["operations", "openapi.json", "--base-url", "https://api.example.com"],
      dir,
    );
    expect(code).toBe(0);
    expect(io.out).toContain("API: Json Test 1.0.0");
    expect(io.out).toContain("Base URL: https://api.example.com");
    expect(io.out).toContain("Credential: bearer token (scheme bearerAuth)");
    expect(io.out).toContain("Operations (4: 3 read, 1 write):");
    expect(io.out).toMatch(/createPet +write +\d+ {2}POST \/pets\n/);
    expect(io.out).toMatch(
      /pets\/show by id +read +\d+ {2}GET \/pets\/\{petId\} {2}\(tool pets_show_by_id\)\n/,
    );
    expect(io.out).toMatch(/Nothing was written\.\n$/);
    expect(readdirSync(dir)).toEqual(["openapi.json"]);
  });

  it("answers an unreachable URL and an unsupported document with a stable code and the same exit status", async () => {
    const origin = await closedOrigin();
    const unreachable = ["operations", origin, PRIVATE];
    const failed = await json(unreachable);
    expect(failed.code).toBe(1);
    expect(failed.doc).toMatchObject({ ok: false, command: "operations" });
    expect(failed.doc.errors.map((e) => e.code)).toEqual([
      "description-not-found",
    ]);
    expect(failed.doc).not.toHaveProperty("operations");
    expect((await text(unreachable)).code).toBe(1);

    const dir = tempDir();
    writeFileSync(
      join(dir, "old.json"),
      JSON.stringify({ swagger: "1.2", info: { title: "Old", version: "1" } }),
    );
    const unsupported = await json(["operations", "old.json"], dir);
    expect(unsupported.code).toBe(1);
    expect(unsupported.doc.errors.map((e) => e.code)).toEqual([
      "unsupported-version",
    ]);
    expect((await text(["operations", "old.json"], dir)).code).toBe(1);
    expect(
      (await json(["operations", "missing.json"], dir)).doc.errors,
    ).toEqual([expect.objectContaining({ code: "file-not-found" })]);
  });
});

describe("init --json and --dry-run", () => {
  it("reports what it wrote, what it selected, and why the rest was not", async () => {
    const server = await serveFiles({ "/openapi.json": DOCUMENT });
    const dir = tempDir();
    const { code, doc, io } = await json(
      [
        "init",
        server.origin,
        PRIVATE,
        "--token-env",
        "API_TOKEN",
        "--tag",
        "pets",
      ],
      dir,
    );
    expect(code).toBe(0);
    const configPath = join(dir, "instant-mcp.yaml");
    const documentPath = join(dir, "openapi.json");
    expect(doc).toMatchObject({
      ok: true,
      command: "init",
      dryRun: false,
      api: { title: "Json Test", version: "1.0.0" },
      document: {
        url: `${server.origin}/openapi.json`,
        path: documentPath,
        sha256: sha256(DOCUMENT),
      },
      baseUrl: server.origin,
      baseUrlFrom: "argument",
      // The variable's name; its value is never read.
      credential: {
        state: "written",
        env: "API_TOKEN",
        type: "bearer",
        scheme: "bearerAuth",
      },
      selection: "explicit",
      selected: [
        {
          operationId: "listPets",
          toolName: "listPets",
          method: "GET",
          path: "/pets",
        },
      ],
      files: [
        { kind: "description", path: documentPath, written: true },
        { kind: "configuration", path: configPath, written: true },
      ],
      errors: [],
    });
    expect(doc["notSelected"]).toEqual([
      {
        operationId: "listOwners",
        method: "GET",
        path: "/owners",
        reason: "not-chosen",
      },
      {
        operationId: "createPet",
        method: "POST",
        path: "/pets",
        reason: "write",
      },
      {
        operationId: "pets/show by id",
        method: "GET",
        path: "/pets/{petId}",
        reason: "not-chosen",
      },
    ]);
    expect(doc["configuration"]).toBe(readFileSync(configPath, "utf8"));
    expect(readFileSync(documentPath, "utf8")).toBe(DOCUMENT);
    // The text for a person is not mixed into stdout.
    expect(io.out).not.toContain("Wrote:");
  });

  it("with --dry-run leaves the directory unchanged and gives the configuration a real run writes", async () => {
    const server = await serveFiles({ "/openapi.json": DOCUMENT });
    const args = ["init", server.origin, PRIVATE];
    const dry = tempDir();
    const { code, doc } = await json([...args, "--dry-run"], dry);
    expect(code).toBe(0);
    expect(readdirSync(dry)).toEqual([]);
    expect(doc).toMatchObject({
      ok: true,
      dryRun: true,
      selection: "all-reads",
      files: [
        {
          kind: "description",
          path: join(dry, "openapi.json"),
          written: false,
        },
        {
          kind: "configuration",
          path: join(dry, "instant-mcp.yaml"),
          written: false,
        },
      ],
    });
    const real = tempDir();
    expect((await text(args, real)).code).toBe(0);
    expect(doc["configuration"]).toBe(
      readFileSync(join(real, "instant-mcp.yaml"), "utf8"),
    );
  });

  it("with --dry-run alone prints the configuration and says nothing was written", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "openapi.json"), DOCUMENT);
    const out = join(dir, "not-created");
    const args = [
      "init",
      "openapi.json",
      "--base-url",
      "https://api.example.com",
      "--out",
      out,
    ];
    const { code, io } = await text([...args, "--dry-run"], dir);
    expect(code).toBe(0);
    expect(readdirSync(dir)).toEqual(["openapi.json"]);
    expect(io.out).toContain(`Would write: ${join(out, "instant-mcp.yaml")}`);
    expect(io.out).not.toContain("Wrote:");
    expect(io.out).toContain("Nothing was written (--dry-run).");
    expect((await text(args, dir)).code).toBe(0);
    const written = readFileSync(join(out, "instant-mcp.yaml"), "utf8");
    expect(io.out.endsWith(`\n\n${written}`)).toBe(true);
  });

  it("with --dry-run fails as the real run would when a file is in the way", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "openapi.json"), DOCUMENT);
    writeFileSync(join(dir, "instant-mcp.yaml"), "mine\n");
    const args = [
      "init",
      "openapi.json",
      "--base-url",
      "https://api.example.com",
      "--dry-run",
    ];
    const { code, doc } = await json(args, dir);
    expect(code).toBe(1);
    expect(doc.errors.map((e) => e.code)).toEqual(["file-exists"]);
    expect((await json([...args, "--force"], dir)).code).toBe(0);
    expect(readFileSync(join(dir, "instant-mcp.yaml"), "utf8")).toBe("mine\n");
  });

  it("with --dry-run fails as the real run would when a destination cannot be written", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "openapi.json"), DOCUMENT);
    writeFileSync(join(dir, "a-file"), "");
    const base = [
      "init",
      "openapi.json",
      "--base-url",
      "https://api.example.com",
    ];
    // Each real run is tried after its dry run, so the dry run is known to
    // have refused something that does fail, with the same exit status.
    const refused = async (
      args: string[],
      listing: string[],
      error = "write-failed",
    ) => {
      const { code, doc } = await json([...args, "--dry-run"], dir);
      expect(code).toBe(1);
      expect(doc).toMatchObject({ ok: false, dryRun: true });
      expect(doc.errors.map((e) => e.code)).toEqual([error]);
      expect(doc["files"] ?? []).toEqual([]);
      expect(readdirSync(dir).sort()).toEqual(listing);
      expect((await text(args, dir)).code).toBe(1);
    };

    // --force passes the check for an existing file; a directory at the
    // configuration's path still cannot be replaced.
    mkdirSync(join(dir, "taken", "instant-mcp.yaml"), { recursive: true });
    await refused(
      [...base, "--out", "taken", "--force"],
      ["a-file", "openapi.json", "taken"],
    );
    expect(readdirSync(join(dir, "taken", "instant-mcp.yaml"))).toEqual([]);

    // A directory that would have to be created under a file.
    await refused(
      [...base, "--out", join("a-file", "sub", "deeper")],
      ["a-file", "openapi.json", "taken"],
      "not-a-directory",
    );

    // The same for the description, when it is downloaded.
    const server = await serveFiles({ "/openapi.json": DOCUMENT });
    mkdirSync(join(dir, "doc", "openapi.json"), { recursive: true });
    await refused(
      ["init", server.origin, PRIVATE, "--out", "doc", "--force"],
      ["a-file", "doc", "openapi.json", "taken"],
    );
    expect(readdirSync(join(dir, "doc"))).toEqual(["openapi.json"]);

    // A directory that does not exist yet is not a blocker.
    const fresh = [...base, "--out", join("new", "deeper")];
    expect((await json([...fresh, "--dry-run"], dir)).code).toBe(0);
    expect(readdirSync(dir).sort()).toEqual([
      "a-file",
      "doc",
      "openapi.json",
      "taken",
    ]);
    expect((await text(fresh, dir)).code).toBe(0);
  });

  it.skipIf(!CAN_DENY_ACCESS)(
    "with --dry-run fails when the directory cannot be written",
    async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "openapi.json"), DOCUMENT);
      mkdirSync(join(dir, "locked"));
      chmodSync(join(dir, "locked"), 0o555);
      try {
        for (const out of ["locked", join("locked", "sub")]) {
          const args = [
            "init",
            "openapi.json",
            "--base-url",
            "https://api.example.com",
            "--out",
            out,
          ];
          const { code, doc } = await json([...args, "--dry-run"], dir);
          expect(code).toBe(1);
          expect(doc.errors.map((e) => e.code)).toEqual(["write-failed"]);
          expect((await text(args, dir)).code).toBe(1);
        }
        expect(readdirSync(join(dir, "locked"))).toEqual([]);
      } finally {
        chmodSync(join(dir, "locked"), 0o755);
      }
    },
  );

  it("reports no selection as an error, with the file it still wrote and the same exit status", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "openapi.json"), DOCUMENT);
    const args = [
      "init",
      "openapi.json",
      "--base-url",
      "https://api.example.com",
      "--max-operations",
      "2",
    ];
    const { code, doc } = await json(args, dir);
    expect(code).toBe(1);
    expect(doc).toMatchObject({
      ok: false,
      selection: "over-limit",
      selected: [],
      files: [
        {
          kind: "configuration",
          path: join(dir, "instant-mcp.yaml"),
          written: true,
        },
      ],
    });
    expect(doc.errors.map((e) => e.code)).toEqual(["no-operations-selected"]);
    expect(
      (doc["notSelected"] as { reason: string }[]).map((o) => o.reason).sort(),
    ).toEqual(["over-limit", "over-limit", "over-limit", "write"]);
    expect((await text([...args, "--force"], dir)).code).toBe(1);
  });

  it.each([
    [
      "an operationId the document does not have",
      ["--operations", "nope"],
      "unknown-operation",
    ],
    ["a write operation", ["--operations", "createPet"], "write-operation"],
    ["a tag no read operation has", ["--tag", "nope"], "unknown-tag"],
  ])(
    "refuses %s with a code, and writes nothing",
    async (_name, selection, code) => {
      const dir = tempDir();
      writeFileSync(join(dir, "openapi.json"), DOCUMENT);
      const args = [
        "init",
        "openapi.json",
        "--base-url",
        "https://api.example.com",
        ...selection,
      ];
      const result = await json(args, dir);
      expect(result.code).toBe(1);
      expect(result.doc.errors.map((e) => e.code)).toEqual([code]);
      expect(readdirSync(dir)).toEqual(["openapi.json"]);
      expect((await text(args, dir)).code).toBe(1);
    },
  );

  it("answers an unreachable URL, an unsupported document and an unknown base URL with codes", async () => {
    const unreachable = await json(["init", await closedOrigin(), PRIVATE]);
    expect(unreachable.code).toBe(1);
    expect(unreachable.doc.errors.map((e) => e.code)).toEqual([
      "description-not-found",
    ]);
    // A public name is refused before any request, as without --json.
    const refused = await json(["init", "http://example.com/openapi.json"]);
    expect(refused.code).toBe(1);
    expect(refused.doc.errors.map((e) => e.code)).toEqual(["insecure-url"]);

    const dir = tempDir();
    writeFileSync(join(dir, "openapi.json"), DOCUMENT);
    writeFileSync(join(dir, "old.json"), '{"swagger":"1.2"}');
    const unsupported = await json(["init", "old.json"], dir);
    expect(unsupported.doc.errors.map((e) => e.code)).toEqual([
      "unsupported-version",
    ]);
    const noBase = await json(["init", "openapi.json"], dir);
    expect(noBase.code).toBe(1);
    expect(noBase.doc.errors.map((e) => e.code)).toEqual(["base-url-unknown"]);
    expect(readdirSync(dir).sort()).toEqual(["old.json", "openapi.json"]);
  });
});

describe("fetch --json", () => {
  it("reports the saved path, the URL, the SHA-256 and the size", async () => {
    const server = await serveFiles({ "/openapi.json": DOCUMENT });
    const dir = tempDir();
    const url = `${server.origin}/openapi.json`;
    const { code, doc } = await json(["fetch", url, PRIVATE], dir);
    expect(code).toBe(0);
    expect(doc).toEqual({
      ok: true,
      command: "fetch",
      path: join(dir, "openapi.json"),
      url,
      sha256: sha256(DOCUMENT),
      bytes: Buffer.byteLength(DOCUMENT),
      api: { title: "Json Test", version: "1.0.0", format: "OpenAPI 3.1" },
      operations: 4,
      warnings: [],
      errors: [],
    });
    expect(readFileSync(join(dir, "openapi.json"), "utf8")).toBe(DOCUMENT);

    const again = await json(["fetch", url, PRIVATE], dir);
    expect(again.code).toBe(1);
    expect(again.doc.errors.map((e) => e.code)).toEqual(["file-exists"]);
  });

  it("gives the reason a download or a document failed as a code", async () => {
    const server = await serveFiles({ "/not-openapi.json": '{"hello":1}' });
    const dir = tempDir();
    const missing = await json(
      ["fetch", `${server.origin}/missing.json`, PRIVATE],
      dir,
    );
    expect(missing.code).toBe(1);
    expect(missing.doc).toEqual({
      ok: false,
      command: "fetch",
      warnings: [],
      errors: [expect.objectContaining({ code: "http-status" })],
    });
    const invalid = await json(
      ["fetch", `${server.origin}/not-openapi.json`, PRIVATE],
      dir,
    );
    expect(invalid.doc.errors.map((e) => e.code)).toEqual([
      "unsupported-version",
    ]);
    const unreachable = await json([
      "fetch",
      `${await closedOrigin()}/openapi.json`,
      PRIVATE,
    ]);
    expect(unreachable.code).toBe(1);
    expect(unreachable.doc.errors.map((e) => e.code)).toEqual(["network"]);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("refresh --json", () => {
  const V2 = document({
    info: { title: "Json Test", version: "2.0.0" },
    paths: {
      "/pets": { get: PATHS["/pets"].get },
      // listOwners moved, createPet and the third were removed.
      "/people": { get: PATHS["/owners"].get },
      "/vets": {
        get: {
          operationId: "listVets",
          responses: { "200": { description: "ok" } },
        },
      },
    },
  });

  function project(url: string | undefined, pinned?: string) {
    const dir = tempDir();
    writeFileSync(join(dir, "openapi.json"), DOCUMENT);
    const config = join(dir, "instant-mcp.yaml");
    writeFileSync(
      config,
      "version: 1\napi:\n  openapi: ./openapi.json\n  baseUrl: https://api.example.com\n" +
        (url === undefined
          ? ""
          : `  source:\n    url: ${url}\n` +
            (pinned === undefined ? "" : `    sha256: ${pinned}\n`)) +
        "operations:\n  listPets:\n  listOwners:\n",
    );
    return { dir, config, openapi: join(dir, "openapi.json") };
  }

  it("says nothing changed when the source is the local file", async () => {
    const server = await serveFiles({ "/openapi.json": DOCUMENT });
    const hash = sha256(DOCUMENT);
    const { config, openapi } = project(`${server.origin}/openapi.json`, hash);
    const { code, doc } = await json(["refresh", "--config", config, PRIVATE]);
    expect(code).toBe(0);
    expect(doc).toEqual({
      ok: true,
      command: "refresh",
      configuration: config,
      source: `${server.origin}/openapi.json`,
      local: openapi,
      changed: false,
      pinChanged: false,
      sha256: { old: hash, new: hash, pinned: hash },
      api: { title: "Json Test", version: "1.0.0", format: "OpenAPI 3.1" },
      operations: { before: 4, after: 4 },
      compared: false,
      added: [],
      removed: [],
      changedOperations: [],
      affected: [],
      written: [],
      warnings: [],
      errors: [],
    });
  });

  it("lists what was added, removed and changed, and writes only with --write", async () => {
    const server = await serveFiles({ "/openapi.json": V2 });
    const old = sha256(DOCUMENT);
    const { config, openapi } = project(`${server.origin}/openapi.json`, old);
    const args = ["refresh", "--config", config, PRIVATE];
    const { code, doc } = await json(args);
    expect(code).toBe(0);
    expect(doc).toMatchObject({
      ok: true,
      changed: true,
      pinChanged: true,
      sha256: { old, new: sha256(V2), pinned: old },
      api: { version: "2.0.0" },
      operations: { before: 4, after: 3 },
      compared: true,
      added: [{ operationId: "listVets", method: "GET", path: "/vets" }],
      removed: [
        { operationId: "createPet", method: "POST", path: "/pets" },
        {
          operationId: "pets/show by id",
          method: "GET",
          path: "/pets/{petId}",
        },
      ],
      changedOperations: [
        {
          operationId: "listOwners",
          before: { method: "GET", path: "/owners" },
          after: { method: "GET", path: "/people" },
        },
      ],
      affected: [{ operationId: "listOwners", effect: "changed" }],
      written: [],
    });
    expect(readFileSync(openapi, "utf8")).toBe(DOCUMENT);

    const written = await json([...args, "--write"]);
    expect(written.code).toBe(0);
    expect(written.doc["written"]).toEqual([openapi, config]);
    expect(readFileSync(openapi, "utf8")).toBe(V2);
    expect(readFileSync(config, "utf8")).toContain(`sha256: ${sha256(V2)}`);
  });

  it("gives a code when there is nothing to download, the download fails, or the configuration is invalid", async () => {
    const noSource = project(undefined);
    const first = await json(["refresh", "--config", noSource.config]);
    expect(first.code).toBe(1);
    expect(first.doc.errors.map((e) => e.code)).toEqual(["no-source-url"]);

    const gone = project(`${await closedOrigin()}/openapi.json`);
    const second = await json(["refresh", "--config", gone.config, PRIVATE]);
    expect(second.code).toBe(1);
    expect(second.doc.errors.map((e) => e.code)).toEqual(["network"]);

    const dir = tempDir();
    writeFileSync(join(dir, "bad.yaml"), "version: 2\n");
    const third = await json(["refresh", "--config", join(dir, "bad.yaml")]);
    expect(third.code).toBe(1);
    expect(third.doc.errors.length).toBeGreaterThan(0);
    for (const error of third.doc.errors) {
      expect(error.code).toBe("invalid-config");
      expect(typeof error["path"]).toBe("string");
    }
  });
});

describe("validate --json", () => {
  function project(operations: string) {
    const dir = tempDir();
    writeFileSync(join(dir, "openapi.json"), DOCUMENT);
    const config = join(dir, "instant-mcp.yaml");
    writeFileSync(
      config,
      `version: 1\napi:\n  openapi: ./openapi.json\n  baseUrl: https://api.example.com\noperations:\n${operations}`,
    );
    return config;
  }

  it("has the shared fields beside the ones it always had", async () => {
    const config = project("  listPets:\n  createPet:\n");
    const { code, doc, io } = await json([
      "validate",
      "--config",
      config,
      "--max-tool-tokens",
      "1",
    ]);
    expect(code).toBe(0);
    expect(doc).toMatchObject({
      ok: true,
      command: "validate",
      configuration: config,
      upstream: "https://api.example.com",
      tools: [{ name: "listPets", access: "read" }],
      toolList: { overLimit: true },
      notExposed: [{ operationId: "createPet", reason: "write-not-allowed" }],
      errors: [],
    });
    // What stderr says as a sentence, the document says with a code.
    expect(doc.warnings.map((w) => w.code)).toEqual(["tool-list-too-large"]);
    expect(io.err).toContain(doc.warnings[0]?.message);
  });

  it("answers an invalid configuration, a missing operation and a missing document with codes", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "bad.yaml"), "version: 2\n");
    const invalid = await json(["validate", "-c", join(dir, "bad.yaml")]);
    expect(invalid.code).toBe(1);
    expect(invalid.doc).toMatchObject({ ok: false, command: "validate" });
    expect(new Set(invalid.doc.errors.map((e) => e.code))).toEqual(
      new Set(["invalid-config"]),
    );
    expect(invalid.doc.errors.map((e) => e["path"])).toContain("version");
    expect(invalid.io.err).toContain("Invalid configuration");

    const unknown = await json(["validate", "-c", project("  nope:\n")]);
    expect(unknown.code).toBe(1);
    expect(unknown.doc.errors.map((e) => e.code)).toEqual(["invalid-catalog"]);

    const config = project("  listPets:\n");
    rmSync(join(config, "..", "openapi.json"));
    const missing = await json(["validate", "-c", config]);
    expect(missing.code).toBe(1);
    expect(missing.doc.errors.map((e) => e.code)).toEqual(["file-not-found"]);
  });
});

describe("arguments that are wrong, with --json", () => {
  it.each([
    ["a missing argument", ["init"], "init"],
    ["a missing --config", ["refresh"], "refresh"],
    [
      "an option of another command",
      ["fetch", "https://x.example/a.json", "--write"],
      "fetch",
    ],
    [
      "a number out of range",
      ["operations", "a.json", "--max-document-bytes", "0"],
      "operations",
    ],
    ["an unknown option", ["validate", "--nope"], undefined],
    ["an unknown command", ["frobnicate"], undefined],
  ])(
    "answers %s with one document and exit status 2",
    async (_name, args, command) => {
      const { code, doc, io } = await json(args);
      expect(code).toBe(2);
      expect(doc).toEqual({
        ok: false,
        ...(command !== undefined && { command }),
        warnings: [],
        errors: [{ code: "usage", message: expect.any(String) as string }],
      });
      expect(io.err).toContain(doc.errors[0]?.message);
      expect((await text(args)).code).toBe(2);
    },
  );

  it.each([
    [
      "init",
      [
        "init",
        "openapi.json",
        "--base-url",
        "https://api.example.com",
        "--out",
        "a\0b",
      ],
    ],
    [
      "init --dry-run",
      [
        "init",
        "openapi.json",
        "--base-url",
        "https://api.example.com",
        "--out",
        "a\0b",
        "--dry-run",
      ],
    ],
    [
      "fetch",
      ["fetch", "https://api.example.com/openapi.json", "--out", "a\0b.json"],
    ],
  ])(
    "%s answers an output path the file system refuses with a document, not an exception",
    async (_name, args) => {
      // A path no file system call accepts stands in for one below a directory
      // that cannot be entered: both fail the first look at the destination
      // with something other than "not found".
      const dir = tempDir();
      writeFileSync(join(dir, "openapi.json"), DOCUMENT);
      const { code, doc, io } = await json(args, dir);
      expect(code).toBe(1);
      expect(doc.errors.map((e) => e.code)).toEqual(["write-failed"]);
      expect(io.err).toContain(doc.errors[0]?.message.split(" (")[0]);
      expect((await text(args, dir)).code).toBe(1);
      expect(readdirSync(dir)).toEqual(["openapi.json"]);
    },
  );

  it.skipIf(!CAN_DENY_ACCESS)(
    "answers an output directory below one that cannot be entered",
    async () => {
      const dir = tempDir();
      writeFileSync(join(dir, "openapi.json"), DOCUMENT);
      mkdirSync(join(dir, "closed"));
      chmodSync(join(dir, "closed"), 0o000);
      try {
        const init = [
          "init",
          "openapi.json",
          "--base-url",
          "https://api.example.com",
          "--out",
          join("closed", "sub"),
        ];
        for (const args of [
          init,
          [...init, "--dry-run"],
          [
            "fetch",
            "https://api.example.com/openapi.json",
            "--out",
            join("closed", "sub", "a.json"),
          ],
        ]) {
          const { code, doc } = await json(args, dir);
          expect(code).toBe(1);
          expect(doc.errors.map((e) => e.code)).toEqual(["write-failed"]);
          expect(doc.errors[0]?.message).toContain("EACCES");
        }
      } finally {
        chmodSync(join(dir, "closed"), 0o755);
      }
    },
  );

  it("still prints one document when a command throws something it does not expect", async () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, "openapi.json"),
      document({
        paths: {
          ...PATHS,
          "/unnamed": { get: { responses: { "200": { description: "ok" } } } },
        },
      }),
    );
    // The stream fails once, in the middle of the command.
    const failing = (args: string[]) => {
      const io = capture();
      let thrown = false;
      const stderr = io.stderr;
      io.stderr = (t: string) => {
        if (!thrown) {
          thrown = true;
          throw new Error("stream closed");
        }
        stderr(t);
      };
      return { io, done: run(args, io, { env: {}, cwd: dir }) };
    };
    const withJson = failing(["operations", "openapi.json", "--json"]);
    expect(await withJson.done).toBe(1);
    const doc = JSON.parse(withJson.io.out) as Document;
    matchesSchema(doc);
    expect(matchesSchema.errors ?? []).toEqual([]);
    expect(doc).toEqual({
      ok: false,
      command: "operations",
      warnings: [],
      errors: [
        {
          code: "unexpected-error",
          message: "unexpected error: stream closed",
        },
      ],
    });
    expect(withJson.io.err).toBe(
      "instant-mcp operations: unexpected error: stream closed\n",
    );
    // Without --json it reaches the caller, as before.
    const without = failing(["operations", "openapi.json"]);
    await expect(without.done).rejects.toThrow("stream closed");
    expect(without.io.out).toBe("");
  });

  it("prints help, not a document, with --help", async () => {
    const io = capture();
    expect(await run(["operations", "--json", "--help"], io)).toBe(0);
    expect(io.out).toContain("Usage: instant-mcp operations");
  });

  it("leaves stats --json, which is not in this format, as it was", async () => {
    const io = capture();
    expect(await run(["stats", "--json", "--config", "x.yaml"], io)).toBe(2);
    expect(io.out).toBe("");
  });
});
