// The configurations under examples/ (see docs/getting-started.md) load and
// work. The pet store example runs against its own mock API; the NWS example
// is only validated here, since CI does not call the live API. The GitHub
// example's description is not committed (about 14.5 MB), so its
// configuration is checked on its own, and validated when the file is there.
// The Docker example is validated here, laid out as compose.yaml mounts it;
// scripts/docker-smoke.mjs runs it in containers.
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolResultSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { run, type CliIo } from "../src/cli/run.js";
import type { TransportAdapter } from "../src/transport/index.js";

const EXAMPLES = resolve(__dirname, "../examples");

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (t: string) => void (io.out += t),
    stderr: (t: string) => void (io.err += t),
  };
  return io;
}

function text(result: CallToolResult): string {
  const first = result.content[0];
  return first?.type === "text" ? first.text : "";
}

describe("examples/nws", () => {
  it("validates with exactly the three allowlisted tools", async () => {
    const io = capture();
    const code = await run(
      ["validate", "--config", join(EXAMPLES, "nws/instant-mcp.yaml")],
      io,
      { env: {} },
    );
    expect(io.err).toBe("");
    expect(code).toBe(0);
    expect(io.out).toContain("Tools (3):");
    for (const name of ["point", "gridpoint_forecast", "alerts_active_area"]) {
      expect(io.out).toMatch(new RegExp(`^  ${name} +read +GET `, "m"));
    }
  });
});

describe("examples/github", () => {
  const config = join(EXAMPLES, "github/instant-mcp.yaml");
  const description = join(EXAMPLES, "github/api.github.com.json");
  const allowlisted = [
    "repos/get",
    "issues/list-for-repo",
    "pulls/list",
    "search/issues-and-pull-requests",
  ];

  it("allowlists four reads and names the token only by variable", () => {
    const parsed = parse(readFileSync(config, "utf8")) as {
      api: {
        openapi: string;
        baseUrl: string;
        source: { url: string; sha256: string };
      };
      operations: Record<string, unknown>;
      credentials: unknown;
    };
    expect(Object.keys(parsed.operations)).toEqual(allowlisted);
    // No entry opts in to writes.
    for (const options of Object.values(parsed.operations)) {
      expect(options ?? {}).toEqual({});
    }
    expect(parsed.credentials).toEqual({ type: "bearer", env: "GITHUB_TOKEN" });
    expect(parsed.api.baseUrl).toBe("https://api.github.com");
    expect(parsed.api.openapi).toBe("./api.github.com.json");
    // Pinned to one commit of the description, by hash.
    expect(parsed.api.source.url).toMatch(
      /^https:\/\/raw\.githubusercontent\.com\/github\/rest-api-description\/[0-9a-f]{40}\//,
    );
    expect(parsed.api.source.sha256).toMatch(/^[0-9a-f]{64}$/);
    // The README's download command uses the same URL.
    const readme = readFileSync(join(EXAMPLES, "github/README.md"), "utf8");
    expect(readme).toContain(parsed.api.source.url);
    expect(readme).toContain(parsed.api.source.sha256);
  });

  it("does not commit the description", () => {
    const ignored = readFileSync(resolve(EXAMPLES, "../.gitignore"), "utf8");
    expect(ignored.split("\n")).toContain(
      "examples/github/api.github.com.json",
    );
  });

  // Runs only after the README's download step; CI does not download it.
  it.skipIf(!existsSync(description))(
    "validates with exactly the four allowlisted tools",
    async () => {
      const io = capture();
      const code = await run(["validate", "--config", config], io, {
        env: { GITHUB_TOKEN: "not-a-real-token" },
      });
      expect(code).toBe(0);
      expect(io.out).toContain("Tools (5):");
      for (const name of [
        "repos_get",
        "issues_list-for-repo",
        "pulls_list",
        "search_issues-and-pull-requests",
      ]) {
        expect(io.out).toMatch(new RegExp(`^  ${name} +read +GET `, "m"));
      }
      expect(io.out).not.toContain("Not exposed");
    },
  );
});

describe("examples/petstore", () => {
  const TOKEN = "example-token";
  let mock: ChildProcess;
  let baseUrl: string;
  let client: Client;
  let served: Promise<number>;
  const io = capture();

  beforeAll(async () => {
    mock = spawn(process.execPath, [join(EXAMPLES, "petstore/mock-api.mjs")], {
      env: { PETSTORE_TOKEN: TOKEN, PORT: "0" },
      stdio: ["ignore", "ignore", "pipe"],
    });
    if (mock.stderr === null) throw new Error("mock API has no stderr");
    const [chunk] = (await once(mock.stderr, "data")) as [Buffer];
    const match = /listening on (\S+)/.exec(chunk.toString("utf8"));
    if (match?.[1] === undefined) throw new Error("mock API did not start");
    baseUrl = match[1];

    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    let server: Server | undefined;
    const adapter: TransportAdapter = {
      async serve(s) {
        server = s;
        const closed = new Promise<void>((r) => (s.onclose = () => r()));
        await s.connect(serverSide);
        await closed;
      },
      async close() {
        await server?.close();
      },
    };
    // As in the guide: the token and the mock's address come from the
    // environment, the rest from the example file.
    served = run(
      ["serve", "--config", join(EXAMPLES, "petstore/instant-mcp.yaml")],
      io,
      {
        env: { PETSTORE_TOKEN: TOKEN, INSTANT_MCP_BASE_URL: baseUrl },
        transport: () => adapter,
      },
    );
    client = new Client({ name: "examples-test", version: "0.0.0" });
    await client.connect(clientSide);
  });

  afterAll(async () => {
    await client?.close();
    mock?.kill();
  });

  it("lists the two read operations and hides the write", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "listPets",
      "showPetById",
    ]);
  });

  it("calls the mock API with the token from the environment", async () => {
    const result = (await client.callTool(
      { name: "showPetById", arguments: { petId: "2" } },
      CallToolResultSchema,
    )) as CallToolResult;
    expect(result.isError).toBeFalsy();
    expect(text(result)).toContain("HTTP 200");
    expect(text(result)).toContain('"name":"Tom"');
  });

  it("init finds the description and writes a read-only configuration", async () => {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-examples-"));
    try {
      const out = capture();
      const env = { PETSTORE_TOKEN: TOKEN };
      const code = await run(
        [
          "init",
          baseUrl,
          "--allow-private-network",
          "--token-env",
          "PETSTORE_TOKEN",
          "--out",
          dir,
        ],
        out,
        { env },
      );
      expect(out.err).not.toContain("warning");
      expect(code).toBe(0);
      const config = readFileSync(join(dir, "instant-mcp.yaml"), "utf8");
      expect(config).toContain("type: bearer");
      expect(config).toContain("env: PETSTORE_TOKEN");
      expect(config).toMatch(/^ {2}listPets:/m);
      expect(config).toMatch(/^ {2}get_health:/m);
      expect(config).toMatch(/^ {2}# deletePet:/m);
      expect(config).not.toContain(TOKEN);
      expect(out.out + out.err).not.toContain(TOKEN);
      expect(readFileSync(join(dir, "openapi.yaml"))).toEqual(
        readFileSync(join(EXAMPLES, "petstore/openapi.yaml")),
      );

      const checked = capture();
      expect(
        await run(
          ["validate", "--config", join(dir, "instant-mcp.yaml")],
          checked,
          { env },
        ),
      ).toBe(0);
      expect(checked.out).toContain("Tools (5):");
      expect(checked.out).not.toContain("write");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("logs calls to stderr without the token", async () => {
    await client.close();
    expect(await served).toBe(0);
    expect(io.out).toBe("");
    expect(io.err).toContain('"operationId":"showPetById"');
    expect(io.err).not.toContain(TOKEN);
  });
});

describe("examples/docker", () => {
  const config = join(EXAMPLES, "docker/instant-mcp.yaml");
  let dir: string;

  // compose.yaml mounts the configuration and the pet store's description
  // side by side at /config.
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "instant-mcp-docker-example-"));
    copyFileSync(config, join(dir, "instant-mcp.yaml"));
    copyFileSync(
      join(EXAMPLES, "petstore/openapi.yaml"),
      join(dir, "openapi.yaml"),
    );
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("validates with the two read operations", async () => {
    const io = capture();
    const code = await run(
      ["validate", "--config", join(dir, "instant-mcp.yaml")],
      io,
      { env: { PETSTORE_TOKEN: "example-token" } },
    );
    expect(io.err).not.toContain("error");
    expect(code).toBe(0);
    expect(io.out).toContain("Tools (2):");
    expect(io.out).toContain("Upstream: http://petstore:4010/v1");
    expect(io.out).not.toContain("write");
  });

  // The image's default command listens on 0.0.0.0, which serve refuses
  // without server.auth; the tokens are named by variable, never written.
  it("requires a bearer token from the environment and holds no secret", () => {
    const parsed = parse(readFileSync(config, "utf8")) as {
      server: { auth: unknown; host?: unknown; port?: unknown };
      credentials: unknown;
    };
    expect(parsed.server.auth).toEqual({
      type: "bearer",
      env: "INSTANT_MCP_SERVER_TOKEN",
    });
    expect(parsed.credentials).toEqual({
      type: "bearer",
      env: "PETSTORE_TOKEN",
    });
    // The port comes from PORT, which the image's health check follows.
    expect(parsed.server.port).toBeUndefined();
  });

  it("the Compose file passes both tokens by variable and publishes on loopback", () => {
    const compose = parse(
      readFileSync(join(EXAMPLES, "docker/compose.yaml"), "utf8"),
    ) as {
      services: Record<
        string,
        {
          environment: Record<string, string>;
          ports?: string[];
          command?: unknown;
        }
      >;
    };
    const server = compose.services["instant-mcp"];
    expect(server?.environment["INSTANT_MCP_SERVER_TOKEN"]).toMatch(
      /^\$\{INSTANT_MCP_SERVER_TOKEN:\?/,
    );
    expect(server?.ports).toEqual(["127.0.0.1:${INSTANT_MCP_PORT:-3000}:3000"]);
    // The image's default command is what the example runs.
    expect(server?.command).toBeUndefined();
    // Only Instant MCP can reach the API.
    expect(compose.services["petstore"]?.ports).toBeUndefined();
  });
});
