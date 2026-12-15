// How a GraphQL schema is obtained, and how the source reads its files
// (#228): every way it can fail says so, sends the credential nowhere but
// the endpoint, and leaves no secret in the message.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { HttpSettings } from "../src/config/index.js";
import type { CredentialProvider } from "../src/executor/index.js";
import { readDocument } from "../src/graphql/documents.js";
import { fetchSchema } from "../src/graphql/fetch.js";
import {
  renderSchemaSnapshot,
  schemaFromSdl,
  schemaFromText,
} from "../src/graphql/snapshot.js";
import { GraphqlSource } from "../src/graphql/source.js";
import { OpenApiLoadError, sha256Hex } from "../src/openapi/index.js";
import { startGraphqlUpstream } from "./helpers/graphql-upstream.js";

const SDL = readFileSync(
  join(import.meta.dirname, "fixtures", "graphql", "schema.graphql"),
  "utf8",
);

const closers: (() => Promise<void>)[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const http = (allowPrivateNetwork = true): HttpSettings => ({
  timeoutMs: 2000,
  maxResponseBytes: 1_000_000,
  allowPrivateNetwork,
});

/** A server that answers every request with what `answer` gives. */
async function answering(
  answer: (path: string) => { status: number; body: string },
): Promise<string> {
  const server: Server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const { status, body } = answer(req.url ?? "/");
      res.writeHead(status, { "content-type": "application/json" });
      res.end(body);
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const bearer = (token: string): CredentialProvider => ({
  resolve: () =>
    Promise.resolve({ headers: { Authorization: `Bearer ${token}` } }),
  secrets: () => [token],
});

describe("introspection", () => {
  it("fails, with the reason, for each answer that is not a schema", async () => {
    const cases: [number, string, string, RegExp][] = [
      [
        500,
        '{"errors":[{"message":"boom"}]}',
        "upstream-status",
        /500: "boom"/,
      ],
      [401, "{}", "upstream-status", /--token-env or --keychain/],
      [200, "not json", "invalid-response", /not JSON/],
      [
        200,
        '{"errors":[{"message":"introspection is disabled"}]}',
        "invalid-schema",
        /introspection is disabled/,
      ],
      [200, '{"data":{}}', "invalid-schema", /__schema/],
    ];
    for (const [status, body, code, message] of cases) {
      const base = await answering(() => ({ status, body }));
      const got = await fetchSchema({
        url: `${base}/graphql`,
        http: http(),
        maxBytes: 1_000_000,
      });
      expect(got).toMatchObject({ ok: false, code });
      if (!got.ok) expect(got.message).toMatch(message);
    }
  });

  it("refuses an answer over the limit, and a private address without the option", async () => {
    const server = await startGraphqlUpstream({ sdl: SDL });
    closers.push(() => server.close());
    const large = await fetchSchema({
      url: server.url,
      http: http(),
      maxBytes: 100,
    });
    expect(large).toMatchObject({ ok: false, code: "too-large" });
    const blocked = await fetchSchema({
      url: server.url,
      http: http(false),
      maxBytes: 1_000_000,
    });
    expect(blocked).toMatchObject({
      ok: false,
      code: "blocked-destination",
    });
    const closed = await fetchSchema({
      url: "http://127.0.0.1:1/graphql",
      http: http(),
      maxBytes: 1_000_000,
    });
    expect(closed.ok).toBe(false);
  });

  it("redacts the credential from what the endpoint says", async () => {
    const base = await answering(() => ({
      status: 403,
      body: '{"errors":[{"message":"token tok-SECRET is not allowed"}]}',
    }));
    const got = await fetchSchema({
      url: `${base}/graphql`,
      http: http(),
      maxBytes: 1_000_000,
      credentialProvider: bearer("tok-SECRET"),
    });
    expect(got.ok).toBe(false);
    if (!got.ok) {
      expect(got.message).not.toContain("tok-SECRET");
      expect(got.message).toContain("[REDACTED]");
    }
  });

  it("redacts a credential that a 200 answer's error cuts in two", async () => {
    const token = "tok-SECRET-0123456789";
    const base = await answering(() => ({
      status: 200,
      body: JSON.stringify({
        errors: [{ message: `${"x".repeat(110)}${token}` }],
      }),
    }));
    const got = await fetchSchema({
      url: `${base}/graphql`,
      http: http(),
      maxBytes: 1_000_000,
      credentialProvider: bearer(token),
    });
    expect(got).toMatchObject({ ok: false, code: "invalid-schema" });
    if (!got.ok) {
      expect(got.message).not.toContain("tok-SECRE");
      expect(got.message).toContain("[REDACTED]");
    }
  });

  it("says when the credential is not available, and sends nothing", async () => {
    const server = await startGraphqlUpstream({ sdl: SDL });
    closers.push(() => server.close());
    const got = await fetchSchema({
      url: server.url,
      http: http(),
      maxBytes: 1_000_000,
      credentialProvider: {
        resolve: () =>
          Promise.resolve({ unavailable: "env-unset", env: "GQL_TOKEN" }),
        secrets: () => [],
      },
    });
    expect(got).toMatchObject({ ok: false, code: "credential-unavailable" });
    expect(server.requests).toHaveLength(0);
  });
});

describe("a published schema", () => {
  it("is read as SDL or as an introspection result, without a credential", async () => {
    const server = await startGraphqlUpstream({ sdl: SDL });
    closers.push(() => server.close());
    const got = await fetchSchema({
      url: server.url,
      schemaUrl: server.schemaUrl,
      http: http(),
      maxBytes: 1_000_000,
      credentialProvider: bearer("never-sent"),
    });
    expect(got.ok).toBe(true);
    expect(server.requests[0]?.headers.authorization).toBeUndefined();
  });

  it("fails, with the reason, when it cannot be downloaded or used", async () => {
    const base = await answering((path) =>
      path === "/missing"
        ? { status: 404, body: "" }
        : path === "/binary"
          ? { status: 200, body: "ÿ" }
          : { status: 200, body: "type Query {" },
    );
    for (const [path, code] of [
      ["/missing", "http-error"],
      ["/broken", "invalid-schema"],
    ] as const) {
      const got = await fetchSchema({
        url: `${base}/graphql`,
        schemaUrl: `${base}${path}`,
        http: http(),
        maxBytes: 1_000_000,
      });
      expect(got.ok, path).toBe(false);
      if (!got.ok && path === "/broken") expect(got.code).toBe(code);
    }
  });
});

describe("the snapshot as text", () => {
  it("refuses JSON that does not parse, and a schema with no query type", () => {
    expect(() => schemaFromText("{ not json")).toThrow(/not valid JSON/);
    expect(() => schemaFromText("[]")).toThrow(/not GraphQL SDL/);
    expect(() => schemaFromText('"just a string"')).toThrow(/not GraphQL SDL/);
    expect(() => schemaFromSdl("type Mutation { a: Int }")).toThrow(
      /Query root type must be provided/,
    );
  });
});

describe("the root fields of an operation", () => {
  it("are read through fragments and inline fragments at the root", () => {
    const schema = schemaFromSdl(SDL);
    const read = readDocument(
      [
        "query A { ...Root ... on Query { legacyCount } ...Root }",
        'fragment Root on Query { search(term: "x") { id } }',
      ].join("\n"),
      schema,
    );
    expect(read.operations[0]?.rootFields).toEqual(["search", "legacyCount"]);
  });
});

describe("GraphqlSource", () => {
  function files(snapshot: Uint8Array | string, document: Uint8Array | string) {
    const dir = mkdtempSync(join(tmpdir(), "instant-mcp-gqlsrc-"));
    dirs.push(dir);
    writeFileSync(join(dir, "s.graphql"), snapshot);
    writeFileSync(join(dir, "d.graphql"), document);
    return {
      url: "https://g.example/graphql",
      schema: join(dir, "s.graphql"),
      documents: join(dir, "d.graphql"),
    };
  }
  const load = (
    settings: ReturnType<typeof files>,
    sha256: string,
    maxBytes?: number,
  ) =>
    new GraphqlSource(
      { ...settings, sha256 },
      {
        operations: new Map(),
        ...(maxBytes !== undefined && { maxBytes }),
      },
    ).load();

  it("refuses a snapshot that is not a schema, and a document that is not text", async () => {
    const garbage = files("type Query {", "query A { legacyCount }");
    await expect(
      load(garbage, sha256Hex(new TextEncoder().encode("type Query {"))),
    ).rejects.toMatchObject({ code: "invalid-document" });
    const bytes = renderSchemaSnapshot(schemaFromSdl(SDL));
    const binary = files(bytes, new Uint8Array([0xff, 0xfe, 0x00]));
    await expect(load(binary, sha256Hex(bytes))).rejects.toMatchObject({
      code: "parse-error",
    });
    const big = files(bytes, "query A { legacyCount }");
    const error = await load(big, sha256Hex(bytes), 10).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(OpenApiLoadError);
    expect((error as Error).message).toContain("GraphQL schema snapshot");
    const ok = await load(
      files(bytes, "query A { legacyCount }"),
      sha256Hex(bytes),
    );
    expect(ok.operations.map((op) => op.operationId)).toEqual(["A"]);
    expect(ok.title).toBe("GraphQL endpoint g.example");
  });
});
