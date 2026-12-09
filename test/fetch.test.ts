// `fetch`, `refresh`, and the api.source.sha256 pin, against a local HTTP
// server. Nothing here needs outside network access.
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAN_DENY_ACCESS } from "./helpers/permissions.js";
import { afterEach, describe, expect, it } from "vitest";
import { run, type CliIo } from "../src/cli/run.js";
import {
  startServer,
  type Recorded,
  type TestServer,
} from "./executor/helpers.js";

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (t: string) => void (io.out += t),
    stderr: (t: string) => void (io.err += t),
  };
  return io;
}

const sha256 = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");

interface Op {
  id: string;
  method: string;
  path: string;
}

function document(ops: Op[], version = "1.0.0"): string {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of ops) {
    (paths[op.path] ??= {})[op.method] = {
      operationId: op.id,
      responses: { "200": { description: "ok" } },
    };
  }
  return JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Fetch Test", version },
    paths,
  });
}

const V1 = document([
  { id: "listPets", method: "get", path: "/pets" },
  { id: "getPet", method: "get", path: "/pets/one" },
  { id: "countPets", method: "get", path: "/pets/count" },
]);
// getPet moved, countPets removed, listOwners added.
const V2 = document(
  [
    { id: "listPets", method: "get", path: "/pets" },
    { id: "getPet", method: "post", path: "/pets/lookup" },
    { id: "listOwners", method: "get", path: "/owners" },
  ],
  "2.0.0",
);

const dirs: string[] = [];
const servers: TestServer[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-fetch-"));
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

/** A server whose /openapi.json body can be swapped between requests. */
async function serveDocument(initial: string) {
  const state = { body: initial };
  const server = await serve((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(state.body);
  });
  return { server, state, url: `${server.origin}/openapi.json` };
}

function writeProject(options: {
  document?: string;
  url?: string;
  sha256?: string;
  operations?: string[];
  extra?: string;
}): { dir: string; config: string; openapi: string } {
  const dir = tempDir();
  const openapi = join(dir, "openapi.json");
  if (options.document !== undefined) writeFileSync(openapi, options.document);
  const source =
    options.url === undefined
      ? ""
      : `  source:\n    url: ${options.url}\n` +
        (options.sha256 === undefined ? "" : `    sha256: ${options.sha256}\n`);
  const config = join(dir, "instant-mcp.yaml");
  writeFileSync(
    config,
    `# kept comment
version: 1
api:
  openapi: ./openapi.json # the description
${source}  baseUrl: https://api.example.com
operations:
${(options.operations ?? ["listPets"]).map((id) => `  ${id}:\n`).join("")}${options.extra ?? ""}`,
  );
  return { dir, config, openapi };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("fetch", () => {
  it("saves a document that validate accepts and prints its SHA-256", async () => {
    const { url, server } = await serveDocument(V1);
    const { dir, config, openapi } = writeProject({});
    const io = capture();
    expect(
      await run(
        ["fetch", url, "--out", openapi, "--allow-private-network"],
        io,
        { env: { TOKEN: "s3cret" } },
      ),
    ).toBe(0);
    expect(readFileSync(openapi, "utf8")).toBe(V1);
    expect(io.out).toContain(`Saved: ${openapi} (${V1.length} bytes)`);
    expect(io.out).toContain("API: Fetch Test 1.0.0");
    expect(io.out).toContain("Operations: 3");
    expect(io.out).toContain(`SHA-256: ${sha256(V1)}`);
    expect(io.out).toContain(`    sha256: ${sha256(V1)}`);
    // No temporary files are left behind.
    expect(readdirSync(dir).sort()).toEqual([
      "instant-mcp.yaml",
      "openapi.json",
    ]);

    // No credentials of any kind are sent.
    const headers = server.requests[0]?.headers ?? {};
    expect(headers["authorization"]).toBeUndefined();
    expect(headers["cookie"]).toBeUndefined();
    expect(headers["user-agent"]).toMatch(/^instant-mcp\//);

    const check = capture();
    expect(await run(["validate", "--config", config], check)).toBe(0);
    expect(check.out).toContain("Tools (1):");
  });

  it("prints a source URL the configuration accepts when the URL has a fragment", async () => {
    const { url } = await serveDocument(V1);
    const { config, openapi } = writeProject({});
    const io = capture();
    expect(
      await run(
        ["fetch", `${url}#/paths`, "--out", openapi, "--allow-private-network"],
        io,
      ),
    ).toBe(0);
    expect(io.out).toContain(`    url: "${url}"\n`);
    expect(io.out).not.toContain("#/paths");

    // Paste the printed block into the configuration: it must validate.
    const block = /^ {2}source:\n {4}url: .*\n {4}sha256: .*\n/m.exec(io.out);
    expect(block).not.toBeNull();
    writeFileSync(
      config,
      readFileSync(config, "utf8").replace(
        "  baseUrl:",
        `${block?.[0] ?? ""}  baseUrl:`,
      ),
    );
    const check = capture();
    expect(await run(["validate", "--config", config], check)).toBe(0);
    expect(check.err).toBe("");
  });

  it("names the file after the URL when --out is not given", async () => {
    const { url } = await serveDocument(V1);
    const cwd = tempDir();
    const io = capture();
    expect(
      await run(["fetch", url, "--allow-private-network"], io, { cwd }),
    ).toBe(0);
    expect(readFileSync(join(cwd, "openapi.json"), "utf8")).toBe(V1);
  });

  it("picks openapi.yaml for a YAML body at a URL without an extension", async () => {
    const yaml =
      "openapi: 3.0.3\ninfo:\n  title: Y\n  version: '1'\npaths: {}\n";
    const server = await serve((_req, res) => res.end(yaml));
    const cwd = tempDir();
    const io = capture();
    expect(
      await run(
        ["fetch", `${server.origin}/v1/spec`, "--allow-private-network"],
        io,
        { cwd },
      ),
    ).toBe(0);
    expect(readFileSync(join(cwd, "openapi.yaml"), "utf8")).toBe(yaml);
  });

  it("refuses plain http without --allow-private-network", async () => {
    const { url, server } = await serveDocument(V1);
    const out = join(tempDir(), "openapi.json");
    const io = capture();
    expect(await run(["fetch", url, "--out", out], io)).toBe(1);
    expect(io.err).toContain("must use https");
    expect(server.requests).toHaveLength(0);
    expect(existsSync(out)).toBe(false);
  });

  it.each([
    "https://127.0.0.1:9/openapi.json",
    "https://localhost:9/openapi.json",
    "https://169.254.169.254/openapi.json",
    "https://[::1]:9/openapi.json",
  ])("refuses the private or loopback address %s", async (url) => {
    const out = join(tempDir(), "openapi.json");
    const io = capture();
    expect(await run(["fetch", url, "--out", out], io)).toBe(1);
    expect(io.err).toContain("--allow-private-network");
    expect(io.err).toMatch(/private, loopback/);
    expect(existsSync(out)).toBe(false);
  });

  it("rejects a document over the size cap without downloading all of it", async () => {
    let sent = 0;
    let closed = false;
    // An endless body: the command can only return if it stops reading.
    const server = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      const chunk = Buffer.alloc(1024, 0x20);
      const pump = () => {
        while (!closed && res.write(chunk)) sent += chunk.byteLength;
        sent += chunk.byteLength;
      };
      res.on("drain", pump);
      res.on("close", () => (closed = true));
      pump();
    });
    const out = join(tempDir(), "openapi.json");
    const io = capture();
    expect(
      await run(
        [
          "fetch",
          `${server.origin}/openapi.json`,
          "--out",
          out,
          "--allow-private-network",
          "--max-document-bytes",
          "4096",
        ],
        io,
      ),
    ).toBe(1);
    expect(io.err).toContain("larger than the 4096-byte limit");
    expect(existsSync(out)).toBe(false);
    expect(sent).toBeLessThan(16 * 1024 * 1024);
  });

  it("saves nothing when the download is not an OpenAPI document", async () => {
    const server = await serve((_req, res) => res.end('{"hello":"world"}'));
    const out = join(tempDir(), "openapi.json");
    const io = capture();
    expect(
      await run(
        [
          "fetch",
          `${server.origin}/x.json`,
          "-o",
          out,
          "--allow-private-network",
        ],
        io,
      ),
    ).toBe(1);
    expect(io.err).toContain("does not load, so nothing was saved");
    expect(existsSync(out)).toBe(false);
  });

  it("reports an HTTP error status", async () => {
    const server = await serve((_req, res) => {
      res.writeHead(404);
      res.end("no");
    });
    const io = capture();
    expect(
      await run(
        [
          "fetch",
          `${server.origin}/openapi.json?token=abc`,
          "-o",
          join(tempDir(), "o.json"),
          "--allow-private-network",
        ],
        io,
      ),
    ).toBe(1);
    expect(io.err).toContain("answered HTTP 404");
    expect(io.err).not.toContain("token=abc");
  });

  it("does not replace an existing file without --force", async () => {
    const { url, server } = await serveDocument(V2);
    const out = join(tempDir(), "openapi.json");
    writeFileSync(out, V1);
    const io = capture();
    expect(
      await run(["fetch", url, "--out", out, "--allow-private-network"], io),
    ).toBe(1);
    expect(io.err).toContain("already exists");
    expect(server.requests).toHaveLength(0);
    expect(readFileSync(out, "utf8")).toBe(V1);

    expect(
      await run(
        ["fetch", url, "--out", out, "--allow-private-network", "--force"],
        capture(),
      ),
    ).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(V2);
  });

  it("follows redirects up to the limit and refuses a non-http target", async () => {
    const server = await serve((req, res) => {
      if (req.url === "/start") {
        res.writeHead(302, { location: "/openapi.json" });
        res.end();
      } else if (req.url === "/loop") {
        res.writeHead(302, { location: "/loop" });
        res.end();
      } else if (req.url === "/file") {
        res.writeHead(302, { location: "file:///etc/passwd" });
        res.end();
      } else {
        res.end(V1);
      }
    });
    const dir = tempDir();
    const fetch = (path: string, io: CliIo) =>
      run(
        [
          "fetch",
          `${server.origin}${path}`,
          "--out",
          join(dir, "openapi.json"),
          "--allow-private-network",
          "--force",
        ],
        io,
      );

    expect(await fetch("/start", capture())).toBe(0);
    expect(readFileSync(join(dir, "openapi.json"), "utf8")).toBe(V1);

    const loop = capture();
    expect(await fetch("/loop", loop)).toBe(1);
    expect(loop.err).toContain("more than 5 redirects");

    const file = capture();
    expect(await fetch("/file", file)).toBe(1);
    expect(file.err).toContain("redirected to a URL that is not allowed");
  });

  it("needs a URL and rejects options of other commands", async () => {
    const io = capture();
    expect(await run(["fetch"], io)).toBe(2);
    expect(io.err).toContain("<url> is required");
    const other = capture();
    expect(
      await run(["fetch", "https://x.test/a.json", "--write"], other),
    ).toBe(2);
    expect(other.err).toContain("option --write is not valid here");
    const serveIo = capture();
    expect(await run(["serve", "--config", "x.yaml", "--force"], serveIo)).toBe(
      2,
    );
  });
});

describe("api.source.sha256", () => {
  it.each(["validate", "serve"])(
    "%s stops when one byte of the local file changed",
    async (command) => {
      const expected = sha256(V1);
      const { config, openapi } = writeProject({
        document: V1,
        url: "https://api.example.com/openapi.json",
        sha256: expected,
      });
      const ok = capture();
      expect(await run(["validate", "--config", config], ok)).toBe(0);

      const changed = V1.replace("Fetch Test", "Fetch Tesu");
      expect(changed.length).toBe(V1.length);
      writeFileSync(openapi, changed);
      const io = capture();
      expect(
        await run([command, "--config", config], io, {
          transport: () => {
            throw new Error("serve must not start");
          },
        }),
      ).toBe(1);
      expect(io.err).toContain("api.source.sha256");
      expect(io.err).toContain(`expected ${expected}`);
      expect(io.err).toContain(`actual ${sha256(changed)}`);
      expect(io.out).toBe("");
    },
  );

  it("does not contact api.source.url when validating", async () => {
    const { url, server } = await serveDocument(V2);
    const { config } = writeProject({ document: V1, url, sha256: sha256(V1) });
    expect(await run(["validate", "--config", config], capture())).toBe(0);
    expect(server.requests).toHaveLength(0);
  });
});

describe("refresh", () => {
  it("reports no change and writes nothing when the source is unchanged", async () => {
    const { url } = await serveDocument(V1);
    const { config, openapi, dir } = writeProject({
      document: V1,
      url,
      sha256: sha256(V1),
    });
    const before = readFileSync(config, "utf8");
    for (const flags of [[], ["--write"]]) {
      const io = capture();
      expect(
        await run(
          ["refresh", "--config", config, "--allow-private-network", ...flags],
          io,
        ),
      ).toBe(0);
      expect(io.out).toContain("No change");
      expect(io.out).not.toContain("Wrote");
    }
    expect(readFileSync(config, "utf8")).toBe(before);
    expect(readFileSync(openapi, "utf8")).toBe(V1);
    expect(readdirSync(dir).sort()).toEqual([
      "instant-mcp.yaml",
      "openapi.json",
    ]);
  });

  it("lists the differences and writes only with --write", async () => {
    const { url, state } = await serveDocument(V1);
    const { config, openapi } = writeProject({
      document: V1,
      url,
      sha256: sha256(V1),
      operations: ["listPets", "getPet", "countPets"],
    });
    const before = readFileSync(config, "utf8");
    state.body = V2;

    const io = capture();
    expect(
      await run(["refresh", "--config", config, "--allow-private-network"], io),
    ).toBe(0);
    expect(io.out).toContain(`SHA-256: ${sha256(V1)} -> ${sha256(V2)}`);
    expect(io.out).toContain("Operations: 3 -> 3");
    expect(io.out).toMatch(/Added \(1\):\n {2}listOwners {2}GET \/owners/);
    expect(io.out).toMatch(
      /Removed \(1\):\n {2}countPets {2}GET \/pets\/count/,
    );
    expect(io.out).toMatch(
      /Changed method or path \(1\):\n {2}getPet {2}GET \/pets\/one -> POST \/pets\/lookup/,
    );
    expect(io.out).toMatch(
      /Allowlisted operations affected \(2\):\n {2}getPet {2}GET \/pets\/one -> POST \/pets\/lookup\n {2}countPets {2}removed/,
    );
    expect(io.out).toContain("Nothing was written");
    expect(readFileSync(openapi, "utf8")).toBe(V1);
    expect(readFileSync(config, "utf8")).toBe(before);

    const written = capture();
    expect(
      await run(
        ["refresh", "--config", config, "--allow-private-network", "--write"],
        written,
      ),
    ).toBe(0);
    expect(written.out).toContain(`Wrote ${openapi}`);
    expect(readFileSync(openapi, "utf8")).toBe(V2);
    const after = readFileSync(config, "utf8");
    expect(after).toBe(before.replace(sha256(V1), sha256(V2)));
    expect(after).toContain("# kept comment");
  });

  it("leaves a configuration that validates when no allowlisted operation is affected", async () => {
    const { url, state } = await serveDocument(V1);
    const { config } = writeProject({ document: V1, url, sha256: sha256(V1) });
    state.body = V2;
    const io = capture();
    expect(
      await run(
        ["refresh", "-c", config, "--allow-private-network", "--write"],
        io,
      ),
    ).toBe(0);
    expect(io.out).toContain("Allowlisted operations affected: none");
    expect(await run(["validate", "--config", config], capture())).toBe(0);
  });

  it("records a missing hash with --write and downloads a missing file", async () => {
    const { url } = await serveDocument(V1);
    const { config, openapi } = writeProject({ url });
    const io = capture();
    expect(
      await run(
        ["refresh", "--config", config, "--allow-private-network", "--write"],
        io,
      ),
    ).toBe(0);
    expect(readFileSync(openapi, "utf8")).toBe(V1);
    expect(readFileSync(config, "utf8")).toContain(`sha256: ${sha256(V1)}`);
    expect(await run(["validate", "--config", config], capture())).toBe(0);
  });

  it("changes nothing when the new document does not load", async () => {
    const { url, state } = await serveDocument(V1);
    const { config, openapi } = writeProject({
      document: V1,
      url,
      sha256: sha256(V1),
    });
    state.body = "<html>moved</html>";
    const io = capture();
    expect(
      await run(
        ["refresh", "--config", config, "--allow-private-network", "--write"],
        io,
      ),
    ).toBe(1);
    expect(io.err).toContain("does not load, so nothing was changed");
    expect(readFileSync(openapi, "utf8")).toBe(V1);
  });

  it.skipIf(!CAN_DENY_ACCESS)(
    "leaves the document and its pin alone when the configuration cannot be written",
    async () => {
      const { url, state } = await serveDocument(V1);
      // The document lives in another, writable directory.
      const documents = tempDir();
      const openapi = join(documents, "openapi.json");
      writeFileSync(openapi, V1);
      const { dir, config } = writeProject({ url, sha256: sha256(V1) });
      writeFileSync(
        config,
        readFileSync(config, "utf8").replace(
          "./openapi.json",
          JSON.stringify(openapi),
        ),
      );
      const before = readFileSync(config, "utf8");
      state.body = V2;

      chmodSync(dir, 0o555);
      const io = capture();
      try {
        expect(
          await run(
            ["refresh", "-c", config, "--allow-private-network", "--write"],
            io,
          ),
        ).toBe(1);
      } finally {
        chmodSync(dir, 0o755);
      }
      expect(io.err).toContain("nothing was changed");
      expect(readFileSync(openapi, "utf8")).toBe(V1);
      expect(readFileSync(config, "utf8")).toBe(before);
      expect(readdirSync(documents)).toEqual(["openapi.json"]);
      expect(await run(["validate", "--config", config], capture())).toBe(0);
    },
  );

  it.skipIf(process.platform === "win32")(
    "keeps the permissions of the files it replaces",
    async () => {
      const mode = (path: string) => statSync(path).mode & 0o777;
      const { url, state } = await serveDocument(V1);
      const { config, openapi } = writeProject({
        document: V1,
        url,
        sha256: sha256(V1),
      });
      chmodSync(config, 0o600);
      chmodSync(openapi, 0o640);
      state.body = V2;
      expect(
        await run(
          ["refresh", "-c", config, "--allow-private-network", "--write"],
          capture(),
        ),
      ).toBe(0);
      expect(readFileSync(openapi, "utf8")).toBe(V2);
      expect(readFileSync(config, "utf8")).toContain(sha256(V2));
      expect(mode(config)).toBe(0o600);
      expect(mode(openapi)).toBe(0o640);

      // fetch --force replaces a file the same way.
      state.body = V1;
      chmodSync(openapi, 0o600);
      expect(
        await run(
          ["fetch", url, "-o", openapi, "--allow-private-network", "--force"],
          capture(),
        ),
      ).toBe(0);
      expect(readFileSync(openapi, "utf8")).toBe(V1);
      expect(mode(openapi)).toBe(0o600);
    },
  );

  it("refuses a private source address without --allow-private-network", async () => {
    const { config } = writeProject({
      document: V1,
      url: "https://127.0.0.1:9/openapi.json",
    });
    const io = capture();
    expect(await run(["refresh", "--config", config], io)).toBe(1);
    expect(io.err).toContain("--allow-private-network");
  });

  it("needs api.source.url", async () => {
    const { config } = writeProject({ document: V1 });
    const io = capture();
    expect(await run(["refresh", "--config", config], io)).toBe(1);
    expect(io.err).toContain("api.source.url is not set");
  });

  it("does not need the upstream credential", async () => {
    const { url } = await serveDocument(V1);
    const { config } = writeProject({
      document: V1,
      url,
      sha256: sha256(V1),
      extra: "credentials:\n  type: bearer\n  env: REFRESH_TEST_TOKEN\n",
    });
    const io = capture();
    expect(
      await run(
        ["refresh", "--config", config, "--allow-private-network"],
        io,
        {
          env: {},
        },
      ),
    ).toBe(0);
    expect(io.out).toContain("No change");
  });
});
