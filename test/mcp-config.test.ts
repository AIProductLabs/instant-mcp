// The configuration of an MCP server as the upstream: `api.mcp`, and
// `access` and `description` of an entry (specs/178-mcp-snapshot-config).
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ConfigError,
  openApiSettings,
  parseConfig,
  setMcpSha256,
  type RuntimeConfig,
} from "../src/config/index.js";
import { validateConfig } from "../src/index.js";

const SOURCE = "/etc/instant-mcp/config.yaml";
const SHA = "5f2c1d3a9b8e7f60415263748596a7b8c9d0e1f2a3b4c5d6e7f8091a2b3c4d5e";

type Doc = Record<string, unknown>;

const mcp = (more: Doc = {}): Doc => ({
  url: "https://mcp.example.com/mcp",
  tools: "./example.tools.json",
  sha256: SHA,
  ...more,
});

const doc = (more: Doc = {}): Doc => ({
  version: 1,
  api: { mcp: mcp() },
  operations: { get_item: { access: "read" } },
  ...more,
});

const load = (raw: unknown, env: Record<string, string> = {}): RuntimeConfig =>
  parseConfig(raw, { source: SOURCE, env });

function issues(raw: unknown, env: Record<string, string> = {}) {
  try {
    load(raw, env);
  } catch (error) {
    if (error instanceof ConfigError)
      return error.issues.map((issue) => `${issue.path}: ${issue.message}`);
    throw error;
  }
  throw new Error("the configuration loaded");
}

describe("api.mcp", () => {
  it("is read, with its path resolved and its defaults", () => {
    const config = load(doc());
    expect(config.api).toEqual({
      mcp: {
        url: "https://mcp.example.com/mcp",
        // Beside the configuration file, as the platform writes the path.
        tools: resolve(dirname(SOURCE), "example.tools.json"),
        sha256: SHA,
        verifySeconds: 300,
      },
      maxDocumentBytes: 5 * 1024 * 1024,
    });
    expect(config.api.openapi).toBeUndefined();
    expect(config.api.baseUrl).toBeUndefined();
  });

  it("takes verifySeconds from 0 to 3600, and a hash in either case", () => {
    for (const verifySeconds of [0, 3600])
      expect(
        load(doc({ api: { mcp: mcp({ verifySeconds }) } })).api.mcp
          ?.verifySeconds,
      ).toBe(verifySeconds);
    expect(
      load(doc({ api: { mcp: mcp({ sha256: SHA.toUpperCase() }) } })).api.mcp
        ?.sha256,
    ).toBe(SHA);
  });

  it.each([
    [{ verifySeconds: -1 }, "api.mcp.verifySeconds: must be 0 or more"],
    [
      { verifySeconds: 3601 },
      "api.mcp.verifySeconds: must be at most 3600 seconds",
    ],
    [{ verifySeconds: 1.5 }, "api.mcp.verifySeconds: must be an integer"],
    [{ verifySeconds: "5" }, "api.mcp.verifySeconds: must be a number"],
    [{ sha256: undefined }, "api.mcp.sha256: is required"],
    [
      { sha256: "abc" },
      "api.mcp.sha256: must be a SHA-256 hash: 64 hexadecimal characters",
    ],
    [{ tools: undefined }, "api.mcp.tools: is required"],
    [{ tools: "" }, "api.mcp.tools: must not be empty"],
    [
      { tools: "https://mcp.example.com/tools.json" },
      "api.mcp.tools: must be a local file path, not a URL",
    ],
    [{ url: undefined }, "api.mcp.url: is required"],
    [{ url: "mcp.example.com" }, "api.mcp.url: must be an absolute URL"],
    [{ url: "ftp://mcp.example.com/" }, "api.mcp.url: must use https"],
    [
      { url: "https://user:secret@mcp.example.com/mcp" },
      "api.mcp.url: must not contain credentials; use the credentials section instead",
    ],
    [
      { url: "https://mcp.example.com/mcp?key=secret" },
      "api.mcp.url: must not contain a query",
    ],
    [
      { url: "https://mcp.example.com/mcp#x" },
      "api.mcp.url: must not contain a fragment",
    ],
    [{ token: "x" }, "api.mcp: unknown field 'token'"],
  ])("refuses %j", (change, message) => {
    expect(issues(doc({ api: { mcp: mcp(change) } }))).toEqual([message]);
  });

  it("never repeats a value in a message", () => {
    const text = issues(
      doc({
        api: { mcp: mcp({ url: "https://user:hunter2@mcp.example.com/mcp" }) },
      }),
    ).join("\n");
    expect(text).not.toContain("hunter2");
  });

  it("takes plain http only with http.allowPrivateNetwork", () => {
    const local = { api: { mcp: mcp({ url: "http://127.0.0.1:8080/mcp" }) } };
    expect(issues(doc(local))).toEqual([
      "api.mcp.url: must use https; plain http is accepted only with http.allowPrivateNetwork: true",
    ]);
    expect(
      load(doc({ ...local, http: { allowPrivateNetwork: true } })).api.mcp?.url,
    ).toBe("http://127.0.0.1:8080/mcp");
  });

  it("is an API or an MCP server, never both", () => {
    expect(
      issues(
        doc({
          api: {
            mcp: mcp(),
            openapi: "./openapi.yaml",
            baseUrl: "https://api.example.com",
            source: { url: "https://api.example.com/openapi.yaml" },
          },
        }),
      ),
    ).toEqual(
      ["openapi", "baseUrl", "source"].map(
        (key) =>
          `api.${key}: is not used with api.mcp: a configuration names an API or an MCP server, not both`,
      ),
    );
  });

  it("needs one of the two", () => {
    expect(issues(doc({ api: {} }))).toEqual([
      "api.openapi: is required",
      "api.baseUrl: is required",
    ]);
    expect(issues(doc({ api: { mcp: null } }))).toEqual([
      "api.openapi: is required",
      "api.baseUrl: is required",
      "api.mcp: must be a mapping with url, tools and sha256",
    ]);
    expect(issues(doc({ api: { mcp: "https://mcp.example.com" } }))).toEqual([
      "api.mcp: must be a mapping with url, tools and sha256",
    ]);
  });

  it("is not moved by the variable that moves an API", () => {
    expect(
      issues(doc(), { INSTANT_MCP_BASE_URL: "https://elsewhere.example" }),
    ).toEqual([
      "INSTANT_MCP_BASE_URL: is not used with api.mcp: the MCP server's address is api.mcp.url. Unset it",
    ]);
  });

  it("is called with one credential for the deployment", () => {
    const person = issues(doc({ credentials: { type: "person" } })).join("\n");
    expect(person).toContain(
      "credentials.type: person is not supported with api.mcp",
    );
    expect(
      load(doc({ credentials: { type: "bearer", env: "T" } }), { T: "x" })
        .credentials,
    ).toEqual({ type: "bearer", env: "T" });
  });

  it("is told apart from an API by the code that reads only one", () => {
    expect(() => openApiSettings(load(doc()))).toThrow(TypeError);
    const api = {
      openapi: "/x/openapi.yaml",
      baseUrl: "https://api.example.com",
    };
    expect(openApiSettings({ api })).toBe(api);
  });

  it("is accepted by the library's validateConfig", () => {
    const result = validateConfig(doc(), { path: SOURCE });
    expect(result.ok && result.config.api.mcp?.sha256).toBe(SHA);
  });
});

describe("an entry", () => {
  it("has access and description", () => {
    const config = load(
      doc({
        operations: {
          get_item: { access: "read" },
          delete_item: { access: "write", allowWrite: true },
          run_report: {
            description: "  Run one of‮ the saved reports.\r\n",
          },
          plain: null,
        },
      }),
    );
    expect(Object.fromEntries(config.operations)).toEqual({
      get_item: { allowWrite: false, access: "read" },
      delete_item: { allowWrite: true, access: "write" },
      run_report: {
        allowWrite: false,
        description: "Run one of the saved reports.",
      },
      plain: { allowWrite: false },
    });
  });

  it.each([
    [
      { access: "readonly" },
      "operations.get_item.access: must be read or write",
    ],
    [{ access: true }, "operations.get_item.access: must be read or write"],
    [{ description: "" }, "operations.get_item.description: must not be empty"],
    [
      { description: "​​" },
      "operations.get_item.description: must not be empty",
    ],
    [
      { description: "x".repeat(4097) },
      "operations.get_item.description: must be at most 4096 characters",
    ],
    [{ description: 5 }, "operations.get_item.description: must be a string"],
    [{ name: 5 }, "operations.get_item.name: must be a string"],
    ...[
      "",
      "get order",
      "get/order",
      "caf\u00e9",
      "get_order\n",
      "x".repeat(129),
    ].map((name): [object, string] => [
      { name },
      "operations.get_item.name: must be 1 to 128 letters (A-Z, a-z), digits, '_', '-' or '.'",
    ]),
  ])("refuses %j", (entry, message) => {
    expect(issues(doc({ operations: { get_item: entry } }))).toEqual([message]);
  });

  const API = {
    openapi: "./openapi.yaml",
    baseUrl: "https://api.example.com",
  };

  it("has no access for an API operation: the method decides", () => {
    expect(
      issues({
        version: 1,
        api: API,
        operations: {
          createPet: { access: "write" },
          "pets.list": { access: "write" },
          showPet: {},
        },
      }),
    ).toEqual([
      "operations.createPet.access: is only used with api.mcp, api.graphql, api.soap or a request; for an API the HTTP method decides what is a write",
      'operations["pets.list"].access: is only used with api.mcp, api.graphql, api.soap or a request; for an API the HTTP method decides what is a write',
    ]);
  });

  it("has a name, for a tool of an MCP server and for an API operation", () => {
    const name = "x".repeat(128);
    expect(
      load(doc({ operations: { get_item: { name } } })).operations.get(
        "get_item",
      ),
    ).toEqual({ allowWrite: false, name });
    expect(
      load({
        version: 1,
        api: API,
        operations: { showPet: { name: "Get.one-pet_1" } },
      }).operations.get("showPet"),
    ).toEqual({ allowWrite: false, name: "Get.one-pet_1" });
  });

  it("has a description for an API operation too", () => {
    const config = load({
      version: 1,
      api: API,
      operations: { showPet: { description: "Show one pet." } },
    });
    expect(config.operations.get("showPet")).toEqual({
      allowWrite: false,
      description: "Show one pet.",
    });
  });
});

describe("the pin in a configuration file", () => {
  const next = "a".repeat(64);

  it("is set in YAML, keeping comments and order", () => {
    const text = [
      "version: 1",
      "api:",
      "  mcp:",
      "    url: https://mcp.example.com/mcp # the server",
      "    tools: ./example.tools.json",
      `    sha256: ${SHA}`,
      "operations:",
      "  # get_item: { access: read }",
      "  search: { access: read }",
      "",
    ].join("\n");
    expect(setMcpSha256(text, "yaml", next)).toBe(text.replace(SHA, next));
  });

  it("changes nothing else in a YAML file, and stays text", () => {
    const text = [
      "api:",
      "  mcp:",
      "    url: https://mcp.example.com/mcp",
      `    sha256: "${SHA}" # the pin`,
      "operations:",
      "  search: { access: read }",
      "",
      "# A comment at the end, and one that is not indented.",
      "",
    ].join("\n");
    const digits = "1".repeat(64);
    const out = setMcpSha256(text, "yaml", digits);
    expect(out).toBe(text.replace(`"${SHA}"`, `"${digits}"`));
    expect(setMcpSha256(out, "yaml", next)).toBe(
      text.replace(`"${SHA}"`, next),
    );
  });

  it("is added to a YAML file that has none", () => {
    const text = "api:\n  mcp:\n    url: https://mcp.example.com/mcp\n";
    expect(setMcpSha256(text, "yaml", next)).toContain(`sha256: ${next}`);
  });

  it("is set in JSON", () => {
    const out = setMcpSha256(JSON.stringify(doc()), "json", next);
    expect((JSON.parse(out) as { api: { mcp: Doc } }).api.mcp["sha256"]).toBe(
      next,
    );
  });

  it.each([
    ["yaml", "version: 1\napi:\n  openapi: ./a.yaml\n"],
    ["yaml", "api: [\n"],
    ["json", '{"api":{"openapi":"./a.yaml"}}'],
    ["json", "[]"],
  ] as const)("is not set in a %s file without api.mcp", (format, text) => {
    expect(() => setMcpSha256(text, format, next)).toThrow();
  });
});
