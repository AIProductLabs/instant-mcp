// `credentials.type: basic` outside the executor
// (specs/265-basic-credentials): what the configuration accepts, what
// validate checks, and what init, serve --api, operations, install and env
// do with a credential that is a username and a password.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Ajv } from "ajv";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { run, type CliDeps, type CliIo } from "../src/cli/run.js";
import {
  ConfigError,
  configJsonSchema,
  credentialEnvNames,
  parseConfig,
} from "../src/config/index.js";
import { chooseCredentialScheme } from "../src/init/index.js";
import type { Json } from "../src/openapi/refs.js";
import type { TransportAdapter } from "../src/transport/index.js";
import { startServer, type TestServer } from "./executor/helpers.js";
import { MemoryKeychain } from "./helpers/keychain.js";

const PASSWORD = "basic-pass-265-QQQQ";
const OUTPUT_SCHEMA = JSON.parse(
  readFileSync(join(__dirname, "../schema/cli-output.v1.schema.json"), "utf8"),
) as object;

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (text: string) => void (io.out += text),
    stderr: (text: string) => void (io.err += text),
  };
  return io;
}
const dirs: string[] = [];
const servers: TestServer[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-basic-"));
  dirs.push(dir);
  return dir;
}
async function cli(argv: string[], deps: CliDeps = { env: {} }) {
  const io = capture();
  const code = await run(argv, io, deps);
  return { code, io, all: io.out + io.err };
}

const document = (credentials: Record<string, unknown>) => ({
  version: 1,
  api: { openapi: "./api.json", baseUrl: "https://api.example.com" },
  operations: { listItems: null },
  credentials,
});
const load = (credentials: Record<string, unknown>, env = {}) =>
  parseConfig(document(credentials), { source: "/etc/x.yaml", env })
    .credentials;
function issues(credentials: Record<string, unknown>, env = {}) {
  try {
    load(credentials, env);
  } catch (error) {
    if (error instanceof ConfigError) return error.issues;
    throw error;
  }
  throw new Error("expected ConfigError");
}

describe("configuration: credentials of type basic", () => {
  const matches = new Ajv({ strict: true }).compile(configJsonSchema());

  it.each([
    [{ username: "me", env: "P" }, ["P"]],
    [{ username: "", env: "P" }, ["P"]],
    [{ username: "zoë", keychain: "api/pass" }, []],
    [{ usernameEnv: "U", env: "P" }, ["U", "P"]],
    [{ usernameEnv: "U", emptyPassword: true }, ["U"]],
    [{ usernameKeychain: "api/user", keychain: "api/pass" }, []],
    [{ usernameEnv: "U", keychain: "api/pass" }, ["U"]],
  ])("accepts %j", (fields, names) => {
    const credentials = { type: "basic", ...fields };
    const loaded = load(credentials, { U: "u", P: "p" });
    expect(loaded).toEqual(credentials);
    expect(loaded && credentialEnvNames(loaded)).toEqual(names);
    expect(matches(document(credentials))).toBe(true);
  });

  it.each([
    [{ env: "P" }, "credentials.username"],
    [{ username: "me" }, "credentials.env"],
    [{ username: "me", usernameEnv: "U", env: "P" }, "credentials"],
    [{ username: "me", env: "P", keychain: "a/b" }, "credentials"],
    [{ usernameEnv: "U", env: "P", emptyPassword: true }, "credentials"],
    [
      { usernameEnv: "U", env: "P", emptyPassword: false },
      "credentials.emptyPassword",
    ],
  ])("rejects %j, as the JSON Schema does", (fields, path) => {
    const credentials = { type: "basic", ...fields };
    expect(issues(credentials, { U: "u", P: "p" }).map((i) => i.path)).toEqual([
      path,
    ]);
    expect(matches(document(credentials))).toBe(false);
  });

  it("rejects a key written as the username of an empty password", () => {
    const found = issues({
      type: "basic",
      username: "sk-live-1",
      emptyPassword: true,
    });
    expect(found.map((i) => i.path)).toEqual(["credentials.username"]);
    expect(JSON.stringify(found)).not.toContain("sk-live-1");
  });

  it("names a missing or malformed value without printing it", () => {
    const ref = { type: "basic", usernameEnv: "U", env: "P" };
    expect(issues(ref, { U: "", P: "" })).toEqual([
      {
        path: "credentials.usernameEnv",
        message: "environment variable U is not set",
      },
      {
        path: "credentials.env",
        message: "environment variable P is not set",
      },
    ]);
    const malformed = issues(ref, { U: "me:hunter2", P: "hunter2\n" });
    expect(malformed.map((i) => i.path)).toEqual([
      "credentials.usernameEnv",
      "credentials.env",
    ]);
    expect(malformed[0]?.message).toContain("variable U must not contain ':'");
    expect(malformed[1]?.message).toContain("must not contain a line break");
    expect(JSON.stringify(malformed)).not.toContain("hunter2");
    const plain = issues(
      { type: "basic", username: "me:hunter2", env: "P" },
      { P: "p" },
    );
    expect(plain.map((i) => i.path)).toEqual(["credentials.username"]);
    expect(JSON.stringify(plain)).not.toContain("hunter2");
  });
});

const BASIC = { login: { type: "http", scheme: "basic" } };
const api = (
  origin = "https://api.example.com",
  schemes: Json = BASIC,
  security: Json = [{ login: [] }],
) => ({
  openapi: "3.1.0",
  info: { title: "Items", version: "1.0.0" },
  servers: [{ url: origin }],
  security,
  components: { securitySchemes: schemes },
  paths: {
    "/items": {
      get: {
        operationId: "listItems",
        responses: { "200": { description: "ok" } },
      },
    },
  },
});
function write(value: unknown, name = "api.json"): string {
  const dir = tempDir();
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(value));
  return path;
}
/** A configuration for `listItems`, next to its description. */
function configFile(
  credentials: Record<string, unknown>,
  origin?: string,
  more: Record<string, unknown> = {},
): string {
  const path = write(api(origin));
  const config = join(path, "../instant-mcp.json");
  writeFileSync(
    config,
    JSON.stringify({
      ...document(credentials),
      api: {
        openapi: path,
        baseUrl: origin ?? "https://api.example.com",
      },
      ...more,
    }),
  );
  return config;
}

describe("validate with basic credentials", () => {
  const ENTRIES = {
    type: "basic",
    usernameKeychain: "api/user",
    keychain: "api/pass",
  };

  it("checks both keychain entries, and prints no value", async () => {
    const config = configFile(ENTRIES);
    const check = (entries: Record<string, string>) =>
      cli(["validate", "--config", config], {
        env: {},
        keychain: new MemoryKeychain(entries),
      });
    expect((await check({ "api/user": "me", "api/pass": "p" })).code).toBe(0);
    const missing = await check({});
    expect(missing.code).toBe(1);
    expect(missing.io.err).toContain("credentials.usernameKeychain: ");
    expect(missing.io.err).toContain("credentials.keychain: ");
    const malformed = await check({
      "api/user": `me:${PASSWORD}`,
      "api/pass": PASSWORD,
    });
    expect(malformed.code).toBe(1);
    expect(malformed.io.err).toContain(
      "credentials.usernameKeychain: the value of the keychain entry api/user must not contain ':'",
    );
    expect(malformed.all).not.toContain(PASSWORD);
  });

  it("has nothing to ask with --check-credentials", async () => {
    const { code, io, all } = await cli(
      [
        "validate",
        "--config",
        configFile({ type: "basic", username: "me", env: "P" }),
        "--check-credentials",
      ],
      { env: { P: PASSWORD } },
    );
    expect(code).toBe(0);
    expect(io.out).toContain("the username and the password are there");
    expect(all).not.toContain(PASSWORD);
  });
});

describe("the scheme init and serve --api choose", () => {
  const pick = (items: Json, users: Json) => {
    const choice = chooseCredentialScheme(
      {
        openapi: "3.1.0",
        paths: {
          "/items": { get: { security: items } },
          "/users": { get: { security: users } },
        },
        components: {
          securitySchemes: {
            ...BASIC,
            token: { type: "http", scheme: "bearer" },
            key: { type: "apiKey", in: "header", name: "X-Key" },
          },
        },
      },
      [
        { method: "GET", pathTemplate: "/items" },
        { method: "GET", pathTemplate: "/users" },
      ],
    );
    return choice.ok ? choice.scheme?.name : "refused";
  };
  const login: Json = { login: [] };
  const token: Json = { token: [] };
  const key: Json = { key: [] };

  it("is Basic only when the operations share nothing else", () => {
    expect(pick([login], [login])).toBe("login");
    expect(pick([login, token], [login])).toBe("login");
    // Declared first, but a token does as well.
    expect(pick([login, token], [token, login])).toBe("token");
    expect(pick([], [])).toBe("token");
  });

  it("stays the token when some operations take only Basic, as before", () => {
    expect(pick([login], [token])).toBe("token");
    expect(pick([login, key], [token])).toBe("refused");
  });
});

describe("init with a description that declares Basic", () => {
  const init = async (doc: unknown, ...args: string[]) => {
    const out = tempDir();
    const result = await cli(["init", write(doc), "--out", out, ...args]);
    const path = join(out, "instant-mcp.yaml");
    return { ...result, path };
  };
  const credentials = (path: string) =>
    (parseYaml(readFileSync(path, "utf8")) as { credentials?: unknown })
      .credentials;

  it("proposes the section as a comment, which works once uncommented", async () => {
    const { code, io, path } = await init(api());
    expect(code).toBe(0);
    expect(io.out).toContain("login (HTTP basic)");
    expect(credentials(path)).toBeUndefined();
    const text = readFileSync(path, "utf8");
    const at = text.indexOf("# credentials:");
    writeFileSync(
      path,
      text.slice(0, at) + text.slice(at).replace(/^# /gm, ""),
    );
    expect(credentials(path)).toEqual({
      type: "basic",
      usernameEnv: "YOUR_USERNAME_VARIABLE",
      env: "YOUR_PASSWORD_VARIABLE",
    });
  });

  it("names both variables with --token-env", async () => {
    const { code, io, path } = await init(api(), "--token-env", "PASS");
    expect(code).toBe(0);
    expect(credentials(path)).toEqual({
      type: "basic",
      usernameEnv: "INSTANT_MCP_USERNAME",
      env: "PASS",
    });
    expect(io.out).toContain("Set INSTANT_MCP_USERNAME and PASS in the env");
    expect(io.out).toContain('"PASS": "<value of PASS>"');
    const env = { INSTANT_MCP_USERNAME: "me", PASS: "p" };
    expect((await cli(["validate", "--config", path], { env })).code).toBe(0);
  });

  it("does the same for Swagger 2.0", async () => {
    const { code, path } = await init(
      {
        swagger: "2.0",
        info: { title: "Items", version: "1" },
        host: "api.example.com",
        schemes: ["https"],
        securityDefinitions: { login: { type: "basic" } },
        security: [{ login: [] }],
        paths: {
          "/items": { get: { operationId: "listItems", responses: {} } },
        },
      },
      "--username-env",
      "WHO",
      "--token-env",
      "PASS",
    );
    expect(code).toBe(0);
    expect(credentials(path)).toEqual({
      type: "basic",
      usernameEnv: "WHO",
      env: "PASS",
    });
  });

  it("takes the password from the keychain with --keychain", async () => {
    const { code, io, path } = await init(api(), "--keychain", "api/pass");
    expect(code).toBe(0);
    expect(credentials(path)).toEqual({
      type: "basic",
      usernameEnv: "INSTANT_MCP_USERNAME",
      keychain: "api/pass",
    });
    expect(io.out).toContain("Set INSTANT_MCP_USERNAME in the environment");
    expect(io.out).toContain("instant-mcp secret set api/pass");
  });

  it("uses Basic when --username-env asks for it, whatever is declared", async () => {
    const { code, path } = await init(
      api(undefined, { token: { type: "http", scheme: "bearer" } }, [
        { token: [] },
      ]),
      "--username-env",
      "WHO",
      "--token-env",
      "PASS",
    );
    expect(code).toBe(0);
    expect(credentials(path)).toMatchObject({ type: "basic" });
  });

  it("says in --json, and operations too, what the published schema describes", async () => {
    const matches = new Ajv({ strict: false }).compile(OUTPUT_SCHEMA);
    const { io } = await init(api(), "--token-env", "PASS", "--json");
    const made = JSON.parse(io.out) as unknown;
    expect(made).toMatchObject({
      credential: {
        state: "written",
        type: "basic",
        usernameEnv: "INSTANT_MCP_USERNAME",
        env: "PASS",
      },
    });
    expect(matches(made), JSON.stringify(matches.errors)).toBe(true);
    const listed = await cli(["operations", write(api()), "--json"]);
    const doc = JSON.parse(listed.io.out) as unknown;
    expect(doc).toMatchObject({
      credential: { type: "basic", required: true },
      securitySchemes: [{ name: "login", supported: true }],
    });
    expect(matches(doc), JSON.stringify(matches.errors)).toBe(true);
  });

  it.each([
    [["--username-env", "WHO"], "needs --token-env or --keychain"],
    [
      ["--username-env", "not a name", "--token-env", "P"],
      "--username-env must be the name of an environment variable",
    ],
  ])("refuses %j", async (args, message) => {
    const { code, io } = await init(api(), ...args);
    expect(code).toBe(2);
    expect(io.err).toContain(message);
  });
});

/** Runs a server over a transport in memory and calls `listItems` once. */
async function callOnce(argv: string[], deps: CliDeps) {
  let text = "";
  const client = new Client({ name: "test", version: "0" });
  const transport: TransportAdapter = {
    serve: async (mcp) => {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await mcp.connect(serverSide);
      await client.connect(clientSide);
      text = JSON.stringify(
        await client.callTool({ name: "listItems", arguments: {} }),
      );
      await client.close();
    },
    close: () => Promise.resolve(),
  };
  const result = await cli(argv, { ...deps, transport: () => transport });
  return { ...result, text };
}

async function echoing(): Promise<TestServer> {
  const s = await startServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ got: req.headers.authorization }));
  });
  servers.push(s);
  return s;
}
const encoded = Buffer.from(`me:${PASSWORD}`).toString("base64");

describe("serve with basic credentials", () => {
  it("sends both values from a configuration file, and shows neither form", async () => {
    const upstream = await echoing();
    const config = configFile(
      { type: "basic", username: "me", env: "P" },
      upstream.origin,
      { http: { allowPrivateNetwork: true } },
    );
    const { code, text, all } = await callOnce(["serve", "--config", config], {
      env: { P: PASSWORD },
    });
    expect(code).toBe(0);
    expect(upstream.requests[0]?.headers.authorization).toBe(
      `Basic ${encoded}`,
    );
    expect(text).toContain("[REDACTED]");
    for (const secret of [PASSWORD, encoded])
      expect(text + all).not.toContain(secret);
  });

  it("serve --api reads the two default variables", async () => {
    const upstream = await echoing();
    const argv = [
      "serve",
      "--api",
      write(api(upstream.origin)),
      "--allow-private-network",
    ];
    const base = { INSTANT_MCP_CACHE_DIR: tempDir() };
    const both = {
      ...base,
      INSTANT_MCP_USERNAME: "me",
      INSTANT_MCP_TOKEN: PASSWORD,
    };
    const { code, text, all } = await callOnce(argv, { env: both });
    expect(code).toBe(0);
    expect(upstream.requests[0]?.headers.authorization).toBe(
      `Basic ${encoded}`,
    );
    expect(text + all).not.toContain(PASSWORD);

    const noUser = await cli(argv, {
      env: { ...base, INSTANT_MCP_TOKEN: PASSWORD },
    });
    expect(noUser.code).toBe(1);
    expect(noUser.io.err).toContain(
      "the environment variable INSTANT_MCP_USERNAME is not set",
    );
    const noPassword = await cli(argv, {
      env: { ...base, INSTANT_MCP_USERNAME: "me" },
    });
    expect(noPassword.code).toBe(1);
    expect(noPassword.io.err).toContain("INSTANT_MCP_TOKEN is not set");
    expect(noPassword.io.err).toContain("emptyPassword: true");
    const malformed = await cli(argv, {
      env: { ...both, INSTANT_MCP_USERNAME: `me:${PASSWORD}` },
    });
    expect(malformed.code).toBe(1);
    expect(malformed.io.err).toContain("must not contain ':'");
    expect(malformed.all).not.toContain(PASSWORD);
  });

  it("serve --api starts without it when it is optional and no username is set", async () => {
    const upstream = await echoing();
    const { code, io } = await callOnce(
      [
        "serve",
        "--api",
        write(api(upstream.origin, BASIC, [{ login: [] }, {}])),
        "--allow-private-network",
      ],
      {
        env: { INSTANT_MCP_CACHE_DIR: tempDir(), INSTANT_MCP_TOKEN: PASSWORD },
      },
    );
    expect(code).toBe(0);
    expect(upstream.requests[0]?.headers.authorization).toBeUndefined();
    expect(io.err).toContain(
      "Set INSTANT_MCP_USERNAME and INSTANT_MCP_TOKEN to send one",
    );
  });
});

describe("env and install with basic credentials", () => {
  it("env prints a plain username and names the password's variable", async () => {
    const { code, io } = await cli([
      "env",
      "--config",
      configFile({ type: "basic", username: "me", env: "P" }),
    ]);
    expect(io.err).toContain("the API's password. Set INSTANT_MCP_TOKEN");
    expect(code).toBe(0);
    expect(io.out).toContain("INSTANT_MCP_USERNAME=me\n");
  });

  it("env does not print where a secret username is, but says it", async () => {
    const { code, io } = await cli([
      "env",
      "--config",
      configFile({ type: "basic", usernameEnv: "U", env: "P" }),
    ]);
    expect(code).toBe(0);
    expect(io.out).not.toContain("INSTANT_MCP_USERNAME");
    expect(io.err).toContain(
      "Set INSTANT_MCP_USERNAME to it, as a secret (the file reads it from U)",
    );
  });

  it("env refuses an empty password, which no variable states", async () => {
    const { code, io } = await cli([
      "env",
      "--config",
      configFile({ type: "basic", usernameEnv: "U", emptyPassword: true }),
    ]);
    expect(code).toBe(1);
    expect(io.err).toContain("no variable states that the password is empty");
  });

  it("install copies the username's variable and names the keychain entry", async () => {
    const home = tempDir();
    mkdirSync(join(home, ".cursor"));
    const { code, io } = await cli(
      [
        "install",
        "cursor",
        "--config",
        configFile({ type: "basic", usernameEnv: "U", keychain: "api/pass" }),
        "--copy-env",
        "--dry-run",
      ],
      { env: { U: "me", HOME: home }, home },
    );
    expect(io.err).toBe("");
    expect(code).toBe(0);
    expect(io.out).toContain('"U"');
    expect(io.out).toContain("instant-mcp secret set api/pass");
  });
});
