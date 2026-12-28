// server.json is the listing in the official MCP Registry
// (https://registry.modelcontextprotocol.io). The Release workflow publishes
// it for every stable version. These tests keep it publishable and true:
// it matches the registry's published schema, its description is the text of
// the README's first sentence, and the command line it describes starts the
// server. scripts/release-check.mjs checks that it agrees with package.json.
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Ajv } from "ajv";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import { DEFAULT_TOKEN_ENV } from "../src/cli/serve-api.js";
import type { TransportAdapter } from "../src/transport/index.js";

const ROOT = resolve(__dirname, "..");

// The schema as the registry publishes it, committed as downloaded from the
// URL in its $id. To move to a newer schema, download that one next to it and
// change SCHEMA_FILE and server.json's $schema together.
const SCHEMA_FILE = "test/fixtures/mcp-registry/server.schema.2025-12-11.json";

interface Argument {
  type: "positional" | "named";
  name?: string;
  value?: string;
  isRequired?: boolean;
}

interface ServerJson {
  icons: { src: string }[];
  $schema: string;
  name: string;
  description: string;
  packages: {
    registryType: string;
    registryBaseUrl: string;
    runtimeHint: string;
    transport: { type: string };
    packageArguments: Argument[];
    environmentVariables: { name: string; isSecret?: boolean }[];
  }[];
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(join(ROOT, path), "utf8"));
}

const server = readJson("server.json") as ServerJson;
const schema = readJson(SCHEMA_FILE) as { $id: string };
const pkg = readJson("package.json") as { description: string };

function onlyPackage(): ServerJson["packages"][number] {
  const [first] = server.packages;
  if (first === undefined) throw new Error("server.json lists no package");
  return first;
}

const entry = onlyPackage();

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/**
 * The command line a client builds from server.json: positional values as
 * they are, and a named argument as `--flag=value` for each value supplied.
 */
function commandLine(values: Record<string, string>): string[] {
  const argv: string[] = [];
  for (const argument of entry.packageArguments) {
    if (argument.type === "positional") {
      argv.push(argument.value ?? "");
      continue;
    }
    const value = values[argument.name ?? ""];
    if (value !== undefined) argv.push(`${argument.name}=${value}`);
    else if (argument.isRequired === true)
      throw new Error(`${argument.name} is required`);
  }
  return argv;
}

/** Runs the CLI with an in-memory client in place of stdio. */
async function listTools(
  argv: string[],
  env: Record<string, string>,
): Promise<{ code: number; err: string; tools: string[] | undefined }> {
  let err = "";
  let tools: string[] | undefined;
  const transport: TransportAdapter = {
    serve: async (mcp) => {
      const client = new Client({ name: "test", version: "0" });
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await mcp.connect(serverSide);
      await client.connect(clientSide);
      tools = (await client.listTools()).tools.map((tool) => tool.name);
      await client.close();
    },
    close: () => Promise.resolve(),
  };
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-server-json-"));
  dirs.push(dir);
  const code = await run(
    argv,
    { stdout: () => undefined, stderr: (text) => void (err += text) },
    { env, cwd: dir, transport: () => transport },
  );
  return { code, err, tools };
}

describe("server.json", () => {
  it("is valid against the registry's published schema", () => {
    expect(server.$schema).toBe(schema.$id);
    // The registry's schema carries OpenAPI-style keywords such as "example",
    // which strict mode would refuse.
    const validate = new Ajv({
      strict: false,
      allErrors: true,
      validateFormats: false,
    }).compile(schema);
    validate(server);
    expect(validate.errors ?? []).toEqual([]);
  });

  it("links brand icons that are in this repository", () => {
    const base =
      "https://raw.githubusercontent.com/AIProductLabs/instant-mcp/main/";
    expect(server.icons).toHaveLength(2);
    for (const { src } of server.icons) {
      expect(src.startsWith(base)).toBe(true);
      expect(existsSync(join(ROOT, src.slice(base.length)))).toBe(true);
    }
  });

  it("names the server in this repository's GitHub namespace", () => {
    // The Release workflow proves the namespace with GitHub's OIDC token,
    // which grants io.github.<repository owner>/*.
    expect(server.name).toBe("io.github.AIProductLabs/instant-mcp");
  });

  it("describes the server in the words of the README's first sentence", () => {
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    const paragraphs = readme.split(/\n\s*\n/).map((text) => text.trim());
    const first = paragraphs.find(
      (text) => !text.startsWith("#") && !text.startsWith("["),
    );
    const sentence = /^Instant MCP turns (.+?\.)(\s|$)/s.exec(first ?? "");
    expect(sentence).not.toBeNull();
    const fromReadme = `Turn ${sentence?.[1]?.replace(/\s+/g, " ") ?? ""}`;
    expect(pkg.description).toBe(fromReadme);
    expect(server.description).toBe(fromReadme);
  });

  it("lists one npm package, run with npx over stdio", () => {
    expect(server.packages).toHaveLength(1);
    expect(entry.registryType).toBe("npm");
    expect(entry.registryBaseUrl).toBe("https://registry.npmjs.org");
    expect(entry.runtimeHint).toBe("npx");
    expect(entry.transport).toEqual({ type: "stdio" });
  });

  it("names only options that `serve --help` documents", async () => {
    let help = "";
    const code = await run(["serve", "--help"], {
      stdout: (text) => void (help += text),
      stderr: () => undefined,
    });
    expect(code).toBe(0);
    const named = entry.packageArguments.filter((a) => a.type === "named");
    expect(named.map((a) => a.name)).toEqual([
      "--api",
      "--operations",
      "--tag",
      "--base-url",
    ]);
    for (const argument of named)
      expect(help).toContain(`      ${argument.name} <`);
    // The limit the --operations description quotes.
    expect(JSON.stringify(named)).toContain("more than 20 read operations");
    expect(help).toContain("--tag is given (default 20)");
  });

  it("asks for the token in the variable `serve --api` reads, as a secret", () => {
    expect(entry.environmentVariables).toHaveLength(1);
    expect(entry.environmentVariables[0]).toMatchObject({
      name: DEFAULT_TOKEN_ENV,
      isSecret: true,
    });
  });

  it("describes a command line that starts the server and lists its tools", async () => {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-server-json-"));
    dirs.push(dir);
    const file = join(dir, "openapi.yaml");
    writeFileSync(
      file,
      readFileSync(join(ROOT, "examples/petstore/openapi.yaml"), "utf8"),
    );
    const env = {
      INSTANT_MCP_CACHE_DIR: join(dir, "cache"),
      [DEFAULT_TOKEN_ENV]: "server-json-test-token",
    };
    const argv = commandLine({
      "--api": file,
      "--operations": "listPets,showPetById",
      "--base-url": "https://pets.example/v1",
    });
    expect(argv[0]).toBe("serve");
    const started = await listTools(argv, env);
    expect(started.err).not.toContain("error");
    expect(started.code).toBe(0);
    expect(started.tools?.sort()).toEqual(["listPets", "showPetById"]);
  });

  it("does not start without the required --api", () => {
    expect(() => commandLine({})).toThrow("--api is required");
  });
});
