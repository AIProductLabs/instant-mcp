import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ConfigError,
  DEFAULT_MAX_DOCUMENT_BYTES,
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_TIMEOUT_MS,
  LocalFileConfigProvider,
  MAX_DOCUMENT_BYTES_LIMIT,
  loadConfigFile,
  parseConfig,
  type ConfigProvider,
} from "../src/config/index.js";

const SECRET = "s3cr3t-SENTINEL-value";
const SOURCE = "/etc/instant-mcp/config.yaml";

function base(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    api: { openapi: "./petstore.yaml", baseUrl: "https://api.example.com" },
    operations: { listPets: null },
    ...overrides,
  };
}

function errorOf(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return err as ConfigError;
  }
  throw new Error("expected ConfigError");
}

async function rejectionOf(p: Promise<unknown>): Promise<ConfigError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return err as ConfigError;
  }
  throw new Error("expected ConfigError");
}

function paths(err: ConfigError): string[] {
  return err.issues.map((i) => i.path);
}

describe("parseConfig: valid documents", () => {
  it("applies safe defaults", () => {
    const cfg = parseConfig(base(), { source: SOURCE, env: {} });
    expect(cfg.version).toBe(1);
    expect(cfg.source).toBe(SOURCE);
    expect(cfg.http).toEqual({
      timeoutMs: DEFAULT_TIMEOUT_MS,
      maxResponseBytes: DEFAULT_MAX_RESPONSE_BYTES,
      allowPrivateNetwork: false,
    });
    expect(cfg.credentials).toBeUndefined();
    expect(cfg.operations.get("listPets")).toEqual({ allowWrite: false });
  });

  it("defaults and accepts api.maxDocumentBytes", () => {
    expect(
      parseConfig(base(), { source: SOURCE, env: {} }).api.maxDocumentBytes,
    ).toBe(DEFAULT_MAX_DOCUMENT_BYTES);
    const cfg = parseConfig(
      base({
        api: {
          openapi: "a.yaml",
          baseUrl: "http://x.test",
          maxDocumentBytes: MAX_DOCUMENT_BYTES_LIMIT,
        },
      }),
      { source: SOURCE, env: {} },
    );
    expect(cfg.api.maxDocumentBytes).toBe(MAX_DOCUMENT_BYTES_LIMIT);
  });

  it("keeps writes disabled unless opted in per operation", () => {
    const cfg = parseConfig(
      base({
        operations: {
          listPets: null,
          getPet: {},
          createPet: { allowWrite: true },
          deletePet: { allowWrite: false },
        },
      }),
      { source: SOURCE, env: {} },
    );
    expect(Object.fromEntries(cfg.operations)).toEqual({
      listPets: { allowWrite: false },
      getPet: { allowWrite: false },
      createPet: { allowWrite: true },
      deletePet: { allowWrite: false },
    });
  });

  it("resolves the OpenAPI path relative to the config file", () => {
    const cfg = parseConfig(
      base({ api: { openapi: "../specs/api.json", baseUrl: "http://x.test" } }),
      { source: "/srv/app/conf/config.yaml", env: {} },
    );
    // resolve: on Windows a path that starts with "/" is on the current drive.
    expect(cfg.api.openapi).toBe(resolve("/srv/app/specs/api.json"));
  });

  it("keeps an absolute OpenAPI path", () => {
    const cfg = parseConfig(
      base({ api: { openapi: "/opt/api.yaml", baseUrl: "http://x.test" } }),
      { source: SOURCE, env: {} },
    );
    expect(cfg.api.openapi).toBe(resolve("/opt/api.yaml"));
  });

  it.each([
    ["https://api.example.com", "https://api.example.com"],
    ["https://api.example.com/", "https://api.example.com"],
    ["https://API.example.com:8443/v1/", "https://api.example.com:8443/v1"],
    ["http://api.example.com:80/base", "http://api.example.com/base"],
  ])("normalizes baseUrl %s", (input, expected) => {
    const cfg = parseConfig(
      base({ api: { openapi: "a.yaml", baseUrl: input } }),
      { source: SOURCE, env: {} },
    );
    expect(cfg.api.baseUrl).toBe(expected);
  });

  it("accepts bearer and header credential references", () => {
    const env = { PET_TOKEN: SECRET };
    const bearer = parseConfig(
      base({ credentials: { type: "bearer", env: "PET_TOKEN" } }),
      { source: SOURCE, env },
    );
    expect(bearer.credentials).toEqual({ type: "bearer", env: "PET_TOKEN" });

    const header = parseConfig(
      base({
        credentials: { type: "header", env: "PET_TOKEN", header: "X-API-Key" },
      }),
      { source: SOURCE, env },
    );
    expect(header.credentials).toEqual({
      type: "header",
      env: "PET_TOKEN",
      header: "X-API-Key",
    });
    // The resolved config holds the reference, never the secret.
    expect(JSON.stringify(header)).not.toContain(SECRET);
  });

  it("accepts operator http settings", () => {
    const cfg = parseConfig(
      base({
        http: {
          timeoutMs: 5000,
          maxResponseBytes: 1024,
          allowPrivateNetwork: true,
        },
      }),
      { source: SOURCE, env: {} },
    );
    expect(cfg.http).toEqual({
      timeoutMs: 5000,
      maxResponseBytes: 1024,
      allowPrivateNetwork: true,
    });
  });
});

describe("parseConfig: invalid documents", () => {
  it("rejects a non-object document", () => {
    const err = errorOf(() => parseConfig("hello", { source: SOURCE }));
    expect(err.message).toContain(SOURCE);
  });

  it("reports every missing required field with its path", () => {
    const err = errorOf(() => parseConfig({}, { source: SOURCE, env: {} }));
    expect(paths(err)).toEqual(["version", "api", "operations"]);
    expect(err.message).toContain("api: is required");
  });

  it.each([2, "1", undefined])("rejects version %s", (version) => {
    const err = errorOf(() =>
      parseConfig(base({ version }), { source: SOURCE, env: {} }),
    );
    expect(err.issues).toEqual([
      {
        path: "version",
        message: "unsupported or missing version; expected 1",
      },
    ]);
  });

  it.each([
    ["not a url", "must be an absolute URL"],
    ["ftp://api.example.com", "must use http or https"],
    ["file:///etc/passwd", "must use http or https"],
    ["https://api.example.com/?a=1", "must not contain a query"],
    ["https://api.example.com/#x", "must not contain a fragment"],
    [`https://user:${SECRET}@api.example.com`, "must not contain credentials"],
  ])("rejects baseUrl %s", (baseUrl, message) => {
    const err = errorOf(() =>
      parseConfig(base({ api: { openapi: "a.yaml", baseUrl } }), {
        source: SOURCE,
        env: {},
      }),
    );
    expect(paths(err)).toEqual(["api.baseUrl"]);
    expect(err.issues[0]?.message).toContain(message);
    expect(err.message).not.toContain(SECRET);
  });

  it("rejects a remote OpenAPI location", () => {
    const err = errorOf(() =>
      parseConfig(
        base({
          api: {
            openapi: "https://example.com/openapi.json",
            baseUrl: "https://a.test",
          },
        }),
        { source: SOURCE, env: {} },
      ),
    );
    expect(err.issues).toEqual([
      { path: "api.openapi", message: "must be a local file path, not a URL" },
    ]);
  });

  it("rejects an empty operation allowlist", () => {
    const err = errorOf(() =>
      parseConfig(base({ operations: {} }), { source: SOURCE, env: {} }),
    );
    expect(err.issues).toEqual([
      {
        path: "operations",
        message: "no operations selected; list at least one operationId",
      },
    ]);
  });

  it("rejects a non-boolean allowWrite with a qualified path", () => {
    const err = errorOf(() =>
      parseConfig(
        base({ operations: { "pets.create": { allowWrite: "yes" } } }),
        {
          source: SOURCE,
          env: {},
        },
      ),
    );
    expect(err.issues).toEqual([
      {
        path: 'operations["pets.create"].allowWrite',
        message: "must be true or false",
      },
    ]);
  });

  it("rejects unknown operation options", () => {
    const err = errorOf(() =>
      parseConfig(base({ operations: { listPets: { cache: true } } }), {
        source: SOURCE,
        env: {},
      }),
    );
    expect(err.issues).toEqual([
      { path: "operations.listPets", message: "unknown field 'cache'" },
    ]);
  });

  it("rejects a __proto__ operationId instead of dropping it", () => {
    const raw = JSON.parse(
      '{"version":1,"api":{"openapi":"a","baseUrl":"https://a.test"},"operations":{"__proto__":{"allowWrite":true}}}',
    ) as unknown;
    const err = errorOf(() => parseConfig(raw, { source: SOURCE, env: {} }));
    expect(paths(err)).toContain('operations["__proto__"]');
  });

  it("rejects inline secrets without echoing them", () => {
    const err = errorOf(() =>
      parseConfig(
        base({
          credentials: { type: "bearer", env: "PET_TOKEN", value: SECRET },
          token: SECRET,
        }),
        { source: SOURCE, env: { PET_TOKEN: "x" } },
      ),
    );
    expect(err.issues).toEqual(
      expect.arrayContaining([
        { path: "credentials", message: "unknown field 'value'" },
        { path: "", message: "unknown field 'token'" },
      ]),
    );
    expect(err.message).not.toContain(SECRET);
  });

  it.each([
    [{ type: "digest", env: "T" }, "credentials.type"],
    [{ type: "bearer", env: "not-valid" }, "credentials.env"],
    [{ type: "header", env: "T" }, "credentials.header"],
    [{ type: "header", env: "T", header: "Bad Header" }, "credentials.header"],
    [{ type: "header", env: "T", header: "Host" }, "credentials.header"],
  ])("rejects credentials %j", (credentials, path) => {
    const err = errorOf(() =>
      parseConfig(base({ credentials }), { source: SOURCE, env: { T: "x" } }),
    );
    expect(paths(err)).toEqual([path]);
  });

  it.each([0, -1, 1.5, "5MB", MAX_DOCUMENT_BYTES_LIMIT + 1])(
    "rejects api.maxDocumentBytes %j",
    (maxDocumentBytes) => {
      const err = errorOf(() =>
        parseConfig(
          base({
            api: {
              openapi: "a.yaml",
              baseUrl: "http://x.test",
              maxDocumentBytes,
            },
          }),
          { source: SOURCE, env: {} },
        ),
      );
      expect(paths(err)).toEqual(["api.maxDocumentBytes"]);
    },
  );

  it.each([
    [{ timeoutMs: 0 }, "http.timeoutMs"],
    [{ timeoutMs: 1.5 }, "http.timeoutMs"],
    [{ timeoutMs: 10_000_000 }, "http.timeoutMs"],
    [{ maxResponseBytes: -1 }, "http.maxResponseBytes"],
    [{ maxResponseBytes: "1MB" }, "http.maxResponseBytes"],
    [{ allowPrivateNetwork: "true" }, "http.allowPrivateNetwork"],
  ])("rejects http %j", (http, path) => {
    const err = errorOf(() =>
      parseConfig(base({ http }), { source: SOURCE, env: {} }),
    );
    expect(paths(err)).toEqual([path]);
  });
});

describe("parseConfig: environment", () => {
  it("fails when the credential env var is missing, naming only the variable", () => {
    const err = errorOf(() =>
      parseConfig(base({ credentials: { type: "bearer", env: "PET_TOKEN" } }), {
        source: SOURCE,
        env: {},
      }),
    );
    expect(err.issues).toEqual([
      {
        path: "credentials.env",
        message: "environment variable PET_TOKEN is not set",
      },
    ]);
  });

  it("treats an empty credential env var as missing", () => {
    const err = errorOf(() =>
      parseConfig(base({ credentials: { type: "bearer", env: "PET_TOKEN" } }), {
        source: SOURCE,
        env: { PET_TOKEN: "" },
      }),
    );
    expect(paths(err)).toEqual(["credentials.env"]);
  });

  it.each(["toString", "constructor", "hasOwnProperty"])(
    "treats an inherited %s property as an unset credential env var",
    (name) => {
      for (const env of [{}, process.env]) {
        const err = errorOf(() =>
          parseConfig(base({ credentials: { type: "bearer", env: name } }), {
            source: SOURCE,
            env,
          }),
        );
        expect(paths(err)).toEqual(["credentials.env"]);
      }
    },
  );

  it("ignores a non-string credential env value from an injected env", () => {
    const err = errorOf(() =>
      parseConfig(base({ credentials: { type: "bearer", env: "PET_TOKEN" } }), {
        source: SOURCE,
        env: { PET_TOKEN: 42 } as unknown as Record<string, string>,
      }),
    );
    expect(paths(err)).toEqual(["credentials.env"]);
  });

  it("applies documented overrides before validation", () => {
    const cfg = parseConfig(base(), {
      source: SOURCE,
      env: {
        INSTANT_MCP_BASE_URL: "https://staging.example.com/v2/",
        INSTANT_MCP_HTTP_TIMEOUT_MS: "1500",
        INSTANT_MCP_HTTP_MAX_RESPONSE_BYTES: "2048",
      },
    });
    expect(cfg.api.baseUrl).toBe("https://staging.example.com/v2");
    expect(cfg.http.timeoutMs).toBe(1500);
    expect(cfg.http.maxResponseBytes).toBe(2048);
    expect(cfg.http.allowPrivateNetwork).toBe(false);
  });

  it("validates overridden values", () => {
    const err = errorOf(() =>
      parseConfig(base(), {
        source: SOURCE,
        env: {
          INSTANT_MCP_BASE_URL: "gopher://x",
          INSTANT_MCP_HTTP_TIMEOUT_MS: "soon",
        },
      }),
    );
    expect(paths(err)).toEqual(
      expect.arrayContaining(["INSTANT_MCP_HTTP_TIMEOUT_MS", "api.baseUrl"]),
    );
  });

  it("ignores unrelated environment variables", () => {
    const cfg = parseConfig(base(), {
      source: SOURCE,
      env: { INSTANT_MCP_ALLOW_WRITE: "true", INSTANT_MCP_OPERATIONS: "x" },
    });
    expect(cfg.operations.get("listPets")?.allowWrite).toBe(false);
    expect([...cfg.operations.keys()]).toEqual(["listPets"]);
  });
});

describe("LocalFileConfigProvider", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "instant-mcp-config-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("loads YAML and resolves paths from the file's directory", async () => {
    await mkdir(join(dir, "conf"));
    await writeFile(
      join(dir, "conf", "config.yaml"),
      [
        "version: 1",
        "api:",
        "  openapi: ../openapi.yaml",
        "  baseUrl: https://api.example.com/v1",
        "operations:",
        "  listPets:",
        "  createPet:",
        "    allowWrite: true",
        "credentials:",
        "  type: header",
        "  env: PET_KEY",
        "  header: X-API-Key",
        "http:",
        "  timeoutMs: 1000",
      ].join("\n"),
    );
    const provider: ConfigProvider = new LocalFileConfigProvider({
      path: "conf/config.yaml",
      cwd: dir,
      env: { PET_KEY: SECRET },
    });
    const cfg = await provider.load();
    expect(cfg.source).toBe(join(dir, "conf", "config.yaml"));
    expect(cfg.api.openapi).toBe(join(dir, "openapi.yaml"));
    expect(cfg.operations.get("listPets")).toEqual({ allowWrite: false });
    expect(cfg.operations.get("createPet")).toEqual({ allowWrite: true });
    expect(cfg.http.timeoutMs).toBe(1000);
  });

  it("loads JSON", async () => {
    const file = join(dir, "config.json");
    await writeFile(file, JSON.stringify(base()));
    const cfg = await loadConfigFile(file, { env: {} });
    expect(cfg.api.openapi).toBe(join(dir, "petstore.yaml"));
  });

  it("reports a missing file", async () => {
    const err = await rejectionOf(
      loadConfigFile(join(dir, "nope.yaml"), { env: {} }),
    );
    expect(err.message).toContain("file not found");
  });

  it("rejects unsupported extensions", async () => {
    const file = join(dir, "config.toml");
    await writeFile(file, "version = 1");
    const err = await rejectionOf(loadConfigFile(file, { env: {} }));
    expect(err.message).toContain("unsupported file extension");
  });

  it("reports YAML syntax errors by position without quoting the source", async () => {
    const file = join(dir, "config.yaml");
    await writeFile(file, `version: 1\napi: [\ntoken: "${SECRET}"\n`);
    const err = await rejectionOf(loadConfigFile(file, { env: {} }));
    expect(err.message).toMatch(/invalid YAML at line \d+, column \d+/);
    expect(err.message).not.toContain(SECRET);
  });

  it("rejects duplicate YAML keys", async () => {
    const file = join(dir, "config.yaml");
    await writeFile(
      file,
      "version: 1\noperations:\n  a:\n  a:\n    allowWrite: true\n",
    );
    const err = await rejectionOf(loadConfigFile(file, { env: {} }));
    expect(err.message).toContain("DUPLICATE_KEY");
  });

  it("reports JSON syntax errors by position without quoting the source", async () => {
    const file = join(dir, "config.json");
    await writeFile(file, `{"version": 1, "token": "${SECRET}" oops}`);
    const err = await rejectionOf(loadConfigFile(file, { env: {} }));
    expect(err.message).toContain("invalid JSON");
    expect(err.message).not.toContain(SECRET);
  });
});
