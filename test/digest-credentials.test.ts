// `credentials.type: digest` outside the executor (specs/317-http-digest):
// what the configuration accepts, and what the commands do with it.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv } from "ajv";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import {
  ConfigError,
  configJsonSchema,
  credentialEnvNames,
  parseConfig,
} from "../src/config/index.js";
import { credentialProviderFor } from "../src/executor/index.js";
import { fetchSchema } from "../src/graphql/fetch.js";
import type { TestServer } from "./executor/helpers.js";
import { startDigestServer } from "./helpers/digest-server.js";
import { startGraphqlUpstream } from "./helpers/graphql-upstream.js";

const PASSWORD = "digest-pass-317-QQQQ";
const dirs: string[] = [];
const servers: Pick<TestServer, "close">[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const document = (credentials: Record<string, unknown>) => ({
  version: 1,
  api: { openapi: "./api.json", baseUrl: "https://api.example.com" },
  operations: { listItems: null },
  credentials,
});
function issues(doc: Record<string, unknown>, env = {}) {
  try {
    parseConfig(doc, { source: "/etc/x.yaml", env });
  } catch (error) {
    if (error instanceof ConfigError) return error.issues;
    throw error;
  }
  throw new Error("expected ConfigError");
}

describe("configuration: credentials of type digest", () => {
  const matches = new Ajv({ strict: true }).compile(configJsonSchema());

  it.each([
    [{ username: "me", env: "P" }, ["P"]],
    [{ username: "me", env: "P", allowMd5: true }, ["P"]],
    [{ usernameEnv: "U", env: "P" }, ["U", "P"]],
    [{ usernameKeychain: "api/user", keychain: "api/pass" }, []],
  ])("accepts %j", (fields, names) => {
    const doc = document({ type: "digest", ...fields });
    const loaded = parseConfig(doc, {
      source: "/etc/x.yaml",
      env: { U: "u", P: "p" },
    }).credentials;
    expect(loaded).toEqual({ type: "digest", ...fields });
    expect(loaded && credentialEnvNames(loaded)).toEqual(names);
    expect(matches(doc)).toBe(true);
  });

  it.each([
    [{ env: "P" }, "credentials.username"],
    [{ username: "me" }, "credentials.env"],
    [{ username: "me", usernameEnv: "U", env: "P" }, "credentials"],
    [{ username: "me", env: "P", keychain: "a/b" }, "credentials"],
    [{ username: "me", env: "P", allowMd5: false }, "credentials.allowMd5"],
    [{ username: "me", emptyPassword: true }, "credentials"],
  ])("rejects %j, as the JSON Schema does", (fields, path) => {
    const doc = document({ type: "digest", ...fields });
    expect(issues(doc, { U: "u", P: "p" }).map((i) => i.path)).toContain(path);
    expect(matches(doc)).toBe(false);
  });

  it("names a value that cannot be used, without printing it", () => {
    const found = issues(
      document({ type: "digest", usernameEnv: "U", env: "P" }),
      { U: "me:hunter2", P: "hunter2\n" },
    );
    expect(found.map((i) => i.path)).toEqual([
      "credentials.usernameEnv",
      "credentials.env",
    ]);
    expect(found[0]?.message).toContain("ends the username in HTTP Digest");
    expect(JSON.stringify(found)).not.toContain("hunter2");
  });

  it("is refused with an MCP server, and in a list", () => {
    expect(
      issues(
        {
          version: 1,
          api: {
            mcp: {
              url: "https://mcp.example.com/mcp",
              tools: "./tools.json",
              sha256: "a".repeat(64),
            },
          },
          operations: { tool: { access: "read" } },
          credentials: { type: "digest", username: "me", env: "P" },
        },
        { P: "p" },
      ),
    ).toContainEqual({
      path: "credentials.type",
      message:
        "digest is not supported with api.mcp: an MCP server takes a credential in a header, with bearer, header or basic",
    });
    const list = {
      ...document({}),
      credentials: [
        { type: "digest", username: "me", env: "P" },
        { type: "bearer", env: "P" },
      ],
    };
    expect(issues(list, { P: "p" })[0]?.path).toBe("credentials[0].type");
  });
});

describe("the commands", () => {
  async function cli(...argv: string[]) {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-digest-"));
    dirs.push(dir);
    writeFileSync(
      join(dir, "api.json"),
      JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Items", version: "1.0.0" },
        paths: {
          "/items": {
            get: {
              operationId: "listItems",
              responses: { "200": { description: "ok" } },
            },
          },
        },
      }),
    );
    const config = join(dir, "instant-mcp.json");
    writeFileSync(
      config,
      JSON.stringify(document({ type: "digest", username: "me", env: "P" })),
    );
    let all = "";
    const write = (text: string) => void (all += text);
    const code = await run(
      [...argv, "--config", config],
      { stdout: write, stderr: write },
      { env: { P: PASSWORD } },
    );
    return { code, all };
  }

  it("validate --check-credentials says that the first call shows it", async () => {
    const { code, all } = await cli("validate", "--check-credentials");
    expect(code).toBe(0);
    expect(all).toContain("HTTP Digest answers a challenge of the API");
    expect(all).not.toContain(PASSWORD);
  });

  it("env refuses it: no variable states HTTP Digest", async () => {
    const { code, all } = await cli("env");
    expect(code).not.toBe(0);
    expect(all).toContain("no variable states HTTP Digest");
  });
});

describe("a GraphQL endpoint", () => {
  it("gives its schema to a signed introspection query", async () => {
    const upstream = await startGraphqlUpstream({
      sdl: readFileSync(
        join(import.meta.dirname, "fixtures", "graphql", "schema.graphql"),
        "utf8",
      ),
    });
    servers.push(upstream);
    const api = await startDigestServer({
      password: PASSWORD,
      answer: (req, res) => {
        void fetch(upstream.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: req.body,
        })
          .then((r) => r.text())
          .then((text) => res.end(text));
      },
    });
    servers.push(api);
    const schema = (password: string) =>
      fetchSchema({
        url: `${api.origin}/graphql`,
        http: {
          timeoutMs: 2000,
          maxResponseBytes: 1_000_000,
          allowPrivateNetwork: true,
        },
        maxBytes: 1_000_000,
        credentialProvider: credentialProviderFor(
          { type: "digest", username: "account-7", env: "P" },
          { P: password },
        ),
      });
    expect((await schema(PASSWORD)).ok).toBe(true);
    expect(api.requests.map((r) => r.body === "")).toEqual([true, false]);
    api.refuseWith('Basic realm="x"');
    expect(await schema(PASSWORD)).toMatchObject({
      ok: false,
      code: "credential-unavailable",
    });
  });
});
