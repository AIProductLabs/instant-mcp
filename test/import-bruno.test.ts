// `instant-mcp import bruno` (specs/319-more-imports): what is written, what
// is refused, and that no value of the collection gets out.
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv } from "ajv";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { BruSyntaxError, parseBru } from "../src/bruno/bru.js";
import { dotenvValues } from "../src/bruno/values.js";
import { run } from "../src/cli/run.js";
import { readBoundedBytes } from "../src/openapi/index.js";
import {
  PETS_BRU,
  PETS_EXPORT,
  PETS_YAML,
  writeFiles,
  type Files,
} from "./bruno-files.js";

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
const DOCS = read("../docs/json-output.md");
const matchesSchema = new Ajv({
  strict: true,
  strictRequired: false,
  allowUnionTypes: true,
}).compile(JSON.parse(read("../schema/cli-output.v1.schema.json")) as object);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "import-bruno-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function cli(...args: string[]) {
  let out = "";
  let err = "";
  const status = await run(
    ["import", "bruno", ...args],
    { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
    { cwd: dir, env: {} },
  );
  return { status, out, err };
}

interface Report {
  operations?: number;
  leftOut?: { request: string; code: string }[];
  errors: { code: string; message: string }[];
  scripts?: number;
  authBlocks?: number;
}
interface Operation {
  parameters?: { name: string; in: string; description?: string }[];
  requestBody?: { content: Record<string, { schema: object }> };
}
/** Imports with `--json`, and reads what was written. */
async function convert(source: string, ...more: string[]) {
  const args = ["--json", "--force", "--out", "o.json", ...more];
  const { status, out } = await cli(source, ...args);
  const report = JSON.parse(out) as Report;
  if (status !== 0) return { report, out, file: "", calls: [] };
  const file = readFileSync(join(dir, "o.json"), "utf8");
  const { paths } = JSON.parse(file) as {
    paths: Record<string, Record<string, Operation>>;
  };
  const calls = Object.entries(paths).flatMap(([path, item]) =>
    Object.entries(item).map(([method, { parameters = [], requestBody }]) => ({
      call: `${method} ${path}`,
      parameters: parameters.map((it) => `${it.in} ${it.name}`),
      body: requestBody?.content,
    })),
  );
  return { report, out, file, calls };
}

const collection = (items: object[], more: object = {}) =>
  stringify({
    opencollection: "1.0.0",
    info: { name: "Test" },
    ...more,
    items,
  });
const request = (name: string, url: string, http: object = {}, more = {}) => ({
  info: { name, type: "http" },
  http: { method: "GET", url, ...http },
  ...more,
});
const save = (text: string) => writeFileSync(join(dir, "in.yml"), text);
const bru = (files: Files) =>
  writeFiles(join(dir, "in"), { "bruno.json": '{"name": "Test"}', ...files });

describe.each<[string, Files]>([
  ["the exported file", { in: PETS_EXPORT }],
  ["a folder of Bru files", PETS_BRU],
  ["a folder of YAML files", PETS_YAML],
])("the fixture with a secret in every place, %s", (kind, files) => {
  const SECRET = /secret|ana|confidential|AbCd1234/;
  const source = kind === "the exported file" ? "in/in" : "in";
  beforeEach(() => writeFiles(join(dir, "in"), files));

  it("puts none in the file, the text or the JSON", async () => {
    const text = await cli(source);
    expect(text.err).toBe("");
    expect(text.status).toBe(0);
    const file = readFileSync(join(dir, "openapi.yaml"), "utf8");
    expect(file + text.out).not.toMatch(SECRET);
    expect(file).toContain("Imported from a Bruno collection by instant-mcp.");
    // A word that says how to sign in is no value.
    expect(file).toContain(
      "Pets of a kennel, with credentials: [removed], [removed], [removed].",
    );
    expect(text.out).toContain("The requests go to {{host}}.");

    const { out, report } = await convert(source);
    expect(out).not.toMatch(SECRET);
    expect(matchesSchema(JSON.parse(out))).toBe(true);
    expect(report).toMatchObject({
      ok: true,
      api: { title: "Pets" },
      operations: 3,
      hosts: [{ host: "{{host}}", requests: 3 }],
      leftOut: [
        { request: "Upload", code: "multipart-body" },
        { request: "Call", code: "not-http" },
        { request: "Socket [removed]", code: "not-http" },
      ],
      scripts: 2,
      authBlocks: 3,
    });
  });

  it("has the operations", async () => {
    const { calls, file } = await convert(source);
    const inherited = ["header X-Trace", "header X-Collection"].sort();
    const sorted = calls.map((it) => ({
      ...it,
      parameters: it.parameters.sort(),
    }));
    expect(sorted).toEqual([
      {
        call: "get /pets",
        parameters: [...inherited, "query limit", "query tag"],
        body: undefined,
      },
      {
        call: "post /pets/{petId}/{part_name}/{pets_value}",
        parameters: [
          ...inherited,
          "path part_name",
          "path petId",
          "path pets_value",
        ],
        body: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                name: { type: "string" },
                age: {},
                password: { type: "string" },
              },
            },
          },
        },
      },
      {
        call: "post /login",
        parameters: inherited,
        body: {
          "application/x-www-form-urlencoded": {
            schema: {
              type: "object",
              properties: {
                username: { type: "string" },
                password: { type: "string" },
              },
            },
          },
        },
      },
    ]);
    expect(JSON.parse(file)).toMatchObject({
      paths: {
        "/pets": {
          get: {
            operationId: "listPets",
            tags: ["Animals"],
            description: "Lists pets. Try [removed], [removed] or [removed].",
          },
        },
      },
    });
    expect(file).toContain('"How many"');
    expect(file).toContain('"The pet"');
  });
});

describe("the file", () => {
  it.each([
    ["nope: [sk-secret", "parse-error"],
    ["just text", "not-a-bruno-collection"],
    ['{"name": "a", "items": []}', "not-a-bruno-collection"],
    ["opencollection: 1.0.0", "not-a-bruno-collection"],
    ["{opencollection: 2.0.0, items: []}", "unsupported-version"],
    ["{opencollection: 1, items: []}", "no-operations"],
  ])("%j is refused as %s", async (content, code) => {
    save(content);
    const { report, out } = await convert("in.yml");
    expect(report.errors.map((it) => it.code)).toEqual([code]);
    expect(DOCS).toContain(`\`${code}\``);
    expect(out).not.toContain("sk-secret");
    expect(readdirSync(dir)).toEqual(["in.yml"]);
  });

  const HEAD = "opencollection: 1.0.0\ninfo: {name: c}\n";
  const ITEM =
    '{info: {name: a, type: http}, http: {method: GET, url: "https://h.example/a"}}';
  it.each([
    ["a mapping", `items: [${ITEM}]\nconfig: &c {self: *c}\n`],
    ["a list", `items: [${ITEM}]\nconfig: &c [[*c]]\n`],
    ["its folders", `items: &i [${ITEM}, {items: *i}, {items: *i}]\n`],
  ])("is refused when an alias refers to itself in %s", async (_, text) => {
    save(HEAD + text);
    const { report } = await convert("in.yml");
    expect(report.errors).toMatchObject([{ code: "parse-error" }]);
    expect(readdirSync(dir)).toEqual(["in.yml"]);
  });

  it("may use an alias more than once", async () => {
    save(`${HEAD}x: &x {a: [1]}\ny: [*x, *x, {z: *x}]\nitems: [${ITEM}]\n`);
    expect((await convert("in.yml")).report).toMatchObject({ operations: 1 });
  });

  it("is refused when it is too large in some way", async () => {
    let deep: object = request("a", "h/a");
    for (let i = 0; i < 70; i++)
      deep = { info: { name: "f", type: "folder" }, items: [deep] };
    const headers = Array.from({ length: 201 }, (_, i) => ({
      name: `X-${i}`,
      value: "",
    }));
    for (const [text, message] of [
      [collection([deep]), "nested deeper"],
      [collection([], { request: { headers } }), "more than 200 headers"],
      [
        collection(Array.from({ length: 5001 }, () => ({ info: {} }))),
        "more than 5000 requests",
      ],
    ] as const) {
      save(text);
      const [error] = (await convert("in.yml")).report.errors;
      expect(error).toMatchObject({ code: "limit-exceeded" });
      expect(error?.message).toContain(message);
    }
  });
});

describe("the folder", () => {
  const get = (url: string) => `get {\n  url: ${url}\n}\n`;

  it("is refused when it is not a collection", async () => {
    writeFiles(join(dir, "in"), { "a.bru": get("h/a") });
    const { report } = await convert("in");
    expect(report.errors[0]?.code).toBe("not-a-bruno-collection");
    expect((await convert("gone")).report.errors[0]?.message).toMatch(
      /^cannot read /,
    );
  });

  it.each([
    ["collection.bru", "headers {"],
    ["sub/folder.bru", "sk-secret"],
    ["bruno.json", "{sk-secret"],
  ])("is refused when %s cannot be read", async (path, text) => {
    bru({ "a.bru": get("h/a"), "sub/b.bru": get("h/b"), [path]: text });
    const { report, out } = await convert("in");
    expect(report.errors).toMatchObject([{ code: "parse-error" }]);
    expect(report.errors[0]?.message).toContain(path);
    expect(out).not.toContain("sk-secret");
  });

  it("lists a request that cannot be read, and looks for its values", async () => {
    bru({
      "a.bru": `${get("h/a")}docs {\n  Not broken-secret-1.\n}\n`,
      "broken broken-secret-1.bru": "headers {\n  X-Key: broken-secret-1\n",
      "empty.bru": "meta {\n  name: Empty\n}\n",
    });
    const { report, out, file } = await convert("in");
    expect(report.operations).toBe(1);
    expect(report.leftOut).toMatchObject([
      { request: "broken [removed]", code: "unreadable" },
      { request: "Empty", code: "unreadable" },
    ]);
    expect(DOCS).toContain("`unreadable`");
    expect(out + file).not.toContain("broken-secret");
  });

  it("opens no file that has become a link since it was looked at", async () => {
    writeFiles(dir, { a: "outside" });
    symlinkSync(join(dir, "a"), join(dir, "link"));
    const read = (name: string) =>
      readBoundedBytes(join(dir, name), 100, { noFollow: true });
    await expect(read("link")).rejects.toThrow("cannot open");
    expect(new TextDecoder().decode(await read("a"))).toBe("outside");
  });

  it("takes time in proportion to the length of a .env file", () => {
    const start = performance.now();
    for (const piece of ['A="', "A='\\'", "A=`\n", "A=#", "A: ", '\\"', "\t"])
      for (const first of ["", 'A="'])
        dotenvValues(first + piece.repeat(100_000));
    expect(performance.now() - start).toBeLessThan(5_000);
  });

  it("does not follow links out of the collection", async () => {
    writeFiles(dir, {
      "out/linked.bru": get("h/linked"),
      "out/deep/b.bru": get("h/b"),
    });
    bru({ "a.bru": get("h/a") });
    symlinkSync(join(dir, "out/linked.bru"), join(dir, "in/linked.bru"));
    symlinkSync(join(dir, "out/deep"), join(dir, "in/deep"));
    symlinkSync(join(dir, "out/linked.bru"), join(dir, "in/.env"));
    const { report, calls } = await convert("in");
    expect(calls.map((it) => it.call)).toEqual(["get /a"]);
    expect(report.leftOut).toMatchObject([
      { request: "linked", code: "unreadable" },
    ]);
  });

  it.each<[string, Files]>([
    ["bruno.json", { "bruno.json": '{"name": "outside"}' }],
    ["collection.bru", { "collection.bru": "docs {\n  outside\n}\n" }],
    ["sub/folder.bru", { "sub/folder.bru": "docs {\n  outside\n}\n" }],
    ["opencollection.yml", { "opencollection.yml": "info: {name: outside}" }],
  ])("is refused when %s is a link", async (path, files) => {
    writeFiles(join(dir, "out"), files);
    bru({ "a.bru": get("h/a"), "sub/b.bru": get("h/b") });
    rmSync(join(dir, "in", path), { force: true });
    symlinkSync(join(dir, "out", path), join(dir, "in", path));
    const { report, out } = await convert("in");
    expect(report.errors).toMatchObject([{ code: "parse-error" }]);
    expect(report.errors[0]?.message).toContain(`${path} in the collection`);
    expect(out).not.toContain("outside");
    expect(readdirSync(dir)).not.toContain("o.json");
  });

  it.each([
    ["KEY=huntersecret#production", "huntersecret"],
    ["KEY=huntersecret # production", "huntersecret"],
    ["KEY=huntersecret#production", "huntersecret#production"],
    ["KEY: huntersecret", "huntersecret"],
    ['export KEY = "hunter#secret" # production', "hunter#secret"],
    ["KEY='hunter#secret'#production", "hunter#secret"],
    ['KEY=`hunter"#secret`', 'hunter"#secret'],
    ["A='it\\'\nKEY=huntersecret", "huntersecret"],
    ['KEY="huntersecret1\\nhuntersecret2"', "huntersecret2"],
    ['KEY="huntersecret1\\rhuntersecret2"', "huntersecret2"],
    // Not a tab: dotenv leaves it as it is.
    ['KEY="huntersecret1\\nswordfish\\t99"', "swordfish\\t99"],
    ['KEY="huntersecret1\\r\\nhuntersecret2"', "huntersecret2"],
    ['KEY="huntersecret1\nhuntersecret2"\nB=c', "huntersecret2"],
  ])("has the values of its .env file removed: %j", async (env, value) => {
    // Not a credential by its name, which is the weaker of the two searches.
    for (const text of [env, env.replace("KEY", "API_KEY")]) {
      bru({
        ".env": `${text}\n`,
        "a.bru": `${get("h/a")}docs {\n  Use ${value} here.\n}\n`,
      });
      const { file } = await convert("in");
      expect(file).toContain("Use [removed]");
      expect(file).not.toContain("hunter");
    }
  });

  it("has a value removed that a content type follows", async () => {
    for (const end of ["\n}", ""]) {
      bru({
        "a.bru": `${get("h/a")}docs {\n  Use huntersecret here.\n}\n`,
        // The second time the file has a mistake.
        "b.bru": `body:multipart-form {\n  a: huntersecret@contentType(text/plain)${end}`,
      });
      expect((await convert("in")).file).toContain("Use [removed] here.");
    }
  });

  it("has a value in quotes removed, in a file with a mistake", async () => {
    bru({
      "a.bru": `${get("h/a")}docs {\n  Use huntersecret here.\n}\n`,
      "b.bru": 'headers {\n  a: "huntersecret"; more\n',
    });
    expect((await convert("in")).file).toContain("Use [removed] here.");
  });

  const PATH = "/home/alice/report.pdf";
  const data = (entry: object) => ({
    http: { url: "h/b", body: { data: [entry] } },
  });
  it.each<[string, Files]>([
    [
      "b.bru",
      {
        "b.bru": `body:multipart-form {\n  f: @file(a|${PATH}) @contentType(a/b)\n}`,
      },
    ],
    ["b.bru", { "b.bru": `body:file {\n  file: @file(${PATH})\n}` }],
    ["b.bru", { "b.bru": `auth:oauth1 {\n  private_key: @file(${PATH})\n}` }],
    ["b.bru", { "b.bru": `body:file {\n  file: @file(${PATH})\n` }],
    ["b.yml", { "b.yml": stringify(data({ name: "f", value: ["a", PATH] })) }],
    ["b.yml", { "b.yml": stringify(data({ filePath: PATH })) }],
    ["b.yml", { "b.yml": `value:\n  - "${PATH}"\nmistake: [` }],
    ["b.yml", { "b.yml": `value: "first\\r${PATH}"\nmistake: [` }],
    [
      "bruno.json",
      { "bruno.json": JSON.stringify({ certs: [{ certFilePath: PATH }] }) },
    ],
  ])("has the path of a file removed that is in %s: %j", async (_, files) => {
    const docs = `Use ${PATH} here.`;
    const isYaml = "b.yml" in files;
    bru({
      ...(isYaml
        ? {
            "opencollection.yml": "info: {name: a}",
            "a.yml": stringify(request("A", "h/a", {}, { docs })),
          }
        : { "a.bru": `${get("h/a")}docs {\n  ${docs}\n}\n` }),
      ...files,
    });
    const { file } = await convert("in");
    expect(file).toContain("Use [removed] here.");
  });

  it("is not written over, whichever of its files --out is", async () => {
    writeFiles(join(dir, "in"), { ...PETS_BRU, "my.yaml": "mine" });
    for (const path of [
      ...["bruno.json", "collection.bru", ".env", "upload.bru"],
      ...["environments/Local.bru", "Animals/folder.bru", "Animals/add.bru"],
    ]) {
      const { report } = await convert("in", "--out", `in/${path}`);
      expect(report.errors).toMatchObject([{ code: "output-is-input" }]);
      expect(readFileSync(join(dir, "in", path), "utf8")).toBe(PETS_BRU[path]);
    }
    symlinkSync(join(dir, "in/bruno.json"), join(dir, "link.json"));
    const linked = await cli("in", "--force", "--out", "link.json");
    expect(linked.err).toContain("--out is a file of the collection");
    // A file that is no part of the collection is replaced, with --force.
    expect((await cli("in", "--force", "--out", "in/my.yaml")).status).toBe(0);
    expect(readFileSync(join(dir, "in/my.yaml"), "utf8")).toMatch(/^openapi:/);
  });

  it("has one size limit for all its files", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [
        `${i}.bru`,
        `${get(`h/a${"b".repeat(i)}`)}docs {\n  ${"x".repeat(200)}\n}\n`,
      ]),
    );
    bru(files);
    const small = await convert("in", "--max-document-bytes", "1500");
    expect(small.report.errors).toMatchObject([{ code: "too-large" }]);
    expect((await convert("in")).report.operations).toBe(9);
  });

  it("may have an alias that refers to itself in one of its files", async () => {
    const cycle = "x: &x {self: *x}\n";
    const files = {
      "opencollection.yml": "info: {name: a}\n",
      "a.yml": stringify(
        request("A", "h/a", {}, { docs: "Use huntersecret here." }),
      ),
      "b.yml": `${cycle}token: huntersecret\n`,
      "environments/c.yml": cycle,
    };
    writeFiles(join(dir, "in"), files);
    const { report, file } = await convert("in");
    expect(report).toMatchObject({ operations: 1 });
    expect(file).toContain("Use [removed] here.");
    // Every request depends on this one.
    writeFiles(join(dir, "in"), { "opencollection.yml": cycle });
    expect((await convert("in")).report.errors).toMatchObject([
      { code: "parse-error" },
    ]);
  });

  it.each(["environments", "mocks"])(
    "is not read where it is ignored below %s",
    async (folder) => {
      const files = {
        "a.bru": get("h/a"),
        [`${folder}/old/big.bru`]: `vars {\n  a: ${"x".repeat(3000)}\n}\n`,
        [`${folder}/deep/${"d/".repeat(66)}a.bru`]: "",
        [`${folder}/one.bru`]: `vars {\n  a: ${"x".repeat(3000)}\n}\n`,
      };
      const code = async (ignore: string[]) => {
        bru({
          ...files,
          "bruno.json": JSON.stringify({ version: "1", name: "a", ignore }),
        });
        const { report } = await convert("in", "--max-document-bytes", "2000");
        return report.errors[0]?.code ?? report.operations;
      };
      const [old, deep, one] = ["old", "deep/", "one.bru"].map(
        (it) => `${folder}/${it}`,
      ) as [string, string, string];
      expect(await code([old, deep, one])).toBe(1);
      expect(await code([deep, one])).toBe("too-large");
      expect(await code([old, deep])).toBe("too-large");
      expect(await code([old, one])).toBe("limit-exceeded");
    },
  );

  it("is refused when folders are nested too deeply", async () => {
    bru({ [`${"d/".repeat(66)}a.bru`]: get("h/a") });
    expect((await convert("in")).report.errors).toMatchObject([
      { code: "limit-exceeded" },
    ]);
  });
});

describe("a request", () => {
  const converted = async (http: object, more: object = {}) => {
    save(
      collection([
        request("Good", "h/good"),
        request("Post", "h/a", { method: "POST", ...http }, more),
      ]),
    );
    const { report, calls } = await convert("in.yml");
    return { ...report, call: calls[1] };
  };

  it("sends the query of its URL, once", async () => {
    const params = [
      { name: "a b", value: "1", type: "query" },
      { name: "off", value: "1", type: "query", disabled: true },
    ];
    const url = "h/a?a%20b=1&only=2&off=3#c";
    const { call } = await converted({ url, params });
    expect(call?.parameters).toEqual(["query a b", "query only", "query off"]);
  });

  it("has the names of its query decoded once", async () => {
    const url = "h/a?a%2Bb=1&c%252Ed=2&e+f=3&g%2Bh=4";
    const params = [{ name: "g%2Bh", value: "4", type: "query" }];
    const { call } = await converted({ url, params });
    expect(call?.parameters.sort()).toEqual([
      ...["query a+b", "query c%2Ed", "query e f", "query g+h"],
    ]);
  });

  it("has its body read by its type", async () => {
    const of = async (body: unknown, more: object = {}) =>
      (await converted({ body, ...more })).call?.body;
    const json = { type: "json", data: '{"a": 1}' };
    const schema = { type: "object", properties: { a: { type: "number" } } };
    const expected = { "application/json": { schema } };
    expect(await of(json)).toEqual(expected);
    expect(
      await of([
        { title: "A", body: { type: "text", data: "a" } },
        { title: "B", selected: true, body: json },
      ]),
    ).toEqual(expected);
    const headers = [{ name: "content-type", value: "application/vnd.a+json" }];
    expect(await of(json, { headers })).toEqual({
      "application/vnd.a+json": { schema },
    });
    expect(await of({ type: "none" })).toBeUndefined();
    expect(await of(undefined)).toBeUndefined();
  });

  it.each([
    [{ body: { type: "xml", data: "<a/>" } }, "unsupported-body"],
    [{ body: { type: "text", data: '{"a": 1}' } }, "unsupported-body"],
    [{ body: { type: "new", data: "{}" } }, "unsupported-body"],
    [{ body: { type: "file", data: [] } }, "file-body"],
    [{ body: { type: "graphql", data: {} } }, "graphql-request"],
    [{ url: "" }, "no-url"],
  ])("is left out with %j", async (http, code) => {
    const { leftOut } = await converted(http);
    expect(leftOut?.map((it) => it.code)).toEqual([code]);
  });

  it("of GraphQL is left out, and a script file counted", async () => {
    save(
      collection([
        request("Good", "h/good"),
        { info: { name: "Q", type: "graphql" }, graphql: { url: "h/q" } },
        { type: "script", script: "a()" },
        { info: { name: "Page", type: "app" } },
      ]),
    );
    const { report } = await convert("in.yml");
    expect(report.leftOut?.map((it) => it.code)).toEqual(["graphql-request"]);
    expect(report.scripts).toBe(1);
  });

  it("may have a method of its own, or an old query block", async () => {
    bru({
      "a.bru": "http {\n  method: patch\n  url: h/a\n}\nquery {\n  b: 1\n}\n",
      "b.bru": "http {\n  method: PURGE\n  url: h/b\n}\n",
    });
    const { calls, report } = await convert("in");
    expect(calls).toMatchObject([
      { call: "patch /a", parameters: ["query b"] },
    ]);
    expect(report.leftOut?.map((it) => it.code)).toEqual([
      "unsupported-method",
    ]);
  });

  it.each([
    ["bearer", "token"],
    ["awsv4", "secretAccessKey"],
    ["oauth1", "consumerKey"],
    ["wsse", "password"],
    ["apikey", "value"],
    ["akamai-edgegrid", "clientToken"],
    ["new", "key"],
  ])("has a URL as its %s %s removed as a credential", async (type, name) => {
    const value = "https://secret.example/customer";
    const docs = `Use ${value} here`;
    const auth = { type, [name]: value };
    save(collection([request("A", "h/a", { auth }, { docs })]));
    expect((await convert("in.yml")).file).not.toContain("secret.example");
    bru({
      "a.bru": `get {\n  url: h/a\n  auth: ${type}\n}\nauth:${type} {\n  ${name}: ${value}\n}\ndocs {\n  ${docs}\n}\n`,
    });
    expect((await convert("in")).file).not.toContain("secret.example");
  });
});

it("--host takes a variable as Bruno writes it", async () => {
  save(
    collection([request("A", "{{ url }}/a"), request("B", "https://b.x/b")]),
  );
  expect((await convert("in.yml")).report.errors[0]?.code).toBe(
    "several-hosts",
  );
  for (const host of ["{{ url }}", "{{url}}"])
    expect((await convert("in.yml", "--host", host)).report.operations).toBe(1);
});

describe("the Bru language", () => {
  const pairs = (text: string) => parseBru(`a {\n${text}\n}`)[0]?.pairs;

  it.each([
    ["  a: b", [["a", "b"]]],
    [
      "  a:b:c  \n\n  d:",
      [
        ["a", "b:c"],
        ["d", ""],
      ],
    ],
    ['  ~"a \\"b\\": c": d', [['a "b": c', "d", "off"]]],
    [
      "  a: '''\n    b\n    c\n  '''\n  d: '''",
      [
        ["a", "b\nc"],
        ["d", "'''"],
      ],
    ],
    ["  a: [\n    b\n    c-d\n  ]", [["a", "b c-d"]]],
    ["  @x: b", [["@x", "b"]]],
    ["  @number\n  @description(plain)\n  a: 1", [["a", "1", "plain"]]],
    ['  @description("a\\n\\"b\\"")\n  a: 1', [["a", "1", 'a\n"b"']]],
    ["  @description('''\n    a\n    b\n  ''')\n  a: 1", [["a", "1", "a\nb"]]],
  ])("%j has the pairs %j", (text, expected) => {
    for (const written of [text, text.replaceAll("\n", "\r\n")])
      expect(
        pairs(written)?.map((it) => [
          it.name,
          it.value,
          ...(it.disabled ? ["off"] : []),
          ...(it.description === undefined ? [] : [it.description]),
        ]),
      ).toEqual(expected);
  });

  it("keeps a brace that does not start a line in the text", () => {
    expect(parseBru("body:json {\n  {\n    }\n  }\n}\ndocs {}\n")).toEqual([
      { name: "body:json", pairs: [], text: "{\n  }\n}" },
      { name: "docs", pairs: [], text: "" },
    ]);
  });

  it.each([
    "a",
    "a {",
    "a {\n  b\n}",
    "docs {\n  b",
    "a [b",
    "a {\n  b: [\n    c d\n  ]\n}",
    "a {\n  @b('c\n}",
    "a {\n  @b('c' d)\n  e: f\n}",
    "}",
  ])("%j is not in it", (text) => {
    expect(() => parseBru(text)).toThrow(BruSyntaxError);
  });

  it("is read in time in proportion to the length", () => {
    const start = performance.now();
    for (const piece of [
      "'''",
      "a: '''\n",
      "a: [\n",
      '"a',
      "@b(",
      "~",
      " ",
      "a: [\n]\n",
    ])
      for (const open of ["a {\n", "docs {\n", ""])
        try {
          parseBru(open + piece.repeat(200_000));
        } catch (error) {
          expect(error).toBeInstanceOf(BruSyntaxError);
        }
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});
