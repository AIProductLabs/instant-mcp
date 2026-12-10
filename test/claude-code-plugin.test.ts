// The Claude Code plugin (plugin/) and the marketplace file that lists it
// (.claude-plugin/marketplace.json). Claude Code reads both from this
// repository: `claude plugin marketplace add AIProductLabs/instant-mcp`, then
// `claude plugin install instant-mcp@instant-mcp`. The plugin is three
// options and one server entry, which starts the published package with the
// options in environment variables (`serve` configured from the environment).
//
// These tests keep the files loadable and true: they parse, the plugin's
// version and the package it starts are the package.json version, the listing
// text is the package.json description, and the server entry, filled in as
// Claude Code fills it in, starts the server. `claude plugin validate .` is
// the client's own check; it is run by hand (see CONTRIBUTING.md), because
// the client is not a dependency of this package.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SERVER_TOKEN_ENV } from "../src/cli/connect.js";
import { ENV_OVERRIDES } from "../src/config/index.js";
import { run } from "../src/cli/run.js";
import {
  API_ENV,
  DEFAULT_TOKEN_ENV,
  NAME_ENV,
  OPERATIONS_ENV,
} from "../src/cli/serve-api.js";
import { ENV_ONLY_VARIABLES, TRANSPORT_ENV } from "../src/cli/serve-env.js";
import type { TransportAdapter } from "../src/transport/index.js";

const ROOT = resolve(__dirname, "..");
const MARKETPLACE_FILE = ".claude-plugin/marketplace.json";

interface Option {
  type: string;
  title: string;
  description: string;
  required?: boolean;
  sensitive?: boolean;
  default?: unknown;
}

interface Plugin {
  name: string;
  version: string;
  description: string;
  userConfig: Record<string, Option>;
  mcpServers: Record<
    string,
    { command: string; args: string[]; env: Record<string, string> }
  >;
}

interface Marketplace {
  name: string;
  description: string;
  owner: { name: string };
  plugins: {
    name: string;
    source: string;
    description: string;
    version?: string;
  }[];
}

interface ExtraFile {
  type: string;
  path: string;
  jsonpath: string;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(join(ROOT, path), "utf8"));
}

const marketplace = readJson(MARKETPLACE_FILE) as Marketplace;
const pkg = readJson("package.json") as {
  name: string;
  version: string;
  description: string;
};

function onlyEntry(): Marketplace["plugins"][number] {
  const [first] = marketplace.plugins;
  if (first === undefined) throw new Error("the marketplace lists no plugin");
  return first;
}

const entry = onlyEntry();
// A relative source is resolved from the repository root, the marketplace's.
// The path is kept with forward slashes on every platform, as Release Please's
// configuration writes it: the test below compares the two.
const PLUGIN_FILE = posix.join(entry.source, ".claude-plugin/plugin.json");
const plugin = readJson(PLUGIN_FILE) as Plugin;

function onlyServer(): Plugin["mcpServers"][string] {
  const [first] = Object.values(plugin.mcpServers);
  if (first === undefined) throw new Error("the plugin declares no server");
  return first;
}

const server = onlyServer();

/** The option each variable is filled from; the rest have fixed values. */
const OPTION_VARIABLES: Record<string, string> = {
  [API_ENV]: "api_url",
  [OPERATIONS_ENV]: "operations",
  [DEFAULT_TOKEN_ENV]: "api_token",
  [NAME_ENV]: "server_name",
};

const PLACEHOLDER = /\$\{user_config\.([^}]*)\}/g;

/**
 * The environment Claude Code gives the server for these option values. An
 * option left empty is replaced by an empty string: observed with Claude Code
 * 2.1.341, in `args` and in `env` alike.
 */
function serverEnv(options: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(server.env).map(([name, value]) => [
      name,
      value.replace(PLACEHOLDER, (_text, key: string) => options[key] ?? ""),
    ]),
  );
}

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-plugin-"));
  dirs.push(dir);
  return dir;
}

/** The Petstore description, which requires a bearer token, with an address. */
function petstore(dir: string): string {
  const file = join(dir, "openapi.yaml");
  writeFileSync(
    file,
    readFileSync(join(ROOT, "examples/petstore/openapi.yaml"), "utf8") +
      "\nservers:\n  - url: https://pets.example/v1\n",
  );
  return file;
}

/** A description that declares no credential, as the weather API's does. */
function openApi(dir: string): string {
  const operation = (operationId: string) => ({
    get: { operationId, responses: { "200": { description: "OK" } } },
  });
  const file = join(dir, "open.json");
  writeFileSync(
    file,
    JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Open", version: "1" },
      servers: [{ url: "https://open.example/v1" }],
      paths: { "/a": operation("listA"), "/b": operation("listB") },
    }),
  );
  return file;
}

/** Runs the server entry's arguments with an in-memory client for stdio. */
async function listTools(
  env: Record<string, string>,
  cwd: string,
): Promise<{
  code: number;
  err: string;
  tools: string[] | undefined;
  /** The name the server gave in initialize. */
  name: string | undefined;
}> {
  let err = "";
  let tools: string[] | undefined;
  let name: string | undefined;
  const transport: TransportAdapter = {
    serve: async (mcp) => {
      const client = new Client({ name: "test", version: "0" });
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await mcp.connect(serverSide);
      await client.connect(clientSide);
      name = client.getServerVersion()?.name;
      tools = (await client.listTools()).tools.map((tool) => tool.name);
      await client.close();
    },
    close: () => Promise.resolve(),
  };
  // What follows the package in `npx -y instant-mcp@<version> ...`.
  const argv = server.args.slice(server.args.indexOf("serve"));
  const code = await run(
    argv,
    { stdout: () => undefined, stderr: (text) => void (err += text) },
    {
      env: { ...env, INSTANT_MCP_CACHE_DIR: join(cwd, "cache") },
      cwd,
      transport: () => transport,
    },
  );
  return { code, err, tools, name };
}

describe("the Claude Code marketplace file", () => {
  it("lists one plugin, in a directory of this repository", () => {
    expect(marketplace.name).toBe("instant-mcp");
    expect(marketplace.owner.name).toBe("AIProductLabs");
    expect(marketplace.plugins).toHaveLength(1);
    expect(entry.source).toBe("./plugin");
    expect(entry.name).toBe(plugin.name);
  });

  it("leaves the version to plugin.json, the one Claude Code installs by", () => {
    // Claude Code uses plugin.json's version when both state one, and
    // `claude plugin validate` warns about the pair.
    expect(entry).not.toHaveProperty("version");
    expect(marketplace).not.toHaveProperty("version");
  });

  it("describes the marketplace and the plugin in package.json's words", () => {
    // test/server-json.test.ts ties that text to the README's first sentence.
    expect(marketplace.description).toBe(pkg.description);
    expect(entry.description).toBe(pkg.description);
    expect(plugin.description).toBe(pkg.description);
  });
});

describe("the Claude Code plugin", () => {
  it("has the version of the package", () => {
    expect(plugin.name).toBe("instant-mcp");
    expect(plugin.version).toBe(pkg.version);
  });

  it("starts that version of the package with npx, as `serve`", () => {
    expect(Object.keys(plugin.mcpServers)).toEqual(["instant-mcp"]);
    expect(server.command).toBe("npx");
    expect(server.args).toEqual(["-y", `${pkg.name}@${pkg.version}`, "serve"]);
  });

  it("is given both versions by Release Please in the release pull request", () => {
    const config = readJson("release-please-config.json") as {
      packages: Record<string, { "extra-files": (string | ExtraFile)[] }>;
    };
    const files = config.packages["."]?.["extra-files"] ?? [];
    const paths = files.flatMap((file) =>
      typeof file !== "string" && file.path === PLUGIN_FILE
        ? [file.jsonpath]
        : [],
    );
    expect(paths.sort()).toEqual([
      "$.mcpServers['instant-mcp'].args[1]",
      "$.version",
    ]);
  });

  it("asks for the API URL, and optionally for operations, a token and a name", () => {
    expect(Object.keys(plugin.userConfig)).toEqual([
      "api_url",
      "operations",
      "api_token",
      "server_name",
    ]);
    for (const option of Object.values(plugin.userConfig)) {
      expect(option.type).toBe("string");
      expect(option.title).not.toBe("");
      expect(option.description).not.toBe("");
      // A default would be sent in place of a value left empty.
      expect(option).not.toHaveProperty("default");
    }
    expect(plugin.userConfig.api_url?.required).toBe(true);
    expect(plugin.userConfig.operations?.required ?? false).toBe(false);
    expect(plugin.userConfig.api_token?.required ?? false).toBe(false);
    expect(plugin.userConfig.server_name?.required ?? false).toBe(false);
  });

  it("marks the token sensitive, and only the token", () => {
    // Claude Code keeps a sensitive option in its credential store, not in
    // settings.json.
    const sensitive = Object.entries(plugin.userConfig)
      .filter(([, option]) => option.sensitive === true)
      .map(([key]) => key);
    expect(sensitive).toEqual(["api_token"]);
  });

  it("passes every option in the environment, and none on the command line", () => {
    expect(JSON.stringify(server.args)).not.toContain("user_config");
    for (const [variable, key] of Object.entries(OPTION_VARIABLES))
      expect(server.env[variable]).toBe(`\${user_config.${key}}`);
    const used = Object.values(server.env).flatMap((value) =>
      [...value.matchAll(PLACEHOLDER)].map((match) => match[1]),
    );
    expect(used.sort()).toEqual(Object.keys(plugin.userConfig).sort());
  });

  it("sets every variable `serve` reads, so the options are the only configuration", () => {
    // A variable the person's shell happens to have must not change which
    // operations are offered, where requests and the token go, or the
    // transport. Empty is the same as not set (envValue in serve-env.ts).
    const read = [
      API_ENV,
      DEFAULT_TOKEN_ENV,
      // The overrides the configuration loader applies to any configuration,
      // the one `serve` builds from the environment included.
      ...Object.keys(ENV_OVERRIDES),
      DEFAULT_SERVER_TOKEN_ENV,
      ...ENV_ONLY_VARIABLES,
    ];
    expect(Object.keys(server.env).sort()).toEqual([...read].sort());
    for (const [name, value] of Object.entries(server.env)) {
      if (name in OPTION_VARIABLES) continue;
      expect(value, name).toBe(name === TRANSPORT_ENV ? "stdio" : "");
    }
  });

  it("starts the server with the API URL alone", async () => {
    const dir = tempDir();
    const started = await listTools(serverEnv({ api_url: openApi(dir) }), dir);
    expect(started.err).not.toContain("error");
    expect(started.code).toBe(0);
    expect(started.tools?.sort()).toEqual(["listA", "listB"]);
    expect(started.name).toBe("instant-mcp");
  });

  it("gives the server the name from its option", async () => {
    const dir = tempDir();
    const started = await listTools(
      serverEnv({ api_url: openApi(dir), server_name: "weather" }),
      dir,
    );
    expect(started.code).toBe(0);
    expect(started.name).toBe("weather");
    expect(started.tools?.sort()).toEqual(["listA", "listB"]);
  });

  it("does not start with a name that is not plain, and says which variable", async () => {
    const dir = tempDir();
    const started = await listTools(
      serverEnv({ api_url: openApi(dir), server_name: "my weather" }),
      dir,
    );
    expect(started.code).toBe(1);
    expect(started.err).toContain(`${NAME_ENV}: must be`);
  });

  it("offers only the operations chosen, with the token from its option", async () => {
    const dir = tempDir();
    const started = await listTools(
      serverEnv({
        api_url: petstore(dir),
        operations: "listPets",
        api_token: "plugin-test-token",
      }),
      dir,
    );
    expect(started.code).toBe(0);
    expect(started.tools).toEqual(["listPets"]);
    expect(started.err).not.toContain("plugin-test-token");
  });

  it("is not changed by variables the client's own environment has", async () => {
    const dir = tempDir();
    const inherited = {
      INSTANT_MCP_TAGS: "no-such-tag",
      INSTANT_MCP_BASE_URL: "https://elsewhere.example",
      INSTANT_MCP_TRANSPORT: "http",
      // Not a number: read, it would stop the server.
      INSTANT_MCP_HTTP_TIMEOUT_MS: "soon",
      INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES: "1",
    };
    // The server entry's `env` is laid over the client's environment.
    const started = await listTools(
      { ...inherited, ...serverEnv({ api_url: openApi(dir) }) },
      dir,
    );
    expect(started.code).toBe(0);
    expect(started.tools?.sort()).toEqual(["listA", "listB"]);
  });

  it("does not use a token the client's own environment has", async () => {
    // The API needs a token and the option is empty: the server stops and
    // says so, instead of sending a credential the person did not enter.
    const dir = tempDir();
    const env = {
      [DEFAULT_TOKEN_ENV]: "from-somewhere-else",
      ...serverEnv({ api_url: petstore(dir) }),
    };
    expect(env[DEFAULT_TOKEN_ENV]).toBe("");
    const started = await listTools(env, dir);
    expect(started.code).not.toBe(0);
    expect(started.tools).toBeUndefined();
    expect(started.err).toContain(`${DEFAULT_TOKEN_ENV} is not set`);
  });

  it("stops with a message when the API URL is empty", async () => {
    const dir = tempDir();
    const started = await listTools(serverEnv({}), dir);
    expect(started.code).not.toBe(0);
    expect(started.tools).toBeUndefined();
    expect(started.err).toContain(API_ENV);
  });
});

/** The commands in a page's `sh` blocks, with continued lines joined. */
function shellCommands(path: string): string[] {
  const text = readFileSync(join(ROOT, path), "utf8");
  return [...text.matchAll(/```sh\n([\s\S]*?)```/g)].flatMap((block) =>
    (block[1] ?? "")
      .replace(/\\\n\s*/g, "")
      .split("\n")
      .filter((line) => line.trim() !== ""),
  );
}

describe("the README", () => {
  it("gives the two commands that install the plugin", () => {
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    expect(readme).toContain(
      "claude plugin marketplace add AIProductLabs/instant-mcp",
    );
    expect(readme).toContain(
      `claude plugin install ${plugin.name}@${marketplace.name}`,
    );
  });
});

describe("the documented weather example", () => {
  // The weather API has more read operations than `serve` offers without a
  // choice, so a command that names the API alone leaves a server that
  // stops at startup. Every command that names it must also name operations
  // that the description in examples/nws has.
  const WEATHER = "https://api.weather.gov";
  const nws = readJson("examples/nws/openapi.json") as {
    paths: Record<string, Record<string, { operationId?: string }>>;
  };
  const readOperations = Object.values(nws.paths).flatMap((item) =>
    Object.entries(item).flatMap(([method, operation]) =>
      ["get", "head", "options"].includes(method) &&
      typeof operation.operationId === "string"
        ? [operation.operationId]
        : [],
    ),
  );

  it("is an API that cannot be served without choosing operations", () => {
    expect(readOperations.length).toBeGreaterThan(20);
  });

  it.each([
    "README.md",
    "plugin/README.md",
    "docs/how-to/install-in-claude-code.md",
  ])("names operations wherever %s starts the weather API", (path) => {
    const commands = shellCommands(path).filter(
      (command) =>
        command.includes(`api_url=${WEATHER}`) ||
        command.includes(`${API_ENV}=${WEATHER}`),
    );
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) {
      const chosen = /(?:operations|INSTANT_MCP_OPERATIONS)=(\S+)/.exec(
        command,
      );
      expect(chosen, command).not.toBeNull();
      const ids = (chosen?.[1] ?? "").split(",");
      expect(ids.length).toBeLessThanOrEqual(20);
      for (const id of ids) expect(readOperations, command).toContain(id);
    }
  });
});
