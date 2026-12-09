// The published JSON Schema (schema/instant-mcp.v1.schema.json) and the
// loader agree: the committed file is what the loader's definitions generate,
// both accept and reject the same documents, and every field is described in
// the schema and in docs/configuration.md (see specs/036-config-json-schema).
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Ajv } from "ajv";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  CONFIG_SCHEMA_FILE,
  configJsonSchema,
  configSchemaUrl,
  parseConfig,
  renderConfigJsonSchema,
} from "../src/config/index.js";

const ROOT = resolve(__dirname, "..");
const SCHEMA_PATH = join(ROOT, "schema", CONFIG_SCHEMA_FILE);
const DOCS = readFileSync(join(ROOT, "docs/configuration.md"), "utf8");

// Strict mode: a keyword Ajv does not know is an error, so the schema holds
// standard draft-07 keywords only.
const matchesSchema = new Ajv({ strict: true, allErrors: true }).compile(
  configJsonSchema(),
);

function loads(doc: unknown): boolean {
  try {
    parseConfig(doc, {
      source: "/tmp/instant-mcp.yaml",
      env: {},
      requireCredentialEnv: false,
    });
    return true;
  } catch {
    return false;
  }
}

function base(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    api: { openapi: "./openapi.yaml", baseUrl: "https://api.example.com" },
    operations: { listPets: null },
    ...overrides,
  };
}

const oauth = (extra: Record<string, unknown> = {}) => ({
  auth: {
    type: "oauth",
    issuer: "https://auth.example.com/",
    audience: "https://mcp.example.com/mcp",
    ...extra,
  },
});

describe("the committed schema", () => {
  it("is what the loader's definitions generate (run `npm run schema`)", () => {
    expect(readFileSync(SCHEMA_PATH, "utf8")).toBe(renderConfigJsonSchema());
  });

  it("is named for the configuration version and identifies itself by URL", () => {
    expect(CONFIG_SCHEMA_FILE).toBe("instant-mcp.v1.schema.json");
    const schema = configJsonSchema();
    expect(schema["$schema"]).toBe("http://json-schema.org/draft-07/schema#");
    expect(schema["$id"]).toBe(configSchemaUrl("main"));
    expect(configSchemaUrl("v1.2.3")).toBe(
      "https://raw.githubusercontent.com/AIProductLabs/instant-mcp/v1.2.3/schema/instant-mcp.v1.schema.json",
    );
  });

  it("ships in the npm package", () => {
    const pkg = JSON.parse(
      readFileSync(join(ROOT, "package.json"), "utf8"),
    ) as { files: string[] };
    expect(pkg.files).toContain("schema");
  });
});

describe("configurations in the repository", () => {
  const examples = readdirSync(join(ROOT, "examples")).map((name) =>
    join("examples", name, "instant-mcp.yaml"),
  );

  it.each(examples)("%s matches the schema", (file) => {
    const doc: unknown = parseYaml(readFileSync(join(ROOT, file), "utf8"));
    expect(matchesSchema(doc), JSON.stringify(matchesSchema.errors)).toBe(true);
  });

  it("finds the four examples", () => {
    expect(examples).toHaveLength(4);
  });

  // Every ```yaml block in the documentation that is a whole configuration.
  const documented = [
    "docs/configuration.md",
    "docs/getting-started.md",
    "docs/how-to/README.md",
    ...readdirSync(join(ROOT, "docs/how-to"))
      .filter((name) => name.endsWith(".md") && name !== "README.md")
      .map((name) => `docs/how-to/${name}`),
    "README.md",
  ].flatMap((file) =>
    [
      ...readFileSync(join(ROOT, file), "utf8").matchAll(
        /^```ya?ml\n([\s\S]*?)^```/gm,
      ),
    ]
      .map((match) => match[1] ?? "")
      .filter((text) => /^version:/m.test(text) && /^operations:/m.test(text))
      .map((text, index) => ({ name: `${file} #${index + 1}`, text })),
  );

  it("finds whole configurations in the documentation", () => {
    expect(documented.length).toBeGreaterThan(0);
  });

  it.each(documented)("$name matches the schema", ({ text }) => {
    const doc: unknown = parseYaml(text);
    expect(matchesSchema(doc), JSON.stringify(matchesSchema.errors)).toBe(true);
    expect(loads(doc)).toBe(true);
  });
});

describe("the schema and the loader agree", () => {
  const accepted: Record<string, unknown> = {
    "the smallest document": base(),
    "an empty mapping as an operation's options": base({
      operations: { listPets: {}, createPet: { allowWrite: true } },
    }),
    "an operationId with punctuation": base({
      operations: { "repos/list-for-org": null },
    }),
    "a pinned source": base({
      api: {
        openapi: "openapi.json",
        baseUrl: "http://localhost:8080/v1",
        maxDocumentBytes: 67108864,
        source: {
          url: "https://example.com/openapi.json",
          sha256: "A".repeat(64),
        },
      },
    }),
    "bearer credentials": base({
      credentials: { type: "bearer", env: "API_TOKEN" },
    }),
    "header credentials": base({
      credentials: { type: "header", env: "API_KEY", header: "X-API-Key" },
    }),
    "every http setting": base({
      http: {
        timeoutMs: 300000,
        maxResponseBytes: 1,
        allowPrivateNetwork: true,
      },
    }),
    "an empty http section": base({ http: {} }),
    "the http transport": base({
      server: { transport: "http", host: "::1", port: 0 },
    }),
    "inbound bearer, one variable": base({
      server: { auth: { type: "bearer", env: "SERVER_TOKEN" } },
    }),
    "inbound bearer, a list": base({
      server: { auth: { type: "bearer", env: ["TOKEN_A", "TOKEN_B"] } },
    }),
    "inbound oauth": base({
      server: oauth({
        resource: "https://mcp.example.com/mcp",
        requiredScopes: ["mcp:tools", "read"],
        writeScopes: ["mcp:write"],
        impliedScopes: { "mcp:admin": ["mcp:tools", "read"] },
        allowPrivateNetwork: true,
      }),
    }),
    "cors origins": base({
      server: {
        cors: {
          allowedOrigins: [
            "https://inspector.example.com",
            "http://localhost:6274",
          ],
        },
      },
    }),
    "an empty cors section": base({ server: { cors: {} } }),
    "an empty list of cors origins": base({
      server: { cors: { allowedOrigins: [] } },
    }),
  };

  it.each(Object.entries(accepted))("both accept %s", (_name, doc) => {
    expect(matchesSchema(doc), JSON.stringify(matchesSchema.errors)).toBe(true);
    expect(loads(doc)).toBe(true);
  });

  const without = (field: string) =>
    Object.fromEntries(Object.entries(base()).filter(([k]) => k !== field));
  const rejected: Record<string, unknown> = {
    "a document that is not a mapping": ["version"],
    "a missing version": without("version"),
    "another version": base({ version: 2 }),
    "a version written as a string": base({ version: "1" }),
    "an unknown top-level field": base({ token: "x" }),
    "an unknown field under api": base({
      api: { openapi: "a.yaml", baseUrl: "https://a.example", url: "x" },
    }),
    "a missing api.baseUrl": base({ api: { openapi: "a.yaml" } }),
    "an empty api.openapi": base({
      api: { openapi: "", baseUrl: "https://a.example" },
    }),
    "a URL as api.openapi": base({
      api: {
        openapi: "https://a.example/openapi.json",
        baseUrl: "https://a.example",
      },
    }),
    "api.maxDocumentBytes over the limit": base({
      api: {
        openapi: "a.yaml",
        baseUrl: "https://a.example",
        maxDocumentBytes: 67108865,
      },
    }),
    "an unknown field under api.source": base({
      api: {
        openapi: "a.yaml",
        baseUrl: "https://a.example",
        source: { url: "https://a.example/o.json", hash: "x" },
      },
    }),
    "a short sha256": base({
      api: {
        openapi: "a.yaml",
        baseUrl: "https://a.example",
        source: { url: "https://a.example/o.json", sha256: "abc" },
      },
    }),
    "missing operations": without("operations"),
    "no operation selected": base({ operations: {} }),
    "operations as a list": base({ operations: ["listPets"] }),
    "an empty operationId": base({ operations: { "": null } }),
    "an unknown operation option": base({
      operations: { listPets: { allowWrites: true } },
    }),
    "allowWrite that is not a boolean": base({
      operations: { listPets: { allowWrite: "yes" } },
    }),
    "an operation's options as a string": base({
      operations: { listPets: "read" },
    }),
    "an inline secret": base({
      credentials: { type: "bearer", env: "API_TOKEN", value: "x" },
    }),
    "an unknown credentials type": base({
      credentials: { type: "basic", env: "API_TOKEN" },
    }),
    "credentials without env": base({ credentials: { type: "bearer" } }),
    "header credentials without header": base({
      credentials: { type: "header", env: "API_KEY" },
    }),
    "bearer credentials with a header": base({
      credentials: { type: "bearer", env: "API_KEY", header: "X-API-Key" },
    }),
    "an env that is not a variable name": base({
      credentials: { type: "bearer", env: "not a name" },
    }),
    "a header name with a space": base({
      credentials: { type: "header", env: "API_KEY", header: "X Key" },
    }),
    "a timeout of zero": base({ http: { timeoutMs: 0 } }),
    "a timeout over the limit": base({ http: { timeoutMs: 300001 } }),
    "a fractional timeout": base({ http: { timeoutMs: 1.5 } }),
    "maxResponseBytes over the limit": base({
      http: { maxResponseBytes: 104857601 },
    }),
    "an unknown field under http": base({ http: { retries: 3 } }),
    "an unknown transport": base({ server: { transport: "sse" } }),
    "a port over 65535": base({ server: { port: 65536 } }),
    "a negative port": base({ server: { port: -1 } }),
    "a host with a slash": base({ server: { host: "localhost/x" } }),
    "an unknown field under server": base({ server: { tls: true } }),
    "an unknown auth type": base({ server: { auth: { type: "basic" } } }),
    "a wildcard cors origin": base({
      server: { cors: { allowedOrigins: ["*"] } },
    }),
    "a wildcard in a cors origin's host": base({
      server: { cors: { allowedOrigins: ["https://*.example.com"] } },
    }),
    "the null origin": base({
      server: { cors: { allowedOrigins: ["null"] } },
    }),
    "a cors origin with a path": base({
      server: { cors: { allowedOrigins: ["https://a.example/app"] } },
    }),
    "a cors origin with a trailing slash": base({
      server: { cors: { allowedOrigins: ["https://a.example/"] } },
    }),
    "the same cors origin twice": base({
      server: {
        cors: { allowedOrigins: ["https://a.example", "https://a.example"] },
      },
    }),
    "an unknown field under server.cors": base({
      server: { cors: { allowedOrigins: [], allowCredentials: true } },
    }),
    "inbound bearer with an empty list": base({
      server: { auth: { type: "bearer", env: [] } },
    }),
    "inbound bearer naming a variable twice": base({
      server: { auth: { type: "bearer", env: ["TOKEN_A", "TOKEN_A"] } },
    }),
    "an inline inbound token": base({
      server: { auth: { type: "bearer", env: "SERVER_TOKEN", token: "x" } },
    }),
    "oauth without an issuer": base({
      server: { auth: { type: "oauth", audience: "https://mcp.example.com" } },
    }),
    "oauth with an empty audience": base({ server: oauth({ audience: "" }) }),
    "oauth naming a scope twice": base({
      server: oauth({ requiredScopes: ["a", "a"] }),
    }),
    "a scope with a space": base({
      server: oauth({ requiredScopes: ["a b"] }),
    }),
    "oauth naming a write scope twice": base({
      server: oauth({ writeScopes: ["a", "a"] }),
    }),
    "a write scope with a space": base({
      server: oauth({ writeScopes: ["a b"] }),
    }),
    "a scope hierarchy that is a list": base({
      server: oauth({ impliedScopes: ["mcp:admin"] }),
    }),
    "a broader scope that implies nothing": base({
      server: oauth({ impliedScopes: { "mcp:admin": [] } }),
    }),
    "an implied scope with a space": base({
      server: oauth({ impliedScopes: { "mcp:admin": ["a b"] } }),
    }),
    "a broader scope with a space": base({
      server: oauth({ impliedScopes: { "a b": ["mcp:tools"] } }),
    }),
    "an oauth field on bearer auth": base({
      server: {
        auth: {
          type: "bearer",
          env: "SERVER_TOKEN",
          issuer: "https://auth.example.com/",
        },
      },
    }),
  };

  it.each(Object.entries(rejected))("both reject %s", (_name, doc) => {
    expect(matchesSchema(doc)).toBe(false);
    expect(loads(doc)).toBe(false);
  });

  // Rules that are code in the loader and have no JSON Schema form. The
  // schema must not reject what the loader accepts, so these pass it;
  // `validate` reports them.
  const loaderOnly: Record<string, unknown> = {
    "a baseUrl that is not a URL": base({
      api: { openapi: "a.yaml", baseUrl: "api.example.com" },
    }),
    "a baseUrl with a query": base({
      api: { openapi: "a.yaml", baseUrl: "https://a.example/v1?x=1" },
    }),
    "a source URL with credentials": base({
      api: {
        openapi: "a.yaml",
        baseUrl: "https://a.example",
        source: { url: "https://user:pw@a.example/o.json" },
      },
    }),
    "a credential header the HTTP client manages": base({
      credentials: { type: "header", env: "API_KEY", header: "Cookie" },
    }),
    "an oauth issuer on plain http": base({
      server: oauth({ issuer: "http://auth.example.com/" }),
    }),
    "a cors origin that a browser writes differently": base({
      server: { cors: { allowedOrigins: ["https://A.example:443"] } },
    }),
    "an oauth audience that is not a URL, without resource": base({
      server: oauth({ audience: "my-api" }),
    }),
  };

  it.each(Object.entries(loaderOnly))(
    "only the loader rejects %s",
    (_name, doc) => {
      expect(matchesSchema(doc)).toBe(true);
      expect(loads(doc)).toBe(false);
    },
  );
});

interface SchemaNode {
  readonly type?: string;
  readonly description?: string;
  readonly properties?: Record<string, SchemaNode>;
  readonly additionalProperties?: SchemaNode | boolean;
  readonly anyOf?: readonly SchemaNode[];
  readonly oneOf?: readonly SchemaNode[];
}

/**
 * The fields of the schema, as docs/configuration.md names them: one entry
 * per setting, with `<id>` for an operationId. A section that only groups
 * settings (`api`, `http`) is not an entry. `undescribed` collects every
 * property, section or setting, that has no description.
 */
function fieldsOf(schema: SchemaNode) {
  const fields = new Set<string>();
  const undescribed = new Set<string>();
  const visit = (node: SchemaNode, path: string): void => {
    const variants = node.anyOf ?? node.oneOf;
    if (variants !== undefined) {
      for (const variant of variants)
        if (variant.type !== "null") visit(variant, path);
      return;
    }
    const entries = Object.entries(node.properties ?? {});
    const values = node.additionalProperties;
    if (entries.length === 0 && typeof values !== "object") {
      fields.add(path);
      return;
    }
    for (const [name, child] of entries) {
      const childPath = path === "" ? name : `${path}.${name}`;
      if (child.description === undefined) undescribed.add(childPath);
      visit(child, childPath);
    }
    if (typeof values === "object") {
      fields.add(path);
      if (values.description === undefined) undescribed.add(`${path}.<id>`);
      visit(values, `${path}.<id>`);
    }
  };
  visit(schema, "");
  return { fields: [...fields].sort(), undescribed: [...undescribed] };
}

describe("field documentation", () => {
  const { fields, undescribed } = fieldsOf(configJsonSchema() as SchemaNode);

  it("finds the fields", () => {
    expect(fields).toContain("version");
    expect(fields).toContain("operations");
    expect(fields).toContain("operations.<id>.allowWrite");
    expect(fields).toContain("server.auth.requiredScopes");
    expect(fields).not.toContain("api");
  });

  it("describes every section and field in the schema", () => {
    expect(undescribed).toEqual([]);
  });

  it("has a row in docs/configuration.md for every field, and no other row", () => {
    const table = DOCS.slice(
      DOCS.indexOf("## Fields"),
      DOCS.indexOf("Fields not listed above are rejected"),
    );
    const rows = [...table.matchAll(/^\| `([^`]+)`/gm)]
      .map((match) => match[1] ?? "")
      .sort();
    expect(rows).toEqual(fields);
  });
});
