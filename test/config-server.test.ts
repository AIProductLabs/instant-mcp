// The `server` section of the configuration (see docs/configuration.md).
import { describe, expect, it } from "vitest";
import { ConfigError, parseConfig } from "../src/config/index.js";

const SOURCE = "/etc/instant-mcp/config.yaml";

function parse(server?: unknown) {
  return parseConfig(
    {
      version: 1,
      api: { openapi: "./petstore.yaml", baseUrl: "https://api.example.com" },
      operations: { listPets: null },
      ...(server !== undefined && { server }),
    },
    { source: SOURCE, env: {} },
  );
}

const CORS = "server.cors.allowedOrigins";

describe("parseConfig: server", () => {
  it("defaults to stdio, and to 127.0.0.1:3000 for http", () => {
    const defaults = { transport: "stdio", host: "127.0.0.1", port: 3000 };
    expect(parse().server).toEqual(defaults);
    expect(parse({}).server).toEqual(defaults);
    expect(parse({ transport: "http" }).server).toEqual({
      ...defaults,
      transport: "http",
    });
  });

  it("has no name unless one is set", () => {
    expect(parse().server).not.toHaveProperty("name");
    expect(parse({ name: "weather" }).server.name).toBe("weather");
    expect(parse({ name: "Pet_Store-2" }).server.name).toBe("Pet_Store-2");
  });

  it.each(["", "weather api", "-weather", "wéather", "a".repeat(65), 7])(
    "rejects the name %j",
    (name) => {
      expect(() => parse({ name })).toThrow(
        /server\.name: must be 1 to 64 letters, digits, '-' or '_'/,
      );
    },
  );

  it("takes the name from INSTANT_MCP_NAME, over the file's", () => {
    const doc = {
      version: 1,
      api: { openapi: "./petstore.yaml", baseUrl: "https://api.example.com" },
      operations: { listPets: null },
    };
    const options = (env: Record<string, string>) => ({ source: SOURCE, env });
    expect(
      parseConfig(doc, options({ INSTANT_MCP_NAME: "weather" })).server.name,
    ).toBe("weather");
    expect(
      parseConfig(
        { ...doc, server: { name: "pets", transport: "http" } },
        options({ INSTANT_MCP_NAME: "weather" }),
      ).server,
    ).toMatchObject({ name: "weather", transport: "http" });
    // Empty is unset, as a client's form writes an option left empty.
    expect(
      parseConfig(
        { ...doc, server: { name: "pets" } },
        options({ INSTANT_MCP_NAME: "" }),
      ).server.name,
    ).toBe("pets");
    expect(() =>
      parseConfig(doc, options({ INSTANT_MCP_NAME: "weather api" })),
    ).toThrow(/server\.name: must be/);
  });

  it("accepts transport, host and port", () => {
    expect(
      parse({ transport: "http", host: "localhost", port: 8080 }).server,
    ).toEqual({ transport: "http", host: "localhost", port: 8080 });
    expect(parse({ host: "::1", port: 0 }).server).toMatchObject({
      host: "::1",
      port: 0,
    });
  });

  it("accepts auth with one variable name or a list", () => {
    expect(parse().server.auth).toBeUndefined();
    expect(parse({ auth: { type: "bearer", env: "T1" } }).server.auth).toEqual({
      type: "bearer",
      env: ["T1"],
    });
    expect(
      parse({ transport: "http", auth: { type: "bearer", env: ["T1", "T2"] } })
        .server,
    ).toEqual({
      transport: "http",
      host: "127.0.0.1",
      port: 3000,
      auth: { type: "bearer", env: ["T1", "T2"] },
    });
  });

  it("accepts oauth with an issuer and an audience", () => {
    expect(
      parse({
        auth: {
          type: "oauth",
          issuer: "https://auth.example.com/",
          audience: "https://mcp.example.com/mcp",
        },
      }).server.auth,
    ).toEqual({
      type: "oauth",
      // Kept as written: tokens carry the issuer with its trailing slash.
      issuer: "https://auth.example.com/",
      audience: "https://mcp.example.com/mcp",
      resource: "https://mcp.example.com/mcp",
      requiredScopes: [],
      writeScopes: [],
      impliedScopes: {},
      allowPrivateNetwork: false,
    });
    expect(
      parse({
        auth: {
          type: "oauth",
          issuer: "http://localhost:8080/realms/dev",
          audience: "api://instant-mcp",
          resource: "http://localhost:3000/mcp",
          requiredScopes: ["mcp:tools", "mcp:read"],
          writeScopes: ["mcp:write"],
          impliedScopes: { "mcp:admin": ["mcp:tools", "mcp:read"] },
          allowPrivateNetwork: true,
        },
      }).server.auth,
    ).toEqual({
      type: "oauth",
      issuer: "http://localhost:8080/realms/dev",
      audience: "api://instant-mcp",
      resource: "http://localhost:3000/mcp",
      requiredScopes: ["mcp:tools", "mcp:read"],
      writeScopes: ["mcp:write"],
      impliedScopes: { "mcp:admin": ["mcp:tools", "mcp:read"] },
      allowPrivateNetwork: true,
    });
  });

  it("accepts shared tokens beside oauth", () => {
    const tokens = (value: unknown, more: object = {}) => {
      const { auth } = parse({
        auth: { ...OAUTH, ...more, tokens: value },
      }).server;
      return auth?.type === "oauth" ? auth.tokens : undefined;
    };
    expect(tokens({ env: "T1" })).toEqual({ env: ["T1"], allowWrite: false });
    expect(tokens({ env: ["T1", "T2"] })?.env).toEqual(["T1", "T2"]);
    expect(
      tokens({ env: "T1", allowWrite: true }, { writeScopes: ["mcp:write"] }),
    ).toEqual({ env: ["T1"], allowWrite: true });
    expect(tokens(undefined)).toBeUndefined();
  });

  it.each([
    { subjects: ["auth0|1", "2"] },
    { claims: { org_id: "org_123", staff: true, level: 2 } },
    { subjects: ["1"], claims: { groups: "ops" } },
    { anyone: true },
  ])("accepts oauth with allow: %j", (allow) => {
    expect(parse({ auth: { ...OAUTH, allow } }).server.auth).toHaveProperty(
      "allow",
      allow,
    );
    // Without it the key is absent, not empty.
    expect(parse({ auth: OAUTH }).server.auth).not.toHaveProperty("allow");
  });

  const OAUTH = {
    type: "oauth",
    issuer: "https://auth.example.com",
    audience: "https://mcp.example.com/mcp",
  };
  it.each([
    [{ ...OAUTH, issuer: undefined }, "server.auth.issuer"],
    [{ ...OAUTH, audience: undefined }, "server.auth.audience"],
    [{ ...OAUTH, audience: "" }, "server.auth.audience"],
    [{ ...OAUTH, issuer: "auth.example.com" }, "server.auth.issuer"],
    [{ ...OAUTH, issuer: "ftp://auth.example.com" }, "server.auth.issuer"],
    [
      { ...OAUTH, issuer: "https://u:p@auth.example.com" },
      "server.auth.issuer",
    ],
    [
      { ...OAUTH, issuer: "https://auth.example.com/?a=1" },
      "server.auth.issuer",
    ],
    [{ ...OAUTH, issuer: "https://auth.example.com/#x" }, "server.auth.issuer"],
    // Plain http needs the explicit switch, for each URL.
    [{ ...OAUTH, issuer: "http://auth.example.com" }, "server.auth.issuer"],
    [{ ...OAUTH, issuer: "HTTP://auth.example.com" }, "server.auth.issuer"],
    [
      { ...OAUTH, audience: "http://mcp.example.com/mcp" },
      "server.auth.audience",
    ],
    [
      { ...OAUTH, resource: "http://mcp.example.com/mcp" },
      "server.auth.resource",
    ],
    // An audience that is not a URL needs `resource`.
    [{ ...OAUTH, audience: "api://instant-mcp" }, "server.auth.audience"],
    [{ ...OAUTH, audience: "instant-mcp" }, "server.auth.audience"],
    [{ ...OAUTH, resource: "mcp.example.com" }, "server.auth.resource"],
    [{ ...OAUTH, requiredScopes: "mcp:tools" }, "server.auth.requiredScopes"],
    [{ ...OAUTH, requiredScopes: ["a b"] }, "server.auth.requiredScopes[0]"],
    [{ ...OAUTH, requiredScopes: ['a"b'] }, "server.auth.requiredScopes[0]"],
    [{ ...OAUTH, requiredScopes: ["a", "a"] }, "server.auth.requiredScopes"],
    // A refresh token is the client's business, not a requirement of this
    // server, and must not be named in a challenge or in the metadata.
    [
      { ...OAUTH, requiredScopes: ["mcp:tools", "offline_access"] },
      "server.auth.requiredScopes[1]",
    ],
    [{ ...OAUTH, writeScopes: "mcp:write" }, "server.auth.writeScopes"],
    [{ ...OAUTH, writeScopes: ["a b"] }, "server.auth.writeScopes[0]"],
    [{ ...OAUTH, writeScopes: ["a", "a"] }, "server.auth.writeScopes"],
    [
      { ...OAUTH, writeScopes: ["mcp:write", "offline_access"] },
      "server.auth.writeScopes[1]",
    ],
    // A scope every token carries separates nobody.
    [
      { ...OAUTH, requiredScopes: ["mcp:tools"], writeScopes: ["mcp:tools"] },
      "server.auth.writeScopes[0]",
    ],
    // A shared token identifies the deployment: there is no scope to ask for.
    [{ type: "bearer", env: "T1", writeScopes: ["mcp:write"] }, "server.auth"],
    // An allow that admits nobody, or that could be read as everybody.
    [{ ...OAUTH, allow: null }, "server.auth.allow"],
    [{ ...OAUTH, allow: {} }, "server.auth.allow"],
    [{ ...OAUTH, allow: { subjects: [] } }, "server.auth.allow.subjects"],
    [{ ...OAUTH, allow: { subjects: [42] } }, "server.auth.allow.subjects[0]"],
    [{ ...OAUTH, allow: { claims: {} } }, "server.auth.allow.claims"],
    [
      { ...OAUTH, allow: { claims: { groups: ["ops"] } } },
      "server.auth.allow.claims.groups",
    ],
    [{ ...OAUTH, allow: { anyone: false } }, "server.auth.allow.anyone"],
    [
      { ...OAUTH, allow: { anyone: true, subjects: ["1"] } },
      "server.auth.allow.anyone",
    ],
    [{ type: "bearer", env: "T1", allow: { anyone: true } }, "server.auth"],
    [{ ...OAUTH, impliedScopes: ["mcp:admin"] }, "server.auth.impliedScopes"],
    [
      { ...OAUTH, impliedScopes: { "mcp:admin": "mcp:tools" } },
      'server.auth.impliedScopes["mcp:admin"]',
    ],
    [
      { ...OAUTH, impliedScopes: { "mcp:admin": [] } },
      'server.auth.impliedScopes["mcp:admin"]',
    ],
    [
      { ...OAUTH, impliedScopes: { "mcp:admin": ["a b"] } },
      'server.auth.impliedScopes["mcp:admin"][0]',
    ],
    [
      { ...OAUTH, impliedScopes: { "a b": ["mcp:tools"] } },
      'server.auth.impliedScopes["a b"]',
    ],
    [
      { ...OAUTH, allowPrivateNetwork: "yes" },
      "server.auth.allowPrivateNetwork",
    ],
    [{ ...OAUTH, env: "T" }, "server.auth"],
    [{ ...OAUTH, tokens: {} }, "server.auth.tokens.env"],
    [{ ...OAUTH, tokens: { env: [] } }, "server.auth.tokens.env"],
    [{ ...OAUTH, tokens: { env: ["T", "T"] } }, "server.auth.tokens.env"],
    [
      { ...OAUTH, tokens: { env: "T", accessTokenMinutes: 15 } },
      "server.auth.tokens",
    ],
    // Without writeScopes nothing limits a write, whatever this says.
    [
      { ...OAUTH, tokens: { env: "T", allowWrite: false } },
      "server.auth.tokens.allowWrite",
    ],
    [{ ...OAUTH, clientSecret: "x" }, "server.auth"],
  ])("rejects oauth %j", (auth, path) => {
    let error: unknown;
    try {
      parse({ auth });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).issues.map((i) => i.path)).toContain(path);
  });

  it("has no cors setting unless an origin is listed", () => {
    expect(parse().server.cors).toBeUndefined();
    expect(parse({ cors: {} }).server.cors).toBeUndefined();
    expect(parse({ cors: { allowedOrigins: [] } }).server.cors).toBeUndefined();
    expect(parse({ cors: { allowedOrigins: [] } }).server).toEqual(
      parse().server,
    );
  });

  it("accepts exact origins for cors, with or without auth", () => {
    const allowedOrigins = [
      "https://inspector.example.com",
      "http://localhost:6274",
      "https://app.example.com:8443",
    ];
    expect(parse({ cors: { allowedOrigins } }).server.cors).toEqual({
      allowedOrigins,
    });
    expect(
      parse({
        transport: "http",
        auth: { type: "bearer", env: "T1" },
        cors: { allowedOrigins: ["https://inspector.example.com"] },
      }).server,
    ).toEqual({
      transport: "http",
      host: "127.0.0.1",
      port: 3000,
      auth: { type: "bearer", env: ["T1"] },
      cors: { allowedOrigins: ["https://inspector.example.com"] },
    });
  });

  it("does not read the variables: no secret is in the configuration", () => {
    // Unset here; `serve` reads them when it starts the HTTP transport.
    expect(() =>
      parse({ auth: { type: "bearer", env: "UNSET" } }),
    ).not.toThrow();
  });

  it("does not repeat a misplaced secret in the error", () => {
    const secret = "config-test-token-0123456789abcdef!";
    let error: unknown;
    try {
      parse({ auth: { type: "bearer", env: secret } });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).message).not.toContain(secret);
  });

  it.each([
    [{ transport: "sse" }, "server.transport"],
    [{ transport: true }, "server.transport"],
    [{ host: "" }, "server.host"],
    [{ host: "a b" }, "server.host"],
    [{ host: "http://localhost" }, "server.host"],
    [{ host: 127 }, "server.host"],
    [{ port: -1 }, "server.port"],
    [{ port: 65536 }, "server.port"],
    [{ port: 80.5 }, "server.port"],
    [{ port: "3000" }, "server.port"],
    [{ tls: true }, "server"],
    [{ auth: "none" }, "server.auth"],
    [{ auth: {} }, "server.auth.type"],
    [{ auth: { type: "bearer" } }, "server.auth.env"],
    [{ auth: { type: "basic", env: "T" } }, "server.auth.type"],
    [{ auth: { type: "bearer", env: "" } }, "server.auth.env"],
    [{ auth: { type: "bearer", env: [] } }, "server.auth.env"],
    [{ auth: { type: "bearer", env: ["T", "T"] } }, "server.auth.env"],
    [
      { auth: { type: "bearer", env: ["T", "not a name"] } },
      "server.auth.env[1]",
    ],
    [{ auth: { type: "bearer", env: "T", token: "x" } }, "server.auth"],
    [{ cors: "*" }, "server.cors"],
    [{ cors: { origins: [] } }, "server.cors"],
    [{ cors: { allowedOrigins: "https://a.example" } }, CORS],
    [{ cors: { allowedOrigins: ["*"] } }, `${CORS}[0]`],
    [{ cors: { allowedOrigins: ["null"] } }, `${CORS}[0]`],
    [{ cors: { allowedOrigins: ["https://*.example.com"] } }, `${CORS}[0]`],
    [{ cors: { allowedOrigins: ["a.example"] } }, `${CORS}[0]`],
    [{ cors: { allowedOrigins: ["ftp://a.example"] } }, `${CORS}[0]`],
    [{ cors: { allowedOrigins: ["https://a.example/"] } }, `${CORS}[0]`],
    [{ cors: { allowedOrigins: ["https://a.example/app"] } }, `${CORS}[0]`],
    [{ cors: { allowedOrigins: ["https://a.example?x=1"] } }, `${CORS}[0]`],
    [{ cors: { allowedOrigins: ["https://u:p@a.example"] } }, `${CORS}[0]`],
    [{ cors: { allowedOrigins: ["https://A.example"] } }, `${CORS}[0]`],
    [{ cors: { allowedOrigins: ["https://a.example:443"] } }, `${CORS}[0]`],
    [
      {
        cors: { allowedOrigins: ["https://a.example", "http://a.example:80"] },
      },
      `${CORS}[1]`,
    ],
    [
      { cors: { allowedOrigins: ["https://a.example", "https://a.example"] } },
      CORS,
    ],
    [
      { cors: { allowedOrigins: ["https://a.example"], credentials: true } },
      "server.cors",
    ],
  ])("rejects %j", (server, path) => {
    let error: unknown;
    try {
      parse(server);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).issues.map((i) => i.path)).toContain(path);
  });
});
