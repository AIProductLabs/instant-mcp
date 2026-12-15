// Calls to a GraphQL endpoint (#230, specs/230-graphql-calls): the one
// request that is sent, the table of results and errors, redirects, the 401
// rule, shaping, the log, the usage report, search and the response path
// checks. The endpoint is a scripted client here, and a local GraphQL server
// at the end.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { responsePathWarnings } from "../src/cli/response-check.js";
import { parseConfig } from "../src/config/index.js";
import type {
  AppliedCredential,
  CredentialProvider,
  ExecutionLogEntry,
  HttpClient,
  HttpRequest,
  HttpResponse,
} from "../src/executor/index.js";
import { readDocument } from "../src/graphql/documents.js";
import {
  GRAPHQL_ACCEPT,
  GraphqlExecutor,
  MUTATION_MAY_HAVE_RUN,
  readGraphqlAnswer,
  type GraphqlExecutorOptions,
} from "../src/graphql/executor.js";
import { graphqlOperation } from "../src/graphql/source.js";
import { schemaFromSdl } from "../src/graphql/snapshot.js";
import type { GraphqlOperation } from "../src/openapi/index.js";
import { createRuntime } from "../src/runtime/index.js";
import { exposeTools } from "../src/search/index.js";
import { buildToolCatalog } from "../src/catalog/index.js";
import { UsageCollector } from "../src/stats/report.js";
import { noteStoreRead } from "../src/store/reads.js";
import { reportLines } from "../src/stats/render.js";
import { httpSettings } from "./executor/helpers.js";
import {
  startGraphqlUpstream,
  type TestGraphqlUpstream,
} from "./helpers/graphql-upstream.js";

const FIXTURES = join(import.meta.dirname, "fixtures", "graphql");
const SDL = readFileSync(join(FIXTURES, "schema.graphql"), "utf8");
const DOCUMENT = readFileSync(join(FIXTURES, "operations.graphql"), "utf8");
const URL_ = "https://g.example/graphql";
const SHA = "5f2c1d3a9b8e7f60415263748596a7b8c9d0e1f2a3b4c5d6e7f8091a2b3c4d5e";

const schema = schemaFromSdl(SDL);
const read = readDocument(DOCUMENT, schema);
function operation(name: string, access?: "read" | "write"): GraphqlOperation {
  const found = read.operations.find((op) => op.name === name);
  if (found === undefined) throw new Error(`no operation ${name}`);
  return graphqlOperation(found, access);
}
const teamIssues = operation("TeamIssues");
const search = operation("Search");
const createIssue = operation("CreateIssue");

const encoder = new TextEncoder();
const json = (
  status: number,
  value: unknown,
  more: Partial<HttpResponse> = {},
) =>
  ({
    status,
    statusText: status === 200 ? "OK" : "Status",
    headers: { "content-type": "application/json" },
    body: encoder.encode(
      typeof value === "string" ? value : JSON.stringify(value),
    ),
    truncated: false,
    ...more,
  }) satisfies HttpResponse;

/** Answers each request with the next response of its script. */
class Scripted implements HttpClient {
  readonly requests: HttpRequest[] = [];
  constructor(
    private readonly answer: (
      request: HttpRequest,
      index: number,
    ) => HttpResponse,
  ) {}
  send(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);
    return Promise.resolve(this.answer(request, this.requests.length - 1));
  }
  bodies(): unknown[] {
    return this.requests.map((r) =>
      r.body === undefined
        ? undefined
        : JSON.parse(new TextDecoder().decode(r.body)),
    );
  }
}

function executor(
  client: HttpClient,
  more: Partial<GraphqlExecutorOptions> = {},
): { executor: GraphqlExecutor; log: ExecutionLogEntry[] } {
  const log: ExecutionLogEntry[] = [];
  return {
    executor: new GraphqlExecutor({
      url: URL_,
      http: httpSettings({ maxResponseBytes: 64 * 1024 }),
      httpClient: client,
      logger: { log: (entry) => log.push(entry) },
      ...more,
    }),
    log,
  };
}

const DATA = {
  team: {
    name: "Core",
    issues: {
      nodes: [{ identifier: "C-1", title: "One", createdAt: "2026-01-01" }],
    },
  },
};

describe("the request", () => {
  it("is one POST to api.graphql.url with the printed operation, its name, and the arguments as variables", async () => {
    const client = new Scripted(() => json(200, { data: DATA }));
    const { executor: run } = executor(client);
    const result = await run.execute(teamIssues, { team: "t1", first: 5 });
    expect(result.ok).toBe(true);
    expect(client.requests).toHaveLength(1);
    const [request] = client.requests;
    expect(request?.method).toBe("POST");
    expect(request?.url.href).toBe(URL_);
    expect(request?.headers["accept"]).toBe(GRAPHQL_ACCEPT);
    expect(request?.headers["content-type"]).toBe("application/json");
    expect(client.bodies()[0]).toEqual({
      query: teamIssues.document,
      operationName: "TeamIssues",
      variables: { team: "t1", first: 5 },
    });
  });

  it("is a POST for a query too: never GET", async () => {
    const client = new Scripted(() => json(200, { data: { search: [] } }));
    await executor(client).executor.execute(search, { term: "x" });
    expect(client.requests.map((r) => r.method)).toEqual(["POST"]);
  });

  it("sends nothing for arguments that do not match the variables", async () => {
    const client = new Scripted(() => json(200, { data: DATA }));
    const { executor: run, log } = executor(client);
    for (const args of [
      {},
      { team: "t1", extra: 1 },
      { team: 5 },
      { team: "t1", first: 2 ** 40 },
      { team: "t1", query: "{ __schema { types { name } } }" },
    ]) {
      const result = await run.execute(teamIssues, args);
      expect(result).toMatchObject({
        ok: false,
        errorCode: "invalid-arguments",
      });
    }
    expect(client.requests).toEqual([]);
    expect(log.every((e) => e.outcome === "rejected")).toBe(true);
  });

  it("property: no argument changes the query text or the operation name", async () => {
    await fc.assert(
      fc.asyncProperty(fc.string(), fc.string(), async (term, other) => {
        const client = new Scripted(() => json(200, { data: { search: [] } }));
        await executor(client).executor.execute(search, {
          term: `${term}" } mutation X { issueDelete(id: "${other}") { success } } #`,
        });
        const body = client.bodies()[0] as Record<string, unknown>;
        expect(body["query"]).toBe(search.document);
        expect(body["operationName"]).toBe("Search");
        expect(Object.keys(body).sort()).toEqual([
          "operationName",
          "query",
          "variables",
        ]);
      }),
      { numRuns: 100 },
    );
  });
});

describe("results and errors", () => {
  it("gives the value of data, as JSON text", async () => {
    const client = new Scripted(() => json(200, { data: DATA }));
    const { executor: run, log } = executor(client);
    const result = await run.execute(teamIssues, { team: "t1" });
    expect(result).toMatchObject({
      ok: true,
      status: 200,
      contentType: "application/json",
      truncated: false,
    });
    expect(JSON.parse(result.body)).toEqual(DATA);
    expect(log).toEqual([
      expect.objectContaining({
        operationId: "TeamIssues",
        method: "POST",
        path: "/graphql",
        status: 200,
        outcome: "ok",
      }),
    ]);
  });

  it("accepts the GraphQL response media type", async () => {
    const client = new Scripted(() =>
      json(
        200,
        { data: DATA },
        {
          headers: { "content-type": "application/graphql-response+json" },
        },
      ),
    );
    const result = await executor(client).executor.execute(teamIssues, {
      team: "t1",
    });
    expect(result.ok).toBe(true);
  });

  it("is an error when errors come with status 200 and data: the data and the errors are shown", async () => {
    const client = new Scripted(() =>
      json(200, {
        data: { team: null },
        errors: [
          {
            message: "Team not found",
            path: ["team"],
            extensions: { code: "NOT_FOUND" },
          },
        ],
      }),
    );
    const { executor: run, log } = executor(client, {
      responses: new Map([["TeamIssues", { select: ["team.name"] }]]),
    });
    const result = await run.execute(teamIssues, { team: "t1" });
    expect(result).toMatchObject({ ok: false, errorCode: "graphql-error" });
    expect(result.body).toContain("Team not found");
    expect(result.body).toContain("NOT_FOUND");
    expect(result.body).toContain('"data"');
    expect(result.body).not.toContain(MUTATION_MAY_HAVE_RUN);
    expect(log.at(-1)).toMatchObject({
      outcome: "failed",
      errorCode: "graphql-error",
      status: 200,
    });
  });

  it("is an error with errors and no data", async () => {
    const client = new Scripted(() =>
      json(200, { errors: [{ message: "Syntax Error" }] }),
    );
    const result = await executor(client).executor.execute(teamIssues, {
      team: "t",
    });
    expect(result).toMatchObject({ ok: false, errorCode: "graphql-error" });
    expect(result.body).toContain("errors and no data");
  });

  it("says that part of a mutation may have taken effect", async () => {
    const client = new Scripted(() =>
      json(200, {
        data: { issueCreate: null },
        errors: [{ message: "Title too long" }],
      }),
    );
    const result = await executor(client).executor.execute(createIssue, {
      input: { teamId: "t1", title: "x" },
    });
    expect(result).toMatchObject({ ok: false, errorCode: "graphql-error" });
    expect(result.body).toContain(MUTATION_MAY_HAVE_RUN);
  });

  it("redacts the credential from errors and from data", async () => {
    const token = "s3cr3t-T0KEN";
    const credentialProvider: CredentialProvider = {
      resolve: () =>
        Promise.resolve({ headers: { authorization: `Bearer ${token}` } }),
      secrets: () => [],
    };
    const client = new Scripted((_r, i) =>
      i === 0
        ? json(200, { errors: [{ message: `bad token ${token}` }] })
        : json(200, { data: { search: [{ identifier: token }] } }),
    );
    const { executor: run } = executor(client, { credentialProvider });
    const failed = await run.execute(search, { term: "x" });
    expect(failed.body).not.toContain(token);
    expect(failed.body).toContain("[REDACTED]");
    const answered = await run.execute(search, { term: "x" });
    expect(answered.body).not.toContain(token);
    expect(client.requests[0]?.headers["authorization"]).toBe(
      `Bearer ${token}`,
    );
  });

  it("gives a status that is not a success as an API error, unshaped", async () => {
    const client = new Scripted(() =>
      json(500, { errors: [{ message: "Internal" }] }),
    );
    const { executor: run, log } = executor(client, {
      responses: new Map([["TeamIssues", { select: ["team"] }]]),
    });
    const result = await run.execute(teamIssues, { team: "t1" });
    expect(result).toMatchObject({ ok: false, status: 500 });
    expect(result.errorCode).toBeUndefined();
    expect(result.body).toContain("Internal");
    expect(log.at(-1)).toMatchObject({ outcome: "http-error", status: 500 });
  });

  it("refuses an answer over http.maxResponseBytes with response-too-large, and does not cut it", async () => {
    const client = new Scripted(() =>
      json(200, '{"data":{"team":{"name":"Co', { truncated: true }),
    );
    const { executor: run, log } = executor(client);
    const result = await run.execute(teamIssues, { team: "t1" });
    expect(result).toMatchObject({
      ok: false,
      errorCode: "response-too-large",
    });
    expect(result.body).not.toContain("Co");
    expect(log.at(-1)).toMatchObject({
      outcome: "failed",
      errorCode: "response-too-large",
      truncated: true,
    });
  });

  it.each([
    ["not JSON", "<html>hello</html>"],
    ["not an object", "[1, 2]"],
    ["neither data nor errors", "{}"],
    ["data that is not an object", '{"data": "x"}'],
    ["data null without errors", '{"data": null}'],
    ["errors that are not a list", '{"errors": "x"}'],
    ["text that is not UTF-8", "ÿ"],
  ])(
    "refuses an answer that is %s with invalid-response",
    async (_why, body) => {
      const bytes =
        body === "ÿ" ? new Uint8Array([0xff, 0xfe]) : encoder.encode(body);
      const client = new Scripted(() => ({ ...json(200, ""), body: bytes }));
      const result = await executor(client).executor.execute(teamIssues, {
        team: "t1",
      });
      expect(result).toMatchObject({
        ok: false,
        errorCode: "invalid-response",
      });
    },
  );

  it("reads a GraphQL answer", () => {
    expect(readGraphqlAnswer(encoder.encode('{"data":{"a":1}}'))).toEqual({
      data: { a: 1 },
    });
    expect(
      readGraphqlAnswer(encoder.encode('{"data":{},"errors":[]}')),
    ).toEqual({
      data: {},
    });
    expect(
      readGraphqlAnswer(
        encoder.encode('{"data":null,"errors":[{"message":"x"}]}'),
      ),
    ).toEqual({ data: null, errors: [{ message: "x" }] });
  });

  it("redacts a value read from the store while the call ran, listed or not", async () => {
    const stored = "store-held-value-123";
    const credentialProvider: CredentialProvider = {
      resolve: () => {
        noteStoreRead(stored);
        return Promise.resolve({ headers: {} });
      },
      secrets: () => [],
    };
    const client = new Scripted(() =>
      json(200, { errors: [{ message: `echo ${stored}` }] }),
    );
    const result = await executor(client, {
      credentialProvider,
    }).executor.execute(search, { term: "x" });
    expect(result.body).not.toContain(stored);
  });

  it("sends nothing when the input schema cannot be compiled", async () => {
    const client = new Scripted(() => json(200, { data: {} }));
    const broken = {
      ...search,
      inputSchema: { ...search.inputSchema, properties: { term: { type: 7 } } },
    } as unknown as GraphqlOperation;
    const result = await executor(client).executor.execute(broken, {});
    expect(result).toMatchObject({ ok: false, errorCode: "invalid-arguments" });
    expect(result.body).toContain("could not be compiled");
    expect(client.requests).toEqual([]);
  });

  it("never logs the query text or the variables", async () => {
    const client = new Scripted(() => json(200, { data: { search: [] } }));
    const { executor: run, log } = executor(client);
    await run.execute(search, { term: "needle-in-variables" });
    await run.execute(search, { term: 5 });
    const text = JSON.stringify(log);
    expect(text).not.toContain("needle-in-variables");
    expect(text).not.toContain("search(");
  });
});

describe("shaping", () => {
  it("applies select, omit and maxBytes with paths from data", async () => {
    const client = new Scripted(() => json(200, { data: DATA }));
    const { executor: run, log } = executor(client, {
      responses: new Map([
        [
          "TeamIssues",
          { select: ["team.name", "team.issues.nodes[].identifier"] },
        ],
      ]),
    });
    const result = await run.execute(teamIssues, { team: "t1" });
    expect(result.ok).toBe(true);
    const [text] = result.body.split("\n\n");
    expect(JSON.parse(text ?? "")).toEqual({
      team: { name: "Core", issues: { nodes: [{ identifier: "C-1" }] } },
    });
    expect(result.body).toContain("[response shaped");
    expect(log.at(-1)?.returnedBytes).toBeLessThan(
      log.at(-1)?.responseBytes ?? 0,
    );
  });

  it("cuts at maxBytes", async () => {
    const client = new Scripted(() => json(200, { data: DATA }));
    const { executor: run } = executor(client, {
      responses: new Map([["TeamIssues", { maxBytes: 10 }]]),
    });
    const result = await run.execute(teamIssues, { team: "t1" });
    expect(result.body.startsWith('{"team":{"')).toBe(true);
    expect(result.body).toContain("cut to its first 10 bytes");
  });
});

describe("redirects", () => {
  it("follows a 307 or 308 on the same origin, as a POST with its body", async () => {
    for (const status of [307, 308]) {
      const client = new Scripted((_r, i) =>
        i === 0
          ? { ...json(status, ""), headers: { location: "/v2/graphql" } }
          : json(200, { data: DATA }),
      );
      const result = await executor(client).executor.execute(teamIssues, {
        team: "t1",
      });
      expect(result.ok).toBe(true);
      expect(client.requests.map((r) => [r.method, r.url.pathname])).toEqual([
        ["POST", "/graphql"],
        ["POST", "/v2/graphql"],
      ]);
      expect(client.bodies()[1]).toEqual(client.bodies()[0]);
    }
  });

  it.each([301, 302, 303])(
    "refuses a %i, which would turn the POST into a GET",
    async (status) => {
      const client = new Scripted(() => ({
        ...json(status, ""),
        headers: { location: "/elsewhere" },
      }));
      const result = await executor(client).executor.execute(teamIssues, {
        team: "t1",
      });
      expect(result).toMatchObject({
        ok: false,
        errorCode: "redirect-refused",
      });
      expect(client.requests).toHaveLength(1);
    },
  );

  it("refuses a redirect to another origin, or with userinfo", async () => {
    for (const location of [
      "https://other.example/graphql",
      "http://g.example/graphql",
      "https://user:pw@g.example/graphql",
    ]) {
      const client = new Scripted(() => ({
        ...json(307, ""),
        headers: { location },
      }));
      const result = await executor(client).executor.execute(teamIssues, {
        team: "t1",
      });
      expect(result).toMatchObject({
        ok: false,
        errorCode: "redirect-refused",
      });
      expect(client.requests).toHaveLength(1);
    }
  });
});

describe("a 401", () => {
  function renewing(): CredentialProvider & { refused: AppliedCredential[] } {
    let n = 0;
    const refused: AppliedCredential[] = [];
    return {
      refused,
      resolve: () =>
        Promise.resolve({ headers: { authorization: `Bearer t${++n}` } }),
      invalidate: (request) => {
        if (request.refused !== undefined) refused.push(request.refused);
        return Promise.resolve(true);
      },
      secrets: () => [],
    };
  }

  it("sends a query once more with a renewed credential", async () => {
    const provider = renewing();
    const client = new Scripted((_r, i) =>
      i === 0
        ? json(401, { errors: [{ message: "expired" }] })
        : json(200, { data: DATA }),
    );
    const result = await executor(client, {
      credentialProvider: provider,
    }).executor.execute(teamIssues, { team: "t1" });
    expect(result.ok).toBe(true);
    expect(client.requests.map((r) => r.headers["authorization"])).toEqual([
      "Bearer t1",
      "Bearer t2",
    ]);
    expect(provider.refused).toHaveLength(1);
  });

  it("never sends a mutation twice", async () => {
    const provider = renewing();
    const client = new Scripted(() =>
      json(401, { errors: [{ message: "expired" }] }),
    );
    const result = await executor(client, {
      credentialProvider: provider,
    }).executor.execute(createIssue, { input: { teamId: "t", title: "x" } });
    expect(result).toMatchObject({ ok: false, status: 401 });
    expect(client.requests).toHaveLength(1);
    // The provider is still told, so its next call has a new credential.
    expect(provider.refused).toHaveLength(1);
  });

  it("never sends a query twice when its entry says access: write", async () => {
    const client = new Scripted(() => json(401, {}));
    await executor(client, { credentialProvider: renewing() }).executor.execute(
      operation("Search", "write"),
      { term: "x" },
    );
    expect(client.requests).toHaveLength(1);
  });
});

describe("the call limit", () => {
  it("counts a call and refuses one over http.maxCallsPerMinute with nothing sent", async () => {
    const { CallLimiter } = await import("../src/executor/index.js");
    const client = new Scripted(() => json(200, { data: DATA }));
    const { executor: run } = executor(client, {
      callLimiter: new CallLimiter(1),
    });
    expect((await run.execute(teamIssues, { team: "t" })).ok).toBe(true);
    expect(await run.execute(teamIssues, { team: "t" })).toMatchObject({
      ok: false,
      errorCode: "call-limit",
    });
    expect(client.requests).toHaveLength(1);
  });
});

describe("stats", () => {
  it("counts graphql-error as its own kind of error, in its own column", () => {
    const collector = new UsageCollector([
      { operationId: "TeamIssues", shaped: false },
    ]);
    const line = (entry: Record<string, unknown>) =>
      JSON.stringify({ event: "tool-call", ...entry });
    collector.add(
      line({ operationId: "TeamIssues", outcome: "ok", durationMs: 3 }),
    );
    collector.add(
      line({
        operationId: "TeamIssues",
        outcome: "failed",
        errorCode: "graphql-error",
        durationMs: 4,
      }),
    );
    const report = collector.report();
    expect(report.operations[0]?.errors).toMatchObject({
      graphqlError: 1,
      other: 0,
    });
    expect(reportLines(report, "c.yaml", ["l.log"]).join("\n")).toContain(
      "GraphQL error",
    );
  });
});

describe("validate: response paths against what the operation selects", () => {
  it("warns of a path that matches nothing the operation selects, and not of one that does", () => {
    const parsed = parseConfig(
      {
        version: 1,
        api: {
          graphql: {
            url: URL_,
            schema: "./s.graphql",
            sha256: SHA,
            documents: "./d.graphql",
          },
        },
        operations: {
          TeamIssues: {
            response: {
              select: [
                "team.name",
                "team.issues.nodes[].identifier",
                "team.issues.nodes[].estimate",
                "team.nmae",
              ],
            },
          },
          CreateIssue: {
            allowWrite: true,
            response: { omit: ["issueCreate.issue.title", "issueCreate.nope"] },
          },
        },
      },
      { source: "/etc/instant-mcp/config.yaml", env: {} },
    );
    const warnings = responsePathWarnings(parsed, {
      operations: [teamIssues, createIssue],
    } as never);
    expect(warnings).toHaveLength(3);
    expect(warnings.join("\n")).toContain("team.nmae");
    expect(warnings.join("\n")).toContain("team.issues.nodes[].estimate");
    expect(warnings.join("\n")).toContain("issueCreate.nope");
    expect(warnings[0]).toContain("the data this GraphQL operation selects");
  });

  it("describes data from fragments, aliases and __typename", () => {
    const doc = readDocument(
      `query Q { first: team(id: "1") { __typename ...T } node(id: "1") { id ... on Issue { title } } }
       fragment T on Team { name }`,
      schema,
    );
    const q = doc.operations[0];
    expect(q?.dataSchema).toEqual({
      type: "object",
      additionalProperties: false,
      properties: {
        first: {
          type: "object",
          additionalProperties: false,
          properties: {
            __typename: { type: "string" },
            name: { type: "string" },
          },
        },
        node: {
          type: "object",
          additionalProperties: false,
          properties: { id: { type: "string" }, title: { type: "string" } },
        },
      },
    });
  });
});

describe("search mode", () => {
  it("finds a query by the root fields it selects, without a method or a path", () => {
    const [found] = readDocument(
      "query Lookup($id: ID!) { node(id: $id) { id } }",
      schema,
    ).operations;
    if (found === undefined) throw new Error("no operation");
    const lookup = graphqlOperation(found, undefined);
    const catalog = buildToolCatalog({
      description: { operations: [teamIssues, lookup] } as never,
      operations: new Map([
        ["TeamIssues", { allowWrite: false }],
        ["Lookup", { allowWrite: false }],
      ]) as never,
    });
    const exposure = exposeTools(catalog, { mode: "search", direct: [] });
    const result = exposure.search("node", 5);
    expect(result.operations.map((m) => m.id)).toEqual(["Lookup"]);
    expect(result.operations[0]).not.toHaveProperty("method");
    expect(result.operations[0]).not.toHaveProperty("path");
  });
});

describe("against a local GraphQL server", () => {
  const upstreams: TestGraphqlUpstream[] = [];
  afterEach(async () => {
    for (const u of upstreams.splice(0)) await u.close();
  });

  it("runs a query and a mutation through the runtime; errors from the server are errors", async () => {
    const server = await startGraphqlUpstream({
      sdl: SDL,
      rootValue: {
        team: ({ id }: { id: string }) => ({
          id,
          name: `Team ${id}`,
          issues: { nodes: [] },
        }),
        issueCreate: ({ input }: { input: { title: string } }) => {
          if (input.title === "") throw new Error("title is empty");
          return {
            success: true,
            issue: {
              id: "1",
              identifier: "C-1",
              title: input.title,
              createdAt: "2026-12-15",
            },
          };
        },
      },
    });
    upstreams.push(server);
    const runtime = await createRuntime({
      config: {
        version: 1,
        source: "/test/config.yaml",
        api: {
          graphql: {
            url: server.url,
            schema: "/unused",
            sha256: SHA,
            documents: "/unused",
          },
        },
        operations: new Map([
          ["TeamIssues", { allowWrite: false }],
          ["CreateIssue", { allowWrite: true }],
        ]) as never,
        http: httpSettings({ maxResponseBytes: 64 * 1024 }),
        server: { transport: "stdio", host: "127.0.0.1", port: 3000 },
      },
      source: {
        load: () =>
          Promise.resolve({ operations: [teamIssues, createIssue] } as never),
      },
    });
    const read = await runtime.callTool("TeamIssues", { team: "t9" });
    expect(read.ok).toBe(true);
    expect(JSON.parse(read.body)).toEqual({
      team: { name: "Team t9", issues: { nodes: [] } },
    });
    const wrote = await runtime.callTool("CreateIssue", {
      input: { teamId: "t9", title: "Hello" },
    });
    expect(wrote.ok).toBe(true);
    const refused = await runtime.callTool("CreateIssue", {
      input: { teamId: "t9", title: "" },
    });
    expect(refused).toMatchObject({ ok: false, errorCode: "graphql-error" });
    expect(refused.body).toContain("title is empty");
    expect(refused.body).toContain(MUTATION_MAY_HAVE_RUN);
    expect(server.requests.every((r) => r.method === "POST")).toBe(true);
  });
});

describe("review fixes (#236)", () => {
  it("expands a fragment once in one object: fragments that each spread the one before twice", () => {
    const sdl = "type Query { n: N }\ntype N { id: ID, a: N, b: N }";
    const recursive = schemaFromSdl(sdl);
    const fragments = ["fragment F0 on N { id }"];
    for (let k = 1; k <= 60; k++)
      fragments.push(`fragment F${k} on N { ...F${k - 1} ...F${k - 1} }`);
    const started = Date.now();
    const doc = readDocument(
      `query Q { n { ...F60 } }\n${fragments.join("\n")}`,
      recursive,
    );
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(doc.operations[0]?.dataSchema).toEqual({
      type: "object",
      additionalProperties: false,
      properties: {
        n: {
          type: "object",
          additionalProperties: false,
          properties: { id: { type: "string" } },
        },
      },
    });
  });

  it("gives up on the data schema, and still reads the operation, when it would be too large", () => {
    const sdl = "type Query { n: N }\ntype N { id: ID, a: N, b: N }";
    const recursive = schemaFromSdl(sdl);
    const fragments = ["fragment F0 on N { id }"];
    for (let k = 1; k <= 30; k++)
      fragments.push(
        `fragment F${k} on N { a { ...F${k - 1} } b { ...F${k - 1} } }`,
      );
    const started = Date.now();
    const doc = readDocument(
      `query Q { n { ...F30 } }\n${fragments.join("\n")}`,
      recursive,
    );
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(doc.operations.map((op) => op.name)).toEqual(["Q"]);
    const [q] = doc.operations;
    if (q === undefined) throw new Error("no operation");
    expect(q.dataSchema).toBeUndefined();
    expect(graphqlOperation(q, undefined)).not.toHaveProperty("dataSchema");
  });

  it("keeps a number the endpoint wrote that a double cannot hold, in data and beside errors", async () => {
    const big = "12345678901234567890";
    const client = new Scripted((_r, i) =>
      i === 0
        ? json(200, `{"data":{"search":[{"identifier":"x","n":${big}}]}}`)
        : json(
            200,
            `{"data":{"search":[{"n":${big}}]},"errors":[{"message":"m"}]}`,
          ),
    );
    const { executor: run } = executor(client);
    const answered = await run.execute(search, { term: "x" });
    expect(answered.body).toContain(big);
    const failed = await run.execute(search, { term: "x" });
    expect(failed.body).toContain(big);
    const shaping = executor(
      new Scripted(() =>
        json(200, `{"data":{"search":[{"identifier":"x","n":${big}}]}}`),
      ),
      { responses: new Map([["Search", { select: ["search[].n"] }]]) },
    );
    expect(
      (await shaping.executor.execute(search, { term: "x" })).body,
    ).toContain(big);
  });

  it("validates and sends a variable named $__proto__", async () => {
    const [found] = readDocument(
      "query P($__proto__: String!) { search(term: $__proto__) { identifier } }",
      schema,
    ).operations;
    if (found === undefined) throw new Error("no operation");
    const proto = graphqlOperation(found, undefined);
    const client = new Scripted(() => json(200, { data: { search: [] } }));
    const { executor: run } = executor(client);
    const args = JSON.parse('{"__proto__": "term"}') as unknown;
    expect((await run.execute(proto, args)).ok).toBe(true);
    expect(new TextDecoder().decode(client.requests[0]?.body)).toContain(
      '"variables":{"__proto__":"term"}',
    );
    // Still required, and still checked.
    expect(await run.execute(proto, {})).toMatchObject({
      errorCode: "invalid-arguments",
    });
    expect(
      await run.execute(proto, JSON.parse('{"__proto__": 5}')),
    ).toMatchObject({ errorCode: "invalid-arguments" });
    expect(client.requests).toHaveLength(1);
  });
});

describe("the data schema, for a key selected twice", () => {
  it("merges objects and lists of objects selected in two places", () => {
    const [q] = readDocument(
      `query M {
        search(term: "a") { identifier }
        search(term: "a") { title }
        team(id: "1") { name }
        team(id: "1") { id __typename }
        legacyCount
        legacyCount
      }`,
      schema,
    ).operations;
    expect(q?.dataSchema).toEqual({
      type: "object",
      additionalProperties: false,
      properties: {
        search: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              identifier: { type: "string" },
              title: { type: "string" },
            },
          },
        },
        team: {
          type: "object",
          additionalProperties: false,
          properties: {
            name: { type: "string" },
            id: { type: "string" },
            __typename: { type: "string" },
          },
        },
        legacyCount: { type: "integer" },
      },
    });
  });
});
