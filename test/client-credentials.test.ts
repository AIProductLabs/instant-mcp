// `credentials.type: oauth2-client-credentials` outside the executor
// (specs/041-oauth-client-credentials): what the configuration accepts, what
// validate checks, a tool call through `serve`, and what init, install,
// connect and env do with a credential that is two variables.
import {
  chmodSync,
  mkdirSync,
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
import { parse as parseYaml } from "yaml";
import { run, type CliDeps, type CliIo } from "../src/cli/run.js";
import {
  ConfigError,
  configJsonSchema,
  credentialEnvNames,
  parseConfig,
} from "../src/config/index.js";
import { chooseCredentialScheme } from "../src/init/index.js";
import type { TransportAdapter } from "../src/transport/index.js";
import { startServer, type TestServer } from "./executor/helpers.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");
const SOURCE = "/etc/instant-mcp/config.yaml";
const CLIENT_SECRET = "cli-client-secret-41-QQQQ";
const ENV = {
  PETS_CLIENT_ID: "pets-client",
  PETS_CLIENT_SECRET: CLIENT_SECRET,
};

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
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-cc-"));
  dirs.push(dir);
  return dir;
}

async function server(...args: Parameters<typeof startServer>) {
  const s = await startServer(...args);
  servers.push(s);
  return s;
}

const CREDENTIALS = {
  type: "oauth2-client-credentials",
  tokenUrl: "https://auth.example.com/oauth/token",
  clientIdEnv: "PETS_CLIENT_ID",
  clientSecretEnv: "PETS_CLIENT_SECRET",
};

function document(
  credentials: Record<string, unknown>,
  more: Record<string, unknown> = {},
) {
  return {
    version: 1,
    api: { openapi: "./petstore.yaml", baseUrl: "https://api.example.com" },
    operations: { listPets: null },
    credentials,
    ...more,
  };
}

function issuesOf(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).issues;
  }
  throw new Error("expected ConfigError");
}

describe("configuration: credentials of type oauth2-client-credentials", () => {
  it("is accepted, with no scopes and no audience by default", () => {
    const config = parseConfig(document(CREDENTIALS), {
      source: SOURCE,
      env: ENV,
    });
    expect(config.credentials).toEqual({ ...CREDENTIALS, scopes: [] });
    expect(
      config.credentials && credentialEnvNames(config.credentials),
    ).toEqual(["PETS_CLIENT_ID", "PETS_CLIENT_SECRET"]);
  });

  it("keeps the scopes, the audience and a query in tokenUrl as written", () => {
    const credentials = {
      ...CREDENTIALS,
      tokenUrl: "https://auth.example.com/token?tenant=a",
      scopes: ["read:items", "read:orders"],
      audience: "https://api.example.com",
    };
    expect(
      parseConfig(document(credentials), { source: SOURCE, env: ENV })
        .credentials,
    ).toEqual(credentials);
  });

  it("matches the published JSON Schema", () => {
    const matches = new Ajv({ strict: true }).compile(configJsonSchema());
    expect(matches(document({ ...CREDENTIALS, scopes: ["a"] }))).toBe(true);
    expect(matches(document({ ...CREDENTIALS, clientSecret: "x" }))).toBe(
      false,
    );
  });

  it("names each variable that is not set", () => {
    expect(
      issuesOf(() =>
        parseConfig(document(CREDENTIALS), { source: SOURCE, env: {} }),
      ),
    ).toEqual([
      {
        path: "credentials.clientIdEnv",
        message: "environment variable PETS_CLIENT_ID is not set",
      },
      {
        path: "credentials.clientSecretEnv",
        message: "environment variable PETS_CLIENT_SECRET is not set",
      },
    ]);
    expect(
      issuesOf(() =>
        parseConfig(document(CREDENTIALS), {
          source: SOURCE,
          env: { PETS_CLIENT_ID: "pets-client", PETS_CLIENT_SECRET: "" },
        }),
      ).map((issue) => issue.path),
    ).toEqual(["credentials.clientSecretEnv"]);
  });

  it("does not need the variables when the command calls nothing", () => {
    expect(
      parseConfig(document(CREDENTIALS), {
        source: SOURCE,
        env: {},
        requireCredentialEnv: false,
      }).credentials?.type,
    ).toBe("oauth2-client-credentials");
  });

  it("refuses a tokenUrl on plain http, unless http.allowPrivateNetwork is set", () => {
    const local = { ...CREDENTIALS, tokenUrl: "http://127.0.0.1:9000/token" };
    expect(
      issuesOf(() =>
        parseConfig(document(local), { source: SOURCE, env: ENV }),
      ),
    ).toEqual([
      {
        path: "credentials.tokenUrl",
        message:
          "must use https; plain http is accepted only with http.allowPrivateNetwork: true",
      },
    ]);
    expect(
      parseConfig(document(local, { http: { allowPrivateNetwork: true } }), {
        source: SOURCE,
        env: ENV,
      }).credentials,
    ).toMatchObject({ tokenUrl: "http://127.0.0.1:9000/token" });
  });

  it.each([
    ["a relative URL", { tokenUrl: "/oauth/token" }, "credentials.tokenUrl"],
    [
      "another scheme",
      { tokenUrl: "ftp://auth.example.com/t" },
      "credentials.tokenUrl",
    ],
    [
      "a URL with a password",
      { tokenUrl: "https://id:hunter2@auth.example.com/t" },
      "credentials.tokenUrl",
    ],
    [
      "a fragment",
      { tokenUrl: "https://auth.example.com/t#x" },
      "credentials.tokenUrl",
    ],
    ["a missing tokenUrl", { tokenUrl: undefined }, "credentials.tokenUrl"],
    [
      "a missing clientSecretEnv",
      { clientSecretEnv: undefined },
      "credentials.clientSecretEnv",
    ],
    [
      "a variable name that is a value",
      { clientSecretEnv: "s3cr3t value" },
      "credentials.clientSecretEnv",
    ],
    [
      "a scope with a space",
      { scopes: ["read items"] },
      "credentials.scopes[0]",
    ],
    ["the same scope twice", { scopes: ["a", "a"] }, "credentials.scopes"],
    ["an empty audience", { audience: "" }, "credentials.audience"],
    ["the secret itself", { clientSecret: "hunter2-inline" }, "credentials"],
    ["a field of another type", { env: "TOKEN" }, "credentials"],
  ])("refuses %s, without quoting it", (_what, change, path) => {
    const issues = issuesOf(() =>
      parseConfig(document({ ...CREDENTIALS, ...change }), {
        source: SOURCE,
        env: ENV,
      }),
    );
    expect(issues.map((issue) => issue.path)).toEqual([path]);
    expect(JSON.stringify(issues)).not.toMatch(/hunter2|s3cr3t/);
  });

  it("names every type when the type is none of them", () => {
    expect(
      issuesOf(() =>
        parseConfig(document({ type: "oauth2", env: "X" }), {
          source: SOURCE,
          env: ENV,
        }),
      )[0]?.message,
    ).toBe(
      "type must be 'bearer', 'header', 'query', 'cookie', 'soap-header', 'basic', 'digest', 'aws-sigv4', 'wss-username', 'login', 'oauth2-client-credentials', 'oauth2-jwt-bearer', 'oauth2-refresh-token', 'signed-jwt' or 'person'",
    );
  });
});

/** A token endpoint and an API that accepts the token it issued last. */
async function upstreams() {
  let issued = 0;
  const tokens = await server((_req, res) => {
    issued += 1;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        access_token: `cli-access-token-${issued}`,
        token_type: "bearer",
        expires_in: 300,
      }),
    );
  });
  const api = await server((req, res) => {
    const ok =
      req.headers.authorization === `Bearer cli-access-token-${issued}`;
    res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok, sent: req.headers.authorization }));
  });
  return { tokens, api };
}

function writeConfig(lines: string[]): string {
  const dir = tempDir();
  const path = join(dir, "instant-mcp.yaml");
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}

function petstoreConfig(
  baseUrl: string,
  tokenUrl: string,
  more: string[] = ["http:", "  allowPrivateNetwork: true"],
): string {
  return writeConfig([
    "version: 1",
    "api:",
    `  openapi: ${JSON.stringify(PETSTORE)}`,
    `  baseUrl: ${baseUrl}`,
    "operations:",
    "  listPets:",
    "  showPetById:",
    "credentials:",
    "  type: oauth2-client-credentials",
    `  tokenUrl: ${tokenUrl}`,
    "  clientIdEnv: PETS_CLIENT_ID",
    "  clientSecretEnv: PETS_CLIENT_SECRET",
    "  scopes: [read:pets]",
    ...more,
  ]);
}

async function cli(argv: string[], deps: CliDeps = { env: ENV }) {
  const io = capture();
  const code = await run(argv, io, deps);
  return { code, io };
}

describe("validate with oauth2-client-credentials", () => {
  it("fails when a variable is not set, and asks for no token", async () => {
    const { tokens, api } = await upstreams();
    const path = petstoreConfig(api.origin, `${tokens.origin}/token`);
    const { code, io } = await cli(["validate", "--config", path], {
      env: { PETS_CLIENT_ID: "pets-client" },
    });
    expect(code).toBe(1);
    expect(io.err).toContain(
      "credentials.clientSecretEnv: environment variable PETS_CLIENT_SECRET is not set",
    );
    expect(tokens.requests).toHaveLength(0);
  });

  it("makes no request without --check-credentials", async () => {
    const { tokens, api } = await upstreams();
    const path = petstoreConfig(api.origin, `${tokens.origin}/token`);
    const { code, io } = await cli(["validate", "--config", path]);
    expect(code).toBe(0);
    expect(io.out).not.toContain("Credentials:");
    expect(tokens.requests).toHaveLength(0);
  });

  it("obtains a token with --check-credentials, and prints neither it nor the secret", async () => {
    const { tokens, api } = await upstreams();
    const path = petstoreConfig(api.origin, `${tokens.origin}/token?tenant=a`);
    const { code, io } = await cli([
      "validate",
      "--config",
      path,
      "--check-credentials",
    ]);
    expect(code).toBe(0);
    expect(io.out).toContain(
      `Credentials: the token endpoint ${tokens.origin}/token gave an access token`,
    );
    expect(tokens.requests).toHaveLength(1);
    expect(api.requests).toHaveLength(0);
    expect(io.out + io.err).not.toMatch(/cli-access-token|cli-client-secret/);

    const json = await cli([
      "validate",
      "--config",
      path,
      "--check-credentials",
      "--json",
    ]);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.io.out)).toMatchObject({
      ok: true,
      credentials: {
        type: "oauth2-client-credentials",
        checked: true,
        tokenUrl: `${tokens.origin}/token`,
      },
    });
    expect(json.io.out).not.toMatch(/cli-access-token|cli-client-secret/);
  });

  it("exits 1 with --check-credentials when the token endpoint refuses the client", async () => {
    const tokens = await server((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(`{"error":"invalid_client","hint":"${CLIENT_SECRET}"}`);
    });
    const path = petstoreConfig(
      "https://api.example.com",
      `${tokens.origin}/token`,
    );
    const { code, io } = await cli([
      "validate",
      "--config",
      path,
      "--check-credentials",
      "--json",
    ]);
    expect(code).toBe(1);
    expect(io.err).toContain(
      "instant-mcp validate: the upstream credential could not be obtained: the token endpoint answered 401 (invalid_client)\n",
    );
    expect(JSON.parse(io.out)).toMatchObject({
      ok: false,
      errors: [{ code: "credential-unavailable" }],
    });
    expect(io.out + io.err).not.toMatch(/hint|cli-client-secret/);
  });

  it("says there is nothing to ask for a bearer credential", async () => {
    const path = writeConfig([
      "version: 1",
      "api:",
      `  openapi: ${JSON.stringify(PETSTORE)}`,
      "  baseUrl: https://api.example.com",
      "operations:",
      "  listPets:",
      "credentials:",
      "  type: bearer",
      "  env: PETS_TOKEN",
    ]);
    const { code, io } = await cli(
      ["validate", "--config", path, "--check-credentials"],
      { env: { PETS_TOKEN: "a-long-lived-token" } },
    );
    expect(code).toBe(0);
    expect(io.out).toContain("Credentials: PETS_TOKEN is set.");
    expect(io.out).not.toContain("a-long-lived-token");
  });

  it("is not an option of serve", async () => {
    const { code, io } = await cli([
      "serve",
      "--config",
      "x.yaml",
      "--check-credentials",
    ]);
    expect(code).not.toBe(0);
    expect(io.err).toContain("--check-credentials");
  });
});

describe("serve with oauth2-client-credentials", () => {
  it("calls the API over stdio with a token it obtained once, and shows neither token nor secret", async () => {
    const { tokens, api } = await upstreams();
    const path = petstoreConfig(api.origin, `${tokens.origin}/token`);
    const texts: string[] = [];
    const client = new Client({ name: "test", version: "0" });
    const transport: TransportAdapter = {
      serve: async (mcp) => {
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        await mcp.connect(serverSide);
        await client.connect(clientSide);
        for (const petId of ["1", "2", "3"]) {
          const result = await client.callTool({
            name: "showPetById",
            arguments: { petId },
          });
          expect(result.isError).not.toBe(true);
          texts.push(JSON.stringify(result.content));
        }
        await client.close();
      },
      close: () => Promise.resolve(),
    };
    const io = capture();
    const code = await run(["serve", "--config", path], io, {
      env: ENV,
      transport: () => transport,
    });

    expect(code).toBe(0);
    expect(tokens.requests).toHaveLength(1);
    expect(new URLSearchParams(tokens.requests[0]?.body).get("scope")).toBe(
      "read:pets",
    );
    expect(api.requests.map((r) => r.headers.authorization)).toEqual(
      Array(3).fill("Bearer cli-access-token-1"),
    );
    // The API echoes the header it was sent.
    expect(texts.join("")).toContain("[REDACTED]");
    expect(texts.join("") + io.out + io.err).not.toMatch(
      /cli-access-token|cli-client-secret/,
    );
  });

  it("answers credential-unavailable when the token endpoint is on a private address and http.allowPrivateNetwork is not set", async () => {
    const { tokens } = await upstreams();
    // https, so the configuration loads; the address is what is refused.
    const path = petstoreConfig(
      "https://api.example.com",
      `https://127.0.0.1:${new URL(tokens.origin).port}/token`,
      [],
    );
    let text = "";
    const client = new Client({ name: "test", version: "0" });
    const transport: TransportAdapter = {
      serve: async (mcp) => {
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        await mcp.connect(serverSide);
        await client.connect(clientSide);
        const result = await client.callTool({
          name: "listPets",
          arguments: {},
        });
        expect(result.isError).toBe(true);
        text = JSON.stringify(result.content);
        await client.close();
      },
      close: () => Promise.resolve(),
    };
    const code = await run(["serve", "--config", path], capture(), {
      env: ENV,
      transport: () => transport,
    });
    expect(code).toBe(0);
    expect(text).toContain("credential-unavailable");
    expect(text).toContain("set http.allowPrivateNetwork to allow it");
    expect(tokens.requests).toHaveLength(0);
  });
});

describe("init with a client credentials flow", () => {
  const api = (more: Record<string, unknown>) => ({
    openapi: "3.1.0",
    info: { title: "Orders", version: "1.0.0" },
    paths: {
      "/orders": {
        get: {
          operationId: "listOrders",
          security: [{ oauth: ["read:orders"] }],
          responses: { "200": { description: "ok" } },
        },
        post: {
          operationId: "createOrder",
          security: [{ oauth: ["write:orders"] }],
          responses: { "200": { description: "ok" } },
        },
      },
      "/items": {
        get: {
          operationId: "listItems",
          security: [{ oauth: ["read:items", "read:orders"] }],
          responses: { "200": { description: "ok" } },
        },
      },
    },
    ...more,
  });
  const flow = (tokenUrl: unknown) => ({
    components: {
      securitySchemes: {
        oauth: {
          type: "oauth2",
          flows: {
            clientCredentials: {
              tokenUrl,
              scopes: {
                "read:orders": "",
                "read:items": "",
                "write:orders": "",
              },
            },
          },
        },
      },
    },
  });

  async function init(doc: unknown, extra: string[] = []) {
    const dir = tempDir();
    writeFileSync(join(dir, "api.json"), JSON.stringify(doc));
    const result = await cli(
      [
        "init",
        join(dir, "api.json"),
        "--out",
        dir,
        "--base-url",
        "https://api.example.com",
        ...extra,
      ],
      { env: {} },
    );
    return { dir, ...result };
  }
  const written = (dir: string) =>
    readFileSync(join(dir, "instant-mcp.yaml"), "utf8");

  it("proposes the type as a comment, with the token endpoint and the scopes of the selected operations", async () => {
    const { dir, code, io } = await init(
      api(flow("https://auth.example.com/oauth/token")),
    );
    expect(code).toBe(0);
    const text = written(dir);
    expect(text).toContain(
      [
        "# credentials:",
        "#   type: oauth2-client-credentials",
        '#   tokenUrl: "https://auth.example.com/oauth/token"',
        "#   clientIdEnv: YOUR_CLIENT_ID_VARIABLE",
        "#   clientSecretEnv: YOUR_CLIENT_SECRET_VARIABLE",
        '#   scopes: ["read:items", "read:orders"]',
      ].join("\n"),
    );
    // Nothing is live until the operator names the variables.
    expect(
      (parseYaml(text) as { credentials?: unknown }).credentials,
    ).toBeUndefined();
    expect(io.out).toContain("with the client credentials flow");

    // With the comment marks removed and the variables named, it is a
    // configuration validate accepts.
    const section = text
      .split("\n")
      .filter((line) =>
        /^# {1,3}(credentials|type|tokenUrl|client|scopes)/.test(line),
      )
      .map((line) => line.slice(2))
      .join("\n")
      .replace("YOUR_CLIENT_ID_VARIABLE", "PETS_CLIENT_ID")
      .replace("YOUR_CLIENT_SECRET_VARIABLE", "PETS_CLIENT_SECRET");
    writeFileSync(join(dir, "instant-mcp.yaml"), `${text}\n${section}\n`);
    const checked = await cli([
      "validate",
      "--config",
      join(dir, "instant-mcp.yaml"),
    ]);
    expect(checked.io.err).toBe("");
    expect(checked.code).toBe(0);
  });

  it("reports the proposal in --json", async () => {
    const { io } = await init(
      api(flow("https://auth.example.com/oauth/token")),
      ["--json", "--dry-run"],
    );
    expect(
      (JSON.parse(io.out) as { credential: unknown }).credential,
    ).toMatchObject({
      state: "commented",
      clientCredentials: {
        tokenUrl: "https://auth.example.com/oauth/token",
        scopes: ["read:items", "read:orders"],
      },
    });
  });

  it("still writes a bearer token when --token-env says there is one", async () => {
    const { dir } = await init(
      api(flow("https://auth.example.com/oauth/token")),
      ["--token-env", "ORDERS_TOKEN"],
    );
    expect(
      (parseYaml(written(dir)) as { credentials: unknown }).credentials,
    ).toEqual({
      type: "bearer",
      env: "ORDERS_TOKEN",
    });
  });

  it.each([
    ["on plain http", "http://auth.example.com/token"],
    ["relative", "/oauth/token"],
    ["with a password", "https://a:b@auth.example.com/token"],
    ["with a line break", "https://auth.example.com/token\ncredentials: x"],
    ["that is not a string", 7],
  ])(
    "proposes a bearer token for a token endpoint %s",
    async (_what, tokenUrl) => {
      const { dir, code } = await init(api(flow(tokenUrl)));
      expect(code).toBe(0);
      const text = written(dir);
      expect(text).not.toContain("oauth2-client-credentials");
      expect(text).toContain("#   type: bearer");
      expect(
        (parseYaml(text) as { credentials?: unknown }).credentials,
      ).toBeUndefined();
    },
  );

  describe("with more than one OAuth scheme", () => {
    const scheme = (tokenUrl: string) => ({
      type: "oauth2",
      flows: { clientCredentials: { tokenUrl, scopes: {} } },
    });
    const twoSchemes = (security: unknown) => ({
      ...api({}),
      paths: {
        "/orders": {
          get: {
            operationId: "listOrders",
            security: [{ used: ["read:orders"] }],
            responses: { "200": { description: "ok" } },
          },
        },
        "/items": {
          get: {
            operationId: "listItems",
            security,
            responses: { "200": { description: "ok" } },
          },
        },
      },
      components: {
        securitySchemes: {
          // Declared first, and named by no operation that is selected.
          unused: scheme("https://other.example.com/token"),
          used: scheme("https://auth.example.com/token"),
        },
      },
    });

    it("proposes the token endpoint and scopes of the scheme the operations name, not of the first one declared", async () => {
      const { dir, io } = await init(twoSchemes([{ used: ["read:items"] }]));
      const text = written(dir);
      expect(text).toContain('#   tokenUrl: "https://auth.example.com/token"');
      expect(text).toContain('#   scopes: ["read:items", "read:orders"]');
      expect(text).not.toContain("other.example.com");
      expect(io.out).toContain("The document asks for used (OAuth 2.0)");
    });

    it("proposes no token endpoint when the operations name different schemes", async () => {
      const { dir, code } = await init(
        twoSchemes([{ unused: ["read:items"] }]),
      );
      expect(code).toBe(0);
      const text = written(dir);
      // One token cannot come from two endpoints; a bearer token is left
      // for the operator to obtain.
      expect(text).not.toContain("oauth2-client-credentials");
      expect(text).toContain("#   type: bearer");
    });

    it("operations --json gives the token endpoint of the scheme the read operations name", async () => {
      const dir = tempDir();
      const file = join(dir, "api.json");
      writeFileSync(
        file,
        JSON.stringify(twoSchemes([{ used: ["read:items"] }])),
      );
      const { io } = await cli(
        ["operations", file, "--base-url", "https://api.example.com", "--json"],
        { env: {} },
      );
      expect(
        (JSON.parse(io.out) as { credential: unknown }).credential,
      ).toMatchObject({
        scheme: "used",
        clientCredentials: { tokenUrl: "https://auth.example.com/token" },
      });
    });
  });

  it("leaves out a scope the configuration would refuse", () => {
    const doc = api(flow("https://auth.example.com/token"));
    const choice = chooseCredentialScheme(
      JSON.parse(
        JSON.stringify(doc).replace('"read:items"', '"read items\\n"'),
      ) as never,
      [{ operationId: "listItems", method: "GET", pathTemplate: "/items" }],
    );
    expect(choice).toMatchObject({
      ok: true,
      clientCredentials: { scopes: ["read:orders"] },
    });
  });
});

describe("install, connect and env with two credential variables", () => {
  function setup(env: Record<string, string> = {}) {
    const root = tempDir();
    const home = join(root, "home");
    const bin = join(root, "bin");
    mkdirSync(home);
    mkdirSync(bin);
    const config = join(root, "instant-mcp.yaml");
    writeFileSync(
      config,
      readFileSync(
        petstoreConfig(
          "https://api.example.com/v1",
          "https://auth.example.com/token",
          [],
        ),
        "utf8",
      ),
    );
    const deps: CliDeps = {
      platform: "linux",
      home,
      env: { PATH: bin, ...env },
      cwd: root,
    };
    return { home, config, deps };
  }
  const cursorEnv = (home: string) =>
    (
      JSON.parse(readFileSync(join(home, ".cursor", "mcp.json"), "utf8")) as {
        mcpServers: Record<string, { env: unknown }>;
      }
    ).mcpServers["pets"]?.env;

  it("install writes both variables empty, and names both", async () => {
    const t = setup();
    const { code, io } = await cli(
      ["install", "cursor", "--config", t.config, "--name", "pets"],
      t.deps,
    );
    expect(code).toBe(0);
    expect(cursorEnv(t.home)).toEqual({
      PETS_CLIENT_ID: "",
      PETS_CLIENT_SECRET: "",
    });
    expect(io.out).toContain(
      "reads PETS_CLIENT_ID and PETS_CLIENT_SECRET, and their values are not copied",
    );
  });

  it("install --copy-env copies both, prints neither, and fails when one is unset", async () => {
    const t = setup(ENV);
    const { code, io } = await cli(
      [
        "install",
        "cursor",
        "--config",
        t.config,
        "--name",
        "pets",
        "--copy-env",
      ],
      t.deps,
    );
    expect(code).toBe(0);
    expect(cursorEnv(t.home)).toEqual(ENV);
    expect(io.out).toContain(
      "The values of PETS_CLIENT_ID and PETS_CLIENT_SECRET are copied",
    );
    expect(io.out + io.err).not.toContain(CLIENT_SECRET);

    const unset = setup({ PETS_CLIENT_ID: "pets-client" });
    const failed = await cli(
      ["install", "cursor", "--config", unset.config, "--copy-env"],
      unset.deps,
    );
    expect(failed.code).toBe(1);
    expect(failed.io.err).toContain("PETS_CLIENT_SECRET is not set");
  });

  it("install redacts a copied secret whole when it starts with the client id", async () => {
    const id = "public-client";
    const secret = "public-client-sensitive-suffix";
    const t = setup({ PETS_CLIENT_ID: id, PETS_CLIENT_SECRET: secret });
    // A claude on PATH that fails and repeats what it was given. The
    // directory is one of this machine's, and on Windows its path has the
    // ":" that separates the entries of a POSIX PATH, so there the platform
    // is Windows and the file has an extension from PATHEXT.
    const host: NodeJS.Platform =
      process.platform === "win32" ? "win32" : "linux";
    const claude = join(
      t.deps.env?.["PATH"] ?? "",
      host === "win32" ? "claude.EXE" : "claude",
    );
    writeFileSync(claude, "");
    chmodSync(claude, 0o755);
    const { code, io } = await cli(
      [
        "install",
        "claude-code",
        "--config",
        t.config,
        "--name",
        "pets",
        "--copy-env",
      ],
      {
        ...t.deps,
        platform: host,
        exec: (_file, args) =>
          Promise.resolve({
            code: 1,
            stdout: "",
            stderr: `cannot add: ${args.join(" ")}`,
          }),
      },
    );
    expect(code).toBe(1);
    expect(io.err).toContain("cannot add:");
    expect(io.err).toContain("PETS_CLIENT_SECRET=***");
    expect(io.out + io.err).not.toContain("sensitive-suffix");
  });

  it("install shows a marker for each variable in a command", async () => {
    const t = setup();
    const { code, io } = await cli(
      ["install", "claude-code", "--config", t.config, "--name", "pets"],
      t.deps,
    );
    expect(code).toBe(0);
    expect(io.out).toContain("<value of PETS_CLIENT_ID>");
    expect(io.out).toContain("<value of PETS_CLIENT_SECRET>");
    expect(io.out).toContain("Put the values in this command");
  });

  it("connect names both variables", async () => {
    const t = setup();
    const { code, io } = await cli(
      ["connect", "--config", t.config, "--transport", "stdio"],
      t.deps,
    );
    expect(code).toBe(0);
    expect(io.out).toContain(
      "in place of <value of PETS_CLIENT_ID> and <value of PETS_CLIENT_SECRET>",
    );
    expect(io.out).toContain(
      'reads PETS_CLIENT_ID and PETS_CLIENT_SECRET: put the values in "env"',
    );
  });

  it("env refuses: no variable states a token endpoint", async () => {
    const t = setup();
    const { code, io } = await cli(["env", "--config", t.config], t.deps);
    expect(code).toBe(1);
    expect(io.out).toBe("");
    expect(io.err).toContain("cannot be expressed in environment variables");
    expect(io.err).toContain(
      "credentials: no variable states a token endpoint",
    );
  });
});
