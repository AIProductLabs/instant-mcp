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
    [{ auth: "none" }, "server"],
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
