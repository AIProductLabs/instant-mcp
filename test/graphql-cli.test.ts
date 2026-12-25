// A GraphQL endpoint as the upstream, through the commands (#228):
// `init --graphql`, `operations --graphql`, `validate` offline, `refresh`,
// what is refused, and the library. The endpoint is a local test server.
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run, type CliDeps, type CliIo } from "../src/cli/run.js";
import {
  buildCatalog,
  CatalogError,
  createRuntime,
  loadConfig,
  loadGraphqlOperations,
  OpenApiLoadError,
} from "../src/index.js";
import { sha256Hex } from "../src/openapi/index.js";
import {
  startGraphqlUpstream,
  type TestGraphqlUpstream,
} from "./helpers/graphql-upstream.js";

const FIXTURES = join(import.meta.dirname, "fixtures", "graphql");
const SDL = readFileSync(join(FIXTURES, "schema.graphql"), "utf8");
const OPERATIONS = readFileSync(join(FIXTURES, "operations.graphql"), "utf8");

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (text: string) => {
      io.out += text;
    },
    stderr: (text: string) => {
      io.err += text;
    },
  };
  return io;
}

const dirs: string[] = [];
const upstreams: TestGraphqlUpstream[] = [];
afterEach(async () => {
  for (const upstream of upstreams.splice(0)) await upstream.close();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-graphql-"));
  dirs.push(dir);
  return dir;
}

async function upstream(
  options: Partial<Parameters<typeof startGraphqlUpstream>[0]> = {},
): Promise<TestGraphqlUpstream> {
  const started = await startGraphqlUpstream({ sdl: SDL, ...options });
  upstreams.push(started);
  return started;
}

async function cli(args: readonly string[], deps: CliDeps = {}) {
  const io = capture();
  const status = await run(args, io, { env: {}, ...deps });
  return { status, out: io.out, err: io.err };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (text: string) => JSON.parse(text) as Record<string, any>;

/** init against a server, then the operations file and a listed entry. */
async function initialized(
  server: TestGraphqlUpstream,
  operations: string,
  extra: readonly string[] = [],
) {
  const dir = tempDir();
  const made = await cli([
    "init",
    "--graphql",
    server.url,
    "--out",
    dir,
    "--allow-private-network",
    ...extra,
  ]);
  expect(made.status, made.err).toBe(0);
  const config = join(dir, "instant-mcp.yaml");
  writeFileSync(join(dir, "127.0.0.1.graphql"), OPERATIONS);
  writeFileSync(
    config,
    readFileSync(config, "utf8").replace(
      /^operations:\n(?:\s+#.*\n)*/m,
      `operations:\n${operations}\n`,
    ),
  );
  return { dir, config };
}

describe("init --graphql", () => {
  it("writes the snapshot, its pin, an empty document, and lists nothing", async () => {
    const server = await upstream();
    const dir = tempDir();
    const made = await cli([
      "init",
      "--graphql",
      server.url,
      "--out",
      dir,
      "--allow-private-network",
      "--json",
    ]);
    expect(made.status, made.err).toBe(0);
    const out = json(made.out);
    const snapshot = readFileSync(join(dir, "127.0.0.1.schema.graphql"));
    expect(out["snapshot"]["sha256"]).toBe(sha256Hex(snapshot));
    // Sorted by name: the same schema gives the same bytes.
    expect(snapshot.toString().indexOf("scalar DateTime")).toBeLessThan(
      snapshot.toString().indexOf("type Issue "),
    );
    const config = readFileSync(join(dir, "instant-mcp.yaml"), "utf8");
    expect(config).toContain(`url: "${server.url}"`);
    expect(config).toContain('schema: "./127.0.0.1.schema.graphql"');
    expect(config).toContain(`sha256: ${out["snapshot"]["sha256"]}`);
    expect(config).toContain('documents: "./127.0.0.1.graphql"');
    expect(config).toMatch(/^operations:\n {2}# TeamIssues: \{\}/m);
    const document = readFileSync(join(dir, "127.0.0.1.graphql"), "utf8");
    expect(
      document.split("\n").every((l) => l === "" || l.startsWith("#")),
    ).toBe(true);
    // One request: the introspection query, as a POST.
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.method).toBe("POST");
    expect(JSON.parse(server.requests[0]?.body ?? "")).toMatchObject({
      operationName: "IntrospectionQuery",
    });
    // Nothing is listed, so the file is refused until the operator lists one.
    const checked = await cli([
      "validate",
      "--config",
      join(dir, "instant-mcp.yaml"),
    ]);
    expect(checked.status).toBe(1);
    expect(checked.err).toContain("operations");
  });

  it("sends the token to that address only, and writes its name only", async () => {
    const server = await upstream({ token: "s3cret-token" });
    const dir = tempDir();
    const refused = await cli([
      "init",
      "--graphql",
      server.url,
      "--out",
      dir,
      "--allow-private-network",
    ]);
    expect(refused.status).toBe(1);
    expect(refused.err).toContain("401");
    expect(refused.err).toContain("--token-env");
    const made = await cli(
      [
        "init",
        "--graphql",
        server.url,
        "--out",
        dir,
        "--allow-private-network",
        "--token-env",
        "GQL_TOKEN",
      ],
      { env: { GQL_TOKEN: "s3cret-token" } },
    );
    expect(made.status, made.err).toBe(0);
    const config = readFileSync(join(dir, "instant-mcp.yaml"), "utf8");
    expect(config).toContain("env: GQL_TOKEN");
    expect(config).not.toContain("s3cret-token");
  });

  it("downloads a published schema without a credential with --schema-url", async () => {
    const server = await upstream({ token: "s3cret-token" });
    const dir = tempDir();
    const made = await cli(
      [
        "init",
        "--graphql",
        server.url,
        "--schema-url",
        server.schemaUrl,
        "--token-env",
        "GQL_TOKEN",
        "--out",
        dir,
        "--allow-private-network",
      ],
      { env: { GQL_TOKEN: "s3cret-token" } },
    );
    expect(made.status, made.err).toBe(0);
    expect(server.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /schema.graphql",
    ]);
    expect(server.requests[0]?.headers.authorization).toBeUndefined();
    expect(readFileSync(join(dir, "instant-mcp.yaml"), "utf8")).toContain(
      `schemaUrl: "${server.schemaUrl}"`,
    );
  });

  /** The arguments of the `operations` command init printed. */
  const printedOperations = (out: string): string[] => {
    const command = /as a tool first: instant-mcp (operations .*)$/m.exec(out);
    return (command?.[1] ?? "").split(" ");
  };

  it("prints an operations command that runs as it is with --schema-url", async () => {
    const server = await upstream({ token: "s3cret-token" });
    const dir = tempDir();
    const made = await cli([
      "init",
      "--graphql",
      server.url,
      "--schema-url",
      server.schemaUrl,
      "--token-env",
      "GQL_TOKEN",
      "--out",
      dir,
      "--allow-private-network",
      "--max-document-bytes",
      "6000000",
    ]);
    expect(made.status, made.err).toBe(0);
    const printed = printedOperations(made.out);
    expect(printed).toEqual([
      "operations",
      "--graphql",
      server.url,
      "--schema-url",
      server.schemaUrl,
      "--documents",
      join(dir, "127.0.0.1.graphql"),
      "--allow-private-network",
      "--max-document-bytes",
      "6000000",
    ]);
    writeFileSync(join(dir, "127.0.0.1.graphql"), OPERATIONS);
    // No credential is set.
    const listed = await cli(printed);
    expect(listed.status, listed.err).toBe(0);
    expect(server.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /schema.graphql",
      "GET /schema.graphql",
    ]);
  });

  it("prints an operations command that names the token's variable without --schema-url", async () => {
    const server = await upstream({ token: "s3cret-token" });
    const dir = tempDir();
    const deps = { env: { GQL_TOKEN: "s3cret-token" } };
    const made = await cli(
      [
        "init",
        "--graphql",
        server.url,
        "--token-env",
        "GQL_TOKEN",
        "--out",
        dir,
        "--allow-private-network",
      ],
      deps,
    );
    expect(made.status, made.err).toBe(0);
    expect(made.out).not.toContain("s3cret-token");
    writeFileSync(join(dir, "127.0.0.1.graphql"), OPERATIONS);
    const listed = await cli(printedOperations(made.out), deps);
    expect(listed.status, listed.err).toBe(0);
  });

  it("quotes what the shell would split in the operations command", async () => {
    const server = await upstream();
    const dir = join(tempDir(), "my api");
    const made = await cli(
      [
        "init",
        "--graphql",
        server.url,
        "--out",
        dir,
        "--allow-private-network",
      ],
      { platform: "linux" },
    );
    expect(made.status, made.err).toBe(0);
    expect(made.out).toContain(
      `--documents '${join(dir, "127.0.0.1.graphql")}' `,
    );
  });

  it("does not follow a redirect with the credential", async () => {
    const server = await upstream({ redirectTo: "/elsewhere" });
    const made = await cli([
      "init",
      "--graphql",
      server.url,
      "--out",
      tempDir(),
      "--allow-private-network",
      "--json",
    ]);
    expect(made.status).toBe(1);
    expect(json(made.out)["errors"][0]["code"]).toBe("redirect-refused");
    expect(server.requests).toHaveLength(1);
  });

  it("keeps a document that exists, and writes nothing on a dry run", async () => {
    const server = await upstream();
    const dir = tempDir();
    writeFileSync(join(dir, "127.0.0.1.graphql"), OPERATIONS);
    const dry = await cli([
      "init",
      "--graphql",
      server.url,
      "--out",
      dir,
      "--allow-private-network",
      "--dry-run",
    ]);
    expect(dry.status, dry.err).toBe(0);
    expect(existsSync(join(dir, "instant-mcp.yaml"))).toBe(false);
    const made = await cli([
      "init",
      "--graphql",
      server.url,
      "--out",
      dir,
      "--allow-private-network",
    ]);
    expect(made.status, made.err).toBe(0);
    expect(made.out).toContain("already exists and was kept");
    expect(readFileSync(join(dir, "127.0.0.1.graphql"), "utf8")).toBe(
      OPERATIONS,
    );
  });

  it("refuses plain http without the option, and the options of an API", async () => {
    const server = await upstream();
    const plain = await cli([
      "init",
      "--graphql",
      server.url,
      "--out",
      tempDir(),
    ]);
    expect(plain.status).toBe(1);
    expect(plain.err).toContain("--allow-private-network");
    expect(server.requests).toHaveLength(0);
    for (const extra of [
      ["--base-url", "https://x.example.com"],
      ["--operations", "TeamIssues"],
      ["--tag", "x"],
      ["--mcp", "https://mcp.example.com/mcp"],
      ["api.yaml"],
    ]) {
      const refused = await cli(["init", "--graphql", server.url, ...extra]);
      expect(refused.status, extra.join(" ")).toBe(2);
    }
    const lonely = await cli([
      "init",
      "api.yaml",
      "--schema-url",
      server.schemaUrl,
    ]);
    expect(lonely.status).toBe(2);
    expect(lonely.err).toContain("--schema-url is only used with --graphql");
  });
});

describe("validate, for a GraphQL endpoint", () => {
  it("lists the operations the operator listed, from the files, with no request", async () => {
    const server = await upstream();
    const { config } = await initialized(
      server,
      "  TeamIssues: {}\n  Search: { description: Find issues by a word. }\n  CreateIssue: { allowWrite: true }",
    );
    const before = server.requests.length;
    const checked = await cli(["validate", "--config", config, "--json"]);
    expect(checked.status, checked.err).toBe(0);
    expect(server.requests).toHaveLength(before);
    const out = json(checked.out);
    const tools = out["tools"] as Record<string, unknown>[];
    expect(tools.map((t) => t["name"])).toEqual([
      "CreateIssue",
      "Search",
      "TeamIssues",
    ]);
    expect(tools.find((t) => t["name"] === "CreateIssue")).toMatchObject({
      kind: "graphql",
      operationType: "mutation",
      rootFields: ["issueCreate"],
      access: "write",
    });
    // Unlisted ones that cannot be listed are warnings, not errors.
    const warnings = (out["warnings"] as { message: string }[]).map(
      (w) => w.message,
    );
    expect(warnings.join("\n")).toContain('"Broken" cannot be listed');
    expect(warnings.join("\n")).toContain('"Changes" cannot be listed');
    const text = await cli(["validate", "--config", config]);
    expect(text.out).toContain("mutation issueCreate");
  });

  it("keeps a mutation off without allowWrite, and makes a query a write with access", async () => {
    const server = await upstream();
    const { config } = await initialized(
      server,
      "  CreateIssue: {}\n  TeamIssues: { access: write }",
    );
    const checked = await cli(["validate", "--config", config, "--json"]);
    expect(checked.status, checked.err).toBe(0);
    const out = json(checked.out);
    expect(out["tools"]).toEqual([]);
    expect(
      (out["notExposed"] as { operationId: string }[]).map(
        (e) => e.operationId,
      ),
    ).toEqual(["CreateIssue", "TeamIssues"]);
  });

  it("stops on a listed operation that does not validate, naming the rule and the place", async () => {
    const server = await upstream();
    const { config } = await initialized(server, "  Broken: {}");
    const checked = await cli(["validate", "--config", config]);
    expect(checked.status).toBe(1);
    expect(checked.err).toContain('"Broken" cannot be listed');
    expect(checked.err).toMatch(/line \d+, column \d+/);
  });

  it("stops on a listed subscription, and on access: read for a mutation", async () => {
    const server = await upstream();
    const sub = await initialized(server, "  Changes: {}");
    const first = await cli(["validate", "--config", sub.config]);
    expect(first.status).toBe(1);
    expect(first.err).toContain("subscription");
    const read = await initialized(
      server,
      "  CreateIssue: { access: read, allowWrite: true }",
    );
    const second = await cli(["validate", "--config", read.config]);
    expect(second.status).toBe(1);
    expect(second.err).toContain("a mutation is always a write");
  });

  it("stops when the snapshot was edited by hand", async () => {
    const server = await upstream();
    const { dir, config } = await initialized(server, "  TeamIssues: {}");
    writeFileSync(
      join(dir, "127.0.0.1.schema.graphql"),
      `${readFileSync(join(dir, "127.0.0.1.schema.graphql"), "utf8")}\n`,
    );
    const checked = await cli(["validate", "--config", config, "--json"]);
    expect(checked.status).toBe(1);
    expect(json(checked.out)["errors"][0]["code"]).toBe("hash-mismatch");
  });

  it("is not served from the environment, nor with --manage", async () => {
    const server = await upstream();
    const { config } = await initialized(server, "  TeamIssues: {}");
    const managed = await cli(["serve", "--manage", "--config", config]);
    expect(managed.status).toBe(1);
    expect(managed.err).toContain("cannot be served with --manage");
  });
});

describe("a schema that deprecates a field its interface does not (#261)", () => {
  it("is validated, served and called", async () => {
    const schema = (deprecated: string) => `interface Node { id: ID! }
type Project implements Node { id: ID!${deprecated} }
type Query { node: Node project: Project }
`;
    // The endpoint of the test runs the library, which refuses the fault.
    const server = await upstream({
      sdl: schema(""),
      rootValue: { project: { id: "p1" } },
    });
    const dir = tempDir();
    const config = join(dir, "instant-mcp.yaml");
    const sdl = schema(' @deprecated(reason: "Old.")');
    writeFileSync(join(dir, "schema.graphql"), sdl);
    writeFileSync(
      join(dir, "operations.graphql"),
      "query Get { project { id } }\n",
    );
    writeFileSync(
      config,
      `version: 1
api:
  graphql:
    url: ${server.url}
    schema: ./schema.graphql
    documents: ./operations.graphql
    sha256: ${sha256Hex(new TextEncoder().encode(sdl))}
operations:
  Get: {}
http:
  allowPrivateNetwork: true
server:
  transport: http
  port: 0
`,
    );
    const checked = await cli(["validate", "--config", config, "--json"]);
    expect(checked.status, checked.err).toBe(0);
    expect(json(checked.out)["tools"]).toMatchObject([{ name: "Get" }]);

    const io = capture();
    const stop = new AbortController();
    const exit = run(["serve", "--config", config], io, {
      env: {},
      signal: stop.signal,
    });
    try {
      const listening = /over http at (\S+)/;
      await expect
        .poll(() => listening.exec(io.err)?.[1], { timeout: 5_000 })
        .toBeDefined();
      const answer = await fetch(listening.exec(io.err)?.[1] ?? "", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "Get", arguments: {} },
        }),
      });
      expect(await answer.text()).toContain("p1");
      expect(server.requests).toHaveLength(1);
    } finally {
      stop.abort();
    }
    expect(await exit).toBe(0);
  });
});

describe("operations --graphql", () => {
  it("lists each operation of a document with its class and cost, and writes nothing", async () => {
    const server = await upstream();
    const dir = tempDir();
    const documents = join(dir, "ops.graphql");
    writeFileSync(documents, OPERATIONS);
    const listed = await cli([
      "operations",
      "--graphql",
      server.url,
      "--documents",
      documents,
      "--allow-private-network",
      "--json",
    ]);
    expect(listed.status, listed.err).toBe(0);
    const out = json(listed.out);
    const ops = out["operations"] as Record<string, unknown>[];
    expect(
      ops.map((op) => [op["operationId"], op["access"], op["exposable"]]),
    ).toEqual([
      ["Broken", "write", false],
      ["Changes", "write", false],
      ["CreateIssue", "write", true],
      ["DeleteAndChoose", "write", true],
      ["FilteredIssues", "read", true],
      ["Search", "read", true],
      ["TeamIssues", "read", true],
    ]);
    expect(ops.every((op) => op["kind"] === "graphql")).toBe(true);
    expect(out["counts"]).toMatchObject({ operations: 7, unusable: 2 });
  });

  it("lists the root fields without a document", async () => {
    const server = await upstream();
    const listed = await cli([
      "operations",
      "--graphql",
      server.url,
      "--allow-private-network",
    ]);
    expect(listed.status, listed.err).toBe(0);
    expect(listed.out).toContain(
      "Query fields: issues, legacyCount, node, search, team",
    );
    expect(listed.out).toContain(
      "Mutation fields: choose, issueCreate, issueDelete",
    );
    const refused = await cli(["operations", "api.yaml", "--documents", "x"]);
    expect(refused.status).toBe(2);
  });
});

describe("refresh, for a GraphQL endpoint", () => {
  it("finds no change in a schema that is what was pinned", async () => {
    const server = await upstream();
    const { config } = await initialized(server, "  TeamIssues: {}");
    const checked = await cli([
      "refresh",
      "--config",
      config,
      "--allow-private-network",
    ]);
    expect(checked.status, checked.err).toBe(0);
    expect(checked.out).toContain("No change");
  });

  it("names the listed operation and what changed, and writes nothing without --write", async () => {
    const server = await upstream();
    const { dir, config } = await initialized(
      server,
      "  TeamIssues: {}\n  Search: {}\n  CreateIssue: { allowWrite: true }",
    );
    const pinned = readFileSync(join(dir, "127.0.0.1.schema.graphql"));
    server.setSdl(
      SDL.replace("  name: String!\n", "")
        .replace(
          "  identifier: String!\n",
          '  identifier: String! @deprecated(reason: "gone soon")\n',
        )
        .replace(
          "  title: String!\n  kind: Kind = BUG",
          "  title: Int!\n  kind: Kind = BUG",
        ),
    );
    const checked = await cli([
      "refresh",
      "--config",
      config,
      "--allow-private-network",
      "--json",
    ]);
    expect(checked.status, checked.err).toBe(0);
    const out = json(checked.out);
    expect(out["changed"]).toBe(true);
    const ops = out["operations"] as Record<string, unknown>[];
    // TeamIssues selects Team.name, which is gone.
    expect(ops.find((op) => op["operationId"] === "TeamIssues")).toMatchObject({
      validates: false,
    });
    expect(
      String(ops.find((op) => op["operationId"] === "TeamIssues")?.["problem"]),
    ).toContain('"name"');
    expect(ops.find((op) => op["operationId"] === "CreateIssue")).toMatchObject(
      {
        validates: true,
        variables: ["input"],
      },
    );
    expect(ops.find((op) => op["operationId"] === "Search")).toMatchObject({
      fields: [{ field: "Issue.identifier", change: "deprecated" }],
    });
    expect(out["otherChanges"]["breaking"]).toBeGreaterThan(0);
    expect(readFileSync(join(dir, "127.0.0.1.schema.graphql"))).toEqual(pinned);
    const text = await cli([
      "refresh",
      "--config",
      config,
      "--allow-private-network",
    ]);
    expect(text.out).toContain("Nothing was written");
  });

  it("with --write replaces the snapshot and the pin, and not the document", async () => {
    const server = await upstream();
    const { dir, config } = await initialized(server, "  Search: {}");
    const before = readFileSync(config, "utf8");
    server.setSdl(`${SDL}\ntype Extra {\n  id: ID\n}\n`);
    const written = await cli([
      "refresh",
      "--config",
      config,
      "--allow-private-network",
      "--write",
    ]);
    expect(written.status, written.err).toBe(0);
    const snapshot = readFileSync(join(dir, "127.0.0.1.schema.graphql"));
    expect(snapshot.toString()).toContain("type Extra");
    const after = readFileSync(config, "utf8");
    expect(after).toContain(`sha256: ${sha256Hex(snapshot)}`);
    // Only the hash changed.
    expect(after.replace(/sha256: \S+/, "")).toBe(
      before.replace(/sha256: \S+/, ""),
    );
    expect(readFileSync(join(dir, "127.0.0.1.graphql"), "utf8")).toBe(
      OPERATIONS,
    );
    expect((await cli(["validate", "--config", config])).status).toBe(0);
  });

  it("sends the configured credential to the configured address", async () => {
    const server = await upstream({ token: "tok-123" });
    const dir = tempDir();
    const made = await cli(
      [
        "init",
        "--graphql",
        server.url,
        "--out",
        dir,
        "--allow-private-network",
        "--token-env",
        "GQL_TOKEN",
      ],
      { env: { GQL_TOKEN: "tok-123" } },
    );
    expect(made.status, made.err).toBe(0);
    const checked = await cli(
      [
        "refresh",
        "--config",
        join(dir, "instant-mcp.yaml"),
        "--allow-private-network",
      ],
      { env: { GQL_TOKEN: "tok-123" } },
    );
    expect(checked.err).not.toContain("401");
    expect(server.requests.at(-1)?.headers.authorization).toBe(
      "Bearer tok-123",
    );
  });
});

describe("the library, for a GraphQL endpoint", () => {
  it("builds the catalog with no request, and calls the endpoint through the runtime", async () => {
    const server = await upstream();
    const { config } = await initialized(
      server,
      "  TeamIssues: {}\n  FilteredIssues: {}",
    );
    const loaded = await loadConfig(config);
    if (!loaded.ok) throw new Error("the configuration did not load");
    const before = server.requests.length;
    const description = await loadGraphqlOperations(loaded.config);
    const catalog = buildCatalog(loaded.config, description);
    expect(catalog.tools.map((t) => t.name)).toEqual([
      "FilteredIssues",
      "TeamIssues",
    ]);
    const team = catalog.tools.find((t) => t.name === "TeamIssues");
    expect(team?.operation).toMatchObject({ kind: "graphql", isWrite: false });
    expect(team?.description).toBe("Open issues of one team, newest first.");
    expect(team?.inputSchema).toMatchObject({
      type: "object",
      required: ["team"],
      additionalProperties: false,
    });
    const filtered = catalog.tools.find((t) => t.name === "FilteredIssues");
    expect(filtered?.inputSchema).toHaveProperty("$defs.IssueFilter");
    const runtime = await createRuntime(loaded.config);
    expect(server.requests).toHaveLength(before);
    const result = await runtime.callTool("TeamIssues", { team: "t1" });
    expect(result).toMatchObject({ ok: true, status: 200 });
    expect(JSON.parse(result.body)).toHaveProperty("team");
    expect(server.requests).toHaveLength(before + 1);
    await expect(
      loadGraphqlOperations({
        ...loaded.config,
        api: { openapi: "x", baseUrl: "https://a.example" },
      }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it("refuses a listed operation that is not in the document", async () => {
    const server = await upstream();
    const { config } = await initialized(server, "  Missing: {}");
    const loaded = await loadConfig(config);
    if (!loaded.ok) throw new Error("the configuration did not load");
    const description = await loadGraphqlOperations(loaded.config);
    expect(() => buildCatalog(loaded.config, description)).toThrow(
      CatalogError,
    );
  });

  it("refuses a document that cannot be read as a whole", async () => {
    const server = await upstream();
    const { dir, config } = await initialized(server, "  TeamIssues: {}");
    copyFileSync(
      join(FIXTURES, "schema.graphql"),
      join(dir, "127.0.0.1.graphql"),
    );
    const loaded = await loadConfig(config);
    if (!loaded.ok) throw new Error("the configuration did not load");
    await expect(loadGraphqlOperations(loaded.config)).rejects.toBeInstanceOf(
      OpenApiLoadError,
    );
  });
});
