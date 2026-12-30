// `instant-mcp import postman` (specs/270-import-postman): what is written,
// what is refused, and that no value of the collection gets out.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { run } from "../src/cli/run.js";
import { loadOpenApiBytes } from "../src/openapi/index.js";
import {
  convertCollection,
  parseCollection,
  PostmanImportError,
} from "../src/postman/index.js";

const FIXTURE = new URL(
  "./fixtures/postman/pets.postman_collection.json",
  import.meta.url,
);
const SCHEMA =
  "https://schema.getpostman.com/json/collection/v2.1.0/collection.json";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "import-postman-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function cli(...args: string[]) {
  let out = "";
  let err = "";
  const status = await run(
    ["import", ...args],
    { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
    { cwd: dir, env: {} },
  );
  return { status, out, err };
}

function save(collection: unknown, name = "c.json"): string {
  writeFileSync(
    join(dir, name),
    typeof collection === "string" ? collection : JSON.stringify(collection),
  );
  return name;
}

const collection = (item: unknown[], more: object = {}) => ({
  info: { name: "Test", schema: SCHEMA },
  item,
  ...more,
});
const request = (name: string, url: unknown, more: object = {}) => ({
  name,
  request: { method: "GET", url, ...more },
});

/** Converts, and reads the result with the loader. */
function convert(item: unknown[], options: { hosts?: string[] } = {}) {
  const converted = convertCollection(
    parseCollection(JSON.stringify(collection(item))),
    options,
  );
  const bytes = new TextEncoder().encode(JSON.stringify(converted.document));
  const loaded = loadOpenApiBytes(bytes, "json");
  expect(loaded.warnings).toEqual([]);
  return { ...converted, loaded: loaded.operations };
}

const body = (raw: string, more: object = {}) => ({
  method: "POST",
  body: { mode: "raw", raw },
  ...more,
});

describe("the fixture with scripts, secrets and variables", () => {
  const import_ = () => {
    save(readFileSync(FIXTURE, "utf8"));
    return cli("postman", "c.json");
  };

  it("puts no secret in the file or on the terminal", async () => {
    const { status, out, err } = await import_();
    expect(err).toBe("");
    expect(status).toBe(0);
    const everything = readFileSync(join(dir, "openapi.yaml"), "utf8") + out;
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
      expect(everything).not.toContain(secret);
  });

  it("writes operations with made ids and inferred schemas", async () => {
    await import_();
    const document = parse(
      readFileSync(join(dir, "openapi.yaml"), "utf8"),
    ) as Record<string, unknown>;
    expect(document).not.toHaveProperty("servers");
    expect(document).not.toHaveProperty("components");
    expect(document["paths"]).toMatchObject({
      "/pets": {
        get: {
          operationId: "listPets",
          tags: ["Pets"],
          description: "Lists pets. Try it with [removed].",
          parameters: [
            {
              name: "limit",
              in: "query",
              description: "How many",
              "x-inferred": true,
              schema: { type: "number" },
            },
            { name: "adopted", in: "query", schema: { type: "boolean" } },
            { name: "page_token", in: "query", schema: { type: "string" } },
            { name: "X-Trace", in: "header", schema: { type: "string" } },
          ],
        },
        post: {
          operationId: "addAPet",
          requestBody: {
            "x-inferred": true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    name: { type: "string" },
                    age: {},
                    weight: { type: "number" },
                    tags: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          id: { type: "number" },
                          label: { type: "string" },
                        },
                      },
                    },
                    chip: {},
                  },
                },
              },
            },
          },
        },
      },
      "/pets/{petId}/{part_name}": {
        get: {
          parameters: [
            { name: "petId", required: true, description: "The pet's id" },
            { name: "part_name", required: true },
          ],
        },
      },
      "/hooks/{hooks_value}": {},
    });
  });

  it("says what was left out and what to check", async () => {
    const { out } = await import_();
    expect(out).toContain("Operations: 5");
    expect(out).toContain("Upload: its body is a multipart form");
    expect(out).toContain("the header X-Api-Key, which carries a credential");
    expect(out).toContain("the query parameter access_token, which");
    expect(out).toContain("the query parameter sig2, which");
    expect(out).toContain("2 script(s): none was run");
    expect(out).toContain("2 auth block(s)");
    expect(out).toContain("the form field password looks like a credential");
    expect(out).toContain("is now the parameter {hooks_value}");
    expect(out).toContain("The requests go to {{baseUrl}}.");
  });
});

describe("the command", () => {
  const good = collection([request("Get", "https://api.example.com/a")]);

  it("does not overwrite a file without --force", async () => {
    save(good);
    writeFileSync(join(dir, "openapi.yaml"), "mine");
    const refused = await cli("postman", "c.json");
    expect(refused.status).toBe(1);
    expect(refused.err).toContain("--force");
    expect(readFileSync(join(dir, "openapi.yaml"), "utf8")).toBe("mine");
    expect((await cli("postman", "c.json", "--force")).status).toBe(0);
    expect(readFileSync(join(dir, "openapi.yaml"), "utf8")).toContain("/a");
  });

  it("never replaces the collection, even with --force", async () => {
    save(good);
    const { status, err } = await cli(
      ...["postman", "c.json", "--out", "./c.json", "--force"],
    );
    expect(status).toBe(1);
    expect(err).toContain("--out is the collection itself");
  });

  it.each([
    ["a linked directory", "alias/c.json"],
    ["a link to it", "link.json"],
  ])("never replaces the collection through %s", async (_, out) => {
    mkdirSync(join(dir, "real"));
    save(good, "real/c.json");
    symlinkSync(join(dir, "real"), join(dir, "alias"), "junction");
    if (out === "link.json")
      symlinkSync(join(dir, "real/c.json"), join(dir, out));
    const before = readFileSync(join(dir, "real/c.json"), "utf8");
    const args = ["postman", "real/c.json", "--out", out, "--force"];
    const { status, err } = await cli(...args);
    expect(status).toBe(1);
    expect(err).toContain("--out is the collection itself");
    expect(readFileSync(join(dir, "real/c.json"), "utf8")).toBe(before);
  });

  it("writes JSON to a .json file, and init and validate accept it", async () => {
    save(good);
    expect((await cli("postman", "c.json", "-o", "api.json")).status).toBe(0);
    JSON.parse(readFileSync(join(dir, "api.json"), "utf8"));
    let err = "";
    const io = { stdout: () => {}, stderr: (t: string) => void (err += t) };
    const deps = { cwd: dir, env: {} };
    expect(await run(["init", "api.json"], io, deps)).toBe(1);
    expect(err).toContain("--base-url");
    const base = ["--base-url", "https://api.example.com"];
    expect(await run(["init", "api.json", ...base], io, deps)).toBe(0);
    const config = ["validate", "--config", join(dir, "instant-mcp.yaml")];
    expect(await run(config, io, deps)).toBe(0);
  });

  it.each([
    [["postman"], "<file> is required"],
    [["postman", ""], "<file> is required"],
    [[], "<format> is required"],
    [["wsdl", "c.json"], "<format> is required"],
    [["postman", "c.json", "--origin", "https://h"], "--origin is only used"],
    [["postman", "a", "b"], "unexpected argument"],
    [["postman", "c.json", "--out", ""], "--out must not be empty"],
    [["postman", "c.json", "--write"], "--write is not valid here"],
  ])("refuses the arguments %j", async (args, message) => {
    const { status, err } = await cli(...args);
    expect(status).toBe(2);
    expect(err).toContain(message);
  });

  it("does not quote a file it cannot read", async () => {
    save('{"token": "sk-very-secret" oops');
    const { status, err } = await cli("postman", "c.json");
    expect(status).toBe(1);
    expect(err).toBe("instant-mcp import: the file is not valid JSON\n");
    expect((await cli("postman", "none.json")).err).toContain("cannot read");
    const small = ["--max-document-bytes", "5"];
    expect((await cli("postman", "c.json", ...small)).err).toContain(
      "larger than 5 bytes",
    );
    const nowhere = ["--out", "no/dir/x.yaml"];
    save(good);
    expect((await cli("postman", "c.json", ...nowhere)).err).toContain(
      "cannot write",
    );
  });

  it("writes nothing when nothing can be imported", async () => {
    save(collection([request("Up", "{{u}}/a", { method: "COPY" })]));
    const { status, err } = await cli("postman", "c.json");
    expect(status).toBe(1);
    expect(err).toContain('no request can be imported: "Up": its method');
    expect(existsSync(join(dir, "openapi.yaml"))).toBe(false);
  });
});

describe("the format", () => {
  it.each([
    ["{}", "not-a-collection"],
    ["[1]", "not-a-collection"],
    ["nope", "parse-error"],
    [
      JSON.stringify({
        info: { schema: SCHEMA.replace("v2.1.0", "v2.0.0") },
        item: [],
      }),
      "unsupported-version",
    ],
    [JSON.stringify({ info: {}, item: [] }), "unsupported-version"],
  ])("refuses %s", (text, code) => {
    let caught: unknown;
    try {
      parseCollection(text);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PostmanImportError);
    expect((caught as PostmanImportError).code).toBe(code);
  });

  it("refuses an empty collection and folders without end", () => {
    expect(() => convert([])).toThrow("has no requests");
    let deep: object = request("a", "h/a");
    for (let i = 0; i < 100; i++) deep = { name: "f", item: [deep] };
    expect(() => convert([deep])).toThrow("nested deeper");
  });
});

describe("hosts", () => {
  const two = [
    request("A", "https://user:pw-1@api.example.com:8443/a?x=1#top"),
    request("B", { raw: "{{Auth}}/b", host: "{{Auth}}", path: "/b" }),
    request("C", { raw: "https://API.example.com:8443/c" }),
  ];

  it("refuses several until one is named, without a password", () => {
    expect(() => convert(two)).toThrow(
      "api.example.com:8443 (2), {{Auth}} (1). Name the one",
    );
    const one = convert(two, { hosts: ["api.example.com:8443"] });
    expect(one.loaded.map((op) => op.pathTemplate)).toEqual(["/a", "/c"]);
    expect(one.leftOut).toEqual([
      {
        request: "B",
        code: "other-host",
        reason: "it goes to another host, {{Auth}}",
      },
    ]);
    const both = { hosts: ["api.example.com:8443", "{{Auth}}"] };
    expect(convert(two, both).operations).toBe(3);
    expect(() => convert(two, { hosts: ["x"] })).toThrow("no request goes to");
  });
});

describe("host variables", () => {
  const cased = [
    request("Billing", "{{API}}/a"),
    request("Catalog", "{{api}}/b"),
    request("Prefix", "Eu.{{API}}/c"),
    request("Same prefix", "eu.{{API}}/d"),
  ];

  it("are told apart by case, and host names are not", () => {
    expect(() => convert(cased)).toThrow(
      "3 hosts, and a document describes one API: {{API}} (1), {{api}} (1), Eu.{{API}} (2)",
    );
    const paths = (host: string) =>
      convert(cased, { hosts: [host] }).loaded.map((op) => op.pathTemplate);
    expect(paths("{{API}}")).toEqual(["/a"]);
    expect(paths("{{api}}")).toEqual(["/b"]);
    expect(paths("EU.{{API}}")).toEqual(["/c", "/d"]);
    expect(() => paths("{{Api}}")).toThrow("no request goes to");
  });
});

describe("paths", () => {
  const paths = (...urls: string[]) =>
    convert(urls.map((url, i) => request(`r${i}`, `h${url}`))).loaded.map(
      (op) => op.pathTemplate,
    );

  it.each([
    ["/2/tweets/{{id}}.json", "/2/tweets/{id}.json"],
    ["/a/{id}/{{id}}", "/a/{id}/{id}"],
    ["/a/{{x y}}/{{x_y}}", "/a/{x_y}/{x_y_2}"],
    ["/a/{{$guid}}", "/a/{guid}"],
    ["/pets/12345", "/pets/{pets_value}"],
    ["/2010-04-01/calls", "/2010-04-01/calls"],
    ["/points/40.7,-73.8", "/points/{points_value}"],
    ["/a b/\ud800", "/a%20b/%EF%BF%BD"],
    ["/a/", "/a/"],
    ["", "/"],
    ["/u/6f9619ff-8b86-d011-b42d-00cf4fc964ff", "/u/{u_value}"],
  ])("%s is %s", (url, template) => {
    expect(paths(url)).toEqual([template]);
  });

  it("leaves out a dot segment and a second request for the same path", () => {
    const { leftOut } = convert([
      request("One", "h/a/{{x}}"),
      request("Two", "h/a/:y"),
      request("Up", "h/a/%2e./b"),
      request("None", undefined),
      { name: "No request" },
      "junk",
    ]);
    expect(leftOut.map(({ request: name }) => name)).toEqual([
      "Two",
      "Up",
      "None",
    ]);
  });

  it("points out a credential in the path", () => {
    const { check } = convert([request("Me", "h/bot{{token}}/getMe")]);
    expect(check[0]?.reason).toContain("the path parameter token looks like");
  });
});

describe("requests to one path", () => {
  const both = (first: string, second: string) => {
    const { document, loaded } = convert([
      request("One", `h${first}`),
      request("Two", `h${second}`, { method: "PATCH" }),
      request("Three", `h${second}`, { method: "DELETE" }),
    ]);
    return { paths: Object.keys(document["paths"] as object), loaded };
  };

  it("have one template, whatever each calls its variables", () => {
    const { document, check, loaded } = convert([
      request("One", "h/pets/:petId"),
      request(
        "Two",
        {
          host: "h",
          path: "/pets/:id",
          query: [{ key: "q" }],
          variable: [{ key: "id", description: "The pet" }],
        },
        { method: "PATCH" },
      ),
      request("Other", "h/pets/:id/toys"),
    ]);
    expect(document["paths"]).toMatchObject({
      "/pets/{petId}": {
        get: { operationId: "one", parameters: [{ name: "petId" }] },
        patch: {
          operationId: "two",
          parameters: [
            {
              name: "petId",
              in: "path",
              required: true,
              description: "The pet",
            },
            { name: "q", in: "query" },
          ],
        },
      },
      "/pets/{id}/toys": {},
    });
    expect(loaded).toHaveLength(3);
    expect(check).toEqual([
      {
        request: "Two",
        code: "path-parameters-renamed",
        reason:
          "its path parameters have the names another request to the same path gives them: id is petId",
      },
    ]);
  });

  it.each([
    // A name in two places says that they are equal; the other request does not.
    ["/a/:x/:x", "/a/:x/:y", "/a/{x}/{y}"],
    ["/a/:x/:x/:y", "/a/:x/:y/:y", "/a/{value_1}/{value_2}/{value_3}"],
    ["/a/:x/:x", "/a/:x/:x", "/a/{x}/{x}"],
  ])("%s and %s are %s", (first, second, template) => {
    const { paths, loaded } = both(first, second);
    expect(paths).toEqual([template]);
    expect(loaded).toHaveLength(3);
  });
});

describe("operation ids", () => {
  it("come from the name, or from method and path when it is shared", () => {
    const { loaded } = convert([
      request("GET all Pets' names", "h/a"),
      request("Same", "h/b"),
      request("Same", "h/c"),
      request("https://h/d?x", "h/d"),
      request("Größe", "h/e"),
      request("1st", "h/f"),
    ]);
    expect(loaded.map((op) => op.operationId)).toEqual([
      "getAllPetsNames",
      "get_b",
      "get_c",
      "get_d",
      "get_e",
      "get_f",
    ]);
  });
});

describe("parameters and bodies", () => {
  it("keeps names that are not credentials and drops those that cannot be used", () => {
    const { loaded, dropped, check } = convert([
      request("Q", "h/q?ids=1&ids=2&next_token=a&{{k}}=v&api_key=z&=&n=007", {
        header: "X-One: 1\nAuthorization: Bearer abc\nBad Name: 2\nHost: h\nX",
      }),
    ]);
    expect(loaded[0]?.parameters.map((p) => p.name)).toEqual([
      "ids",
      "next_token",
      "n",
      "X-One",
      "X",
    ]);
    expect(loaded[0]?.parameters[2]?.schema).toEqual({ type: "string" });
    expect(dropped).toHaveLength(4);
    expect(check[0]?.reason).toContain("ids is repeated");
  });

  it.each([
    ["XML", body("<a/>"), "not JSON"],
    [
      "typed text",
      body("{}", { header: [{ key: "Content-Type", value: "text/plain" }] }),
      "not JSON",
    ],
    ["GraphQL", { method: "POST", body: { mode: "graphql" } }, "--graphql"],
    ["a file", { method: "POST", body: { mode: "file" } }, "is a file"],
  ])("leaves out a request with %s", (_, more, reason) => {
    const { leftOut } = convert([
      request("Kept", "h/kept"),
      request("Gone", "h/gone", more),
    ]);
    expect(leftOut[0]?.reason).toContain(reason);
  });

  const schemaOf = (more: object) =>
    convert([request("B", "h/b", more)]).loaded[0]?.requestBody;

  it("reads a body as Postman lets one be written", () => {
    const text =
      '{ "u": "http://x/{{a}}\\"//", /* c */ "n": {{n}}, "m": [1, "a"], "e": [] } // end';
    expect(schemaOf(body(text))?.schema).toMatchObject({
      properties: {
        u: { type: "string" },
        n: {},
        m: { type: "array", items: {} },
        e: { type: "array", items: {} },
      },
    });
    const patch = {
      key: "Content-Type",
      value: "application/merge-patch+json",
    };
    expect(schemaOf(body("{}", { header: [patch] }))?.contentType).toBe(
      "application/merge-patch+json",
    );
  });

  it("accepts any JSON where the example says nothing", () => {
    const json = { options: { raw: { language: "json" } } };
    for (const raw of ["{ /* open", "{{ open", "{{body}}", '{"a":'])
      expect(
        schemaOf({ method: "POST", body: { mode: "raw", raw, ...json } }),
      ).toMatchObject({ schema: {}, contentType: "application/json" });
    expect(schemaOf(body(" "))).toBeUndefined();
    for (const mode of ["formdata", "urlencoded", "other"])
      expect(schemaOf({ method: "POST", body: { mode } })).toBeUndefined();
  });

  it("drops a body key that is a secret or a random id", () => {
    const { document, dropped } = convert([
      request("B", "h/b", body('{"AbCd1234EfGh5678":1,"ok":1,"secret":"x"}')),
    ]);
    expect(JSON.stringify(document)).not.toContain("AbCd1234");
    expect(dropped).toHaveLength(1);
  });

  it("reads a form written as text, and drops the body of a GET", () => {
    const form = { mode: "urlencoded", urlencoded: "a=1&b=x" };
    expect(schemaOf({ method: "POST", body: form })?.schema).toMatchObject({
      properties: { a: { type: "number" }, b: { type: "string" } },
    });
    expect(convert([request("G", "h/g", { body: form })]).dropped).toEqual([
      {
        request: "G",
        code: "read-request-body",
        reason: "the body of a GET request",
      },
    ]);
  });
});

describe("secrets in prose", () => {
  it("removes a Basic password given in clear, and leaves other words", () => {
    const value = `Basic ${Buffer.from("rex:p4ss").toString("base64")}`;
    const { document } = convert([
      request("Basic auth", "h/a", {
        header: [{ key: "Authorization", value }],
        description: {
          content: "Use rex and p4ss, not p4ssport. T-rex is ok.",
        },
      }),
    ]);
    expect(document["paths"]).toMatchObject({
      "/a": {
        get: {
          summary: "Basic auth",
          description: "Use rex and [removed], not p4ssport. T-rex is ok.",
        },
      },
    });
  });

  const key = "cobalt-forest-key";
  const post = (body: object) => ({ method: "POST", body });
  it.each<[string, unknown, object, object?]>([
    ["a string URL", `h/a?api_key=${key}`, {}],
    ["an encoded query", "h/a?api_key=cobalt%2Dforest%2Dkey", {}],
    ["a login in a URL", `https://ana:${key}@h/a`, {}],
    ["a raw URL", { raw: `h/a?token=${key}` }, {}],
    ["a structured host", { host: [`ana:${key}@h`], path: ["a"] }, {}],
    ["a query in a path", { host: "h", path: [`a?token=${key}`] }, {}],
    ["a string header", "h/a", { header: `X: 1\nX-Api-Key: ${key}` }],
    ["a cookie", "h/a", { header: `Cookie: a=b; sid=${key}` }],
    [
      "a Digest header",
      "h/a",
      {
        header: [{ key: "Authorization", value: `Digest nonce="${key}", a=1` }],
      },
    ],
    [
      "a string form",
      "h/a",
      post({ mode: "urlencoded", urlencoded: `password=${key}` }),
    ],
    ["a raw form", "h/a", post({ mode: "raw", raw: `{"token":"${key}"}` })],
    [
      "a structured query with an encoded name",
      { host: "h", path: "a", query: [{ key: "api%5Fkey", value: key }] },
      {},
    ],
    [
      "form fields with an encoded name",
      "h/a",
      post({
        mode: "urlencoded",
        urlencoded: [{ key: "access%5Ftoken", value: key }],
      }),
    ],
    ["a saved body", "h/a", {}, { body: `{"access_token":"${key}"}` }],
    ["a saved form", "h/a", {}, { body: `access_token=${key}&b=1` }],
    ["a saved header", "h/a", {}, { header: [`Set-Cookie: s=${key}; Path=/`] }],
    ["a saved cookie", "h/a", {}, { cookie: [{ name: "s", value: key }] }],
    ["a saved request", "h/a", {}, { originalRequest: `h/a?token=${key}` }],
  ])("collects a credential from %s", (_, url, more, response) => {
    const item = {
      ...request("A", url, { ...more, description: `Use ${key}.` }),
      ...(response !== undefined && { response: [response] }),
    };
    const { document, dropped, check } = convert([item]);
    expect(JSON.stringify([document, dropped, check])).not.toContain("cobalt");
    expect(JSON.stringify(document)).toContain("Use [removed].");
  });

  it("collects a credential from a URL saved in a variable or an auth block", () => {
    const { document } = convertCollection(
      parseCollection(
        JSON.stringify(
          collection(
            [request("A", "h/a", { description: "one-key two-key" })],
            {
              variable: [{ key: "base", value: "https://h/?api_key=one-key" }],
              auth: {
                type: "oauth2",
                oauth2: [{ key: "authUrl", value: "https://u:two-key@h/" }],
              },
            },
          ),
        ),
      ),
    );
    expect(JSON.stringify(document)).toContain('"[removed] [removed]"');
  });

  it("keeps a short credential out of paths and names, and leaves settings", () => {
    const { document, dropped } = convertCollection(
      parseCollection(
        JSON.stringify(
          collection(
            [
              request("A", "h/hooks/hunter/x?hunter=1"),
              request("B", "h/admin/pets", post({ mode: "raw", raw: "{}" })),
            ],
            {
              auth: {
                type: "oauth2",
                oauth2: [
                  { key: "accessToken", value: "hunter" },
                  { key: "scope", value: "pets" },
                  { key: "username", value: "admin" },
                ],
              },
            },
          ),
        ),
      ),
    );
    expect(JSON.stringify([document, dropped])).not.toContain("hunter");
    expect(Object.keys(document["paths"] as object)).toEqual([
      "/hooks/{hooks_value}/x",
      "/admin/pets",
    ]);
  });
});

describe("a secret that only shows once the text is tidied", () => {
  const token = (value: string) => ({
    auth: { type: "bearer", bearer: [{ key: "token", value }] },
  });
  const written = (item: unknown[], more: object) =>
    JSON.stringify(
      convertCollection(
        parseCollection(JSON.stringify(collection(item, more))),
      ),
    );

  it.each([
    ["a zero-width space", "hun\u200bter"],
    ["a tag character", "hun\u{e0041}ter"],
    ["a control character", "hun\u0007ter"],
    ["a byte order mark", "hun\ufeffter"],
  ])("is removed when the text has %s in it", (_, hidden) => {
    const text = written(
      [
        {
          name: `Folder ${hidden}`,
          item: [
            request(`Call ${hidden}`, {
              host: `${hidden}.example`,
              path: ["a", hidden, ":id"],
              query: [{ key: "q", description: hidden }],
              variable: [{ key: "id", description: hidden }],
            }),
          ],
        },
      ],
      {
        ...token("hunter"),
        info: {
          name: hidden,
          description: hidden,
          version: hidden,
          schema: SCHEMA,
        },
      },
    );
    expect(text).toContain("[removed]");
    expect(text.toLowerCase()).not.toContain("hunter");
    expect(decodeURIComponent(text)).not.toContain(hidden);
  });

  it("is removed when the saved value has the character", () => {
    for (const value of ["hun\u200bter", "Bearer hun\ufeffter"]) {
      const item = [
        request("Call hunter", "h/a", { description: "hun\u200bter" }),
      ];
      expect(written(item, token(value))).not.toContain("hunter");
    }
    const login = "https://hidden\u200buser:pw12@h/a";
    expect(
      written([request("A", login, { description: "hiddenuser" })], {}),
    ).not.toContain("hiddenuser");
  });

  it("is removed when single spaces, a name or an id put it together", () => {
    expect(
      written([request("Say ab  cd", "h/a")], token("ab cd")),
    ).not.toContain("ab cd");
    expect(
      written([request("A", "h/a/{{hun ter}}")], token("hun_ter")),
    ).not.toContain("hun_ter");
    expect(written([request("hun'ter", "h/a")], token("hunter"))).toContain(
      '"operationId":"get_a"',
    );
  });

  it("does not take a long id with a digit for a random one", () => {
    const { loaded } = convert([request("Get UTF8 Encoded Response", "h/a")]);
    expect(loaded[0]?.operationId).toBe("getUtf8EncodedResponse");
  });
});

describe("encoded names", () => {
  const names = (url: unknown, more: object = {}) => {
    const [op] = convert([request("A", url, more)]).loaded;
    return op?.parameters.map((p) => p.name);
  };

  it("decodes a query name, so that a call encodes it once", () => {
    const wanted = ["filter[name]", "a b", "100%"];
    expect(names("h/a?filter%5Bname%5D=Fido&a+b=1&100%=2")).toEqual(wanted);
    const query = ["filter%5Bname%5D", "a+b", "100%"].map((key) => ({ key }));
    expect(names({ host: "h", path: "a", query })).toEqual(wanted);
  });

  it("decodes a form written as text, and not one written as fields", () => {
    const form = (urlencoded: unknown) =>
      convert([
        request("A", "h/a", {
          method: "POST",
          body: { mode: "urlencoded", urlencoded },
        }),
      ]).loaded[0]?.requestBody?.schema;
    expect(form("a%5Bb%5D=12")).toMatchObject({
      properties: { "a[b]": { type: "number" } },
    });
    expect(form([{ key: "a%5B", value: "x" }])).toMatchObject({
      properties: { "a%5B": { type: "string" } },
    });
  });
});

describe("a custom Content-Type", () => {
  const typed = (value: string, more: object = {}) =>
    convert([
      request("Kept", "h/kept"),
      request("A", "h/a", {
        ...body("{}", { header: [{ key: "Content-Type", value }] }),
        ...more,
      }),
    ]);
  const auth = {
    type: "bearer",
    bearer: [{ key: "token", value: "cobalt-forest-key" }],
  };

  it("is copied without its parameters", () => {
    const { document, check, loaded } = typed(
      "application/custom+json; token=cobalt-forest-key",
    );
    expect(JSON.stringify([document, check])).not.toContain("cobalt");
    expect(loaded[0]?.requestBody?.contentType).toBe("application/custom+json");
    expect(check[0]?.reason).toContain("parameters of its Content-Type");
    expect(typed("application/a+json; charset=utf-8").check).toEqual([]);
  });

  it("leaves the request out when the type itself holds a credential", () => {
    const { document, leftOut } = typed("application/cobalt-forest-key+json", {
      auth,
    });
    expect(JSON.stringify([document, leftOut])).not.toContain("cobalt");
    expect(leftOut[0]?.reason).toContain("Content-Type holds what may be");
  });
});

// The default limit of 5 seconds is too close to what linear work takes on a
// busy CI machine with coverage.
describe("large collections", { timeout: 30_000 }, () => {
  const range = (n: number) => Array.from({ length: n }, (_, i) => i);

  // Each took time that grew with the square of the size: minutes here.
  it("infers a list of objects that share no property", () => {
    const raw = JSON.stringify(range(40_000).map((i) => ({ [`p${i}`]: i })));
    const root = parseCollection(
      JSON.stringify(collection([request("A", "h/a", body(raw))])),
    );
    const text = JSON.stringify(convertCollection(root).document);
    expect(text.includes('"p39999":{"type":"number"}')).toBe(true);
  });

  it("numbers path variables whose names are written the same", () => {
    const path = range(20_000).map((i) => `{{${"x".repeat(64)}-${i}}}`);
    const root = parseCollection(
      JSON.stringify(collection([request("A", { host: "h", path })])),
    );
    const [path0 = ""] = Object.keys(
      convertCollection(root).document["paths"] as object,
    );
    expect(path0.endsWith(`/{${"x".repeat(64)}_20000}`)).toBe(true);
  });

  it("looks for many values that start alike", () => {
    const variable = range(40_000).map((i) => ({
      key: `v${i}`,
      value: `https://h/${String(i).padStart(6, "0")}`,
    }));
    const description = "See https://h/x. ".repeat(20_000);
    const root = parseCollection(
      JSON.stringify(
        collection([request("A", "h/a", { description })], { variable }),
      ),
    );
    expect(convertCollection(root).operations).toBe(1);
  });

  it("looks for values of many lengths that start alike", () => {
    const variable = range(3000).map((i) => ({
      key: `v${i}`,
      value: `https://h/${"a".repeat(i + 1)}`,
    }));
    const description = "https://h/z ".repeat(40_000);
    const root = parseCollection(
      JSON.stringify(
        collection([request("A", "h/a", { description })], { variable }),
      ),
    );
    expect(convertCollection(root).operations).toBe(1);
  });

  // Large enough that comparing the whole value at every place takes longer
  // than the limit: at a third of this size that took only 5 seconds.
  it("looks for a long value in a text that almost holds it everywhere", () => {
    const value = `${"a".repeat(1_500_000)}b`;
    const root = parseCollection(
      JSON.stringify(
        collection(
          [request("A", "h/a", { description: "a".repeat(3_000_000) })],
          { variable: [{ key: "v", value }] },
        ),
      ),
    );
    expect(convertCollection(root).operations).toBe(1);
  });
});
