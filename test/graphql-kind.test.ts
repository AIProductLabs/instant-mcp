// The `graphql` kind (#228, specs/228-graphql-kind): the kind tests name
// what they accept and refuse an unknown kind (FR-002), the configuration
// `api.graphql`, the documents and their rules, and the input schema made
// from variables.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildToolCatalog,
  CatalogError,
  isHttpTool,
  toolForOperation,
} from "../src/catalog/index.js";
import { listOperations } from "../src/cli/operations.js";
import { summaryJson, summaryLines } from "../src/cli/summary.js";
import {
  ConfigError,
  openApiSettings,
  parseConfig,
  setGraphqlSha256,
  type OperationPolicy,
  type RuntimeConfig,
} from "../src/config/index.js";
import type {
  ExecutionLogEntry,
  HttpClient,
  HttpRequest,
} from "../src/executor/index.js";
import { compareOperations } from "../src/graphql/diff.js";
import { readDocument } from "../src/graphql/documents.js";
import { describeGraphql, graphqlOperation } from "../src/graphql/source.js";
import {
  parseSchemaSnapshot,
  renderSchemaSnapshot,
  schemaFromIntrospection,
  schemaFromSdl,
  schemaFromText,
} from "../src/graphql/snapshot.js";
import { exposed } from "../src/lib/catalog.js";
import {
  isGraphqlOperation,
  isHttpOperation,
  isMcpOperation,
  operationKind,
  type ApiDescription,
  type GraphqlOperation,
  type NormalizedOperation,
  type Operation,
} from "../src/openapi/index.js";
import {
  createRuntime,
  executorByKind,
  type OperationExecutor,
  type OperationResult,
} from "../src/runtime/index.js";
import { exposeTools } from "../src/search/index.js";
import { toolListSize } from "../src/transport/index.js";
import { graphqlSync, buildSchema, getIntrospectionQuery } from "graphql";
import { httpSettings } from "./executor/helpers.js";

const FIXTURES = join(import.meta.dirname, "fixtures", "graphql");
const SDL = readFileSync(join(FIXTURES, "schema.graphql"), "utf8");
const DOCUMENT = readFileSync(join(FIXTURES, "operations.graphql"), "utf8");
const PETSTORE = resolve(import.meta.dirname, "openapi/fixtures/petstore.yaml");
const SHA = "5f2c1d3a9b8e7f60415263748596a7b8c9d0e1f2a3b4c5d6e7f8091a2b3c4d5e";

const schema = schemaFromSdl(SDL);
const read = readDocument(DOCUMENT, schema);
const byName = (name: string) => {
  const found = read.operations.find((op) => op.name === name);
  if (found === undefined) throw new Error(`no operation ${name}`);
  return found;
};
const teamIssues = graphqlOperation(byName("TeamIssues"), undefined);
const createIssue = graphqlOperation(byName("CreateIssue"), undefined);

const ok: OperationResult = { ok: true, body: "ok", truncated: false };

function describing(
  operations: readonly Operation[],
): ApiDescription<Operation> {
  return {
    format: "GraphQL",
    title: "t",
    version: "",
    operations,
    warnings: [],
  };
}

function allow(
  entries: Record<string, OperationPolicy>,
): ReadonlyMap<string, OperationPolicy> {
  return new Map(Object.entries(entries));
}

class RecordingExecutor implements OperationExecutor {
  readonly calls: Operation[] = [];
  execute(operation: Operation) {
    this.calls.push(operation);
    return Promise.resolve(ok);
  }
}

/** Answers every request with `{"data":{"team":null}}`. */
class Answering implements HttpClient {
  readonly requests: HttpRequest[] = [];
  send(request: HttpRequest) {
    this.requests.push(request);
    return Promise.resolve({
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json" },
      body: new TextEncoder().encode('{"data":{"team":null}}'),
      truncated: false,
    });
  }
}

// An operation of a kind this code does not know, as a later release or a
// hand-made description might give one.
const strange = {
  kind: "grpc",
  operationId: "Strange",
  method: "GET",
  pathTemplate: "/strange",
  parameters: [],
  isWrite: false,
} as unknown as Operation;

describe("FR-002: a kind test names the kind it accepts", () => {
  it("knows http, mcp and graphql, and no other kind", async () => {
    const [first] = (
      await import("../src/openapi/index.js").then(
        async ({ OpenApiFileSource }) => new OpenApiFileSource(PETSTORE).load(),
      )
    ).operations;
    expect(operationKind(first as NormalizedOperation)).toBe("http");
    expect(operationKind(teamIssues)).toBe("graphql");
    expect(isGraphqlOperation(teamIssues)).toBe(true);
    expect(isHttpOperation(teamIssues)).toBe(false);
    expect(isMcpOperation(teamIssues)).toBe(false);
    expect(operationKind(strange)).toBeUndefined();
    // An unknown kind is not taken for an API operation, method or not.
    expect(isHttpOperation(strange)).toBe(false);
  });

  it("makes no tool of an unknown kind", () => {
    expect(() =>
      buildToolCatalog({
        description: describing([strange]),
        operations: allow({ Strange: { allowWrite: false } }),
      }),
    ).toThrow(/kind this server does not know/);
    expect(toolForOperation(strange)).toEqual({
      issues: ['operation "Strange" is of a kind this server does not know'],
    });
  });

  it("refuses an unknown kind at the executor, and sends nothing", async () => {
    const http = new RecordingExecutor();
    const entries: ExecutionLogEntry[] = [];
    const executor = executorByKind(
      { http: http as OperationExecutor<NormalizedOperation> },
      { log: (entry) => entries.push(entry) },
    );
    const result = await executor.execute(strange, {});
    expect(result).toMatchObject({
      ok: false,
      errorCode: "request-rejected",
    });
    expect(result.body).toContain("of a kind this server does not know");
    expect(http.calls).toEqual([]);
    expect(entries).toHaveLength(1);
  });

  it("does not send a graphql operation as an API request", async () => {
    const http = new RecordingExecutor();
    const graphql = new RecordingExecutor();
    const without = executorByKind({
      http: http as OperationExecutor<NormalizedOperation>,
    });
    const refused = await without.execute(teamIssues, { team: "t" });
    expect(refused).toMatchObject({ ok: false, errorCode: "request-rejected" });
    expect(refused.body).toContain("GraphQL operation");
    expect(http.calls).toEqual([]);
    const withIt = executorByKind({
      http: http as OperationExecutor<NormalizedOperation>,
      graphql: graphql as OperationExecutor<GraphqlOperation>,
    });
    await withIt.execute(teamIssues, { team: "t" });
    expect(graphql.calls).toEqual([teamIssues]);
    expect(http.calls).toEqual([]);
  });
});

describe("the catalog, for graphql operations", () => {
  it("makes a tool from the variables, with no bindings and the operator's comment", () => {
    const catalog = buildToolCatalog({
      description: describing([teamIssues, createIssue]),
      operations: allow({
        TeamIssues: { allowWrite: false },
        CreateIssue: { allowWrite: false },
      }),
    });
    expect(catalog.tools.map((t) => t.name)).toEqual(["TeamIssues"]);
    expect(catalog.excluded).toEqual([
      { operationId: "CreateIssue", reason: "write-not-allowed" },
    ]);
    const tool = catalog.get("TeamIssues");
    expect(tool && isHttpTool(tool)).toBe(false);
    expect(tool).not.toHaveProperty("bindings");
    expect(tool?.description).toBe("Open issues of one team, newest first.");
    expect(tool?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    });
    expect(Object.isFrozen(tool?.inputSchema)).toBe(true);
  });

  it("describes a mutation without a comment by its root fields", () => {
    const op = graphqlOperation(byName("DeleteAndChoose"), undefined);
    const catalog = buildToolCatalog({
      description: describing([op]),
      operations: allow({ DeleteAndChoose: { allowWrite: true } }),
    });
    const tool = catalog.get("DeleteAndChoose");
    expect(tool?.description).toBe(
      "GraphQL mutation DeleteAndChoose: issueDelete, choose",
    );
    expect(tool?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
  });

  it("is listed, summarized, searched and exposed without a method or a path", () => {
    const listed = listOperations([teamIssues]);
    expect(listed[0]).toMatchObject({
      operationId: "TeamIssues",
      kind: "graphql",
      access: "read",
      exposable: true,
    });
    expect(listed[0]).not.toHaveProperty("method");
    const catalog = buildToolCatalog<Operation>({
      description: describing([teamIssues]),
      operations: allow({ TeamIssues: { allowWrite: false } }),
    });
    const input = {
      source: "/x.yaml",
      description: describing([teamIssues]),
      baseUrl: "https://g.example/graphql",
      catalog,
      size: toolListSize(catalog.tools),
    };
    expect(summaryLines(input).join("\n")).toContain("query team");
    expect((summaryJson(input, 10_000)["tools"] as unknown[])[0]).toMatchObject(
      { kind: "graphql", operationType: "query" },
    );
    const tool = catalog.get("TeamIssues");
    if (tool === undefined) throw new Error("no tool");
    expect(exposed(tool).operation).toEqual({
      operationId: "TeamIssues",
      kind: "graphql",
      isWrite: false,
    });
    const searching = exposeTools(catalog, { mode: "search", direct: [] });
    expect(searching.listed.map((t) => t.name)).toContain("search_operations");
  });
});

describe("the runtime, for a graphql configuration", () => {
  it("hands a graphql operation to the GraphQL executor: one POST to api.graphql.url", async () => {
    const client = new Answering();
    const runtime = await createRuntime({
      config: {
        version: 1,
        source: "/test/config.yaml",
        api: {
          graphql: {
            url: "https://g.example/graphql",
            schema: "/unused",
            sha256: SHA,
            documents: "/unused",
          },
        },
        operations: allow({ TeamIssues: { allowWrite: false } }),
        http: httpSettings({ allowPrivateNetwork: false }),
        server: { transport: "stdio", host: "127.0.0.1", port: 3000 },
      },
      source: { load: () => Promise.resolve(describing([teamIssues])) },
      httpClient: client,
    });
    expect(runtime.tools.map((t) => t.name)).toEqual(["TeamIssues"]);
    const result = await runtime.callTool("TeamIssues", { team: "t1" });
    expect(result).toMatchObject({ ok: true, body: '{"team":null}' });
    expect(client.requests).toHaveLength(1);
    expect(client.requests[0]?.method).toBe("POST");
    expect(client.requests[0]?.url.href).toBe("https://g.example/graphql");
    expect(
      JSON.parse(new TextDecoder().decode(client.requests[0]?.body)),
    ).toEqual({
      query: teamIssues.document,
      operationName: "TeamIssues",
      variables: { team: "t1" },
    });
  });
});

describe("the configuration: api.graphql", () => {
  const SOURCE = "/etc/instant-mcp/config.yaml";
  const doc = (graphql: Record<string, unknown> = {}, more = {}) => ({
    version: 1,
    api: {
      graphql: {
        url: "https://api.example.com/graphql",
        schema: "./example.schema.graphql",
        sha256: SHA,
        documents: "./example.graphql",
        ...graphql,
      },
    },
    operations: { TeamIssues: {} },
    ...more,
  });
  const load = (raw: unknown, env: Record<string, string> = {}) =>
    parseConfig(raw, { source: SOURCE, env });
  const issues = (raw: unknown, env: Record<string, string> = {}) => {
    try {
      load(raw, env);
    } catch (error) {
      if (error instanceof ConfigError)
        return error.issues.map((i) => `${i.path}: ${i.message}`);
      throw error;
    }
    throw new Error("the configuration loaded");
  };

  it("is read, with its paths resolved", () => {
    const config: RuntimeConfig = load(doc());
    expect(config.api).toEqual({
      graphql: {
        url: "https://api.example.com/graphql",
        schema: resolve(dirname(SOURCE), "example.schema.graphql"),
        sha256: SHA,
        documents: resolve(dirname(SOURCE), "example.graphql"),
      },
      maxDocumentBytes: 5 * 1024 * 1024,
    });
    expect(() => openApiSettings(config)).toThrow(/api.graphql/);
    const withUrl = load(
      doc({ schemaUrl: "https://example.com/schema.graphql" }),
    );
    expect(withUrl.api.graphql?.schemaUrl).toBe(
      "https://example.com/schema.graphql",
    );
  });

  it("takes access on an entry, which an API refuses", () => {
    const config = load(
      doc({}, { operations: { TeamIssues: { access: "write" } } }),
    );
    expect(config.operations.get("TeamIssues")?.access).toBe("write");
  });

  it("is not with openapi, baseUrl, headers, source or mcp", () => {
    const both = doc();
    (both.api as Record<string, unknown>)["openapi"] = "./x.yaml";
    (both.api as Record<string, unknown>)["headers"] = { "X-A": "b" };
    expect(issues(both)).toEqual(
      expect.arrayContaining([
        "api.openapi: is not used with api.graphql: a configuration names an API, an MCP server or a GraphQL endpoint, one of them",
        "api.headers: is not used with api.graphql: a configuration names an API, an MCP server or a GraphQL endpoint, one of them",
      ]),
    );
  });

  it("needs url, schema, sha256 and documents", () => {
    for (const field of ["url", "schema", "sha256", "documents"]) {
      const graphql = Object.fromEntries(
        Object.entries(
          (doc().api as Record<string, Record<string, unknown>>)["graphql"] ??
            {},
        ).filter(([key]) => key !== field),
      );
      const missing = { ...doc(), api: { graphql } };
      expect(issues(missing).join("\n")).toContain(`api.graphql.${field}`);
    }
    expect(issues(doc({ schema: "https://x.example/s.graphql" }))).toEqual([
      "api.graphql.schema: must be a local file path, not a URL",
    ]);
  });

  it("needs https, unless private networks are allowed", () => {
    expect(issues(doc({ url: "http://localhost:4000/graphql" }))).toEqual([
      "api.graphql.url: must use https; plain http is accepted only with http.allowPrivateNetwork: true",
    ]);
    expect(
      load(
        doc(
          { url: "http://localhost:4000/graphql" },
          { http: { allowPrivateNetwork: true } },
        ),
      ).api.graphql?.url,
    ).toBe("http://localhost:4000/graphql");
    expect(
      issues(doc({ url: "https://u:p@x.example/graphql" })).join(),
    ).toContain("must not contain credentials");
  });

  it("is not moved by INSTANT_MCP_BASE_URL", () => {
    expect(
      issues(doc(), { INSTANT_MCP_BASE_URL: "https://other.example" }),
    ).toEqual([
      "INSTANT_MCP_BASE_URL: is not used with api.graphql: the endpoint's address is api.graphql.url. Unset it",
    ]);
  });

  it("has its pin set in place, in YAML and JSON", () => {
    const yaml = [
      "version: 1",
      "api:",
      "  graphql:",
      "    url: https://api.example.com/graphql # the endpoint",
      `    sha256: ${SHA}`,
      "",
    ].join("\n");
    const next = "a".repeat(64);
    expect(setGraphqlSha256(yaml, "yaml", next)).toBe(yaml.replace(SHA, next));
    expect(
      JSON.parse(setGraphqlSha256(JSON.stringify(doc()), "json", next)),
    ).toMatchObject({ api: { graphql: { sha256: next } } });
    expect(() => setGraphqlSha256("version: 1\n", "yaml", next)).toThrow(
      "api.graphql is not a mapping",
    );
  });
});

describe("the snapshot", () => {
  it("is the same bytes for the same schema, in whatever order it came", () => {
    const introspect = (sdl: string) =>
      graphqlSync({
        schema: buildSchema(sdl),
        source: getIntrospectionQuery(),
      });
    const introspected = introspect(SDL);
    const fromIntrospection = schemaFromIntrospection(introspected);
    const reordered = SDL.split("\n\n").reverse().join("\n\n");
    expect(renderSchemaSnapshot(fromIntrospection)).toEqual(
      renderSchemaSnapshot(schemaFromIntrospection(introspect(reordered))),
    );
    expect(renderSchemaSnapshot(schemaFromSdl(SDL))).toEqual(
      renderSchemaSnapshot(schemaFromSdl(reordered)),
    );
    expect(
      renderSchemaSnapshot(schemaFromText(JSON.stringify(introspected))),
    ).toEqual(renderSchemaSnapshot(fromIntrospection));
    // And reads back to itself.
    const bytes = renderSchemaSnapshot(schema);
    expect(renderSchemaSnapshot(parseSchemaSnapshot(bytes))).toEqual(bytes);
  });

  it("refuses what is not a valid schema", () => {
    expect(() => schemaFromSdl("type Query { a: Missing }")).toThrow(
      /not GraphQL SDL|not a valid GraphQL schema/,
    );
    expect(() => schemaFromSdl("type Query {")).toThrow(/line 1/);
    expect(() =>
      schemaFromIntrospection({ errors: [{ message: "Introspection off" }] }),
    ).toThrow(/Introspection off/);
    expect(() => schemaFromIntrospection({ data: {} })).toThrow(/__schema/);
    expect(() => parseSchemaSnapshot(new Uint8Array([0xff, 0xfe]))).toThrow(
      /UTF-8/,
    );
  });

  it("takes a schema whose only fault is a deprecated field its interface does not deprecate (#261)", () => {
    const sdl = `
      interface Node { id: ID! }
      interface Item implements Node { id: ID! @deprecated(reason: "Old.") }
      type Project implements Node { id: ID! @deprecated(reason: "Old.") }
      type Query { node: Node project: Project item: Item }`;
    const fromSdl = schemaFromSdl(sdl);
    const introspected = graphqlSync({
      schema: buildSchema(sdl, { assumeValid: true }),
      source: getIntrospectionQuery(),
    });
    for (const taken of [fromSdl, schemaFromIntrospection(introspected)]) {
      // Operations validate against it, and one that is wrong is still found.
      const { operations, unusable } = readDocument(
        "query Get { node { id } project { id } }\nquery Bad { node { no } }",
        taken,
      );
      expect(operations.map((op) => op.name)).toEqual(["Get"]);
      expect(unusable).toHaveLength(1);
      // The snapshot keeps the deprecation, and reads back to itself.
      const bytes = renderSchemaSnapshot(taken);
      expect(new TextDecoder().decode(bytes)).toContain(
        '@deprecated(reason: "Old.")',
      );
      expect(renderSchemaSnapshot(parseSchemaSnapshot(bytes))).toEqual(bytes);
    }
  });

  it("refuses a schema with that fault and another, and names the other", () => {
    const fault = `
      interface Node { id: ID! name: String }
      type Project implements Node { id: ID! @deprecated(reason: "Old.") }
      type Query { node: Node project: Project }`;
    expect(() => schemaFromSdl(fault)).toThrow(
      /not a valid GraphQL schema: Interface field Node\.name expected but Project does not provide it\. at line 2/,
    );
    // Another rule about deprecation is another fault.
    expect(() =>
      schemaFromSdl("type Query { a(b: ID! @deprecated): ID }"),
    ).toThrow(/Required argument .* cannot be deprecated/);
  });
});

describe("the documents", () => {
  it("prints each operation with the fragments it uses, and no comments", () => {
    expect(byName("TeamIssues").text).toBe(
      [
        "query TeamIssues($team: ID!, $first: Int = 20) {",
        "  team(id: $team) {",
        "    name",
        "    issues(first: $first) {",
        "      nodes {",
        "        ...IssueFields",
        "      }",
        "    }",
        "  }",
        "}",
        "",
        "fragment IssueFields on Issue {",
        "  identifier",
        "  title",
        "  createdAt",
        "}",
      ].join("\n"),
    );
    expect(byName("Search").text).not.toContain("fragment");
    expect(byName("TeamIssues").text).not.toContain("#");
  });

  it("refuses subscriptions, @defer and @stream, and invalid operations, one by one", () => {
    expect(read.unusable.map((op) => op.name)).toEqual(["Broken", "Changes"]);
    const deferred = readDocument(
      [
        "query A { team(id: 1) { ... @defer { name } } }",
        'query B { search(term: "x") @stream { id } }',
        "query C { team(id: 1) { ...F } }",
        "fragment F on Team { name @defer }",
      ].join("\n"),
      schema,
    );
    expect(deferred.operations).toEqual([]);
    expect(deferred.unusable.map((op) => [op.name, op.rule])).toEqual([
      ["A", expect.stringContaining("@defer")],
      ["B", expect.stringContaining("@stream")],
      ["C", expect.stringContaining("@defer")],
    ]);
  });

  it("refuses a document that has a nameless or repeated operation, or a type", () => {
    expect(() => readDocument("{ team(id: 1) { name } }", schema)).toThrow(
      /has no name at line 1, column 1/,
    );
    expect(() =>
      readDocument("query A { legacyCount }\nquery A { legacyCount }", schema),
    ).toThrow(/"A" is defined more than once at line 2/);
    expect(() =>
      readDocument(
        "fragment F on Team { name }\nfragment F on Team { id }",
        schema,
      ),
    ).toThrow(/fragment "F" is defined more than once/);
    expect(() => readDocument("type Extra { a: Int }", schema)).toThrow(
      /only queries, mutations and fragments/,
    );
    expect(() => readDocument("query A {", schema)).toThrow(
      /not a GraphQL document/,
    );
  });

  it("takes a document of comments only as one with no operation", () => {
    expect(readDocument("# nothing yet\n\n#  more\n", schema)).toEqual({
      operations: [],
      unusable: [],
    });
  });

  it("names a listed operation that cannot be one, and warns of the others", () => {
    expect(() =>
      describeGraphql(
        "https://g.example/graphql",
        read,
        allow({ Broken: { allowWrite: false } }),
      ),
    ).toThrow(CatalogError);
    const description = describeGraphql(
      "https://g.example/graphql",
      read,
      allow({ TeamIssues: { allowWrite: false } }),
    );
    expect(description.title).toBe("GraphQL endpoint g.example");
    expect(description.warnings.map((w) => w.code)).toEqual([
      "invalid-graphql-operation",
      "invalid-graphql-operation",
    ]);
  });

  it("makes a mutation a write, and a query a write only with access: write", () => {
    const entries = allow({
      TeamIssues: { allowWrite: false, access: "write" },
    });
    const description = describeGraphql(
      "https://g.example/graphql",
      read,
      entries,
    );
    const isWrite = Object.fromEntries(
      description.operations.map((op) => [op.operationId, op.isWrite]),
    );
    expect(isWrite).toMatchObject({
      TeamIssues: true,
      Search: false,
      CreateIssue: true,
      DeleteAndChoose: true,
    });
    expect(() =>
      describeGraphql(
        "https://g.example/graphql",
        read,
        allow({ CreateIssue: { allowWrite: true, access: "read" } }),
      ),
    ).toThrow(/a mutation is always a write/);
  });
});

describe("variables become the input schema", () => {
  it("maps each GraphQL type, with required and nullable as the variables say", () => {
    expect(byName("TeamIssues").inputSchema).toEqual({
      type: "object",
      properties: {
        team: { type: "string" },
        first: {
          type: ["integer", "null"],
          minimum: -2147483648,
          maximum: 2147483647,
          default: 20,
        },
      },
      required: ["team"],
      additionalProperties: false,
    });
    const input = byName("CreateIssue").inputSchema.properties["input"] as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(input.required).toEqual(["teamId", "title"]);
    expect(input.properties["teamId"]).toEqual({
      type: "string",
      description: "The team the issue belongs to.",
    });
    expect(input.properties["estimate"]).toEqual({ type: ["number", "null"] });
    expect(input.properties["kind"]).toMatchObject({
      enum: ["BUG", "FEATURE", null],
    });
    expect(input.properties["dueAt"]).toEqual({
      description: "GraphQL scalar DateTime.",
      anyOf: [{ not: { type: "null" } }, { type: "null" }],
    });
    expect(input.properties["labels"]).toEqual({
      type: ["array", "null"],
      items: { type: "string" },
    });
  });

  it("gives a @oneOf input exactly one property, which is not null", () => {
    const by = byName("DeleteAndChoose").inputSchema.properties["by"];
    expect(by).toMatchObject({
      type: "object",
      minProperties: 1,
      maxProperties: 1,
      properties: { id: { type: "string" }, identifier: { type: "string" } },
    });
    // A custom scalar field: any value but null. The input object itself
    // keeps its own nullability.
    const custom = schemaFromSdl(
      [
        "scalar JSON",
        "input Pick @oneOf { raw: JSON, n: Int }",
        "type Query { find(by: Pick): Int }",
      ].join("\n"),
    );
    const op = readDocument("query Find($by: Pick) { find(by: $by) }", custom)
      .operations[0];
    expect(op?.inputSchema.properties["by"]).toMatchObject({
      type: ["object", "null"],
      properties: {
        raw: { description: "GraphQL scalar JSON.", not: { type: "null" } },
        n: { type: "integer", minimum: -2147483648, maximum: 2147483647 },
      },
    });
  });

  it("sees a changed type of an input field called description", () => {
    const sdl = (type: string) =>
      schemaFromSdl(
        `input Filter { description: ${type} }\ntype Query { find(f: Filter): Int }`,
      );
    const text = "query Find($f: Filter) { find(f: $f) }";
    const changes = compareOperations(
      sdl("String"),
      sdl("Int"),
      text,
      new Set(["Find"]),
    );
    expect(changes).toMatchObject([
      { operationId: "Find", validates: true, variables: ["f"] },
    ]);
    // A change of the text of a description is still no change.
    const described = schemaFromSdl(
      `input Filter { "new words" description: String }\ntype Query { find(f: Filter): Int }`,
    );
    expect(
      compareOperations(sdl("String"), described, text, new Set(["Find"])),
    ).toEqual([]);
  });

  it("refuses null for a non-null custom scalar: variable, field and list item", () => {
    const custom = schemaFromSdl(
      [
        "scalar DateTime",
        "input Window { from: DateTime!, to: DateTime }",
        "type Query { find(at: DateTime!, w: Window, days: [DateTime!]): Int }",
      ].join("\n"),
    );
    const op = readDocument(
      "query Find($at: DateTime!, $w: Window, $days: [DateTime!]) { find(at: $at, w: $w, days: $days) }",
      custom,
    ).operations[0];
    const notNull = {
      description: "GraphQL scalar DateTime.",
      not: { type: "null" },
    };
    expect(op?.inputSchema.properties["at"]).toEqual(notNull);
    expect(op?.inputSchema.properties["w"]).toMatchObject({
      properties: {
        from: notNull,
        to: {
          description: "GraphQL scalar DateTime.",
          anyOf: [{ not: { type: "null" } }, { type: "null" }],
        },
      },
    });
    expect(op?.inputSchema.properties["days"]).toEqual({
      type: ["array", "null"],
      items: notNull,
    });
  });

  it("places a recursive input type in $defs, with local references", () => {
    const filtered = byName("FilteredIssues").inputSchema;
    expect(filtered.properties["filter"]).toEqual({
      anyOf: [{ $ref: "#/$defs/IssueFilter" }, { type: "null" }],
    });
    expect(Object.keys(filtered.$defs ?? {})).toEqual(["IssueFilter"]);
    expect(JSON.stringify(filtered.$defs)).toContain(
      '"$ref":"#/$defs/IssueFilter"',
    );
  });

  it("refuses an input schema over the size limit", () => {
    const fields = Array.from(
      { length: 3000 },
      (_, i) => `  field${i}: String "${"d".repeat(80)}"`,
    );
    const big = schemaFromSdl(
      [
        "type Query { find(by: Big): Int }",
        "input Big {",
        ...fields.map((f) => f.replace(/ "(d+)"$/, "")),
        "}",
      ]
        .join("\n")
        .replace(
          /^ {2}field(\d+): String$/gm,
          (_, n: string) => `  """${"d".repeat(80)}"""\n  field${n}: String`,
        ),
    );
    const made = readDocument("query F($by: Big) { find(by: $by) }", big);
    expect(made.operations).toEqual([]);
    expect(made.unusable[0]?.rule).toMatch(/more than 262144/);
  });
});
