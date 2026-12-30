// `instant-mcp import har` (specs/319-more-imports): only the stated origin is
// imported, and no value of the recorded session gets out.
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv } from "ajv";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "../src/cli/run.js";
import { HarImportError, parseHar, parseOrigin } from "../src/har/index.js";
import { loadOpenApiBytes } from "../src/openapi/index.js";
import type { JsonObject } from "../src/openapi/refs.js";
import { convertCollection } from "../src/postman/index.js";

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
const FIXTURE = read("./fixtures/har/session.har");
const DOCS = read("../docs/json-output.md");
const API = "https://api.example.com";
const matchesSchema = new Ajv({
  strict: true,
  strictRequired: false,
  allowUnionTypes: true,
}).compile(JSON.parse(read("../schema/cli-output.v1.schema.json")) as object);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "import-har-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function cli(...args: string[]) {
  let out = "";
  let err = "";
  const status = await run(
    ["import", "har", ...args],
    { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
    { cwd: dir, env: {} },
  );
  return { status, out, err };
}
const save = (text: string) => writeFileSync(join(dir, "s.har"), text);

const fields = (values: Record<string, string> = {}) =>
  Object.entries(values).map(([name, value]) => ({ name, value }));
interface Entry {
  method?: string;
  headers?: Record<string, string>;
  sent?: object;
  size?: number;
  type?: string;
  answer?: unknown;
  more?: object;
}
/** An entry as short as the format allows. */
const entry = (path: string, it: Entry = {}) => ({
  request: {
    method: it.method ?? "GET",
    url: path.includes("://") ? path : API + path,
    headers: fields(it.headers),
    ...(it.sent !== undefined && { postData: it.sent }),
    bodySize: it.size ?? -1,
  },
  response: {
    content: {
      mimeType: it.type ?? "application/json",
      text:
        typeof it.answer === "string" ? it.answer : JSON.stringify(it.answer),
    },
  },
  ...it.more,
});
const json = (value: unknown) => ({
  mimeType: "application/json",
  text: JSON.stringify(value),
});
const har = (entries: readonly unknown[]) =>
  JSON.stringify({ log: { version: "1.2", entries } });

/** The document of some entries, as the loader accepts it. */
function convert(...entries: unknown[]) {
  const { collection, recorded } = parseHar(har(entries), API);
  const converted = convertCollection(collection, { recorded });
  const bytes = new TextEncoder().encode(JSON.stringify(converted.document));
  expect(loadOpenApiBytes(bytes, "json").warnings).toEqual([]);
  const operations = Object.entries(
    converted.document["paths"] as Record<string, JsonObject>,
  ).flatMap(([path, item]) =>
    Object.entries(item).map(([method, operation]) => {
      const { parameters = [], requestBody } = operation as {
        parameters?: { name: string; in: string; schema: JsonObject }[];
        requestBody?: { content: Record<string, { schema: JsonObject }> };
      };
      return {
        call: `${method} ${path}`,
        parameters: parameters
          .filter((it) => it.in !== "path")
          .map((it) => `${it.in} ${it.name}: ${String(it.schema["type"])}`),
        body: requestBody?.content,
      };
    }),
  );
  return {
    ...converted,
    operations,
    calls: operations.map((it) => it.call),
  };
}
const path = (...entries: unknown[]) => convert(...entries).calls[0];

describe("the fixture with a secret in every place", () => {
  const PRIVATE =
    /secret|\bana\b|lopez|bob|4711|dark|other\.example|tracker|app\.example|YW5h|page_1|203\.0/i;

  it("puts none in the file or on the terminal", async () => {
    save(FIXTURE);
    const { status, out, err } = await cli("s.har", "--origin", API);
    expect(err).toBe("");
    expect(status).toBe(0);
    const file = readFileSync(join(dir, "openapi.yaml"), "utf8");
    expect(file + out).not.toMatch(PRIVATE);
    expect(file + out).not.toMatch(/postman|collection/i);
    expect(file).toContain("Imported from a HAR file by instant-mcp.");
    expect(out).toContain("the header authorization, which carries");
    expect(out).toContain("the header cookie, which carries a credential");
    expect(out).toContain(`--base-url ${API}`);
    expect(readdirSync(dir).sort()).toEqual(["openapi.yaml", "s.har"]);
  });

  it("puts none in the JSON output, which has the fields of postman", async () => {
    save(FIXTURE);
    const { status, out } = await cli("s.har", "--json", "--origin", API);
    expect(status).toBe(0);
    expect(out.replaceAll(dir, "")).not.toMatch(PRIVATE);
    const doc = JSON.parse(out) as { leftOut: { request: string }[] };
    expect(matchesSchema(doc)).toBe(true);
    expect(doc).toMatchObject({
      ok: true,
      operations: 7,
      hosts: [{ host: "api.example.com", requests: 10 }],
      scripts: 0,
      authBlocks: 0,
    });
    expect(doc.leftOut.map((it) => it.request)).toEqual([
      "POST /v1/upload",
      "POST /graphql",
      "GET /v1/live",
    ]);
  });

  it("has the operations, each once", () => {
    const { entries } = (JSON.parse(FIXTURE) as { log: { entries: unknown[] } })
      .log;
    const { operations } = convert(...entries);
    expect(operations.map((it) => it.call)).toEqual([
      "get /v1/users/{users_value}/orders",
      "get /v1/orders/{orders_value}",
      "get /v1/customers/{customers_value}",
      "get /v1/refs/{refs_value}/{refs_value_2}/{refs_value_3}/{refs_value_4}",
      "get /v1/shares/{shares_value}/{shares_value_2}/{shares_value_3}/{shares_value_4}",
      "post /v1/orders",
      "post /v1/search",
    ]);
    expect(operations[0]?.parameters).toEqual([
      "query limit: number",
      "header x-client: string",
      "query status: string",
    ]);
  });
});

describe("the origin", () => {
  it.each([
    [`${API}/`, API],
    ["HTTPS://API.Example.com:443", API],
    ["http://localhost:8080", "http://localhost:8080"],
    ["api.example.com", undefined],
    ["", undefined],
    [`${API}/v1`, undefined],
    [`${API}?a`, undefined],
    [`${API}/#`, undefined],
    ["https://ana:pw@api.example.com", undefined],
    ["ftp://api.example.com", undefined],
    ["file:///etc", undefined],
  ])("%j is %j", (value, origin) => {
    expect(parseOrigin(value)).toBe(origin);
  });

  it("is required, and is not used with another format", async () => {
    save(FIXTURE);
    for (const args of [
      ["s.har"],
      ["s.har", "--origin", "api.example.com"],
      ["s.har", "--origin", `${API}/secret-path`],
      ["s.har", "--host", "api.example.com"],
    ]) {
      const { status, err, out } = await cli(...args);
      expect(status).toBe(2);
      expect(err).toMatch(/--origin/);
      expect(err + out).not.toContain("secret-path");
    }
    expect(readdirSync(dir)).toEqual(["s.har"]);
  });

  it("is the scheme, the host and the port", () => {
    const other = [
      "http://api.example.com/a",
      "https://api.example.com:8443/b",
      "https://api.example.com.evil.test/c",
      "https://evil.test/https://api.example.com/d",
      "https://api.example.com@evil.test/e",
      "data:application/json,{}",
      "blob:https://api.example.com/f",
      "not a url",
    ];
    const { calls } = convert(...other.map((url) => entry(url)), entry("/z"));
    expect(calls).toEqual(["get /z"]);
  });

  it("is printed, also when the session has it as a value", async () => {
    const origin = "https://api2.example.com:8443";
    const headers = {
      Host: "api2.example.com:8443",
      "X-H": "api2.example.com",
    };
    save(har([entry(`${origin}/a`, { headers })]));
    const { out } = await cli("s.har", "--origin", origin, "--json");
    expect(JSON.parse(out)).toMatchObject({
      hosts: [{ host: "api2.example.com:8443", requests: 1 }],
    });
    const { out: text } = await cli("s.har", "--origin", origin, "--force");
    expect(text).toContain("The requests go to api2.example.com:8443.");
  });

  it("is not guessed, and the others are not named", async () => {
    save(FIXTURE);
    const { status, err, out } = await cli(
      ...["s.har", "--json", "--origin", "https://nowhere.example"],
    );
    expect(status).toBe(1);
    const [error] = (JSON.parse(out) as { errors: { code: string }[] }).errors;
    expect(error?.code).toBe("unknown-origin");
    expect(err + out).not.toMatch(/api\.example|login|tracker|secret/);
    expect(DOCS).toContain("`unknown-origin`");
  });
});

describe("the file", () => {
  it.each([
    ['{"log": "sk-secret" oops', "parse-error"],
    ["null", "not-a-har-file"],
    ["[]", "not-a-har-file"],
    ['{"log": {"entries": {}}}', "not-a-har-file"],
    ['{"info": {}, "item": []}', "not-a-har-file"],
    [har([]), "unknown-origin"],
    [har([null, 1, {}, { request: "x" }]), "unknown-origin"],
    [har([entry("/a", { type: "text/html" })]), "no-operations"],
  ])("%j is refused as %s", async (text, code) => {
    save(text);
    const { status, out } = await cli("s.har", "--json", "--origin", API);
    expect(status).toBe(1);
    const { errors } = JSON.parse(out) as { errors: { code: string }[] };
    expect(errors.map((it) => it.code)).toEqual([code]);
    expect(DOCS).toContain(`\`${code}\``);
    expect(out).not.toContain("sk-secret");
    expect(readdirSync(dir)).toEqual(["s.har"]);
  });

  it("may start with a byte order mark", () => {
    const text = `\uFEFF${har([entry("/a")])}`;
    expect(() => parseHar(text, API)).not.toThrow(HarImportError);
  });
});

describe("a part of the path", () => {
  it.each([
    ...["/users/7", "/users/42.json", "/users/+49.30.1234", "/users/@ana"],
    ...["/users/ana%40example.org", "/users/~ana", "/users/Ana%20Lopez"],
    ...["/users/3f2a9c", "/users/inv-2026-0012", "/users/2026-12-29"],
    ...["/users/9c5b94b1-35ad-49bb-b118-8e8fc24abf80"],
  ])("is a parameter when it looks like a value: %s", (url) => {
    expect(path(entry(url))).toBe("get /users/{users_value}");
  });

  it.each([
    ...["/users/me", "/2/users", "/rest/api/3/issue", "/agile/1.0/board"],
    ...["/v2/users", "/oauth2/token", "/v1beta1/items", "/2024-01-01/items"],
  ])("stays when it does not: %s", (url) => {
    expect(path(entry(url))).toBe(`get ${url}`);
  });

  it("is a parameter when it is a number, wherever it is", () => {
    expect(path(entry("/12345/items"))).toBe("get /{value}/items");
  });

  it("is what separates the calls of OData", () => {
    expect(path(entry("/Users('ana')/Orders(4)"))).toBe(
      "get /{value}/{value_2}",
    );
  });

  it.each([
    [{ answer: { login: "ana" } }],
    [{ answer: [{ owner: { userName: "Ana" } }] }],
    [{ answer: { slug: "ana" } }],
    [{ method: "POST", sent: json({ username: "ana" }) }],
    [{ headers: { "X-User": "ana", "X-User-Name": "ana" } }],
    [
      {
        method: "POST",
        sent: {
          mimeType: "application/x-www-form-urlencoded",
          text: "login=ana",
        },
      },
    ],
  ])("is a parameter when the session names a person so: %j", (it) => {
    // It does not matter which site it was.
    const { calls } = convert(
      entry("https://login.example/x", it as Entry),
      entry("/people/ana/pets"),
    );
    expect(calls).toEqual(["get /people/{people_value}/pets"]);
  });

  it("stays when an answer only has the same word", () => {
    const answer = { type: "people", id: "people", authMethod: "people" };
    expect(path(entry("/people", { answer }))).toBe("get /people");
  });

  it("is text, also where a collection would have a variable", () => {
    expect(path(entry("/a/:b/{c}/x"))).toBe("get /a/%3Ab/%7Bc%7D/x");
    const { operations } = convert(entry("/a?{{b}}=1&{c}=2"));
    expect(operations[0]?.parameters).toEqual(["query {c}: number"]);
  });
});

describe("requests to the same method and path", () => {
  it("are one operation with the parameters of all", () => {
    const { operations, leftOut, hostRequests } = convert(
      entry("/a/1?limit=1", { headers: { "X-A": "1" } }),
      entry("/a/2?limit=x&page=2", { headers: { "x-a": "2", "x-b": "true" } }),
      entry("/a/3"),
    );
    expect(operations).toEqual([
      {
        call: "get /a/{a_value}",
        parameters: [
          "query limit: string",
          "header X-A: number",
          "query page: number",
          "header x-b: boolean",
        ],
        body: undefined,
      },
    ]);
    expect(leftOut).toEqual([]);
    expect(hostRequests).toEqual([{ host: "api.example.com", requests: 3 }]);
  });

  it("have one body with the properties of all", () => {
    const post = (sent?: object) =>
      entry("/a", { method: "POST", ...(sent !== undefined && { sent }) });
    const { operations } = convert(
      post(),
      post(json({ a: 1, b: { c: "x" }, d: [{ e: 1 }], f: 1 })),
      post(json({ a: 2, b: { g: true }, d: [{ h: 1 }], f: "x" })),
      post({ mimeType: "application/x-www-form-urlencoded", text: "z=1" }),
    );
    const number = { type: "number" };
    expect(operations[0]?.body).toEqual({
      "application/json": {
        schema: {
          type: "object",
          properties: {
            a: number,
            b: {
              type: "object",
              properties: { c: { type: "string" }, g: { type: "boolean" } },
            },
            d: {
              type: "array",
              items: { type: "object", properties: { e: number, h: number } },
            },
            f: {},
          },
        },
      },
      "application/x-www-form-urlencoded": {
        schema: { type: "object", properties: { z: number } },
      },
    });
  });

  it("are listed once when they are left out", () => {
    const upload = entry("/up/7", {
      method: "POST",
      sent: { mimeType: "multipart/form-data; boundary=x", params: [] },
    });
    const { leftOut } = convert(
      ...[upload, upload, entry("/a"), entry("/odd", { method: "PROPFIND" })],
    );
    expect(leftOut.map((it) => [it.request, it.code])).toEqual([
      ["POST /up/{up_value}", "multipart-body"],
      ["(another method) /odd", "unsupported-method"],
    ]);
  });
});

describe("a request", () => {
  it("that a page is made of, or the browser made itself, is not one", () => {
    const calls = (...entries: unknown[]) =>
      convert(...entries, entry("/last")).calls.slice(0, -1);
    for (const type of [
      ...["text/html; charset=utf-8", "text/css", "text/javascript"],
      ...["application/javascript", "image/png", "font/woff2", "video/mp4"],
    ]) {
      expect(calls(entry("/a", { type }))).toEqual([]);
      // A script asked for it.
      const more = { _resourceType: "fetch" };
      expect(calls(entry("/a", { type, more }))).toEqual(["get /a"]);
    }
    const asks = { "Access-Control-Request-Method": "PUT" };
    expect(
      calls(
        entry("/a", { method: "OPTIONS", headers: asks }),
        entry("/b", { more: { _resourceType: "preflight" } }),
      ),
    ).toEqual([]);
    expect(calls(entry("/a", { method: "OPTIONS" }))).toEqual(["options /a"]);
  });

  it("has only the headers that the page gave it", () => {
    const { operations, dropped } = convert(
      entry("/a", {
        headers: {
          ...{ ":path": "/a", "Accept-Language": "de", "Cache-Control": "x" },
          ...{ "sec-ch-ua": "x", Referer: "https://x/", "User-Agent": "x" },
          ...{ "X-Shop": "1", "X-XSRF-TOKEN": "x", "X-Session-Id": "x" },
        },
      }),
    );
    expect(operations[0]?.parameters).toEqual(["header X-Shop: number"]);
    expect(dropped.map((it) => it.reason)).toEqual([
      "the header X-XSRF-TOKEN, which carries a credential",
      "the header X-Session-Id, which carries a credential",
    ]);
  });

  it.each<[string, Entry, string]>([
    ["a query", { sent: json({ query: "{ me { id } }" }) }, "graphql-request"],
    ["a list", { sent: json([{ query: "query A { a }" }]) }, "graphql-request"],
    [
      "a hash",
      { sent: json({ extensions: { persistedQuery: {} } }) },
      "graphql-request",
    ],
    [
      "its type",
      { sent: { mimeType: "application/graphql", text: "{ a }" } },
      "graphql-request",
    ],
    [
      "a text",
      { sent: { mimeType: "text/plain", text: "a" } },
      "unsupported-body",
    ],
    ["a body that is not there", { size: 9 }, "unsupported-body"],
  ])("is left out with %s", (_, it, code) => {
    const { leftOut } = convert(
      entry("/a", { method: "POST", ...it }),
      entry("/b"),
    );
    expect(leftOut).toMatchObject([{ request: "POST /a", code }]);
  });

  it("is left out when it is GraphQL in the query", () => {
    const { leftOut } = convert(
      entry("/a?query=query%20A%20%7Ba%7D"),
      entry("/b?query=%7Ba%7D"),
      entry(`/c?extensions=${encodeURIComponent('{"persistedQuery":{}}')}`),
      entry("/d?query=shoes"),
    );
    expect(leftOut.map((it) => it.request)).toEqual([
      ...["POST /a", "POST /b", "POST /c"],
    ]);
  });

  it("has the names and types of a form decoded once", () => {
    const mimeType = "application/x-www-form-urlencoded";
    const form = (sent: object) =>
      convert(entry("/a", { method: "POST", sent: { mimeType, ...sent } }))
        .operations[0]?.body;
    const params = fields({ "user+tag": "1%2E5", "a%2Eb": "1", "c d": "x+y" });
    const text = "user%2Btag=1%252E5&a%252Eb=1&c+d=x%2By";
    const [string, number] = [{ type: "string" }, { type: "number" }];
    const properties = { "user+tag": string, "a%2Eb": number, "c d": string };
    const body = { [mimeType]: { schema: { type: "object", properties } } };
    expect(form({ params })).toEqual(body);
    expect(form({ text })).toEqual(body);
    // Both, with the parameters as Chrome writes them.
    const raw = fields({ "user%2Btag": "1%252E5" });
    expect(form({ text, params: raw })).toEqual(body);
  });

  it("has the names of its query decoded once", () => {
    const { operations } = convert(entry("/a?a%2Bb=1&c%252Ed=1%252E5&e+f=3"));
    expect(operations[0]?.parameters).toEqual([
      ...["query a+b: number", "query c%2Ed: string", "query e f: number"],
    ]);
  });

  it("may have JSON that was sent and not recorded", () => {
    const headers = { "Content-Type": "application/json" };
    const { operations, check } = convert(
      entry("/a", { method: "POST", headers, size: 9 }),
    );
    expect(operations[0]?.body).toEqual({ "application/json": { schema: {} } });
    expect(check.map((it) => it.code)).toEqual(["unknown-body-schema"]);
  });

  it("does not have a field whose name is a value", () => {
    const { operations } = convert(
      entry("/a?ana%40example.org=1&b=2", {
        method: "POST",
        sent: json({ "ana@example.org": 1, "42": 1, "@type": "x" }),
      }),
    );
    expect(operations[0]?.parameters).toEqual(["query b: number"]);
    expect(operations[0]?.body).toEqual({
      "application/json": {
        schema: { type: "object", properties: { "@type": { type: "string" } } },
      },
    });
  });
});

it("reads a long session in time", () => {
  const answer = Array.from({ length: 200 }, (_, i) => ({
    id: i,
    ref: `ref-${i}-secret`,
    login: `person${i}`,
  }));
  const entries = Array.from({ length: 1500 }, (_, i) =>
    entry(`/people/person${i % 200}/items/${i}?page=${i}`, {
      answer: { n: i, answer },
    }),
  );
  const start = performance.now();
  expect(convert(...entries).calls).toEqual([
    "get /people/{people_value}/items/{items_value}",
  ]);
  expect(performance.now() - start).toBeLessThan(10_000);
});
