// `instant-mcp import postman --json` (specs/334-import-postman-json): one
// document that matches the schema, for a success and for each error, and no
// value of the collection in it.
import {
  existsSync,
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

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
const FIXTURE = read("./fixtures/postman/pets.postman_collection.json");
const DOCS = read("../docs/json-output.md");
const matchesSchema = new Ajv({
  strict: true,
  strictRequired: false,
  allowUnionTypes: true,
  allErrors: true,
}).compile(JSON.parse(read("../schema/cli-output.v1.schema.json")) as object);

interface Note {
  request: string;
  code: string;
  reason: string;
}
interface Result {
  ok: boolean;
  hosts?: unknown;
  leftOut?: Note[];
  dropped?: Note[];
  check?: Note[];
  warnings: { code: string; message: string }[];
  errors: { code: string; message: string; hosts?: unknown }[];
  [field: string]: unknown;
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "import-postman-json-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function cli(args: readonly string[]) {
  let out = "";
  let err = "";
  const status = await run(
    ["import", ...args],
    { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
    { cwd: dir, env: {} },
  );
  return { status, out, err };
}

/** Runs with --json, and checks what holds for every document. */
async function json(...args: string[]) {
  const { status, out, err } = await cli([...args, "--json"]);
  const doc = JSON.parse(out) as Result;
  matchesSchema(doc);
  expect(matchesSchema.errors ?? []).toEqual([]);
  expect(doc["command"]).toBe("import");
  expect(doc.ok).toBe(status === 0);
  expect(doc.ok).toBe(doc.errors.length === 0);
  for (const { message } of doc.errors) expect(err).toContain(message);
  return { status, out, err, doc };
}

const info = {
  name: "Test",
  schema:
    "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
};
const save = (content: unknown) =>
  writeFileSync(
    join(dir, "c.json"),
    typeof content === "string" ? content : JSON.stringify(content),
  );
const request = (name: string, url: unknown, more: object = {}) => ({
  name,
  request: { method: "GET", url, ...more },
});
const good = { info, item: [request("Get", "https://api.example.com/a")] };

describe("a success", () => {
  it("has what the text has, as fields, and none of the secrets", async () => {
    save(FIXTURE);
    const { status, out, err, doc } = await json("postman", "c.json");
    expect(err).toBe("");
    expect(status).toBe(0);
    expect(doc).toEqual({
      ok: true,
      command: "import",
      path: join(dir, "openapi.yaml"),
      api: { title: "Pets", version: "unversioned", format: "OpenAPI 3.1" },
      operations: 5,
      hosts: [{ host: "{{baseUrl}}", requests: 5 }],
      leftOut: [
        {
          request: "Upload",
          code: "multipart-body",
          reason: "its body is a multipart form, which cannot be sent",
        },
      ],
      dropped: ["sig2", "access_token", "X-Api-Key"].map(
        (name) =>
          expect.objectContaining({
            request: "List pets",
            code: "credential-parameter",
            reason: expect.stringContaining(` ${name}, which`) as string,
          }) as unknown,
      ),
      check: [
        expect.objectContaining({
          request: "Log in",
          code: "credential-in-body",
        }),
        expect.objectContaining({
          request: "Hook [removed]",
          code: "path-value-replaced",
        }),
      ],
      scripts: 2,
      authBlocks: 2,
      warnings: [],
      errors: [],
    });
    for (const secret of [
      "secret",
      "kennel-master-key-9",
      "internal-7",
      "trace-value-4",
      "ana-the-owner",
      "hunter",
      "/home/ana",
      "AbCd1234EfGh5678IjKl",
    ])
      expect(out).not.toContain(secret);
  });

  it("writes the file the command writes without --json", async () => {
    save(FIXTURE);
    await json("postman", "c.json");
    await cli(["postman", "c.json", "--out", "text.yaml"]);
    expect(readFileSync(join(dir, "openapi.yaml"), "utf8")).toBe(
      readFileSync(join(dir, "text.yaml"), "utf8"),
    );
  });

  it("keeps a name with a comma, a colon and a line break apart from the reason", async () => {
    save({
      info,
      item: [
        ...good.item,
        request("List, all: pets\nand owners", "https://api.example.com/a"),
        request("Copy, too", "https://api.example.com/b", { method: "COPY" }),
      ],
    });
    const { doc } = await json("postman", "c.json");
    expect(doc.leftOut).toEqual([
      {
        request: "List, all: pets and owners",
        code: "duplicate-request",
        reason: 'it has the method and path of "Get", which was imported',
      },
      {
        request: "Copy, too",
        code: "unsupported-method",
        reason: "its method is not one OpenAPI describes",
      },
    ]);
  });

  it("gives every reason a code that the documentation lists", async () => {
    const raw = (text: string, type?: string) => ({
      method: "POST",
      body: { mode: "raw", raw: text },
      ...(type !== undefined && {
        header: [{ key: "Content-Type", value: type }],
      }),
    });
    const mode = (name: string, content: unknown = [{ key: "f" }]) => ({
      method: "POST",
      body: { mode: name, [name]: content },
    });
    save({
      info,
      auth: {
        type: "bearer",
        bearer: [{ key: "token", value: "cobalt-forest-key" }],
      },
      item: [
        request("No URL", undefined),
        request("Other host", "other/a"),
        request("Method", "h/a", { method: "COPY" }),
        request("First", "h/a/:id"),
        request("Second", "h/a/:id"),
        request("Dots", "h/../a"),
        request("XML", "h/xml", raw("<a/>")),
        request("Multipart", "h/form", mode("formdata")),
        request("File", "h/file", mode("file")),
        request("GraphQL", "h/graphql", mode("graphql")),
        request(
          "Type",
          "h/type",
          raw("{}", "application/cobalt-forest-key+json"),
        ),
        request("Renamed", "h/a/:key", { method: "DELETE" }),
        request("Query", "h/q?api_key=x&{{name}}=1&n=1&n=2", {
          body: { mode: "raw", raw: "{}" },
        }),
        request("Path", "h/points/12345/{{token}}"),
        request("Body", "h/body", raw('{"password":"x"}')),
        request("Any", "h/any", raw("null", "application/a+json; v=1")),
      ],
    });
    const { out, doc } = await json("postman", "c.json", "--host", "h");
    const codes = (notes: Note[] = []) => notes.map((it) => it.code);
    expect(codes(doc.leftOut)).toEqual([
      "no-url",
      "other-host",
      "unsupported-method",
      "duplicate-request",
      "dot-segment",
      "unsupported-body",
      "multipart-body",
      "file-body",
      "graphql-request",
      "secret-content-type",
    ]);
    expect(codes(doc.dropped).sort()).toEqual([
      "credential-parameter",
      "read-request-body",
      "unusable-name",
    ]);
    expect(codes(doc.check).sort()).toEqual([
      "content-type-parameters",
      "credential-in-body",
      "credential-in-path",
      "path-parameters-renamed",
      "path-value-replaced",
      "repeated-name",
      "unknown-body-schema",
    ]);
    for (const code of [doc.leftOut, doc.dropped, doc.check].flatMap(codes))
      expect(DOCS).toContain(`\`${code}\``);
    expect(out).not.toContain("cobalt");
  });
});

describe("several hosts", () => {
  const item = [
    request("A", "https://ana:pw-secret-1@API.example.com:8443/a"),
    request("B", "{{Auth}}/b"),
    request("C", "https://api.example.com:8443/c"),
  ];

  it("are a list, and each is what --host takes", async () => {
    save({ info, item });
    const { status, out, doc } = await json("postman", "c.json");
    expect(status).toBe(1);
    expect(out).not.toContain("pw-secret-1");
    expect(readdirSync(dir)).toEqual(["c.json"]);
    const hosts = [
      { host: "API.example.com:8443", requests: 2 },
      { host: "{{Auth}}", requests: 1 },
    ];
    expect(doc.errors).toEqual([
      {
        code: "several-hosts",
        message: expect.stringContaining("2 hosts") as string,
        hosts,
      },
    ]);
    for (const entry of hosts) {
      const args = ["postman", "c.json", "--force", "--host", entry.host];
      const chosen = await json(...args);
      expect(chosen.doc.hosts).toEqual([entry]);
    }
    const unknown = await json("postman", "c.json", "--host", "x", "--force");
    expect(unknown.doc.errors).toEqual([
      expect.objectContaining({ code: "unknown-host", hosts }),
    ]);
  });

  it("are null where --host cannot name one, and a secret in one is not shown", async () => {
    save({
      info,
      item: [
        request("A", "/a"),
        request("B", "https://AbCd1234EfGh5678IjKl.example.com/b"),
        request("C", "a,b/c"),
        request("D", "h/d"),
      ],
    });
    const { out, doc } = await json("postman", "c.json");
    expect(doc.errors[0]?.hosts).toEqual([
      { host: null, requests: 1 },
      { host: null, requests: 1 },
      { host: null, requests: 1 },
      { host: "h", requests: 1 },
    ]);
    expect(out).not.toContain("AbCd1234");
  });
});

// The document that does not load takes seconds, more on a busy machine.
describe("a failure", { timeout: 30_000 }, () => {
  // Each schema is within the loader's limit, and all of them together are not.
  const lists = JSON.parse("[".repeat(8) + "1" + "]".repeat(8)) as unknown;
  const raw = JSON.stringify(
    Object.fromEntries(
      Array.from({ length: 1_000 }, (_, i) => [`p${i}`, lists]),
    ),
  );
  const many = Array.from({ length: 125 }, (_, i) =>
    request(`Wide ${i}`, `h/${"a".repeat(i + 1)}`, {
      method: "POST",
      body: { mode: "raw", raw },
    }),
  );
  let folders: object = request("a", "h/a");
  for (let i = 0; i < 100; i++) folders = { name: "f", item: [folders] };

  it.each<[string, unknown, string[], string]>([
    ["text that is not JSON", '{"t": "sk-secret" oops', [], "parse-error"],
    ["another JSON file", { openapi: "3.1.0" }, [], "not-a-collection"],
    [
      "an environment",
      {
        name: "Production",
        values: [{ key: "token", value: "sk-secret" }],
        _postman_variable_scope: "environment",
      },
      [],
      "postman-environment",
    ],
    [
      "format 2.0",
      {
        info: { ...info, schema: info.schema.replace("2.1", "2.0") },
        item: [],
      },
      [],
      "unsupported-version",
    ],
    [
      "format 1",
      { id: "1", name: "Old", order: [], requests: [{ url: "sk-secret" }] },
      [],
      "unsupported-version",
    ],
    ["no request", { info, item: [] }, [], "no-operations"],
    ["folders without end", { info, item: [folders] }, [], "limit-exceeded"],
    ["a large file", good, ["--max-document-bytes", "5"], "too-large"],
    [
      "a document that does not load",
      { info, item: many },
      ["--out", "big.json"],
      "converted-document-invalid",
    ],
    ["itself as the output", good, ["--out", "c.json"], "output-is-input"],
    ["no directory", good, ["--out", "no/x.yaml"], "write-failed"],
  ])("has a code for %s", async (_, content, args, code) => {
    save(content);
    const { status, out, doc } = await json("postman", "c.json", ...args);
    expect(status).toBe(1);
    expect(doc.errors.map((error) => error.code)).toEqual([code]);
    expect(DOCS).toContain(`\`${code}\``);
    expect(out).not.toContain("sk-secret");
    expect(readdirSync(dir)).toEqual(["c.json"]);
    // The words for a person are the same without --json, on stderr only.
    const text = await cli(["postman", "c.json", ...args]);
    expect(text).toEqual({
      status: 1,
      out: "",
      err: `instant-mcp import: ${doc.errors[0]?.message}\n`,
    });
  });

  it("has a code for a file that is not there, is none, or exists", async () => {
    const code = async (...args: string[]) =>
      (await json("postman", ...args)).doc.errors[0]?.code;
    expect(await code("none.json")).toBe("file-not-found");
    expect(await code(".")).toBe("not-a-file");
    save(good);
    writeFileSync(join(dir, "openapi.yaml"), "mine");
    expect(await code("c.json")).toBe("file-exists");
    expect(readFileSync(join(dir, "openapi.yaml"), "utf8")).toBe("mine");
  });

  it("lists every request when none can be used", async () => {
    const names = Array.from({ length: 7 }, (_, i) => `Copy ${i}`);
    save({
      info,
      item: names.map((name) => request(name, "h/a", { method: "COPY" })),
    });
    const { doc } = await json("postman", "c.json");
    expect(doc.errors[0]?.code).toBe("no-operations");
    expect(doc.leftOut?.map((it) => it.request)).toEqual(names);
    expect(existsSync(join(dir, "openapi.yaml"))).toBe(false);
  });

  it("is a document for wrong arguments too", async () => {
    const { status, doc } = await json("har", "c.json");
    expect(status).toBe(2);
    expect(doc.errors[0]?.code).toBe("usage");
  });
});
