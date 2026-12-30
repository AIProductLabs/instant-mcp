// Setting up one account's sign-in (specs/316-account-refresh-token, step 5):
// what `init` proposes for an API a person signs in to, and the variables
// that `install` and `connect` name (FR-014).
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { run, type CliIo } from "../src/cli/run.js";
import { generateStoreKey } from "../src/store/index.js";

const PETSTORE = resolve(__dirname, "openapi/fixtures/petstore.yaml");

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-setup-"));
  dirs.push(dir);
  return dir;
}

async function cli(args: string[], env: Record<string, string> = {}) {
  const io = {
    out: "",
    err: "",
    stdout: (text: string) => void (io.out += text),
    stderr: (text: string) => void (io.err += text),
  } satisfies CliIo & { out: string; err: string };
  const home = tempDir();
  const code = await run(args, io, {
    env: { PATH: "", HOME: home, ...env },
    home,
    platform: "linux",
  });
  return { code, out: io.out, err: io.err, home };
}

const AUTHORIZE = "https://auth.example.com/authorize";
const TOKEN = "https://auth.example.com/token";

const api = (flows: Record<string, unknown>) => ({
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
  },
  components: { securitySchemes: { oauth: { type: "oauth2", flows } } },
});
const signIn = (more: Record<string, unknown> = {}) => ({
  authorizationCode: {
    authorizationUrl: AUTHORIZE,
    tokenUrl: TOKEN,
    scopes: {},
    ...more,
  },
});

async function init(doc: unknown, extra: string[] = []) {
  const dir = tempDir();
  const file = join(dir, "api.json");
  writeFileSync(file, JSON.stringify(doc));
  const base = ["--base-url", "https://api.example.com"];
  const result = await cli(["init", file, "--out", dir, ...base, ...extra]);
  const config = join(dir, "instant-mcp.yaml");
  return {
    ...result,
    config,
    file,
    text: existsSync(config) ? readFileSync(config, "utf8") : "",
  };
}

describe("init for an API a person signs in to", () => {
  it("proposes the sign-in as a comment, which validate accepts once it is uncommented", async () => {
    const { code, out, text, config } = await init(api(signIn()));
    expect(code).toBe(0);
    expect(
      (parseYaml(text) as { credentials?: unknown }).credentials,
    ).toBeUndefined();
    expect(out).toContain("which a person signs in to");
    expect(out).toContain("instant-mcp auth login");

    // As the comment says: from "# credentials:" on, without the "# ".
    const lines = text.split("\n");
    const from = lines.indexOf("# credentials:");
    let to = from;
    while (lines[to]?.startsWith("# ")) to += 1;
    const uncommented = lines.map((line, i) =>
      i >= from && i < to ? line.slice(2) : line,
    );
    writeFileSync(config, uncommented.join("\n"));
    const live = parseYaml(uncommented.join("\n")) as Record<string, unknown>;
    expect(live["credentials"]).toEqual({
      type: "oauth2-refresh-token",
      provider: {
        name: "auth.example.com",
        authorizationEndpoint: AUTHORIZE,
        tokenEndpoint: TOKEN,
        clientId: "YOUR_CLIENT_ID",
        // Those of the read that was selected, not of the write.
        scopes: ["read:orders"],
      },
    });
    const checked = await cli(["validate", "--config", config], {
      INSTANT_MCP_STORE_KEY: generateStoreKey(),
    });
    expect(checked.code, checked.err).toBe(0);
    expect(checked.err).toContain("instant-mcp auth login");
  });

  it("reports the proposal in --json, as operations does", async () => {
    const { out, file } = await init(api(signIn({ refreshUrl: TOKEN })), [
      "--json",
      "--dry-run",
    ]);
    expect(JSON.parse(out)).toMatchObject({
      credential: {
        state: "commented",
        authorizationCode: {
          authorizationUrl: AUTHORIZE,
          tokenUrl: TOKEN,
          scopes: ["read:orders"],
        },
      },
    });
    const operations = await cli(["operations", file, "--json"]);
    const { credential } = JSON.parse(operations.out) as {
      credential: Record<string, unknown>;
    };
    expect(credential["authorizationCode"]).toEqual({
      authorizationUrl: AUTHORIZE,
      tokenUrl: TOKEN,
    });
  });

  it("prefers the client credentials flow, where nobody signs in", async () => {
    const both = api({
      ...signIn(),
      clientCredentials: { tokenUrl: TOKEN, scopes: {} },
    });
    const json = await init(both, ["--json", "--dry-run"]);
    const { credential } = JSON.parse(json.out) as {
      credential: Record<string, unknown>;
    };
    expect(credential).toHaveProperty("clientCredentials");
    expect(credential).not.toHaveProperty("authorizationCode");
    const { text } = await init(both);
    expect(text).toContain("#   type: oauth2-client-credentials");
    expect(text).not.toContain("oauth2-refresh-token");
  });

  it.each<[string, Record<string, unknown>]>([
    ["no address to sign in at", { authorizationUrl: undefined }],
    ["one on plain http", { authorizationUrl: "http://auth.example.com/a" }],
    [
      "one with a line break",
      { authorizationUrl: `${AUTHORIZE}\ncredentials: x` },
    ],
    ["a relative token endpoint", { tokenUrl: "/token" }],
    [
      "another address for renewals",
      { refreshUrl: "https://auth.example.com/refresh" },
    ],
  ])("proposes a bearer token for %s", async (_, more) => {
    const { code, text } = await init(api(signIn(more)));
    expect(code).toBe(0);
    expect(text).not.toContain("oauth2-refresh-token");
    expect(text).toContain("#   type: bearer");
  });
});

const KEY = "s3cret-store-key";

function configuration(more: Record<string, unknown>): string {
  const file = join(tempDir(), "instant-mcp.json");
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      api: { openapi: PETSTORE, baseUrl: "https://api.example.com" },
      operations: { listPets: {} },
      store: { path: "./s.db", keyEnv: "STORE_KEY" },
      ...more,
    }),
  );
  return file;
}
const account = (
  provider: Record<string, unknown> = {},
  more: Record<string, unknown> = {},
) => ({
  credentials: {
    type: "oauth2-refresh-token",
    provider: {
      name: "Example",
      authorizationEndpoint: AUTHORIZE,
      tokenEndpoint: TOKEN,
      clientId: "client-1",
      ...provider,
    },
    ...more,
  },
});

describe("install and connect name every variable (FR-014)", () => {
  const install = async (config: string, env = {}, extra: string[] = []) => {
    const result = await cli(
      ["install", "cursor", "--config", config, "--name", "pets", ...extra],
      env,
    );
    const file = join(result.home, ".cursor/mcp.json");
    const doc = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as {
          mcpServers: { pets: { env?: unknown } };
        })
      : undefined;
    return { ...result, env: doc?.mcpServers.pets.env };
  };

  it("writes the store's key for a client without a secret, and says to sign in", async () => {
    const config = configuration(account());
    const result = await install(config);
    expect(result.code, result.err).toBe(0);
    expect(result.env).toEqual({ STORE_KEY: "" });
    expect(result.out).toContain("The server reads STORE_KEY");
    expect(result.out).toContain(
      `npx instant-mcp auth login --config ${config}`,
    );
    // No keychain entry can hold a store's key.
    expect(result.out).not.toContain("secret set");
  });

  it("copies each value with --copy-env, and prints none", async () => {
    const config = configuration(
      account(
        { clientSecretEnv: "CLIENT_SECRET" },
        { refreshTokenEnv: "FIRST_TOKEN" },
      ),
    );
    const env = { CLIENT_SECRET: "s3cret-a", FIRST_TOKEN: "s3cret-b" };
    const missing = await install(config, env, ["--copy-env"]);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("STORE_KEY is not set");
    const all = { ...env, STORE_KEY: KEY };
    const result = await install(config, all, ["--copy-env"]);
    expect(result.env).toEqual(all);
    expect(result.out).not.toContain("s3cret");
    // The first token is given: there is nobody to sign in.
    expect(result.out).not.toContain("auth login");
  });

  it("names the store's key also beside another credential, and does not need an old key", async () => {
    const config = configuration({
      credentials: { type: "bearer", env: "TOKEN" },
      store: { path: "./s.db", keyEnv: ["STORE_KEY", "OLD_KEY"] },
    });
    const result = await install(config, { TOKEN: "t", STORE_KEY: KEY }, [
      "--copy-env",
    ]);
    expect(result.code, result.err).toBe(0);
    expect(result.env).toEqual({ TOKEN: "t", STORE_KEY: KEY, OLD_KEY: "" });
  });

  it("is said by connect too, for a file and for a command", async () => {
    const config = configuration(account({ clientSecretEnv: "CLIENT_SECRET" }));
    const connect = (client: string) =>
      cli(["connect", "--config", config, "--client", client]);
    const cursor = await connect("cursor");
    expect(cursor.code, cursor.err).toBe(0);
    expect(cursor.out).toContain('"CLIENT_SECRET": ""');
    expect(cursor.out).toContain('"STORE_KEY": ""');
    expect(cursor.out).toContain("auth login --config");
    const code = await connect("claude-code");
    expect(code.out).toContain("STORE_KEY=<value of STORE_KEY>");
    expect(code.out).toContain("auth login --config");
  });
});
