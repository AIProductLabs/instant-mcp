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
