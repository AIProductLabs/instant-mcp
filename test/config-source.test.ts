// api.source: where the local OpenAPI document came from, and its pinned hash.
import { describe, expect, it } from "vitest";
import {
  ConfigError,
  ENV_OVERRIDES,
  parseConfig,
  setSourceSha256,
} from "../src/config/index.js";

const SOURCE = "/etc/instant-mcp/config.yaml";
const HASH = "3f1c".padEnd(64, "a");
const SECRET = "s3cr3t-SENTINEL-value";

function config(source: unknown, more: Record<string, unknown> = {}) {
  return {
    version: 1,
    api: {
      openapi: "./openapi.json",
      baseUrl: "https://api.example.com",
      source,
    },
    operations: { listPets: null },
    ...more,
  };
}

function errorOf(raw: unknown): ConfigError {
  try {
    parseConfig(raw, { source: SOURCE, env: {} });
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return err as ConfigError;
  }
  throw new Error("expected ConfigError");
}

describe("api.source", () => {
  it("is optional", () => {
    const cfg = parseConfig(config(undefined), { source: SOURCE, env: {} });
    expect(cfg.api.source).toBeUndefined();
  });

  it("accepts a URL alone, and a URL with a hash", () => {
    const url = "https://api.weather.gov/openapi.json";
    expect(
      parseConfig(config({ url }), { source: SOURCE, env: {} }).api.source,
    ).toEqual({ url });
    expect(
      parseConfig(config({ url, sha256: HASH.toUpperCase() }), {
        source: SOURCE,
        env: {},
      }).api.source,
    ).toEqual({ url, sha256: HASH });
  });

  it.each([
    [{ sha256: HASH }, "api.source.url", "is required"],
    [
      { url: "ftp://x.test/a.json" },
      "api.source.url",
      "must use http or https",
    ],
    [{ url: "not a url" }, "api.source.url", "must be an absolute URL"],
    [
      { url: `https://user:${SECRET}@x.test/a.json` },
      "api.source.url",
      "must not contain credentials",
    ],
    [
      { url: "https://x.test/a.json", sha256: "abc" },
      "api.source.sha256",
      "must be a SHA-256 hash",
    ],
    [
      { url: "https://x.test/a.json", sha256: SECRET },
      "api.source.sha256",
      "must be a SHA-256 hash",
    ],
    [
      { url: "https://x.test/a.json", token: SECRET },
      "api.source",
      "unknown field 'token'",
    ],
  ])("rejects %j", (source, path, message) => {
    const err = errorOf(config(source));
    expect(err.issues).toEqual([
      expect.objectContaining({
        path,
        message: expect.stringContaining(message) as string,
      }),
    ]);
    expect(err.message).not.toContain(SECRET);
  });

  it("cannot be set from the environment", () => {
    for (const spec of Object.values(ENV_OVERRIDES)) {
      expect(spec.path.join(".")).not.toMatch(/^api\.(source|openapi)/);
    }
    const cfg = parseConfig(config({ url: "https://x.test/a.json" }), {
      source: SOURCE,
      env: {
        INSTANT_MCP_API_SOURCE_URL: "https://evil.test/a.json",
        INSTANT_MCP_API_SOURCE_SHA256: HASH,
        INSTANT_MCP_SOURCE_SHA256: HASH,
      },
    });
    expect(cfg.api.source).toEqual({ url: "https://x.test/a.json" });
  });
});

describe("requireCredentialEnv", () => {
  const raw = config(undefined, {
    credentials: { type: "bearer", env: "MISSING_TOKEN" },
  });

  it("is on by default", () => {
    expect(errorOf(raw).issues[0]?.path).toBe("credentials.env");
  });

  it("can be turned off for commands that never call the upstream", () => {
    const cfg = parseConfig(raw, {
      source: SOURCE,
      env: {},
      requireCredentialEnv: false,
    });
    expect(cfg.credentials).toEqual({ type: "bearer", env: "MISSING_TOKEN" });
  });
});

describe("setSourceSha256", () => {
  const NEW = "b".repeat(64);

  it("replaces the hash in YAML and keeps comments and layout", () => {
    const text = `# top comment
version: 1

api:
  openapi: ./openapi.json # local
  source:
    url: https://api.weather.gov/openapi.json
    sha256: ${HASH}
  baseUrl: https://api.weather.gov

operations:
  point: # GET /points/{latitude},{longitude}: grid office and x/y for a location, a long comment that must not be folded
  gridpoint_forecast: {}
`;
    expect(setSourceSha256(text, "yaml", NEW)).toBe(text.replace(HASH, NEW));
  });

  it("adds the hash in YAML when only the URL is set", () => {
    const text = `version: 1
api:
  openapi: ./openapi.json
  source:
    url: https://x.test/a.json
  baseUrl: https://x.test
`;
    expect(setSourceSha256(text, "yaml", NEW)).toBe(
      text.replace("a.json\n", `a.json\n    sha256: ${NEW}\n`),
    );
  });

  it("sets the hash in JSON", () => {
    const doc = { version: 1, api: { source: { url: "https://x.test/a" } } };
    const out = JSON.parse(
      setSourceSha256(JSON.stringify(doc), "json", NEW),
    ) as typeof doc & { api: { source: { sha256: string } } };
    expect(out.api.source).toEqual({ url: "https://x.test/a", sha256: NEW });
  });

  it("refuses a file without api.source", () => {
    expect(() => setSourceSha256("version: 1\n", "yaml", NEW)).toThrow();
    expect(() => setSourceSha256('{"api":{}}', "json", NEW)).toThrow();
  });
});
