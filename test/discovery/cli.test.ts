// A Discovery document through `fetch`, `refresh`, `init`, `validate` and
// `serve --api`, against a local HTTP server. Google sends the same content
// with its members in another order on each request; the server here does
// the same, and the pin must not move.
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { run, type CliIo } from "../../src/cli/run.js";
import { canonicalDocumentBytes } from "../../src/openapi/canonical.js";
import { startServer, type TestServer } from "../executor/helpers.js";

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (t: string) => void (io.out += t),
    stderr: (t: string) => void (io.err += t),
  };
  return io;
}

const sha256 = (data: string | Uint8Array) =>
  createHash("sha256").update(data).digest("hex");

const FIXTURE = readFileSync(
  join(import.meta.dirname, "fixtures", "small.discovery.json"),
  "utf8",
);
const DOCUMENT = JSON.parse(FIXTURE) as Record<string, unknown>;
/** The canonical bytes of the fixture, as they are saved. */
const CANONICAL = Buffer.from(canonicalDocumentBytes(DOCUMENT, 256)).toString(
  "utf8",
);

/** The same value with the members of every object in reverse order. */
function reversed(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reversed);
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).reverse())
    out[key] = reversed((value as Record<string, unknown>)[key]);
  return out;
}

/** As Google sends it: indented, in some order. */
const AS_SENT = JSON.stringify(DOCUMENT, null, 2);
const SHUFFLED = JSON.stringify(reversed(DOCUMENT));
const PATH = "/discovery/v1/apis/small/v1/rest";

const dirs: string[] = [];
const servers: TestServer[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-discovery-"));
  dirs.push(dir);
  return dir;
}

/** A server whose document can be swapped between requests. */
async function serveDiscovery(initial: string) {
  const state = { body: initial };
  const server = await startServer((req, res) => {
    if (req.url !== PATH) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end("{}");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(state.body);
  });
  servers.push(server);
  return { server, state, url: `${server.origin}${PATH}` };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("the canonical form", () => {
  it("is not the bytes as sent, and does not depend on their order", () => {
    expect(AS_SENT).not.toBe(CANONICAL);
    expect(CANONICAL.endsWith("}\n")).toBe(true);
    expect(CANONICAL).toContain('\n  "auth": {\n');
    expect(
      Buffer.from(canonicalDocumentBytes(reversed(DOCUMENT), 256)).toString(
        "utf8",
      ),
    ).toBe(CANONICAL);
  });
});

describe("fetch", () => {
  it("saves the canonical form under the API's name and pins its hash", async () => {
    const { url, state } = await serveDiscovery(AS_SENT);
    const cwd = tempDir();
    const io = capture();
    expect(
      await run(["fetch", url, "--allow-private-network"], io, { cwd }),
    ).toBe(0);
    const saved = join(cwd, "small.discovery.json");
    expect(readFileSync(saved, "utf8")).toBe(CANONICAL);
    expect(io.out).toContain(`SHA-256: ${sha256(CANONICAL)}`);
    expect(io.out).toContain("API: Small API v1");
    expect(io.out).toContain("Operations: 7");

    // The same content in another order saves the same bytes.
    state.body = SHUFFLED;
    const again = capture();
    expect(
      await run(["fetch", url, "--allow-private-network", "--force"], again, {
        cwd,
      }),
    ).toBe(0);
    expect(readFileSync(saved, "utf8")).toBe(CANONICAL);
    expect(again.out).toContain(`SHA-256: ${sha256(CANONICAL)}`);
  });
});

function project(url: string, document: string, sha?: string) {
  const dir = tempDir();
  const file = join(dir, "small.discovery.json");
  writeFileSync(file, document);
  const config = join(dir, "instant-mcp.yaml");
  writeFileSync(
    config,
    `version: 1
api:
  openapi: ./small.discovery.json
  baseUrl: https://small.example.com
  source:
    url: ${url}
${sha === undefined ? "" : `    sha256: ${sha}\n`}operations:
  small.projects.topics.list:
credentials:
  type: bearer
  env: SMALL_TOKEN
`,
  );
  return { dir, file, config };
}

describe("refresh", () => {
  it("reports no change when only the order of members changed", async () => {
    const { url } = await serveDiscovery(SHUFFLED);
    const { config, file } = project(url, CANONICAL, sha256(CANONICAL));
    const io = capture();
    expect(
      await run(["refresh", "--config", config, "--allow-private-network"], io),
    ).toBe(0);
    expect(io.out).toContain("No change: the local file matches the source.");
    expect(readFileSync(file, "utf8")).toBe(CANONICAL);
  });

  it("reports a new revision as a change of no operation, and writes it canonical", async () => {
    const next = { ...DOCUMENT, revision: "20261213" };
    const { url } = await serveDiscovery(JSON.stringify(reversed(next)));
    const { config, file } = project(url, CANONICAL, sha256(CANONICAL));
    const expected = Buffer.from(canonicalDocumentBytes(next, 256)).toString(
      "utf8",
    );
    const io = capture();
    expect(
      await run(
        ["refresh", "--config", config, "--allow-private-network", "--json"],
        io,
      ),
    ).toBe(0);
    const report = JSON.parse(io.out) as {
      changed: boolean;
      sha256: { new: string };
      added: unknown[];
      removed: unknown[];
      changedOperations: unknown[];
    };
    expect(report.changed).toBe(true);
    expect(report.sha256.new).toBe(sha256(expected));
    expect(report.added).toEqual([]);
    expect(report.removed).toEqual([]);
    expect(report.changedOperations).toEqual([]);

    const write = capture();
    expect(
      await run(
        ["refresh", "--config", config, "--allow-private-network", "--write"],
        write,
      ),
    ).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(expected);
    expect(readFileSync(config, "utf8")).toContain(
      `sha256: ${sha256(expected)}`,
    );
  });

  it("rewrites a document saved by hand in canonical form", async () => {
    const { url } = await serveDiscovery(AS_SENT);
    const { config, file } = project(url, AS_SENT, sha256(AS_SENT));
    // Saved by hand, it loads: the hash is over the file's own bytes.
    const check = capture();
    expect(
      await run(["validate", "--config", config], check, {
        env: { SMALL_TOKEN: "t" },
      }),
    ).toBe(0);
    expect(check.out).toContain("Tools (1):");

    const io = capture();
    expect(
      await run(
        ["refresh", "--config", config, "--allow-private-network", "--write"],
        io,
      ),
    ).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(CANONICAL);
    const after = capture();
    expect(
      await run(["validate", "--config", config], after, {
        env: { SMALL_TOKEN: "t" },
      }),
    ).toBe(0);
  });
});

describe("init", () => {
  it("writes a configuration and a canonical document that validate accepts", async () => {
    const { url } = await serveDiscovery(AS_SENT);
    const dir = tempDir();
    const io = capture();
    expect(
      await run(["init", url, "--allow-private-network", "--out", dir], io, {
        env: {},
      }),
    ).toBe(0);
    expect(readFileSync(join(dir, "small.discovery.json"), "utf8")).toBe(
      CANONICAL,
    );
    const config = parseYaml(
      readFileSync(join(dir, "instant-mcp.yaml"), "utf8"),
    ) as {
      api: {
        openapi: string;
        baseUrl: string;
        source: { url: string; sha256: string };
      };
      operations: Record<string, unknown>;
      credentials?: unknown;
    };
    expect(config.api.openapi).toBe("./small.discovery.json");
    expect(config.api.baseUrl).toBe("https://small.example.com");
    expect(config.api.source).toEqual({ url, sha256: sha256(CANONICAL) });
    // Reads only: GET methods. A POST that reads is not chosen.
    expect(Object.keys(config.operations).sort()).toEqual([
      "small.ping",
      "small.projects.objects.get",
      "small.projects.topics.get",
      "small.projects.topics.list",
    ]);
    // An OAuth 2.0 token is the operator's to get: written as a comment.
    expect(config.credentials).toBeUndefined();
    expect(readFileSync(join(dir, "instant-mcp.yaml"), "utf8")).toContain(
      "# The document asks for a credential: google_oauth2 (OAuth 2.0).",
    );
    expect(io.out).toContain("Description format: Google Discovery");

    const check = capture();
    expect(
      await run(
        ["validate", "--config", join(dir, "instant-mcp.yaml")],
        check,
        { env: {} },
      ),
    ).toBe(0);
  });
});

describe("serve --api", () => {
  it("saves the canonical form, pinned by its hash", async () => {
    const { url } = await serveDiscovery(SHUFFLED);
    const cwd = tempDir();
    const io = capture();
    const code = await run(
      ["serve", "--api", url, "--allow-private-network", "--print-config"],
      io,
      {
        env: { INSTANT_MCP_CACHE_DIR: tempDir() },
        cwd,
        downloadTimeoutMs: 2_000,
      },
    );
    expect(io.err).toContain("description saved to");
    expect(code).toBe(0);
    const config = parseYaml(io.out) as {
      api: { openapi: string; source: { sha256: string } };
    };
    expect(readFileSync(config.api.openapi, "utf8")).toBe(CANONICAL);
    expect(config.api.source.sha256).toBe(sha256(CANONICAL));
  });
});

describe("loadApiDescription", () => {
  it("hashes a downloaded Discovery document in canonical form, as fetch pins it", async () => {
    const { loadApiDescription } = await import("../../src/index.js");
    const { url } = await serveDiscovery(SHUFFLED);
    const description = await loadApiDescription(url, {
      allowPrivateNetwork: true,
      sha256: sha256(CANONICAL),
    });
    expect(description.format).toBe("Google Discovery");
    expect(description.operations).toHaveLength(7);
  });
});
