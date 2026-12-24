// Operations without an operationId (specs/258-made-operation-ids): the id
// made from the method and the path, and its use from `operations` to a call.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv } from "ajv";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { toolNameFor } from "../src/catalog/index.js";
import { run, type CliIo } from "../src/cli/run.js";
import { sha256Hex } from "../src/openapi/index.js";
import { madeOperationId } from "../src/openapi/made-id.js";
import { normalizeOpenApiDocument } from "../src/openapi/normalize.js";
import type { Json } from "../src/openapi/refs.js";
import { startServer, type TestServer } from "./executor/helpers.js";

const ok = { responses: { "200": { description: "ok" } } };
const pathParam = (name: string) => ({
  name,
  in: "path",
  required: true,
  schema: { type: "string" },
});

const VERSIONS = {
  "OpenAPI 3.0": { openapi: "3.0.3" },
  "OpenAPI 3.1": { openapi: "3.1.0" },
  "Swagger 2.0": { swagger: "2.0" },
};
const document = (paths: object, version: object = VERSIONS["OpenAPI 3.0"]) =>
  ({ ...version, info: { title: "T", version: "1" }, paths }) as Json;
const load = (paths: object, version?: object) =>
  normalizeOpenApiDocument(document(paths, version));

describe("madeOperationId", () => {
  // Pinned: another result renames the tools of existing configurations.
  it.each([
    ["GET", "/latest", "get_latest"],
    ["GET", "/{date}", "get__date"],
    ["DELETE", "/v1/pets/{id}/photos", "delete_v1_pets__id_photos"],
    ["GET", "/a-b", "get_a-b"],
    ["GET", "/a_b", "get_a_b___3b7805aa1d"],
    ["GET", "/pets/{petId}", "get_pets_petId___9f76bf0355"],
    ["GET", "/", "get___c767025d0e"],
  ] as const)("%s %s", (method, path, expected) => {
    expect(madeOperationId(method, path)).toBe(expected);
  });

  it("keeps paths apart that differ in punctuation, braces or case", () => {
    const paths =
      "/ /date /{date} /Date /{Date} /date/ /a-b /a_b /a.b /a/b /a/{b} /a{b} /a/_b /a__b /a%2Fb /{a}/b /{a}{b} /{a_b}".split(
        " ",
      );
    const names = paths.map((path) =>
      toolNameFor(madeOperationId("GET", path), "strict").toLowerCase(),
    );
    expect(new Set(names).size).toBe(paths.length);
  });

  it("is a strict tool name, and differs when only the end of a long path does", () => {
    const long = `/${"segment/".repeat(40)}`;
    const ids = ["a", "b"].map((end) => madeOperationId("GET", long + end));
    expect(ids[0]).not.toBe(ids[1]);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  it("is valid and unique for any two paths", () => {
    const path = fc
      .array(fc.constantFrom(..."/{}ab-_.A1%"), { maxLength: 90 })
      .map((chars) => `/${chars.join("")}`);
    fc.assert(
      fc.property(path, path, (a, b) => {
        const [x, y] = [madeOperationId("GET", a), madeOperationId("GET", b)];
        expect(x).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
        expect(x.toLowerCase() === y.toLowerCase()).toBe(a === b);
      }),
    );
  });
});

describe("loading a description with operations without ids", () => {
  it.each(Object.entries(VERSIONS))("makes ids in %s", (_name, version) => {
    const api = load(
      {
        "/latest": { get: ok, post: ok },
        "/named": { get: { ...ok, operationId: "named" } },
      },
      version,
    );
    expect(api.warnings).toEqual([]);
    expect(
      api.operations.map((op) => [op.operationId, op.madeId, op.isWrite]),
    ).toEqual([
      ["get_latest", true, false],
      ["post_latest", true, true],
      ["named", undefined, false],
    ]);
  });

  it("gives the same ids whatever the order of the paths", () => {
    const paths = {
      "/a_b": { get: ok },
      "/a-b": { get: ok },
      "/c": { get: ok },
    };
    const reversed = Object.fromEntries(Object.entries(paths).reverse());
    expect(load(reversed).operations).toEqual(load(paths).operations);
  });

  it("lets an operationId in the file win, in either order", () => {
    const made = ["/latest", { get: ok }] as const;
    const own = [
      "/other",
      { get: { ...ok, operationId: "get_latest" } },
    ] as const;
    for (const entries of [
      [made, own],
      [own, made],
    ]) {
      const api = load(Object.fromEntries(entries));
      expect(api.operations.map((op) => op.pathTemplate)).toEqual(["/other"]);
      expect(api.warnings).toEqual([
        {
          code: "duplicate-operation-id",
          message:
            'GET /latest skipped: it has no operationId, and the one made for it, "get_latest", is used by another operation',
          operation: "GET /latest",
        },
      ]);
    }
  });

  it("still skips an operation for another reason, or with an invalid id", () => {
    const api = load({
      "/{id}": { get: ok },
      "/x": { get: { ...ok, operationId: "" } },
    });
    expect(api.operations).toEqual([]);
    expect(api.warnings.map((w) => w.code)).toEqual([
      "invalid-operation",
      "invalid-operation-id",
    ]);
  });
});

const dirs: string[] = [];
const servers: TestServer[] = [];
const stops: AbortController[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) stop.abort();
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function capture(): CliIo & { out: string; err: string } {
  const io = {
    out: "",
    err: "",
    stdout: (text: string) => void (io.out += text),
    stderr: (text: string) => void (io.err += text),
  };
  return io;
}

const PATHS = {
  "/latest": { get: ok, post: ok },
  "/{date}": { get: { ...ok, parameters: [pathParam("date")] } },
};

/** A directory with a description, and a configuration that lists `entries`. */
function setup(paths: object, origin: string, entries: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "instant-mcp-made-"));
  dirs.push(dir);
  const text = JSON.stringify(document(paths));
  writeFileSync(join(dir, "openapi.json"), text);
  const config = join(dir, "config.yaml");
  writeFileSync(
    config,
    [
      "version: 1",
      "api:",
      "  openapi: openapi.json",
      `  baseUrl: ${origin}`,
      "  source:",
      `    url: ${origin}/openapi.json`,
      `    sha256: ${sha256Hex(Buffer.from(text))}`,
      "operations:",
      ...entries.map((entry) => `  ${entry}`),
      "http: { allowPrivateNetwork: true }",
      "server: { transport: http, port: 0 }",
      "",
    ].join("\n"),
  );
  return { dir, config };
}

async function api(body: () => string) {
  const server = await startServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(body());
  });
  servers.push(server);
  return server;
}

const matchesSchema = new Ajv({ strict: false }).compile(
  JSON.parse(
    readFileSync(
      join(__dirname, "../schema/cli-output.v1.schema.json"),
      "utf8",
    ),
  ) as object,
);

/** Runs a command as text and with --json. */
async function both(args: string[], cwd: string) {
  const text = capture();
  expect(await run(args, text, { env: {}, cwd })).toBe(0);
  const io = capture();
  expect(await run([...args, "--json"], io, { env: {}, cwd })).toBe(0);
  const doc = JSON.parse(io.out) as Record<string, unknown>;
  matchesSchema(doc);
  expect(matchesSchema.errors ?? []).toEqual([]);
  return { text, doc };
}

describe("a made id on the command line", () => {
  it("is marked by operations, as text and with --json", async () => {
    const { dir } = setup(
      { ...PATHS, "/own": { get: { ...ok, operationId: "own" } } },
      "https://api.example.com",
      ["own:"],
    );
    const { text, doc } = await both(["operations", "openapi.json"], dir);
    expect(text.err).not.toContain("no operationId");
    expect(text.out).toMatch(/get_latest .*GET \/latest {2}\(made id\)/);
    expect(text.out).toMatch(/own .*GET \/own\n/);
    expect(text.out).toContain('"made id": the description gives');
    const listed = doc["operations"] as Record<string, unknown>[];
    expect(listed.map((op) => [op["operationId"], op["madeId"]])).toEqual([
      ["get_latest", true],
      ["post_latest", true],
      ["own", undefined],
      ["get__date", true],
    ]);
  });

  it("works in validate, serve and a call; a write needs allowWrite", async () => {
    const upstream = await api(() => '{"rate":1}');
    const { dir, config } = setup(PATHS, upstream.origin, [
      "get__date:",
      "post_latest:",
    ]);
    const { doc } = await both(["validate", "--config", config], dir);
    expect(doc["tools"]).toMatchObject([{ name: "get__date" }]);
    expect(doc["notExposed"]).toEqual([
      { operationId: "post_latest", reason: "write-not-allowed" },
    ]);

    const io = capture();
    const stop = new AbortController();
    stops.push(stop);
    const exit = run(["serve", "--config", config], io, {
      env: {},
      signal: stop.signal,
    });
    const listening = /over http at (\S+)/;
    await expect
      .poll(() => listening.test(io.err), { timeout: 5_000 })
      .toBe(true);
    const call = async (name: string, args: object) => {
      const answer = await fetch(listening.exec(io.err)?.[1] ?? "", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      return answer.text();
    };
    expect(await call("get__date", { date: "2026-01-02" })).toContain("rate");
    await call("post_latest", {});
    expect(upstream.requests.map((r) => [r.method, r.url])).toEqual([
      ["GET", "/2026-01-02"],
    ]);
    stop.abort();
    expect(await exit).toBe(0);
  });
});

describe("refresh, when the description adds its own operationId", () => {
  async function refreshed(paths: object) {
    const upstream = await api(() => JSON.stringify(document(paths)));
    const { dir, config } = setup(PATHS, upstream.origin, ["get_latest:"]);
    return both(
      ["refresh", "--config", config, "--allow-private-network"],
      dir,
    );
  }

  it("names the new id and says what to change", async () => {
    const { text, doc } = await refreshed({
      ...PATHS,
      "/latest": { get: { ...ok, operationId: "latestRates" } },
    });
    expect(text.out).toContain(
      `Write "latestRates" in place of "get_latest" under 'operations'`,
    );
    expect(doc["affected"]).toEqual([
      {
        operationId: "get_latest",
        effect: "removed",
        newOperationId: "latestRates",
      },
    ]);
  });

  it("also when another operation now has the made id as its own", async () => {
    const { doc } = await refreshed({
      "/latest": { get: { ...ok, operationId: "latestRates" } },
      "/other": { get: { ...ok, operationId: "get_latest" } },
    });
    expect(doc["affected"]).toEqual([
      {
        operationId: "get_latest",
        effect: "changed",
        newOperationId: "latestRates",
      },
    ]);
  });

  it("says nothing more when the operation is gone, or its own id is the made one", async () => {
    const gone = await refreshed({ "/{date}": PATHS["/{date}"] });
    expect(gone.doc["affected"]).toEqual([
      { operationId: "get_latest", effect: "removed" },
    ]);
    const same = await refreshed({
      "/latest": { get: { ...ok, operationId: "get_latest" } },
    });
    expect(same.doc["affected"]).toEqual([]);
  });
});
