// The deploy recipes under deploy/ (see docs/deploy.md). A recipe is run on
// its host by a person; what can be checked here is that its file says what
// the recipe promises: a released image by version, the variables that
// `serve` reads from the environment, no secret, and a health check on the
// port the server listens on. Nothing here contacts a host or the network.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { readServeEnv } from "../src/cli/serve-env.js";

const ROOT = resolve(__dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

type Table = Record<string, string | number | boolean | string[]>;

/**
 * The part of TOML that fly.toml uses: tables, arrays of tables, and
 * `key = value` with a string, a number, a boolean or an array of strings.
 * Anything else throws, so a line this cannot read fails the test instead
 * of being skipped.
 */
function parseToml(text: string): Record<string, Table> {
  const tables: Record<string, Table> = { "": {} };
  let current = "";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const header = /^\[{1,2}([A-Za-z0-9_.]+)\]{1,2}$/.exec(line);
    if (header?.[1] !== undefined) {
      current = header[1];
      if (tables[current] !== undefined)
        throw new Error(`table ${current} appears twice`);
      tables[current] = {};
      continue;
    }
    const pair = /^([A-Za-z0-9_]+) = (.+)$/.exec(line);
    if (pair?.[1] === undefined || pair[2] === undefined)
      throw new Error(`cannot read the line: ${line}`);
    // Each value this file uses is also valid JSON.
    (tables[current] ??= {})[pair[1]] = JSON.parse(pair[2]) as Table[string];
  }
  return tables;
}

describe("deploy/fly", () => {
  const fly = parseToml(read("deploy/fly/fly.toml"));
  const env = (fly["env"] ?? {}) as Record<string, string>;
  const image = String(fly["build"]?.["image"]);
  const version = /^ghcr\.io\/aiproductlabs\/instant-mcp:(\d+\.\d+\.\d+)$/.exec(
    image,
  )?.[1];

  it("runs a released image by version, not latest", () => {
    expect(version).toBeDefined();
    // Never ahead of the source: the version is one that has been released.
    const current = (
      JSON.parse(read("package.json")) as { version: string }
    ).version
      .split(".")
      .map(Number);
    const pinned = (version ?? "").split(".").map(Number);
    const ahead = pinned.findIndex((part, i) => part !== current[i]);
    expect(ahead === -1 || (pinned[ahead] ?? 0) < (current[ahead] ?? 0)).toBe(
      true,
    );
  });

  it("the pages state the version of the image", () => {
    expect(read("deploy/fly/README.md")).toContain(
      `| Instant MCP version | ${version} (\`${image}\`) |`,
    );
    expect(read("docs/deploy.md")).toContain(
      `| Instant MCP version | ${version} |`,
    );
  });

  it("starts `serve` with no configuration file", () => {
    expect(fly["processes"]).toEqual({ app: "serve" });
    expect(fly["http_service"]?.["processes"]).toEqual(["app"]);
  });

  it("holds no secret, and nothing that names the app", () => {
    for (const name of [
      "INSTANT_MCP_SERVER_TOKEN",
      "INSTANT_MCP_TOKEN",
      "INSTANT_MCP_OAUTH_ISSUER",
      "INSTANT_MCP_OAUTH_AUDIENCE",
    ])
      expect(env[name]).toBeUndefined();
    expect(fly[""]?.["app"]).toBeUndefined();
  });

  it("sets variables that serve accepts once a token is set", () => {
    // As deployed before step 2 of the README: no inbound authentication.
    // The variables read, and serve then refuses the address (tested in
    // test/serve-env.test.ts).
    const without = readServeEnv(env);
    expect(without.ok && without.value.server.auth).toBeUndefined();

    const served = readServeEnv({
      ...env,
      INSTANT_MCP_SERVER_TOKEN: "t".repeat(43),
    });
    if (!served.ok) throw new Error(served.message);
    expect(served.value.server).toMatchObject({
      transport: "http",
      host: "0.0.0.0",
      auth: { type: "bearer", env: ["INSTANT_MCP_SERVER_TOKEN"] },
    });
    expect(served.value.allowPrivateNetwork).toBe(false);
  });

  it("exposes the three read operations of the weather example", () => {
    const example = parse(read("examples/nws/instant-mcp.yaml")) as {
      api: { baseUrl: string };
      operations: Record<string, unknown>;
    };
    expect(env["INSTANT_MCP_API"]).toBe(example.api.baseUrl);
    expect((env["INSTANT_MCP_OPERATIONS"] ?? "").split(",").sort()).toEqual(
      Object.keys(example.operations).sort(),
    );
  });

  it("checks /healthz on the port the server listens on, behind HTTPS", () => {
    const service = fly["http_service"] ?? {};
    expect(String(service["internal_port"])).toBe(env["PORT"]);
    expect(service["force_https"]).toBe(true);
    expect(fly["http_service.checks"]).toMatchObject({
      method: "GET",
      path: "/healthz",
    });
  });

  it("stops when idle and starts on a request", () => {
    expect(fly["http_service"]).toMatchObject({
      auto_stop_machines: "stop",
      auto_start_machines: true,
      min_machines_running: 0,
    });
  });
});

describe("deploy/lambda", () => {
  const template = parse(read("deploy/lambda/template.yaml")) as {
    Parameters: Record<string, { NoEcho?: boolean; Default?: string }>;
    Resources: {
      InstantMcpFunction: {
        Type: string;
        Properties: {
          CodeUri: string;
          Handler: string;
          Runtime: string;
          Timeout: number;
          FunctionUrlConfig: Record<string, string>;
          Environment: { Variables: Record<string, unknown> };
        };
      };
    };
  };
  const fn = template.Resources.InstantMcpFunction.Properties;
  const variables = fn.Environment.Variables;
  const pkg = JSON.parse(read("deploy/lambda/function/package.json")) as {
    type: string;
    version?: string;
    dependencies: Record<string, string>;
  };

  it("the function is one line that exports the package's handler", () => {
    const code = read("deploy/lambda/function/index.mjs")
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("//"));
    expect(code).toEqual(['export { handler } from "instant-mcp/lambda";']);
    expect(fn.CodeUri).toBe("function/");
    expect(fn.Handler).toBe("index.handler");
    // The entry is one of the package's exports.
    const exported = (
      JSON.parse(read("package.json")) as { exports: Record<string, unknown> }
    ).exports;
    expect(exported["./lambda"]).toEqual({
      types: "./dist/lambda/index.d.ts",
      default: "./dist/lambda/index.js",
    });
  });

  it("depends on instant-mcp alone, at the version of this source", () => {
    // Release Please writes the version of each release here
    // (release-please-config.json), so the recipe installs the release it
    // was published with. `sam build` needs the package to have a version.
    expect(pkg.dependencies).toEqual({
      "instant-mcp": (JSON.parse(read("package.json")) as { version: string })
        .version,
    });
    expect(pkg.version).toBeDefined();
    const extra = (
      JSON.parse(read("release-please-config.json")) as {
        packages: { ".": { "extra-files": unknown[] } };
      }
    ).packages["."]["extra-files"];
    expect(extra).toContainEqual({
      type: "json",
      path: "deploy/lambda/function/package.json",
      jsonpath: "$.dependencies['instant-mcp']",
    });
  });

  it("runs on a Node.js the package supports", () => {
    const major = /^nodejs(\d+)\.x$/.exec(fn.Runtime)?.[1];
    const minimum = /^>=(\d+)\./.exec(
      (JSON.parse(read("package.json")) as { engines: { node: string } })
        .engines.node,
    )?.[1];
    expect(Number(major)).toBeGreaterThanOrEqual(Number(minimum));
    expect(read("scripts/lambda-smoke.mjs")).toContain(
      `public.ecr.aws/lambda/nodejs:${major}"`,
    );
  });

  it("serves a packaged description, pinned by its hash", () => {
    expect(variables["INSTANT_MCP_API"]).toBe("openapi.json");
    expect(variables["INSTANT_MCP_API_SHA256"]).toEqual({ Ref: "ApiSha256" });
  });

  it("takes the secrets as parameters that are not echoed, and holds none", () => {
    expect(variables["INSTANT_MCP_SERVER_TOKEN"]).toEqual({
      Ref: "ServerToken",
    });
    expect(variables["INSTANT_MCP_TOKEN"]).toEqual({ Ref: "ApiToken" });
    expect(template.Parameters["ServerToken"]).toMatchObject({ NoEcho: true });
    expect(template.Parameters["ServerToken"]?.Default).toBeUndefined();
    expect(template.Parameters["ApiToken"]).toMatchObject({
      NoEcho: true,
      Default: "",
    });
  });

  it("sets variables that a function accepts once the token is set", () => {
    const env = Object.fromEntries(
      Object.entries(variables).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
    const read = readServeEnv({
      ...env,
      INSTANT_MCP_API_SHA256: "0".repeat(64),
      INSTANT_MCP_SERVER_TOKEN: "t".repeat(43),
      // The default of the ApiToken parameter: no credential.
      INSTANT_MCP_TOKEN: "",
    });
    if (!read.ok) throw new Error(read.message);
    expect(read.value.source).toBe("openapi.json");
    expect(read.value.server.auth).toEqual({
      type: "bearer",
      env: ["INSTANT_MCP_SERVER_TOKEN"],
    });
    expect(read.value.allowPrivateNetwork).toBe(false);
    // Nothing a function does not read.
    for (const name of ["INSTANT_MCP_TRANSPORT", "INSTANT_MCP_HOST", "PORT"])
      expect(variables[name]).toBeUndefined();
  });

  it("exposes the three read operations of the weather example", () => {
    const example = parse(read("examples/nws/instant-mcp.yaml")) as {
      api: { baseUrl: string };
      operations: Record<string, unknown>;
    };
    expect(variables["INSTANT_MCP_BASE_URL"]).toBe(example.api.baseUrl);
    expect(
      String(variables["INSTANT_MCP_OPERATIONS"]).split(",").sort(),
    ).toEqual(Object.keys(example.operations).sort());
  });

  it("answers whole responses on a function URL, within the function's time", () => {
    expect(fn.FunctionUrlConfig).toEqual({
      AuthType: "NONE",
      InvokeMode: "BUFFERED",
    });
    // http.timeoutMs (30 s by default) plus the 5 s the transport adds.
    expect(fn.Timeout).toBeGreaterThan(35);
  });
});
