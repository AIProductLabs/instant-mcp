// The Claude Desktop extension (extension/) is a form and a server entry.
// Claude Desktop puts each form value in an environment variable, and the
// entry turns them into `instant-mcp serve --api`. These tests cover that
// mapping, that the manifest and the entry agree on the variables, and that
// the command line the entry builds starts the server.
// scripts/build-extension.mjs builds the bundle, validates it with the
// packaging tool and runs the packed file.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import {
  FORM_VARIABLES,
  NAME_VARIABLE,
  TOKEN_VARIABLE,
  launchPlan,
} from "../extension/server/launch.js";
import { run } from "../src/cli/run.js";
import { DEFAULT_TOKEN_ENV } from "../src/cli/serve-api.js";
import type { TransportAdapter } from "../src/transport/index.js";

const ROOT = resolve(__dirname, "..");

interface Setting {
  type: string;
  title: string;
  description: string;
  required?: boolean;
  sensitive?: boolean;
  default?: unknown;
}

interface Manifest {
  manifest_version: string;
  name: string;
  version: string;
  description: string;
  documentation: string;
  server: {
    type: string;
    entry_point: string;
    mcp_config: {
      command: string;
      args: string[];
      env: Record<string, string>;
    };
  };
  user_config: Record<string, Setting>;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(join(ROOT, path), "utf8"));
}

const manifest = readJson("extension/manifest.json") as Manifest;
const pkg = readJson("package.json") as { description: string };

const API = "https://api.example.com";

/** The environment Claude Desktop gives the entry for these form values. */
function form(values: {
  api?: string;
  operations?: string;
  token?: string;
  name?: string;
}): Record<string, string> {
  const env: Record<string, string> = { PATH: "/usr/bin" };
  if (values.api !== undefined) env[FORM_VARIABLES.api] = values.api;
  if (values.operations !== undefined)
    env[FORM_VARIABLES.operations] = values.operations;
  if (values.token !== undefined) env[FORM_VARIABLES.token] = values.token;
  if (values.name !== undefined) env[FORM_VARIABLES.name] = values.name;
  return env;
}

describe("the extension's argument mapping", () => {
  it("starts serve --api with the API URL alone", () => {
    const plan = launchPlan(form({ api: API }));
    expect(plan.args).toEqual(["serve", `--api=${API}`]);
    expect(plan.env).toEqual({ PATH: "/usr/bin" });
  });

  it("passes the operations as one comma-separated list", () => {
    const plan = launchPlan(form({ api: API, operations: "listPets,getPet" }));
    expect(plan.args).toEqual([
      "serve",
      `--api=${API}`,
      "--operations=listPets,getPet",
    ]);
  });

  it("accepts operations separated by spaces, commas or new lines", () => {
    const plan = launchPlan(
      form({ api: API, operations: " listPets, getPet\nfindPets ,, " }),
    );
    expect(plan.args?.[2]).toBe("--operations=listPets,getPet,findPets");
  });

  it("gives the token to serve in INSTANT_MCP_TOKEN, never on the command line", () => {
    const plan = launchPlan(form({ api: API, token: " s3cret " }));
    expect(plan.env?.[TOKEN_VARIABLE]).toBe("s3cret");
    expect(plan.args).toEqual(["serve", `--api=${API}`]);
    expect(JSON.stringify(plan.args)).not.toContain("s3cret");
  });

  it.each([
    ["an empty string", ""],
    ["spaces", "   "],
    ["the placeholder the client did not fill", "${user_config.api_token}"],
  ])("leaves the token out when it is %s", (_what, token) => {
    const plan = launchPlan(form({ api: API, token }));
    expect(plan.args).toEqual(["serve", `--api=${API}`]);
    expect(plan.env).toEqual({ PATH: "/usr/bin" });
    expect(plan.env).not.toHaveProperty(TOKEN_VARIABLE);
  });

  it("leaves the token out when the client did not set the variable", () => {
    const plan = launchPlan(form({ api: API }));
    expect(plan.env).not.toHaveProperty(TOKEN_VARIABLE);
  });

  it("does not send a token that Claude Desktop's own environment has", () => {
    const plan = launchPlan({
      ...form({ api: API, token: "" }),
      [TOKEN_VARIABLE]: "from-somewhere-else",
    });
    expect(plan.env).not.toHaveProperty(TOKEN_VARIABLE);
  });

  it.each([
    ["an empty string", ""],
    ["the placeholder the client did not fill", "${user_config.operations}"],
  ])("leaves --operations out when it is %s", (_what, operations) => {
    const plan = launchPlan(form({ api: API, operations }));
    expect(plan.args).toEqual(["serve", `--api=${API}`]);
  });

  it("gives the server name to serve in INSTANT_MCP_NAME", () => {
    const plan = launchPlan(form({ api: API, name: " weather " }));
    expect(plan.env?.[NAME_VARIABLE]).toBe("weather");
    expect(plan.args).toEqual(["serve", `--api=${API}`]);
  });

  it.each([
    ["an empty value", ""],
    ["the placeholder the client did not fill", "${user_config.server_name}"],
  ])("leaves the name out for %s", (_case, name) => {
    // One that Claude Desktop's own environment has is not used either.
    const plan = launchPlan({
      ...form({ api: API, name }),
      [NAME_VARIABLE]: "from-somewhere-else",
    });
    expect(plan.problem).toBeUndefined();
    expect(plan.env).not.toHaveProperty(NAME_VARIABLE);
  });

  it("asks for another name when it is not one serve accepts", () => {
    const plan = launchPlan(form({ api: API, name: "my weather" }));
    expect(plan.args).toBeUndefined();
    expect(plan.problem).toContain("Server name setting");
  });

  it("removes the form's variables from the server's environment", () => {
    const plan = launchPlan(
      form({ api: API, operations: "listPets", token: "s3cret" }),
    );
    expect(plan.env).toEqual({ PATH: "/usr/bin", [TOKEN_VARIABLE]: "s3cret" });
  });

  it("keeps a value that starts with a dash from being read as an option", () => {
    const plan = launchPlan(form({ api: "--refresh", operations: "--tag" }));
    expect(plan.args).toEqual([
      "serve",
      "--api=--refresh",
      "--operations=--tag",
    ]);
  });

  it.each([
    ["not set", undefined],
    ["empty", ""],
    ["the placeholder the client did not fill", "${user_config.api_url}"],
  ])("says what to do when the API URL is %s", (_what, api) => {
    const plan = launchPlan(api === undefined ? form({}) : form({ api }));
    expect(plan.args).toBeUndefined();
    expect(plan.problem).toContain("API URL setting is empty");
  });
});

describe("extension/manifest.json", () => {
  const { env } = manifest.server.mcp_config;

  it("asks for the API URL, an optional operations list and an optional token", () => {
    expect(Object.keys(manifest.user_config)).toEqual([
      "api_url",
      "operations",
      "api_token",
      "server_name",
    ]);
    expect(manifest.user_config["server_name"]?.required).toBe(false);
    expect(manifest.user_config["api_url"]?.required).toBe(true);
    expect(manifest.user_config["operations"]?.required).toBe(false);
    expect(manifest.user_config["api_token"]?.required).toBe(false);
    for (const setting of Object.values(manifest.user_config)) {
      expect(setting.type).toBe("string");
      // A default would be sent in place of a setting left empty.
      expect(setting).not.toHaveProperty("default");
    }
  });

  it("marks the token, and nothing else, as sensitive", () => {
    const sensitive = Object.entries(manifest.user_config)
      .filter(([, setting]) => setting.sensitive === true)
      .map(([key]) => key);
    expect(sensitive).toEqual(["api_token"]);
  });

  it("puts each setting in the variable the entry reads it from", () => {
    expect(env).toEqual({
      [FORM_VARIABLES.api]: "${user_config.api_url}",
      [FORM_VARIABLES.operations]: "${user_config.operations}",
      [FORM_VARIABLES.token]: "${user_config.api_token}",
      [FORM_VARIABLES.name]: "${user_config.server_name}",
    });
  });

  it("does not hand the token to serve directly", () => {
    // An unfilled placeholder would then be sent to the API as the token.
    expect(TOKEN_VARIABLE).toBe(DEFAULT_TOKEN_ENV);
    expect(env).not.toHaveProperty(DEFAULT_TOKEN_ENV);
    expect(manifest.server.mcp_config.args.join(" ")).not.toContain(
      "user_config",
    );
  });

  it("starts the entry that is in the bundle, with node", () => {
    expect(manifest.server.type).toBe("node");
    expect(manifest.server.entry_point).toBe("server/index.js");
    expect(manifest.server.mcp_config.command).toBe("node");
    expect(manifest.server.mcp_config.args).toEqual([
      "${__dirname}/server/index.js",
    ]);
  });

  it("describes the server as package.json does", () => {
    expect(manifest.description).toBe(pkg.description);
  });

  it("leaves the version to the build, which takes it from the package inside", () => {
    expect(manifest.version).toBe("0.0.0");
  });

  it("links a guide that exists", () => {
    const prefix = "https://github.com/AIProductLabs/instant-mcp/blob/main/";
    expect(manifest.documentation.startsWith(prefix)).toBe(true);
    const guide = manifest.documentation.slice(prefix.length);
    expect(readFileSync(join(ROOT, guide), "utf8")).toContain(
      "instant-mcp.mcpb",
    );
  });
});

describe("the command line the extension builds", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0))
      rmSync(dir, { recursive: true, force: true });
  });

  it("starts the server and lists the operations from the form", async () => {
    const plan = launchPlan(
      form({
        api: join(ROOT, "examples/nws/openapi.json"),
        operations: "point, gridpoint_forecast",
        token: "${user_config.api_token}",
      }),
    );
    if (plan.args === undefined) throw new Error(plan.problem);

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
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-extension-"));
    dirs.push(dir);
    const code = await run(
      plan.args,
      { stdout: () => undefined, stderr: (text) => void (err += text) },
      {
        env: { ...plan.env, INSTANT_MCP_CACHE_DIR: join(dir, "cache") },
        cwd: dir,
        transport: () => transport,
      },
    );
    expect(err).not.toContain("user_config");
    expect(code).toBe(0);
    expect(tools?.sort()).toEqual(["gridpoint_forecast", "point"]);
  });
});
