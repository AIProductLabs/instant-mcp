// `credentials.type: aws-sigv4` outside the executor
// (specs/276-signed-requests): what the configuration accepts, which names
// belong to the signature, and what the commands do with it.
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
import { createRuntime } from "../src/index.js";
import {
  startServer,
  textOf,
  type Recorded,
  type TestServer,
} from "./executor/helpers.js";

const SECRET = "aws-secret-276-QQQQ";
const ENV = { ID: "AKIAIOSFODNN7EXAMPLE", SECRET, TOKEN: "token-276-WWWW" };
const AWS = {
  type: "aws-sigv4",
  region: "eu-west-1",
  service: "sqs",
  accessKeyIdEnv: "ID",
  env: "SECRET",
};
const dirs: string[] = [];
const servers: Pick<TestServer, "close">[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const document = (
  credentials: unknown,
  api: Record<string, unknown> = {},
): Record<string, unknown> => ({
  version: 1,
  api: { openapi: "./api.json", baseUrl: "https://api.example.com", ...api },
  operations: { listItems: null },
  credentials,
});
const without = (...names: string[]) =>
  Object.fromEntries(Object.entries(AWS).filter(([k]) => !names.includes(k)));
const load = (doc: Record<string, unknown>, env = ENV) =>
  parseConfig(doc, { source: "/etc/x.yaml", env });
function issues(doc: Record<string, unknown>, env = ENV) {
  try {
    load(doc, env);
  } catch (error) {
    if (error instanceof ConfigError) return error.issues;
    throw error;
  }
  throw new Error("expected ConfigError");
}

describe("configuration: credentials of type aws-sigv4", () => {
  const matches = new Ajv({ strict: true }).compile(configJsonSchema());

  it.each([
    [AWS, ["ID", "SECRET"]],
    [{ ...AWS, sessionTokenEnv: "TOKEN" }, ["ID", "SECRET", "TOKEN"]],
    [{ ...without("accessKeyIdEnv"), accessKeyId: "AKIAX" }, ["SECRET"]],
    [
      {
        ...without("accessKeyIdEnv"),
        accessKeyId: "ASIAX",
        sessionTokenEnv: "TOKEN",
      },
      ["SECRET", "TOKEN"],
    ],
    [{ ...without("env"), keychain: "aws/agent" }, ["ID"]],
  ])("accepts %j", (credentials, names) => {
    const doc = document(credentials);
    const loaded = load(doc).credentials;
    expect(loaded).toEqual(credentials);
    expect(loaded && credentialEnvNames(loaded)).toEqual(names);
    expect(matches(doc)).toBe(true);
  });

  it.each([
    [without("region"), "credentials.region"],
    [without("service"), "credentials.service"],
    [{ ...AWS, region: "EU West" }, "credentials.region"],
    [{ ...AWS, service: "sqs/aws4_request" }, "credentials.service"],
    [without("accessKeyIdEnv"), "credentials.accessKeyId"],
    [{ ...AWS, accessKeyId: "AKIAX" }, "credentials"],
    [without("env"), "credentials.env"],
    [{ ...AWS, keychain: "aws/agent" }, "credentials"],
    [{ ...AWS, secretAccessKey: "x" }, "credentials"],
  ])("rejects %j, as the JSON Schema does", (credentials, path) => {
    const doc = document(credentials);
    expect(issues(doc).map((i) => i.path)).toContain(path);
    expect(matches(doc)).toBe(false);
  });

  it("asks for the session token of a temporary key", () => {
    const written = { ...without("accessKeyIdEnv"), accessKeyId: "ASIAX" };
    expect(issues(document(written))).toMatchObject([
      {
        path: "credentials.sessionTokenEnv",
        message: expect.stringContaining("is required") as string,
      },
    ]);
    const [issue] = issues(document(AWS), { ...ENV, ID: "ASIAX" });
    expect(issue?.path).toBe("credentials.accessKeyIdEnv");
    expect(issue?.message).toContain("credentials.sessionTokenEnv");
  });

  it("names a value that cannot be used, without printing it", () => {
    const found = issues(document({ ...AWS, sessionTokenEnv: "TOKEN" }), {
      ID: "hunter2/x",
      SECRET: "hunter2\n",
      TOKEN: "hunter2 x",
    });
    expect(found.map((i) => i.path)).toEqual([
      "credentials.accessKeyIdEnv",
      "credentials.env",
      "credentials.sessionTokenEnv",
    ]);
    expect(JSON.stringify(found)).not.toContain("hunter2");
    expect(
      issues(
        document({ ...without("accessKeyIdEnv"), accessKeyId: "hunter2 x" }),
      )[0]?.path,
    ).toBe("credentials.accessKeyId");
  });

  it("needs a value for a session token that is named", () => {
    expect(
      issues(document({ ...AWS, sessionTokenEnv: "TOKEN" }), {
        ...ENV,
        TOKEN: "",
      }),
    ).toEqual([
      {
        path: "credentials.sessionTokenEnv",
        message: "environment variable TOKEN is not set",
      },
    ]);
  });

  it("is refused with an MCP server, and in a list", () => {
    expect(
      issues({
        version: 1,
        api: {
          mcp: {
            url: "https://mcp.example.com/mcp",
            tools: "./tools.json",
            sha256: "a".repeat(64),
          },
        },
        operations: { tool: { access: "read" } },
        credentials: AWS,
      }),
    ).toContainEqual({
      path: "credentials.type",
      message:
        "aws-sigv4 is not supported with api.mcp: an MCP server takes a credential in a header, with bearer, header or basic",
    });
    expect(
      issues(document([AWS, { type: "bearer", env: "TOKEN" }]))[0]?.path,
    ).toBe("credentials[0].type");
  });
});

describe("names that belong to the signature", () => {
  const described = (request: Record<string, unknown>) => ({
    version: 1,
    api: { baseUrl: "https://sqs.eu-west-1.amazonaws.com" },
    operations: {
      send: {
        description: "Sends.",
        allowWrite: true,
        request: { method: "POST", path: "/", ...request },
      },
    },
    credentials: AWS,
  });

  it.each(["X-Amz-Date", "x-amz-security-token", "X-AMZ-CONTENT-SHA256"])(
    "refuses the header %s, fixed and in a call",
    (name) => {
      const message =
        "must not be set: it belongs to the signature that credentials.type: aws-sigv4 adds to each request";
      expect(issues(document(AWS, { headers: { [name]: "x" } }))).toMatchObject(
        [{ message }],
      );
      expect(issues(described({ headers: { [name]: "x" } }))).toMatchObject([
        { message },
      ]);
      expect(
        issues(
          described({
            headers: { [name]: "{h}" },
            inputs: { h: { type: "string" } },
          }),
        ),
      ).toMatchObject([{ message }]);
      // Only a signature owns them.
      const bearer = { type: "bearer", env: "TOKEN" };
      expect(() =>
        load(document(bearer, { headers: { [name]: "x" } })),
      ).not.toThrow();
    },
  );

  it("refuses the parameters of a presigned address, and Authorization", () => {
    for (const name of ["X-Amz-Signature", "x-amz-credential"])
      expect(
        issues(described({ query: { [name]: "x" } }))[0]?.message,
      ).toContain("belongs to the signature");
    expect(
      issues(document(AWS, { headers: { Authorization: "x" } }))[0]?.message,
    ).toContain("must not be set here");
  });

  it("accepts what chooses the action, and AWS's two JSON types", () => {
    for (const type of [
      "application/x-amz-json-1.0",
      "application/x-amz-json-1.1",
    ])
      expect(() =>
        load(
          described({
            headers: { "X-Amz-Target": "AmazonSQS.SendMessage" },
            body: { contentType: type, json: { a: 1 } },
          }),
        ),
      ).not.toThrow();
    for (const type of ["application/x-amz-json-1.2", "text/plain"])
      expect(
        issues(described({ body: { contentType: type, json: { a: 1 } } }))[0]
          ?.message,
      ).toContain("application/x-amz-json-1.0 or -1.1");
  });
});

const API = {
  openapi: "3.1.0",
  info: { title: "Items", version: "1.0.0" },
  paths: {
    "/items": {
      get: {
        operationId: "listItems",
        parameters: [
          ...["X-Amz-Date", "X-Amz-Security-Token", "X-Kept"].map((name) => ({
            name,
            in: "header",
            required: name !== "X-Kept",
            schema: { type: "string" },
          })),
          ...["X-Amz-Signature", "kept"].map((name) => ({
            name,
            in: "query",
            schema: { type: "string" },
          })),
        ],
        responses: { "200": { description: "ok" } },
      },
    },
  },
  security: [{ sigv4: [] }],
  components: {
    securitySchemes: {
      sigv4: {
        type: "apiKey",
        name: "Authorization",
        in: "header",
        "x-amazon-apigateway-authtype": "awsSigv4",
      },
    },
  },
};

function files(doc: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-aws-"));
  dirs.push(dir);
  writeFileSync(join(dir, "api.json"), JSON.stringify(API));
  const config = join(dir, "instant-mcp.json");
  writeFileSync(config, JSON.stringify(doc));
  return { dir, config };
}

describe("the runtime", () => {
  it("leaves the signature's names out of a tool's inputs", async () => {
    const { config } = files(document(AWS));
    const runtime = await createRuntime(
      parseConfig(document(AWS), { source: config, env: ENV }),
    );
    const text = JSON.stringify(runtime.tools[0]?.inputSchema);
    expect(text).toContain("X-Kept");
    expect(text).toContain('"kept"');
    expect(text).not.toContain("X-Amz-");
    await runtime.close();
  });

  it("sends AWS's JSON type, and reads an answer in it", async () => {
    const seen: Recorded[] = [];
    const api = await startServer((req, res) => {
      seen.push(req);
      res.writeHead(200, { "content-type": "application/x-amz-json-1.0" });
      res.end('{"MessageId":"m-1","MD5OfMessageBody":"x"}');
    });
    servers.push(api);
    const doc = {
      version: 1,
      api: { baseUrl: api.origin },
      operations: {
        send: {
          description: "Sends.",
          allowWrite: true,
          response: { select: ["MessageId"] },
          request: {
            method: "POST",
            path: "/",
            headers: { "X-Amz-Target": "AmazonSQS.SendMessage" },
            body: {
              contentType: "application/x-amz-json-1.0",
              json: { MessageBody: "{text}" },
            },
            inputs: { text: { type: "string" } },
          },
        },
      },
      credentials: AWS,
      http: { allowPrivateNetwork: true },
    };
    const runtime = await createRuntime(load(doc), { env: ENV });
    const text = textOf(
      await runtime.callTool("send", { body: { text: "hi" } }),
    );
    expect(text).toContain('{"MessageId":"m-1"}');
    await runtime.close();
    expect(seen[0]?.headers["content-type"]).toBe("application/x-amz-json-1.0");
    expect(seen[0]?.headers.authorization).toContain(
      "SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-target,",
    );
    expect(seen[0]?.body).toBe('{"MessageBody":"hi"}');
  });
});

describe("the commands", () => {
  async function cli(argv: string[]) {
    let all = "";
    const write = (text: string) => void (all += text);
    const code = await run(
      argv,
      { stdout: write, stderr: write },
      { env: ENV },
    );
    return { code, all };
  }

  it("validate says that the first call shows whether AWS accepts it", async () => {
    const { config } = files(document(AWS));
    const { code, all } = await cli([
      "validate",
      "--check-credentials",
      "--config",
      config,
    ]);
    expect(code).toBe(0);
    expect(all).toContain("to sign requests for sqs in eu-west-1");
    expect(all).not.toContain(SECRET);
    // Nothing is sent in the URL.
    expect(all).not.toContain("in the URL");
  });

  it("env refuses it", async () => {
    const { config } = files(document(AWS));
    const { code, all } = await cli(["env", "--config", config]);
    expect(code).not.toBe(0);
    expect(all).toContain("no variable states the region and the service");
  });

  it("init names it when the description declares it", async () => {
    const { dir } = files(document(AWS));
    const out = join(dir, "out");
    const { code, all } = await cli([
      "init",
      join(dir, "api.json"),
      "--out",
      out,
      "--base-url",
      "https://api.example.com",
    ]);
    expect(code, all).toBe(0);
    expect(all).toContain(
      "sigv4 (AWS Signature Version 4, credentials.type: aws-sigv4)",
    );
    expect(readFileSync(join(out, "instant-mcp.yaml"), "utf8")).not.toMatch(
      /^credentials:/m,
    );
  });
});

describe("a GraphQL endpoint", () => {
  it("is asked for its schema with a signed request", async () => {
    const api = await startServer((_req, res) => {
      res.writeHead(403, {
        date: new Date(Date.now() - 3_600_000 * 3).toUTCString(),
      });
      res.end("{}");
    });
    servers.push(api);
    const answer = await fetchSchema({
      url: `${api.origin}/graphql`,
      http: {
        timeoutMs: 2000,
        maxResponseBytes: 1_000_000,
        allowPrivateNetwork: true,
      },
      maxBytes: 1_000_000,
      credentialProvider: credentialProviderFor(
        {
          type: "aws-sigv4",
          region: "eu-west-1",
          service: "appsync",
          accessKeyIdEnv: "ID",
          env: "SECRET",
        },
        ENV,
      ),
    });
    expect(api.requests[0]?.headers.authorization).toContain("/appsync/");
    expect(answer).toMatchObject({
      ok: false,
      message: expect.stringContaining(
        "clock is 3 hours ahead of the API's",
      ) as string,
    });
  });
});
