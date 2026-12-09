// Presets: `instant-mcp presets` and `instant-mcp init <name>` (see
// specs/027-presets). Nothing here needs outside network access: a preset's
// configuration is copied into a temporary presets directory with its
// description's address replaced by a local HTTP server's.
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
import { Ajv } from "ajv";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { run, type CliIo } from "../src/cli/run.js";
import { parseConfig } from "../src/config/index.js";
import {
  defaultPresetsDir,
  listPresets,
  PRESET_NAME,
  presetDescription,
  readPreset,
} from "../src/presets/index.js";
import {
  startServer,
  type Recorded,
  type TestServer,
} from "./executor/helpers.js";

const ROOT = resolve(__dirname, "..");
const PRESETS = join(ROOT, "presets");
const NWS_DESCRIPTION = readFileSync(
  join(ROOT, "examples/nws/openapi.json"),
  "utf8",
);
const SECRET = "s3cret-token-value";

const matchesSchema = new Ajv({
  strict: true,
  strictRequired: false,
  allowUnionTypes: true,
  allErrors: true,
}).compile(
  JSON.parse(
    readFileSync(join(ROOT, "schema/cli-output.v1.schema.json"), "utf8"),
  ) as object,
);

const sha256 = (data: string) =>
  createHash("sha256").update(data).digest("hex");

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
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-presets-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** Serves `files` by path; everything else is 404. */
async function serveFiles(files: Record<string, string>): Promise<TestServer> {
  const server = await startServer((req: Recorded, res: ServerResponse) => {
    const body = files[req.url];
    if (body === undefined) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end('{"error":"not found"}');
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(body);
  });
  servers.push(server);
  return server;
}

/** The text of a shipped preset's configuration. */
const shipped = (name: string) =>
  readFileSync(join(PRESETS, name, "instant-mcp.yaml"), "utf8");

/** The one `url:` line of a preset's `api.source`. */
const SOURCE_URL = /^( {4}url: ).*$/m;

/**
 * A presets directory with one preset: the shipped preset's configuration,
 * with only the address of its description changed to `url`.
 */
function presetsDirWith(
  name: string,
  url: string,
  edit: (text: string) => string = (text) => text,
): { dir: string; text: string } {
  const dir = tempDir();
  const original = shipped(name);
  expect(original).toMatch(SOURCE_URL);
  const text = edit(original.replace(SOURCE_URL, `$1${url}`));
  mkdirSync(join(dir, name));
  writeFileSync(join(dir, name, "instant-mcp.yaml"), text);
  writeFileSync(join(dir, name, "README.md"), `# ${name}\n`);
  return { dir, text };
}

interface GitHubOp {
  id: string;
  method: string;
  path: string;
}

/** The operations the github preset allowlists, as GitHub describes them. */
const GITHUB_READS: GitHubOp[] = [
  { id: "repos/get", method: "get", path: "/repos/{owner}/{repo}" },
  {
    id: "issues/list-for-repo",
    method: "get",
    path: "/repos/{owner}/{repo}/issues",
  },
  {
    id: "issues/get",
    method: "get",
    path: "/repos/{owner}/{repo}/issues/{issue_number}",
  },
  {
    id: "issues/list-comments",
    method: "get",
    path: "/repos/{owner}/{repo}/issues/{issue_number}/comments",
  },
  { id: "pulls/list", method: "get", path: "/repos/{owner}/{repo}/pulls" },
  {
    id: "pulls/get",
    method: "get",
    path: "/repos/{owner}/{repo}/pulls/{pull_number}",
  },
  {
    id: "pulls/list-files",
    method: "get",
    path: "/repos/{owner}/{repo}/pulls/{pull_number}/files",
  },
  {
    id: "search/issues-and-pull-requests",
    method: "get",
    path: "/search/issues",
  },
];

/** Operations of GitHub's that the preset leaves out: a read and two writes. */
const GITHUB_OTHERS: GitHubOp[] = [
  { id: "repos/list-branches", method: "get", path: "/repos/{o}/{r}/branches" },
  { id: "issues/create", method: "post", path: "/repos/{owner}/{repo}/issues" },
  { id: "repos/delete", method: "delete", path: "/repos/{owner}/{repo}" },
];

/** A small stand-in for GitHub's description, with the same operationIds. */
function githubDocument(ops: GitHubOp[]): string {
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
      ...(parameters.length > 0 && { parameters }),
      responses: { "200": { description: "ok" } },
    };
  }
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "GitHub v3 REST API", version: "1.1.4" },
    servers: [{ url: "https://api.github.com" }],
    paths,
  });
}

async function cli(
  args: string[],
  deps: { presetsDir?: string; cwd?: string; env?: Record<string, string> },
) {
  const io = capture();
  const code = await run(args, io, { env: {}, ...deps });
  return { code, io };
}

interface Document {
  ok: boolean;
  command?: string;
  errors: { code: string; message: string }[];
  warnings: { code: string; message: string }[];
  [field: string]: unknown;
}

function documentOf(out: string): Document {
  const doc = JSON.parse(out) as Document;
  expect(matchesSchema(doc), JSON.stringify(matchesSchema.errors)).toBe(true);
  return doc;
}

/** The tool lines `validate` prints: name, read or write, method. */
function toolLines(out: string): string[] {
  return out
    .split("\n")
    .filter((line) => /^ {2}\S+ +(read|write) +[A-Z]+ /.test(line))
    .map((line) => line.trim().split(/\s+/).slice(0, 3).join(" "));
}

describe("the presets in the package", () => {
  const presets = listPresets(defaultPresetsDir());

  it("are nws and github", () => {
    expect(presets.map((p) => p.name)).toEqual(["github", "nws"]);
  });

  it("are a configuration and a README each, and no OpenAPI description", () => {
    for (const name of readdirSync(PRESETS)) {
      expect(name).toMatch(PRESET_NAME);
      expect(readdirSync(join(PRESETS, name)).sort()).toEqual([
        "README.md",
        "instant-mcp.yaml",
      ]);
    }
  });

  it.each(presets)(
    "$name states a description, pins an https source, and allowlists reads only",
    (preset) => {
      expect(presetDescription(preset.configText)).toBe(preset.description);
      expect(preset.description).not.toBe(preset.name);
      expect(preset.description.length).toBeLessThanOrEqual(100);

      const raw = parseYaml(preset.configText) as {
        api: { openapi: string };
        operations: Record<string, unknown>;
      };
      // A file next to the configuration, which is where init saves it.
      expect(raw.api.openapi).toMatch(/^\.\/[A-Za-z0-9._-]+\.(json|ya?ml)$/);

      const config = parseConfig(raw, {
        source: join(tempDir(), "instant-mcp.yaml"),
        env: {},
        requireCredentialEnv: false,
      });
      expect(config.api.source?.url).toMatch(/^https:\/\//);
      expect(config.api.source?.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(config.api.baseUrl).toMatch(/^https:\/\//);
      expect(config.http.allowPrivateNetwork).toBe(false);
      expect(config.operations.size).toBeGreaterThan(0);
      // A preset enables no write and no cache: an operator adds those.
      for (const [id, policy] of config.operations) {
        expect(policy.allowWrite, id).toBe(false);
      }
      // The README says who checked it, and when.
      expect(readFileSync(preset.readmePath, "utf8")).toMatch(
        /^Last verified: \d{4}-\d{2}-\d{2}, /m,
      );
    },
  );

  it("nws is pinned to the description committed in examples/nws, with the same allowlist", () => {
    const preset = parseYaml(shipped("nws")) as {
      api: { source: { url: string; sha256: string } };
      operations: Record<string, unknown>;
    };
    const example = parseYaml(
      readFileSync(join(ROOT, "examples/nws/instant-mcp.yaml"), "utf8"),
    ) as typeof preset;
    expect(preset.api.source).toEqual(example.api.source);
    expect(preset.api.source.sha256).toBe(sha256(NWS_DESCRIPTION));
    expect(Object.keys(preset.operations)).toEqual(
      Object.keys(example.operations),
    );
  });

  it("github allowlists the operations the test's stand-in description has as reads", () => {
    const preset = parseYaml(shipped("github")) as {
      operations: Record<string, unknown>;
      credentials: Record<string, string>;
    };
    expect(Object.keys(preset.operations)).toEqual(
      GITHUB_READS.map((op) => op.id),
    );
    expect(preset.credentials).toEqual({ type: "bearer", env: "GITHUB_TOKEN" });
  });

  it("a name that could leave the presets directory is not looked up", () => {
    for (const name of ["../examples/nws", "nws/..", ".", "", "NWS", "a b"]) {
      expect(readPreset(PRESETS, name), name).toBeUndefined();
    }
  });
});

describe("presets", () => {
  it("lists both presets with a one-line description", async () => {
    const { code, io } = await cli(["presets"], {});
    expect(code).toBe(0);
    expect(io.err).toBe("");
    expect(io.out).toMatch(/^Presets \(2\):$/m);
    expect(io.out).toMatch(/^ {2}github {2}GitHub REST API: /m);
    expect(io.out).toMatch(/^ {2}nws {5}US National Weather Service API: /m);
    expect(io.out).toContain("instant-mcp init <name> --out <dir>");
  });

  it("with --json prints the list as a document", async () => {
    const { code, io } = await cli(["presets", "--json"], {});
    expect(code).toBe(0);
    const doc = documentOf(io.out);
    expect(doc.ok).toBe(true);
    expect(doc.command).toBe("presets");
    expect(
      (doc["presets"] as { name: string; description: string }[]).map(
        (p) => p.name,
      ),
    ).toEqual(["github", "nws"]);
  });

  it("takes no argument and has help", async () => {
    expect((await cli(["presets", "nws"], {})).code).toBe(2);
    const help = await cli(["presets", "--help"], {});
    expect(help.code).toBe(0);
    expect(help.io.out).toContain("Usage: instant-mcp presets");
  });

  it("says so when the installation has none", async () => {
    const { code, io } = await cli(["presets"], {
      presetsDir: join(tempDir(), "missing"),
    });
    expect(code).toBe(0);
    expect(io.out).toBe("This installation has no presets.\n");
  });
});

describe("init <name>", () => {
  it("nws: writes the preset's configuration unchanged, and validate accepts it with no edits", async () => {
    const server = await serveFiles({ "/openapi.json": NWS_DESCRIPTION });
    const { dir: presetsDir, text } = presetsDirWith(
      "nws",
      `${server.origin}/openapi.json`,
    );
    const out = join(tempDir(), "weather");

    const { code, io } = await cli(
      ["init", "nws", "--out", out, "--allow-private-network"],
      { presetsDir },
    );
    expect(io.err).toBe("");
    expect(code).toBe(0);
    // The file is the preset's, byte for byte, and the description is the
    // one it was checked against.
    expect(readFileSync(join(out, "instant-mcp.yaml"), "utf8")).toBe(text);
    expect(readFileSync(join(out, "openapi.json"), "utf8")).toBe(
      NWS_DESCRIPTION,
    );
    expect(io.out).toContain("Preset: nws (");
    expect(io.out).toContain(
      "This is the description the preset was checked against.",
    );
    expect(io.out).not.toContain("Warning");
    expect(io.out).toContain("Credentials: none");
    expect(io.out).toContain("Tools (3):");
    expect(io.out).toContain(
      `claude mcp add nws -- npx -y instant-mcp serve --config`,
    );
    expect(io.out).toContain(join(presetsDir, "nws", "README.md"));
    // One request, for the description. The API itself is not called.
    expect(server.requests.map((r) => r.url)).toEqual(["/openapi.json"]);

    const validated = await cli(
      ["validate", "--config", join(out, "instant-mcp.yaml")],
      {},
    );
    expect(validated.io.err).toBe("");
    expect(validated.code).toBe(0);
    expect(toolLines(validated.io.out)).toEqual([
      "alerts_active_area read GET",
      "gridpoint_forecast read GET",
      "point read GET",
    ]);
  });

  it("github: with GITHUB_TOKEN set, validate accepts it and it exposes only the curated reads", async () => {
    const body = githubDocument([...GITHUB_READS, ...GITHUB_OTHERS]);
    const server = await serveFiles({ "/api.github.com.json": body });
    const { dir: presetsDir } = presetsDirWith(
      "github",
      `${server.origin}/api.github.com.json`,
    );
    const out = tempDir();

    // init needs no token, and reads none.
    const { code, io } = await cli(
      ["init", "github", "--out", out, "--allow-private-network"],
      { presetsDir, env: { GITHUB_TOKEN: SECRET } },
    );
    expect(code).toBe(0);
    expect(io.out + io.err).not.toContain(SECRET);
    expect(io.out).toContain(
      "Credentials: bearer token from the environment variable GITHUB_TOKEN",
    );
    expect(io.out).toContain("Set GITHUB_TOKEN in the environment");
    expect(io.out).toContain("Tools (8):");
    const written = readFileSync(join(out, "instant-mcp.yaml"), "utf8");
    expect(written).not.toContain(SECRET);
    expect(readFileSync(join(out, "api.github.com.json"), "utf8")).toBe(body);

    const config = join(out, "instant-mcp.yaml");
    const validated = await cli(["validate", "--config", config], {
      env: { GITHUB_TOKEN: SECRET },
    });
    expect(validated.code).toBe(0);
    expect(validated.io.out + validated.io.err).not.toContain(SECRET);
    expect(toolLines(validated.io.out)).toEqual(
      GITHUB_READS.map((op) => `${op.id.replace("/", "_")} read GET`).sort(),
    );
    // Nothing the preset left out is a tool: not the other read, not a write.
    for (const other of GITHUB_OTHERS) {
      expect(validated.io.out).not.toMatch(
        new RegExp(`^  ${other.id.replace("/", "_")} `, "m"),
      );
    }

    // Without the token the configuration is refused, as any is.
    const unset = await cli(["validate", "--config", config], {});
    expect(unset.code).toBe(1);
    expect(unset.io.err).toContain("GITHUB_TOKEN is not set");
  });

  it("warns and pins the downloaded description when it is not the one the preset was checked against", async () => {
    const body = githubDocument([...GITHUB_READS, ...GITHUB_OTHERS]);
    const server = await serveFiles({ "/api.github.com.json": body });
    const { dir: presetsDir, text } = presetsDirWith(
      "github",
      `${server.origin}/api.github.com.json`,
    );
    const pinned = /sha256: ([0-9a-f]{64})/.exec(text)?.[1] ?? "";
    expect(pinned).not.toBe(sha256(body));
    const out = tempDir();

    const { code, io } = await cli(
      ["init", "github", "--out", out, "--allow-private-network", "--json"],
      { presetsDir },
    );
    expect(code).toBe(0);
    const doc = documentOf(io.out);
    expect(doc.ok).toBe(true);
    expect(doc["preset"]).toEqual({
      name: "github",
      description: readPreset(presetsDir, "github")?.description,
      verified: false,
      verifiedSha256: pinned,
    });
    expect(doc.warnings.map((w) => w.code)).toEqual([
      "preset-description-changed",
    ]);
    expect(doc["selection"]).toBe("preset");
    expect(doc["baseUrl"]).toBe("https://api.github.com");
    expect(doc["baseUrlFrom"]).toBe("preset");
    expect(doc["credential"]).toEqual({
      state: "written",
      env: "GITHUB_TOKEN",
      type: "bearer",
    });
    expect(
      (doc["selected"] as { operationId: string }[]).map((s) => s.operationId),
    ).toEqual(GITHUB_READS.map((op) => op.id));
    expect(
      (doc["notSelected"] as { operationId: string; reason: string }[])
        .map((op) => `${op.operationId} ${op.reason}`)
        .sort(),
    ).toEqual([
      "issues/create write",
      "repos/delete write",
      "repos/list-branches not-chosen",
    ]);

    // The file differs from the preset's in the hash alone, comments kept.
    const written = readFileSync(join(out, "instant-mcp.yaml"), "utf8");
    expect(written).toBe(text.replace(pinned, sha256(body)));
    expect(doc["configuration"]).toBe(written);
    expect((doc["document"] as { sha256: string }).sha256).toBe(sha256(body));

    // For a person, the same thing in words.
    const again = await cli(
      ["init", "github", "--out", tempDir(), "--allow-private-network"],
      { presetsDir },
    );
    expect(again.code).toBe(0);
    expect(again.io.out).toContain(
      "Warning: this is a newer description than the one the preset was checked against",
    );
    expect(again.io.out).toContain(pinned);
  });

  it("stops, writing nothing, when the description no longer has an allowlisted operation", async () => {
    const body = githubDocument(
      [...GITHUB_READS, ...GITHUB_OTHERS].filter((op) => op.id !== "pulls/get"),
    );
    const server = await serveFiles({ "/api.github.com.json": body });
    const { dir: presetsDir } = presetsDirWith(
      "github",
      `${server.origin}/api.github.com.json`,
    );
    const out = join(tempDir(), "new");

    const { code, io } = await cli(
      ["init", "github", "--out", out, "--allow-private-network", "--json"],
      { presetsDir },
    );
    expect(code).toBe(1);
    const doc = documentOf(io.out);
    expect(doc.errors.map((e) => e.code)).toEqual(["preset-out-of-date"]);
    expect(doc.errors[0]?.message).toContain("pulls/get");
    expect(io.err).toContain("Nothing was written");
    expect(existsSync(out)).toBe(false);
  });

  it("stops, writing nothing, when an allowlisted read has become a write", async () => {
    const body = githubDocument(
      GITHUB_READS.map((op) =>
        op.id === "repos/get" ? { ...op, method: "delete" } : op,
      ),
    );
    const server = await serveFiles({ "/api.github.com.json": body });
    const { dir: presetsDir } = presetsDirWith(
      "github",
      `${server.origin}/api.github.com.json`,
    );
    const out = tempDir();

    const { code, io } = await cli(
      ["init", "github", "--out", out, "--allow-private-network"],
      { presetsDir },
    );
    expect(code).toBe(1);
    expect(io.err).toContain("preset 'github' allowlists");
    expect(io.err).toContain('operation "repos/get" is not allowed');
    expect(io.err).toContain("Nothing was written");
    expect(io.out).toBe("");
    expect(readdirSync(out)).toEqual([]);
  });

  it("writes a larger --max-document-bytes into the configuration when the description needs it", async () => {
    // Larger than the preset's limit, as an upstream description can grow.
    const limitOf = (text: string) =>
      (parseYaml(text) as { api: { maxDocumentBytes?: number } }).api
        .maxDocumentBytes;
    const padded = (ops: GitHubOp[], bytes: number) => {
      const doc = JSON.parse(githubDocument(ops)) as { info: object };
      doc.info = { ...doc.info, description: "x".repeat(bytes) };
      return JSON.stringify(doc);
    };
    const cases: [string, string, string, (text: string) => string][] = [
      // A preset that states a limit: the number is replaced where it is.
      [
        "github",
        "/api.github.com.json",
        padded(GITHUB_READS, 4096),
        (text) =>
          text.replace("maxDocumentBytes: 20971520", "maxDocumentBytes: 2048"),
      ],
    ];
    for (const [name, path, body, edit] of cases) {
      const server = await serveFiles({ [path]: body });
      const { dir: presetsDir, text } = presetsDirWith(
        name,
        `${server.origin}${path}`,
        edit,
      );
      expect(limitOf(text)).toBe(2048);
      const args = (out: string, ...more: string[]) => [
        "init",
        name,
        "--out",
        out,
        "--allow-private-network",
        ...more,
      ];

      // Without the option the preset's own limit holds, and nothing is written.
      const refused = tempDir();
      const small = await cli(args(refused, "--json"), { presetsDir });
      expect(small.code).toBe(1);
      expect(documentOf(small.io.out).errors.map((e) => e.code)).toEqual([
        "too-large",
      ]);
      expect(readdirSync(refused)).toEqual([]);

      const out = tempDir();
      const { code, io } = await cli(
        args(out, "--max-document-bytes", "65536", "--json"),
        { presetsDir },
      );
      expect(code).toBe(0);
      const doc = documentOf(io.out);
      expect(doc.warnings.map((w) => w.code)).toEqual([
        "preset-description-changed",
        "preset-document-limit-raised",
      ]);
      const written = readFileSync(join(out, "instant-mcp.yaml"), "utf8");
      expect(doc["configuration"]).toBe(written);
      expect(limitOf(written)).toBe(65536);
      // Nothing else changed but the hash: the comments are where they were.
      const pinned = /sha256: ([0-9a-f]{64})/.exec(text)?.[1] ?? "";
      expect(written).toBe(
        text
          .replace(pinned, sha256(body))
          .replace("maxDocumentBytes: 2048", "maxDocumentBytes: 65536"),
      );

      // The configuration it reported as usable is: validate loads the
      // description with the limit in the file, and no option.
      const validated = await cli(
        ["validate", "--config", join(out, "instant-mcp.yaml")],
        { env: { GITHUB_TOKEN: SECRET } },
      );
      expect(validated.io.err).toBe("");
      expect(validated.code).toBe(0);
      expect(validated.io.out).toContain("Tools (8):");
    }
  });

  it("adds api.maxDocumentBytes to a preset that states none, and leaves a file alone when the option was not needed", async () => {
    const big = JSON.stringify({
      ...(JSON.parse(NWS_DESCRIPTION) as object),
      "x-padding": "x".repeat(6 * 1024 * 1024),
    });
    const server = await serveFiles({
      "/openapi.json": NWS_DESCRIPTION,
      "/big.json": big,
    });

    // The description fits the preset's limit: the option changes nothing.
    const same = presetsDirWith("nws", `${server.origin}/openapi.json`);
    let out = tempDir();
    let result = await cli(
      [
        "init",
        "nws",
        "--out",
        out,
        "--allow-private-network",
        "--max-document-bytes",
        "33554432",
      ],
      { presetsDir: same.dir },
    );
    expect(result.code).toBe(0);
    expect(readFileSync(join(out, "instant-mcp.yaml"), "utf8")).toBe(same.text);

    // It does not fit the default limit, and the preset states none.
    const grown = presetsDirWith("nws", `${server.origin}/big.json`);
    out = tempDir();
    result = await cli(
      [
        "init",
        "nws",
        "--out",
        out,
        "--allow-private-network",
        "--max-document-bytes",
        "33554432",
      ],
      { presetsDir: grown.dir },
    );
    expect(result.code).toBe(0);
    expect(result.io.out).toContain(
      "sets api.maxDocumentBytes to 33554432 (from --max-document-bytes).",
    );
    const written = readFileSync(join(out, "instant-mcp.yaml"), "utf8");
    expect(
      (parseYaml(written) as { api: { maxDocumentBytes?: number } }).api
        .maxDocumentBytes,
    ).toBe(33554432);
    const validated = await cli(
      ["validate", "--config", join(out, "instant-mcp.yaml")],
      {},
    );
    expect(validated.io.err).toBe("");
    expect(validated.code).toBe(0);
    expect(validated.io.out).toContain("Tools (3):");
  });

  it("downloads by the rules of fetch: plain http and loopback are refused without --allow-private-network", async () => {
    const server = await serveFiles({ "/openapi.json": NWS_DESCRIPTION });
    const { dir: presetsDir } = presetsDirWith(
      "nws",
      `${server.origin}/openapi.json`,
    );
    const out = tempDir();

    const { code, io } = await cli(["init", "nws", "--out", out, "--json"], {
      presetsDir,
    });
    expect(code).toBe(1);
    expect(documentOf(io.out).errors.map((e) => e.code)).toEqual([
      "insecure-url",
    ]);
    expect(server.requests).toEqual([]);
    expect(readdirSync(out)).toEqual([]);
  });

  it("gives the reason a download failed as a code, and writes nothing", async () => {
    const server = await serveFiles({});
    const { dir: presetsDir } = presetsDirWith(
      "nws",
      `${server.origin}/openapi.json`,
    );
    const out = tempDir();

    const { code, io } = await cli(
      ["init", "nws", "--out", out, "--allow-private-network", "--json"],
      { presetsDir },
    );
    expect(code).toBe(1);
    expect(documentOf(io.out).errors.map((e) => e.code)).toEqual([
      "http-status",
    ]);
    expect(readdirSync(out)).toEqual([]);
  });

  it("does not replace a file without --force, and replaces both with it", async () => {
    const server = await serveFiles({ "/openapi.json": NWS_DESCRIPTION });
    const { dir: presetsDir, text } = presetsDirWith(
      "nws",
      `${server.origin}/openapi.json`,
    );
    const args = (out: string, ...more: string[]) => [
      "init",
      "nws",
      "--out",
      out,
      "--allow-private-network",
      ...more,
    ];

    // A configuration is in the way: nothing is downloaded.
    const first = tempDir();
    writeFileSync(join(first, "instant-mcp.yaml"), "mine\n");
    let result = await cli(args(first), { presetsDir });
    expect(result.code).toBe(1);
    expect(result.io.err).toContain("already exists; pass --force");
    expect(readFileSync(join(first, "instant-mcp.yaml"), "utf8")).toBe(
      "mine\n",
    );
    expect(server.requests).toEqual([]);

    // A description is in the way.
    const second = tempDir();
    writeFileSync(join(second, "openapi.json"), "mine\n");
    result = await cli(args(second), { presetsDir });
    expect(result.code).toBe(1);
    expect(result.io.err).toContain("openapi.json already exists");
    expect(readdirSync(second)).toEqual(["openapi.json"]);
    expect(server.requests).toEqual([]);

    result = await cli(args(second, "--force"), { presetsDir });
    expect(result.code).toBe(0);
    expect(readFileSync(join(second, "openapi.json"), "utf8")).toBe(
      NWS_DESCRIPTION,
    );
    expect(readFileSync(join(second, "instant-mcp.yaml"), "utf8")).toBe(text);
  });

  it("with --dry-run writes nothing and prints the configuration", async () => {
    const server = await serveFiles({ "/openapi.json": NWS_DESCRIPTION });
    const { dir: presetsDir, text } = presetsDirWith(
      "nws",
      `${server.origin}/openapi.json`,
    );
    const out = tempDir();

    const { code, io } = await cli(
      ["init", "nws", "--out", out, "--allow-private-network", "--dry-run"],
      { presetsDir },
    );
    expect(code).toBe(0);
    expect(readdirSync(out)).toEqual([]);
    expect(io.out).toContain("Nothing was written (--dry-run)");
    expect(io.out).toContain(text.trimEnd());

    const json = await cli(
      [
        "init",
        "nws",
        "--out",
        out,
        "--allow-private-network",
        "--dry-run",
        "--json",
      ],
      { presetsDir },
    );
    const doc = documentOf(json.io.out);
    expect(doc["dryRun"]).toBe(true);
    expect((doc["preset"] as { verified: boolean }).verified).toBe(true);
    expect(doc.warnings).toEqual([]);
    expect(doc["credential"]).toEqual({ state: "none" });
    expect(doc["files"]).toEqual([
      { kind: "description", path: join(out, "openapi.json"), written: false },
      {
        kind: "configuration",
        path: join(out, "instant-mcp.yaml"),
        written: false,
      },
    ]);
    expect(readdirSync(out)).toEqual([]);
  });

  it("refuses the options whose answer is in the preset", async () => {
    for (const option of [
      ["--operations", "point"],
      ["--tag", "x"],
      ["--max-operations", "3"],
      ["--base-url", "https://example.com"],
      ["--token-env", "OTHER_TOKEN"],
      ["--keychain", "instant-mcp/nws"],
    ]) {
      const out = tempDir();
      const { code, io } = await cli(["init", "nws", "--out", out, ...option], {
        presetsDir: PRESETS,
      });
      expect(code, option[0]).toBe(2);
      expect(io.err).toContain(`${option[0]} is not used with a preset`);
      expect(readdirSync(out)).toEqual([]);
    }
  });

  it("lists the presets for a name that is no preset and no file", async () => {
    const cwd = tempDir();
    const { code, io } = await cli(["init", "weather"], { cwd });
    expect(code).toBe(1);
    expect(io.err).toContain(
      "'weather' is not a preset, and no file has that name.",
    );
    expect(io.err).toMatch(/^ {2}github {2}/m);
    expect(io.err).toMatch(/^ {2}nws {5}/m);
    expect(readdirSync(cwd)).toEqual([]);

    const json = await cli(["init", "weather", "--json"], { cwd });
    expect(json.code).toBe(1);
    const doc = documentOf(json.io.out);
    expect(doc.command).toBe("init");
    expect(doc.errors.map((e) => e.code)).toEqual(["unknown-preset"]);
  });

  it("reads a file that has a preset's name as a file, as before", async () => {
    const cwd = tempDir();
    writeFileSync(
      join(cwd, "nws"),
      JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Mine", version: "1" },
        servers: [{ url: "https://mine.example.com" }],
        paths: {
          "/things": {
            get: {
              operationId: "listThings",
              responses: { "200": { description: "ok" } },
            },
          },
        },
      }),
    );
    const { code, io } = await cli(["init", "nws", "--out", "out"], { cwd });
    expect(code).toBe(0);
    expect(io.out).not.toContain("Preset:");
    expect(io.out).toContain("Base URL: https://mine.example.com");
    expect(
      readFileSync(join(cwd, "out", "instant-mcp.yaml"), "utf8"),
    ).toContain("listThings");
  });

  it("refuses a preset that enables private addresses, names no source, or saves outside the directory", async () => {
    const server = await serveFiles({ "/openapi.json": NWS_DESCRIPTION });
    const url = `${server.origin}/openapi.json`;
    const broken: [string, (text: string) => string][] = [
      [
        "does not say where",
        (text) =>
          text.replace(/^ {2}source:\n {4}url: .*\n {4}sha256: .*\n/m, ""),
      ],
      ["does not say where", (text) => text.replace(/^ {4}sha256: .*\n/m, "")],
      [
        "not a file next to the configuration",
        (text) => text.replace("./openapi.json", "../openapi.json"),
      ],
      [
        "Invalid configuration",
        (text) => text.replace("version: 1", "version: 7"),
      ],
    ];
    for (const [why, edit] of broken) {
      const { dir: presetsDir } = presetsDirWith("nws", url, edit);
      const parent = tempDir();
      const out = join(parent, "out");
      const { code, io } = await cli(
        ["init", "nws", "--out", out, "--allow-private-network", "--json"],
        { presetsDir },
      );
      expect(code, why).toBe(1);
      const doc = documentOf(io.out);
      expect(doc.errors.map((e) => e.code)).toEqual(["invalid-preset"]);
      expect(doc.errors[0]?.message).toContain(why);
      expect(readdirSync(parent)).toEqual([]);
    }
    expect(server.requests).toEqual([]);
  });
});
