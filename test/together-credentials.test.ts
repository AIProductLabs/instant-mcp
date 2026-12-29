// Several credentials for one request outside the executor
// (specs/275-two-credentials): what the configuration accepts, what the
// commands say, and when init proposes a list.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv } from "ajv";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { run, type CliDeps } from "../src/cli/run.js";
import {
  ConfigError,
  configJsonSchema,
  parseConfig,
} from "../src/config/index.js";
import { chooseCredentialScheme } from "../src/init/index.js";
import type { Json } from "../src/openapi/refs.js";
import { MemoryKeychain } from "./helpers/keychain.js";

const SECRET = "secret-275";
const ENV = { A: SECRET, B: `${SECRET}-b` };
const OUTPUT_SCHEMA = JSON.parse(
  readFileSync(join(__dirname, "../schema/cli-output.v1.schema.json"), "utf8"),
) as object;
const isOutput = new Ajv({ strict: false }).compile(OUTPUT_SCHEMA);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-together-"));
  dirs.push(dir);
  return dir;
}
async function cli(argv: string[], deps: CliDeps = { env: {} }) {
  let out = "";
  let err = "";
  const code = await run(
    argv,
    { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
    deps,
  );
  return { code, out, err };
}

const ID: Json = { type: "apiKey", in: "header", name: "X-App-Id" };
const KEY: Json = { type: "apiKey", in: "header", name: "X-App-Key" };
const TOKEN: Json = { type: "http", scheme: "bearer" };
const BASIC: Json = { type: "http", scheme: "basic" };
const COOKIE: Json = { type: "apiKey", in: "cookie", name: "sid" };
const DIGEST: Json = { type: "http", scheme: "digest" };
const Q_ID: Json = { type: "apiKey", in: "query", name: "app_id" };
const Q_KEY: Json = { type: "apiKey", in: "query", name: "app_key" };
const SCHEMES: Json = {
  id: ID,
  key: KEY,
  token: TOKEN,
  basic: BASIC,
  sid: COOKIE,
  digest: DIGEST,
  qId: Q_ID,
  qKey: Q_KEY,
  auth: { type: "apiKey", in: "header", name: "Authorization" },
};

/** One read for each `security`, named op0, op1, ... */
const api = (...security: Json[]) => ({
  openapi: "3.1.0",
  info: { title: "Items", version: "1.0.0" },
  servers: [{ url: "https://api.example.com" }],
  components: { securitySchemes: SCHEMES },
  paths: Object.fromEntries(
    security.map((one, i) => [
      `/items${i}`,
      {
        get: {
          operationId: `op${i}`,
          security: one,
          parameters: [
            { name: "app_id", in: "query", schema: { type: "string" } },
            { name: "app_key", in: "query", schema: { type: "string" } },
            { name: "q", in: "query", schema: { type: "string" } },
          ],
          responses: { "200": { description: "ok" } },
        },
      },
    ]),
  ),
});
const all = (...names: string[]): Json =>
  Object.fromEntries(names.map((name) => [name, []]));

const header = (name: string, env: string) => ({
  type: "header",
  header: name,
  env,
});
const query = (parameter: string, env: string) => ({
  type: "query",
  parameter,
  env,
});
const PAIR = [header("X-App-Id", "A"), header("X-App-Key", "B")];

const document = (credentials: unknown, more: object = {}) => ({
  version: 1,
  api: { openapi: "./api.json", baseUrl: "https://api.example.com" },
  operations: { op0: null },
  credentials,
  ...more,
});
function issues(doc: unknown, env: Record<string, string> = ENV) {
  try {
    parseConfig(doc, { source: "/etc/x.yaml", env });
  } catch (error) {
    if (error instanceof ConfigError) return error.issues;
    throw error;
  }
  throw new Error("expected ConfigError");
}
function configFile(credentials: unknown, security: Json = [all("id", "key")]) {
  const dir = tempDir();
  writeFileSync(join(dir, "api.json"), JSON.stringify(api(security)));
  const path = join(dir, "instant-mcp.json");
  writeFileSync(path, JSON.stringify(document(credentials)));
  return path;
}

describe("configuration: a list of credentials", () => {
  const matches = new Ajv({ strict: true }).compile(configJsonSchema());

  it.each([
    [PAIR],
    [[{ type: "bearer", env: "A" }, header("X-App-Key", "B")]],
    [[{ type: "bearer", keychain: "a/b" }, query("k", "B")]],
    [[query("app_id", "A"), query("app_key", "B")]],
  ])("accepts %j", (credentials) => {
    const doc = document(credentials);
    expect(
      parseConfig(doc, { source: "/etc/x.yaml", env: ENV }).credentials,
    ).toEqual({ type: "together", all: credentials });
    expect(matches(doc)).toBe(true);
  });

  it.each([
    [[], "credentials", "two credentials or more"],
    [[PAIR[0]], "credentials", "two credentials or more"],
    [
      Array.from({ length: 9 }, (_, i) => header(`X-${i}`, "A")),
      "credentials",
      "not list more than 8",
    ],
    [
      [PAIR[0], { type: "header", env: "B" }],
      "credentials[1].header",
      "is required",
    ],
    [[PAIR[0], { type: "bearer" }], "credentials[1].env", "is required"],
    [
      [PAIR[0], { type: "bearer", env: "B", keychain: "a/b" }],
      "credentials[1]",
      "env or keychain, not both",
    ],
    [
      [PAIR[0], { type: "bearer", env: "B", value: SECRET }],
      "credentials[1]",
      "unknown field 'value'",
    ],
    [
      [PAIR[0], { type: "basic", username: "u", env: "B" }],
      "credentials[1].type",
      "'bearer', 'header', 'query' or 'cookie' in a list",
    ],
    [[PAIR[0], { type: "person" }], "credentials[1].type", "in a list"],
    [{ type: "together", all: PAIR }, "credentials.type", "type must be"],
  ])("rejects %j, as the JSON Schema does", (credentials, path, message) => {
    const found = issues(document(credentials));
    expect(found).toHaveLength(1);
    expect(found[0]?.path).toBe(path);
    expect(found[0]?.message).toContain(message);
    expect(JSON.stringify(found)).not.toContain(SECRET);
    expect(matches(document(credentials))).toBe(false);
  });

  it.each([
    [[header("X-Key", "A"), header("x-key", "B")], "the x-key header"],
    [
      [{ type: "bearer", env: "A" }, header("authorization", "B")],
      "the authorization header",
    ],
    [
      [query("api_key", "A"), query("API.key", "B")],
      "the query parameter API.key",
    ],
  ])("refuses two in the same place: %j", (credentials, where) => {
    expect(issues(document(credentials))).toEqual([
      {
        path: "credentials[1]",
        message: `is sent in ${where}, as credentials[0] is: a request carries one of them`,
      },
    ]);
  });

  it("names every variable that is not set", () => {
    expect(issues(document(PAIR), { A: SECRET })).toEqual([
      {
        path: "credentials[1].env",
        message: "environment variable B is not set",
      },
    ]);
    expect(issues(document(PAIR), {})).toHaveLength(2);
  });

  it("refuses a header that api.headers also sets", () => {
    const doc = document(PAIR);
    const found = issues({
      ...doc,
      api: { ...doc.api, headers: { "x-app-key": "v" } },
    });
    expect(found[0]?.message).toContain("named by credentials[1].header");
  });

  it("refuses a request by hand that sets one of them", () => {
    const request = {
      method: "GET",
      path: "/x",
      query: { APP_KEY: "v" },
      headers: { "x-app-id": "v" },
    };
    const found = issues({
      version: 1,
      api: { baseUrl: "https://api.example.com" },
      operations: { op0: { request } },
      credentials: [header("X-App-Id", "A"), query("app_key", "B")],
    });
    expect(found.map((i) => i.message).join("\n")).toMatch(
      /credentials\[1\]\.parameter[^]*credentials\[0\]\.header/,
    );
  });

  it("refuses a key in the query with api.mcp, wherever it is in the list", () => {
    const found = issues({
      ...document([PAIR[0], query("k", "B")]),
      api: {
        mcp: {
          url: "https://mcp.example.com/mcp",
          tools: "./t.json",
          sha256: "0".repeat(64),
        },
      },
    });
    expect(found).toMatchObject([{ path: "credentials[1].type" }]);
  });
});

describe("commands with a list", () => {
  it("validate accepts it, and does not say that a header is missing", async () => {
    const config = configFile(PAIR);
    const { code, out, err } = await cli(
      ["validate", "--config", config, "--check-credentials"],
      { env: ENV },
    );
    expect(code).toBe(0);
    expect(out).toContain("Credentials: all 2 are there");
    expect(err).not.toContain("does not send");
    expect(out + err).not.toContain(SECRET);
  });

  it("validate warns of every key in the URL, and offers neither to the agent", async () => {
    const config = configFile(
      [query("app_id", "A"), query("app_key", "B")],
      [all("qId", "qKey")],
    );
    const { code, out, err } = await cli(
      ["validate", "--config", config, "--json"],
      { env: ENV },
    );
    expect(code).toBe(0);
    expect(out).toContain("query parameters app_id and app_key");
    expect(out + err).not.toContain(SECRET);
    const parsed = parseConfig(
      JSON.parse(readFileSync(config, "utf8")) as unknown,
      { source: config, env: ENV },
    );
    const { buildCatalog } = await import("../src/lib/catalog.js");
    const { loadApiDescription } = await import("../src/lib/description.js");
    const catalog = buildCatalog(
      parsed,
      await loadApiDescription(join(config, "../api.json")),
    );
    const schema = JSON.stringify(catalog.tools[0]);
    expect(schema).toContain('"q"');
    expect(schema).not.toContain("app_");
  });

  it("names the keychain entry that is missing", async () => {
    const { code, err } = await cli(
      [
        "validate",
        "--config",
        configFile([
          { type: "bearer", keychain: "a/one" },
          { type: "header", header: "X-Two", keychain: "a/two" },
        ]),
      ],
      { env: {}, keychain: new MemoryKeychain({ "a/one": SECRET }) },
    );
    expect(code).toBe(1);
    expect(err).toContain("credentials[1].keychain");
    expect(err).toContain("a/two");
    expect(err).not.toContain("a/one");
  });

  it("env says that variables cannot state it", async () => {
    const { code, err } = await cli(["env", "--config", configFile(PAIR)], {
      env: {},
    });
    expect(code).toBe(1);
    expect(err).toContain("the file sends 2 credentials together");
  });
});

/** Runs init on a description and gives the file it wrote. */
async function init(security: Json[], ...options: string[]) {
  const dir = tempDir();
  const path = join(dir, "api.json");
  writeFileSync(path, JSON.stringify(api(...security)));
  const argv = ["init", path, "--out", dir, ...options];
  const json = await cli([...argv, "--dry-run", "--json"]);
  const result = await cli(argv);
  const text = readFileSync(join(dir, "instant-mcp.yaml"), "utf8");
  const output = JSON.parse(json.out) as { credential: unknown };
  expect(isOutput(output), JSON.stringify(isOutput.errors)).toBe(true);
  return { ...result, text, credential: output.credential };
}
const sectionOf = (text: string) =>
  (parseYaml(text) as { credentials?: unknown }).credentials;
/** The file as a person completes it: the first "# " removed from the list. */
const completed = (text: string) => {
  const at = text.indexOf("# credentials:");
  expect(at).toBeGreaterThan(0);
  return text.slice(0, at) + text.slice(at).replace(/^# /gm, "");
};

describe("init", () => {
  it.each([
    [
      ["id", "key"],
      ["header", "header"],
    ],
    [
      ["token", "key"],
      ["bearer", "header"],
    ],
    [
      ["qId", "qKey"],
      ["query", "query"],
    ],
    [
      ["key", "qId"],
      ["header", "query"],
    ],
    [
      ["key", "sid"],
      ["header", "cookie"],
    ],
  ])("proposes a list for %j", async (names, types) => {
    const { code, out, text, credential } = await init([[all(...names)]]);
    expect(code).toBe(0);
    expect(out).toContain("Credentials: written as a comment. op0 needs");
    expect(sectionOf(text)).toBeUndefined();
    const parsed = parseConfig(parseYaml(completed(text)), {
      source: "/etc/x.yaml",
      env: { YOUR_VARIABLE_1: "a", YOUR_VARIABLE_2: "b" },
    });
    expect(parsed.credentials).toMatchObject({
      type: "together",
      all: types.map((type, i) => ({ type, env: `YOUR_VARIABLE_${i + 1}` })),
    });
    expect(credential).toMatchObject({
      state: "together",
      schemes: types.map((type, i) => ({ type, name: names[i] })),
    });
  });

  it("does not guess which one --token-env is for", async () => {
    const { text, out } = await init([[all("id", "key")]], "--token-env", "T");
    expect(sectionOf(text)).toBeUndefined();
    expect(out).toContain("name the variable or the keychain entry");
  });

  it.each([
    [["key", "digest"], "digest (HTTP authentication)"],
    [["basic", "key"], "basic (HTTP basic)"],
    [["token", "auth"], "auth (API key in the Authorization header)"],
    [["basic", "digest"], "digest (HTTP authentication)"],
  ])(
    "says what is missing for %j, and writes no section",
    async (names, missing) => {
      for (const options of [[], ["--token-env", "T"]]) {
        const { code, out, text, credential } = await init(
          [[all(...names)]],
          ...options,
        );
        expect(code).toBe(0);
        expect(out).toContain(`Instant MCP cannot send ${missing}`);
        expect(text.replace(/\n# /g, " ")).toContain(`cannot send ${missing}`);
        expect(text).not.toMatch(/^#? ?credentials:/m);
        expect(credential).toMatchObject({
          state: "incomplete",
          unmet: {
            operation: "op0",
            missing: [{ name: missing.split(" ")[0] }],
          },
        });
      }
    },
  );

  it("keeps the credential the others use, and says it is not complete", async () => {
    const { out, text, credential } = await init(
      [[all("key")], [all("key", "digest")]],
      "--token-env",
      "T",
    );
    expect(sectionOf(text)).toEqual(header("X-App-Key", "T"));
    expect(text).toContain("# Not complete: op1 needs");
    expect(out).toContain("Not complete: op1 needs");
    expect(credential).toMatchObject({
      state: "written",
      unmet: { missing: [{ name: "digest" }] },
    });
  });
});

describe("chooseCredentialScheme", () => {
  const choose = (...security: Json[]) => {
    const choice = chooseCredentialScheme(
      api(...security) as unknown as Json,
      security.map((_, i) => ({
        operationId: `op${i}`,
        method: "GET",
        pathTemplate: `/items${i}`,
      })),
    );
    if (!choice.ok)
      return { together: choice.together?.schemes.map((s) => s.name) };
    return {
      together: choice.together?.schemes.map((s) => s.name),
      missing: choice.unmet?.missing.map((s) => s.name),
      scheme: choice.scheme?.name,
    };
  };

  it.each<[string, Json[], string[] | undefined, string[] | undefined]>([
    ["one is enough", [[all("id", "key"), all("token")]], undefined, undefined],
    [
      "a pair and one of the pair",
      [[all("id", "key")], [all("key")]],
      ["id", "key"],
      undefined,
    ],
    [
      "a pair and another credential",
      [[all("id", "key")], [all("token")]],
      ["id", "key", "token"],
      undefined,
    ],
    [
      "two pairs that share one",
      [[all("id", "key")], [all("id", "token")]],
      ["id", "key", "token"],
      undefined,
    ],
    [
      "a pair out of the URL is preferred",
      [[all("qId", "qKey"), all("id", "key")]],
      ["id", "key"],
      undefined,
    ],
    [
      "a pair without a cookie is preferred",
      [[all("id", "sid"), all("qId", "qKey")]],
      ["qId", "qKey"],
      undefined,
    ],
    [
      "a pair that can be sent is preferred",
      [[all("id", "digest"), all("qId", "qKey")]],
      ["qId", "qKey"],
      undefined,
    ],
    [
      "an alternative that fits the credential of another operation",
      [[all("auth", "key"), all("token", "key")], [all("token")]],
      ["token", "key"],
      undefined,
    ],
    [
      "the same, with the other operation first",
      [[all("token")], [all("auth", "key"), all("token", "key")]],
      ["token", "key"],
      undefined,
    ],
    [
      "an alternative that fits another pair",
      [[all("auth", "key"), all("token", "key")], [all("token", "id")]],
      ["token", "key", "id"],
      undefined,
    ],
    [
      "one of two credentials another operation accepts",
      [[all("auth", "key")], [all("token"), all("id")]],
      ["auth", "key", "id"],
      undefined,
    ],
    [
      "a key in the URL, when nothing else fits",
      [[all("auth", "key"), all("qId", "qKey")], [all("token")]],
      ["qId", "qKey", "token"],
      undefined,
    ],
    [
      "a pair that conflicts with another operation, and one that does not",
      [[all("auth", "key")], [all("token", "id")], [all("token")]],
      ["token", "id"],
      ["auth", "key"],
    ],
    [
      "a pair another operation accepts in place of one credential",
      [[all("token", "key")], [all("auth"), all("token", "key")]],
      ["token", "key"],
      undefined,
    ],
    [
      "a pair another operation accepts in place of HTTP Basic",
      [[all("id", "key")], [all("basic"), all("id", "key")]],
      ["id", "key"],
      undefined,
    ],
    [
      "a key in the URL another operation accepts in place of a header",
      [[all("token", "key")], [all("auth"), all("qId")]],
      ["token", "key", "qId"],
      undefined,
    ],
    [
      "an operation that takes only a key in the URL, and one with a header",
      [[all("id", "key")], [all("id")], [all("qKey")]],
      ["id", "key", "qKey"],
      undefined,
    ],
    [
      "either of two shared credentials, beside a pair that is not met",
      [[all("auth", "key")], [all("token", "id")], [all("token"), all("id")]],
      ["auth", "key", "id"],
      ["token", "id"],
    ],
    [
      "a pair beside HTTP Basic",
      [[all("basic")], [all("id", "key")]],
      undefined,
      ["id", "key"],
    ],
    [
      "a pair, and one that cannot be sent",
      [[all("id", "key")], [all("id", "digest")]],
      ["id", "key"],
      ["digest"],
    ],
    [
      "a scheme that is not declared",
      [[all("id", "nowhere")]],
      undefined,
      ["nowhere"],
    ],
    ["nothing is needed", [[all("id", "key"), {}]], undefined, undefined],
  ])("%s", (_name, security, together, missing) => {
    expect(choose(...security)).toMatchObject({ together, missing });
  });
});

it("gives up on a description made to have too many combinations", () => {
  const names = Array.from({ length: 24 }, (_, i) => `s${i}`);
  const doc = {
    ...api(
      ...Array.from({ length: 12 }, (_, i) =>
        names.map((name) => all(name, names[(i * 5 + 7) % 24] ?? "", "key")),
      ),
      [all("basic")],
    ),
    components: {
      securitySchemes: {
        key: KEY,
        basic: BASIC,
        ...Object.fromEntries(
          names.map((name) => [
            name,
            { type: "apiKey", in: "header", name: `X-${name}` },
          ]),
        ),
      },
    },
  };
  const started = performance.now();
  const choice = chooseCredentialScheme(
    doc as unknown as Json,
    Array.from({ length: 13 }, (_, i) => ({
      operationId: `op${i}`,
      method: "GET",
      pathTemplate: `/items${i}`,
    })),
  );
  expect(performance.now() - started).toBeLessThan(5000);
  expect(choice).toMatchObject({ ok: true, unmet: { operation: "op0" } });
});

describe("init with --username-env", () => {
  const BASIC_FLAGS = ["--username-env", "WHO", "--token-env", "PASS"];

  it.each([
    ["a pair a list can send", ["id", "key"], ["id", "key"]],
    [
      "a pair with one that cannot be sent",
      ["key", "digest"],
      ["key", "digest"],
    ],
    ["HTTP Basic beside a header", ["basic", "key"], ["key"]],
  ])(
    "sends HTTP Basic for %s, and says what is missing",
    async (_name, names, missing) => {
      const { code, out, text, credential } = await init(
        [[all(...names)]],
        ...BASIC_FLAGS,
      );
      expect(code).toBe(0);
      expect(sectionOf(text)).toEqual({
        type: "basic",
        usernameEnv: "WHO",
        env: "PASS",
      });
      expect(text).toContain("# Not complete: op0 needs");
      expect(out).toContain("Not complete: op0 needs");
      expect(credential).toMatchObject({
        state: "written",
        type: "basic",
        unmet: { missing: missing.map((name) => ({ name })) },
      });
    },
  );

  it("sends HTTP Basic with the password in the keychain", async () => {
    const { text } = await init(
      [[all("id", "key")]],
      "--username-env",
      "WHO",
      "--keychain",
      "a/b",
    );
    expect(sectionOf(text)).toEqual({
      type: "basic",
      usernameEnv: "WHO",
      keychain: "a/b",
    });
  });

  it("does not get a list where the operations share no credential", async () => {
    const path = join(tempDir(), "api.json");
    writeFileSync(
      path,
      JSON.stringify(api([all("id", "key")], [all("id")], [all("key")])),
    );
    const { code, err } = await cli([
      "init",
      path,
      "--dry-run",
      ...BASIC_FLAGS,
    ]);
    expect(code).toBe(1);
    expect(err).toContain("need different credentials");
  });
});

describe("operations that share no one credential", () => {
  const PAIR_AND_EACH = [[all("id", "key")], [all("id")], [all("key")]];

  it("get the list that one of them needs anyway", async () => {
    const { text, credential } = await init(PAIR_AND_EACH);
    expect(credential).toMatchObject({
      state: "together",
      schemes: [{ name: "id" }, { name: "key" }],
    });
    expect(completed(text)).toContain("env: YOUR_VARIABLE_2");
  });

  it("are refused as before when none needs several, or a list cannot serve all", async () => {
    for (const security of [
      [[all("id")], [all("key")]],
      [[all("id", "digest")], [all("id")], [all("key")]],
    ]) {
      const path = join(tempDir(), "api.json");
      writeFileSync(path, JSON.stringify(api(...security)));
      const { code, err } = await cli(["init", path, "--dry-run"]);
      expect(code).toBe(1);
      expect(err).toContain("need different credentials");
    }
  });

  it("are refused by serve --api, which sends one", async () => {
    const path = join(tempDir(), "api.json");
    writeFileSync(path, JSON.stringify(api(...PAIR_AND_EACH)));
    const { code, err } = await cli(
      ["serve", "--api", path, "--print-config"],
      { env: ENV, cwd: tempDir() },
    );
    expect(code).toBe(1);
    expect(err).toContain("need different credentials");
  });
});

describe("where one secret is given", () => {
  it("serve --api sends it as before, and says what else is needed", async () => {
    const path = join(tempDir(), "api.json");
    writeFileSync(path, JSON.stringify(api([all("id", "key")])));
    const { code, out, err } = await cli(
      ["serve", "--api", path, "--token-env", "A", "--print-config"],
      { env: ENV, cwd: tempDir() },
    );
    expect(code).toBe(0);
    expect(sectionOf(out)).toEqual(header("X-App-Id", "A"));
    expect(err).toContain("op0 needs id (API key in the X-App-Id header) and");
    expect(err).toContain("sends one credential");
  });

  it("operations lists the schemes that go together", async () => {
    const path = join(tempDir(), "api.json");
    writeFileSync(path, JSON.stringify(api([all("id", "key")])));
    const text = await cli(["operations", path]);
    expect(text.out).toContain("Some operations need several in one request");
    const json = await cli(["operations", path, "--json"]);
    const output = JSON.parse(json.out) as unknown;
    expect(isOutput(output)).toBe(true);
    expect(output).toMatchObject({
      credential: { together: [{ scheme: "id" }, { scheme: "key" }] },
    });
  });
});
