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

// Per-person sign-in: a whole document, with one part of server.auth, of
// credentials or of the document replaced (specs/182-per-person-config).
const provider = (extra: Record<string, unknown> = {}) => ({
  name: "GitHub",
  authorizationEndpoint: "https://github.com/login/oauth/authorize",
  tokenEndpoint: "https://github.com/login/oauth/access_token",
  clientId: "Iv23liEXAMPLE",
  clientSecretEnv: "GITHUB_CLIENT_SECRET",
  identity: { endpoint: "https://api.github.com/user", subject: "id" },
  ...extra,
});

const upstream = (
  extra: Record<string, unknown> = {},
  rest: Record<string, unknown> = {},
) =>
  base({
    credentials: { type: "person" },
    server: {
      transport: "http",
      auth: {
        type: "upstream",
        publicUrl: "https://mcp.example.com/mcp",
        provider: provider(),
        allow: { subjects: ["583231"] },
        ...extra,
      },
    },
    store: { path: "./store.db", keyEnv: "INSTANT_MCP_STORE_KEY" },
    ...rest,
  });

const registered = (extra: Record<string, unknown> = {}) => ({
  clients: {
    registered: [
      {
        clientId: "desktop-app",
        name: "Desktop app",
        redirectUris: ["http://127.0.0.1/callback"],
        ...extra,
      },
    ],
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
    "strict tool names": base({ tools: { names: "strict" } }),
    "the smallest document": base(),
    "an empty mapping as an operation's options": base({
      operations: { listPets: {}, createPet: { allowWrite: true } },
    }),
    "an operationId with punctuation": base({
      operations: { "repos/list-for-org": null },
    }),
    "a name for a tool": base({
      operations: { "repos/list-for-org": { name: "list_repos" } },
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
    "a limit of calls": base({ http: { maxCallsPerMinute: 60 } }),
    "fixed headers": base({
      api: {
        openapi: "a.yaml",
        baseUrl: "https://a.example",
        headers: { "X-Client-Name": "my agent/1.0" },
      },
    }),
    "bearer credentials": base({
      credentials: { type: "bearer", env: "API_TOKEN" },
    }),
    "client credentials with a signed token": base({
      credentials: {
        type: "oauth2-client-credentials",
        tokenUrl: "https://auth.example.com/token",
        clientIdEnv: "ID",
        jwt: { key: { env: "KEY" }, audience: "https://auth.example.com" },
      },
    }),
    "the JWT bearer grant": base({
      credentials: {
        type: "oauth2-jwt-bearer",
        tokenUrl: "https://auth.example.com/token",
        jwt: { key: { env: "KEY" }, issuer: "a", audience: "b" },
        scopes: ["x"],
      },
    }),
    "a signed token": base({
      credentials: {
        type: "signed-jwt",
        jwt: {
          key: { file: "./key.p8", id: "k", algorithm: "ES256" },
          issuer: "a",
          audience: "b",
          claims: { scope: ["GET /v1/apps"], bid: "x" },
          lifetimeSeconds: 600,
        },
      },
    }),
    "header credentials": base({
      credentials: { type: "header", env: "API_KEY", header: "X-API-Key" },
    }),
    "every http setting": base({
      http: {
        timeoutMs: 300000,
        maxResponseBytes: 1,
        maxUploadBytes: 1,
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
    "shared tokens beside inbound oauth": base({
      server: oauth({
        writeScopes: ["mcp:write"],
        tokens: { env: ["CI_TOKEN", "CI_TOKEN_NEXT"], allowWrite: true },
      }),
    }),
    "shared tokens beside per-person sign-in": upstream({
      tokens: { env: "CI_TOKEN" },
    }),
    "inbound oauth for some callers": base({
      server: oauth({
        allow: { subjects: ["1"], claims: { groups: "ops", staff: true } },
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
    "per-person sign-in with written endpoints": upstream(),
    "per-person sign-in at an OpenID provider, with every setting": upstream({
      provider: {
        name: "Google",
        issuer: "https://accounts.google.com",
        clientId: "1234567890-example.apps.googleusercontent.com",
        clientSecretEnv: "GOOGLE_CLIENT_SECRET",
        scopes: ["openid", "email"],
        authorizationParams: { access_type: "offline", prompt: "consent" },
        identity: { idToken: true, subject: "sub" },
        revocationEndpoint: "https://oauth2.googleapis.com/revoke",
      },
      allow: { claims: { hd: "example.com", email_verified: true, level: 2 } },
      clients: {
        registered: [
          {
            clientId: "desktop-app",
            name: "Desktop app",
            redirectUris: [
              "http://127.0.0.1/callback",
              "https://app.example.com/callback",
            ],
          },
        ],
        metadataDocumentHosts: ["claude.ai"],
      },
      tokens: { accessTokenMinutes: 60, refreshTokenDays: 1 },
      allowPrivateNetwork: true,
    }),
    "per-person sign-in for anyone": upstream({ allow: { anyone: true } }),
    "per-person sign-in with subjects and claims": upstream({
      allow: { subjects: ["1"], claims: { hd: "example.com" } },
    }),
    "empty clients and tokens sections": upstream({ clients: {}, tokens: {} }),
  };

  it.each(Object.entries(accepted))("both accept %s", (_name, doc) => {
    expect(matchesSchema(doc), JSON.stringify(matchesSchema.errors)).toBe(true);
    expect(loads(doc)).toBe(true);
  });

  const without = (field: string) =>
    Object.fromEntries(Object.entries(base()).filter(([k]) => k !== field));
  const rejected: Record<string, unknown> = {
    "an unknown kind of tool names": base({ tools: { names: "loose" } }),
    "shared tokens beside oauth without a variable": base({
      server: oauth({ tokens: {} }),
    }),
    "a lifetime for tokens beside oauth": base({
      server: oauth({ tokens: { env: "CI_TOKEN", refreshTokenDays: 1 } }),
    }),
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
    "a fixed header with a line break": base({
      api: {
        openapi: "a.yaml",
        baseUrl: "https://a.example",
        headers: { "X-Client-Name": "a\nb" },
      },
    }),
    "a fixed header that is a number": base({
      api: {
        openapi: "a.yaml",
        baseUrl: "https://a.example",
        headers: { "X-Api-Version": 2 },
      },
    }),
    "a fixed header with a name that is not one": base({
      api: {
        openapi: "a.yaml",
        baseUrl: "https://a.example",
        headers: { "X Client": "a" },
      },
    }),
    "missing operations": without("operations"),
    "an xmlToJson that is not true or false": base({
      operations: { listPets: { response: { xmlToJson: "yes" } } },
    }),
    "files that is not a list": base({
      operations: { listPets: { response: { files: "image/png" } } },
    }),
    "a stream that is not a mapping": base({
      operations: { listPets: { response: { stream: true } } },
    }),
    "an unknown field of a stream": base({
      operations: { listPets: { response: { stream: { maxBytes: 1 } } } },
    }),
    "a wait that is not a mapping": base({
      operations: { listPets: { wait: 45 } },
    }),
    "a wait of more than 240 seconds": base({
      operations: {
        listPets: { wait: { runningStatus: [202], maxSeconds: 241 } },
      },
    }),
    "a running status that is not a 2xx": base({
      operations: { listPets: { wait: { runningStatus: [404] } } },
    }),
    "a continuesIn without an operation": base({
      operations: {
        listPets: { continuesIn: { arguments: { id: { json: "id" } } } },
        getPet: null,
      },
    }),
    "a source of an argument with an unknown field": base({
      operations: {
        listPets: {
          continuesIn: {
            operation: "getPet",
            arguments: { id: { body: "id" } },
          },
        },
        getPet: null,
      },
    }),
    "a response header that is not a name": base({
      operations: { listPets: { response: { headers: ["a b"] } } },
    }),
    "no operation selected": base({ operations: {} }),
    "operations as a list": base({ operations: ["listPets"] }),
    "an empty operationId": base({ operations: { "": null } }),
    "an unknown operation option": base({
      operations: { listPets: { allowWrites: true } },
    }),
    "allowWrite that is not a boolean": base({
      operations: { listPets: { allowWrite: "yes" } },
    }),
    "a tool name with a space": base({
      operations: { listPets: { name: "list pets" } },
    }),
    "an empty tool name": base({ operations: { listPets: { name: "" } } }),
    "a tool name that is too long": base({
      operations: { listPets: { name: "x".repeat(129) } },
    }),
    "an operation's options as a string": base({
      operations: { listPets: "read" },
    }),
    "an inline secret": base({
      credentials: { type: "bearer", env: "API_TOKEN", value: "x" },
    }),
    ...Object.fromEntries(
      (
        [
          ["neither a secret nor a signed token", {}],
          [
            "a secret and a signed token",
            {
              clientSecretEnv: "S",
              jwt: { key: { env: "KEY" }, audience: "b" },
            },
          ],
          ["no audience", { jwt: { key: { env: "KEY" } } }],
          [
            "an issuer of its own",
            { jwt: { key: { env: "KEY" }, audience: "b", issuer: "a" } },
          ],
          [
            "a subject of its own",
            { jwt: { key: { env: "KEY" }, audience: "b", subject: "a" } },
          ],
        ] as const
      ).map(([name, more]) => [
        `client credentials with ${name}`,
        base({
          credentials: {
            type: "oauth2-client-credentials",
            tokenUrl: "https://auth.example.com/token",
            clientIdEnv: "ID",
            ...more,
          },
        }),
      ]),
    ),
    ...Object.fromEntries(
      (
        [
          ["no audience", { issuer: "a" }],
          ["no issuer", { audience: "b" }],
        ] as const
      ).map(([name, jwt]) => [
        `the JWT bearer grant with ${name}`,
        base({
          credentials: {
            type: "oauth2-jwt-bearer",
            tokenUrl: "https://auth.example.com/token",
            jwt: { key: { env: "KEY" }, ...jwt },
          },
        }),
      ]),
    ),
    "a signed token without a key": base({
      credentials: { type: "signed-jwt", jwt: { issuer: "a" } },
    }),
    "a signed token with two places for the key": base({
      credentials: {
        type: "signed-jwt",
        jwt: { issuer: "a", key: { env: "KEY", file: "k.pem" } },
      },
    }),
    "a signed token with a shared-secret algorithm": base({
      credentials: {
        type: "signed-jwt",
        jwt: { issuer: "a", key: { env: "KEY", algorithm: "HS256" } },
      },
    }),
    "an unknown credentials type": base({
      credentials: { type: "digest", env: "API_TOKEN" },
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
    "maxUploadBytes over the limit": base({
      http: { maxUploadBytes: 104857601 },
    }),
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
    "oauth with an allow section that admits nobody": base({
      server: oauth({ allow: {} }),
    }),
    "oauth with no claim under allow.claims": base({
      server: oauth({ allow: { claims: {} } }),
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
    "per-person sign-in without allow": upstream({ allow: undefined }),
    "an allow section that admits nobody": upstream({ allow: {} }),
    "allow.anyone that is not true": upstream({ allow: { anyone: false } }),
    "allow.anyone as text": upstream({ allow: { anyone: "true" } }),
    "an empty list of subjects": upstream({ allow: { subjects: [] } }),
    "a subject written as a number": upstream({
      allow: { subjects: [583231] },
    }),
    "the same subject twice": upstream({ allow: { subjects: ["1", "1"] } }),
    "no claim under allow.claims": upstream({ allow: { claims: {} } }),
    "a claim compared with a list": upstream({
      allow: { claims: { groups: ["staff"] } },
    }),
    "an unknown field under allow": upstream({
      allow: { anyone: true, emails: ["a@example.com"] },
    }),
    "per-person sign-in without a publicUrl": upstream({
      publicUrl: undefined,
    }),
    "per-person sign-in without a provider": upstream({ provider: undefined }),
    "a provider without a client id": upstream({
      provider: provider({ clientId: undefined }),
    }),
    "a provider without clientSecretEnv": upstream({
      provider: provider({ clientSecretEnv: undefined }),
    }),
    "an inline client secret": upstream({
      provider: provider({ clientSecret: "x" }),
    }),
    "a clientSecretEnv that is not a variable name": upstream({
      provider: provider({ clientSecretEnv: "not a name" }),
    }),
    "a client id with a space": upstream({
      provider: provider({ clientId: "my client" }),
    }),
    "a provider without identity": upstream({
      provider: provider({ identity: undefined }),
    }),
    "an identity from two places": upstream({
      provider: provider({
        issuer: undefined,
        identity: {
          idToken: true,
          endpoint: "https://api.github.com/user",
          subject: "id",
        },
      }),
    }),
    "an identity from nowhere": upstream({
      provider: provider({ identity: { subject: "id" } }),
    }),
    "an identity without a subject claim": upstream({
      provider: provider({
        identity: { endpoint: "https://api.github.com/user" },
      }),
    }),
    "identity.idToken that is not true": upstream({
      provider: provider({ identity: { idToken: false, subject: "sub" } }),
    }),
    "a provider scope with a space": upstream({
      provider: provider({ scopes: ["read user"] }),
    }),
    "the same provider scope twice": upstream({
      provider: provider({ scopes: ["repo", "repo"] }),
    }),
    "an authorization parameter that is not text": upstream({
      provider: provider({ authorizationParams: { prompt: true } }),
    }),
    "an authorization parameter name with a space": upstream({
      provider: provider({ authorizationParams: { "access type": "x" } }),
    }),
    "a registered client with a secret": upstream(
      registered({ clientSecret: "x" }),
    ),
    "a registered client without a name": upstream(
      registered({ name: undefined }),
    ),
    "a registered client without redirect URIs": upstream(
      registered({ redirectUris: [] }),
    ),
    "a metadata document host in upper case": upstream({
      clients: { metadataDocumentHosts: ["Claude.ai"] },
    }),
    "a metadata document host with a wildcard": upstream({
      clients: { metadataDocumentHosts: ["*.claude.ai"] },
    }),
    "an empty list of metadata document hosts": upstream({
      clients: { metadataDocumentHosts: [] },
    }),
    "an access token lifetime under five minutes": upstream({
      tokens: { accessTokenMinutes: 4 },
    }),
    "an access token lifetime over an hour": upstream({
      tokens: { accessTokenMinutes: 61 },
    }),
    "a refresh token lifetime of zero": upstream({
      tokens: { refreshTokenDays: 0 },
    }),
    "an unknown field under server.auth with type upstream": upstream({
      issuer: "https://github.com",
    }),
    "person credentials that name a variable": upstream(
      {},
      { credentials: { type: "person", env: "API_TOKEN" } },
    ),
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
    "a text type in files": base({
      operations: { listPets: { response: { files: ["text/csv"] } } },
    }),
    "maxFileBytes without files": base({
      operations: { listPets: { response: { maxFileBytes: 10 } } },
    }),
    "Set-Cookie in headers": base({
      operations: { listPets: { response: { headers: ["Set-Cookie"] } } },
    }),
    "space around the end of a stream": base({
      operations: { listPets: { response: { stream: { endData: " x" } } } },
    }),
    "a wait with neither state nor runningStatus": base({
      operations: { listPets: { wait: {} } },
    }),
    "a source of an argument that names two places": base({
      operations: {
        listPets: {
          continuesIn: {
            operation: "getPet",
            arguments: { id: { json: "id", header: "X-Id" } },
          },
        },
        getPet: null,
      },
    }),
    "a continuesIn that names no listed operation": base({
      operations: { listPets: { continuesIn: { operation: "getPet" } } },
    }),
    "headers with an MCP server": base({
      api: {
        mcp: {
          url: "https://mcp.example.com/mcp",
          tools: "./tools.json",
          sha256: "a".repeat(64),
        },
      },
      operations: { search: { response: { headers: ["Link"] } } },
    }),
    "the header of the credential in headers": base({
      credentials: { type: "header", header: "X-Mine", env: "KEY" },
      operations: { listPets: { response: { headers: ["x-mine"] } } },
    }),
    "files with an MCP server": base({
      api: {
        mcp: {
          url: "https://mcp.example.com/mcp",
          tools: "./tools.json",
          sha256: "a".repeat(64),
        },
      },
      operations: { search: { response: { files: ["image/png"] } } },
    }),
    "xmlToJson with an MCP server": base({
      api: {
        mcp: {
          url: "https://mcp.example.com/mcp",
          tools: "./tools.json",
          sha256: "a".repeat(64),
        },
      },
      operations: { search: { response: { xmlToJson: true } } },
    }),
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
    "per-person sign-in with a shared credential": upstream(
      {},
      { credentials: { type: "bearer", env: "API_TOKEN" } },
    ),
    "per-person sign-in with no credentials section": upstream(
      {},
      { credentials: undefined },
    ),
    "a person's credential without per-person sign-in": base({
      credentials: { type: "person" },
    }),
    "per-person sign-in without a store": upstream({}, { store: undefined }),
    "per-person sign-in over stdio": upstream(
      {},
      {
        server: {
          auth: {
            type: "upstream",
            publicUrl: "https://mcp.example.com/mcp",
            provider: provider(),
            allow: { anyone: true },
          },
        },
      },
    ),
    "allow.anyone beside a list of subjects": upstream({
      allow: { anyone: true, subjects: ["1"] },
    }),
    "a publicUrl on plain http": upstream({
      publicUrl: "http://mcp.example.com/mcp",
    }),
    "a provider with an issuer and endpoints": upstream({
      provider: provider({ issuer: "https://github.com" }),
    }),
    "a provider with one of its two endpoints": upstream({
      provider: provider({ tokenEndpoint: undefined }),
    }),
    "an ID token without an issuer to verify it against": upstream({
      provider: provider({ identity: { idToken: true, subject: "sub" } }),
    }),
    "an authorization parameter Instant MCP sets itself": upstream({
      provider: provider({ authorizationParams: { state: "x" } }),
    }),
    "a provider name with a line break": upstream({
      provider: provider({ name: "Git\nHub" }),
    }),
    "a registered client's redirect URI on plain http": upstream(
      registered({ redirectUris: ["http://app.example.com/callback"] }),
    ),
    "the same registered client twice": upstream({
      clients: {
        registered: [
          ...registered().clients.registered,
          ...registered().clients.registered,
        ],
      },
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
    expect(fields).toContain("server.auth.allow.anyone");
    expect(fields).toContain("server.auth.provider.identity.subject");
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
