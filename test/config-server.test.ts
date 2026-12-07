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
          allowPrivateNetwork: true,
        },
      }).server.auth,
    ).toEqual({
      type: "oauth",
      issuer: "http://localhost:8080/realms/dev",
      audience: "api://instant-mcp",
      resource: "http://localhost:3000/mcp",
      requiredScopes: ["mcp:tools", "mcp:read"],
      allowPrivateNetwork: true,
    });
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
    [
      { ...OAUTH, allowPrivateNetwork: "yes" },
      "server.auth.allowPrivateNetwork",
    ],
    [{ ...OAUTH, env: "T" }, "server.auth"],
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
