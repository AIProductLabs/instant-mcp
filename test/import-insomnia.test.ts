// `instant-mcp import insomnia` (specs/319-more-imports): what is written,
// what is refused, and that no value of the export gets out.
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
import { parse, stringify } from "yaml";
import { run } from "../src/cli/run.js";
import { InsomniaImportError, parseInsomnia } from "../src/insomnia/index.js";
import { plain, templateArguments } from "../src/insomnia/template.js";
import { loadOpenApiBytes } from "../src/openapi/index.js";
import type { JsonObject } from "../src/openapi/refs.js";
import { convertCollection } from "../src/postman/index.js";

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
const V5 = read("./fixtures/insomnia/pets.v5.yaml");
const DOCS = read("../docs/json-output.md");
const matchesSchema = new Ajv({
  strict: true,
  strictRequired: false,
  allowUnionTypes: true,
}).compile(JSON.parse(read("../schema/cli-output.v1.schema.json")) as object);

/** The same collection as version 4 wrote it: a list, and other names. */
function asVersion4(source: string): string {
  const root = parse(source) as JsonObject;
  const resources: object[] = [];
  const types: Record<string, string> = {
    fld: "request_group",
    greq: "grpc_request",
    "ws-req": "websocket_request",
    req: "request",
  };
  const add = (parentId: string, nodes: JsonObject[]): void => {
    for (const { meta, children, scripts, ...node } of nodes) {
      const { id, description = "" } = meta as { id: string; description: "" };
      const { preRequest, afterResponse } = (scripts ?? {}) as JsonObject;
      resources.push({
        ...node,
        _id: id,
        _type: types[id.slice(0, id.lastIndexOf("_"))],
        parentId,
        description,
        preRequestScript: preRequest,
        afterResponseScript: afterResponse,
      });
      if (children !== undefined) add(id, children as JsonObject[]);
    }
  };
  add("wrk_1", root["collection"] as JsonObject[]);
  const { data, subEnvironments } = root["environments"] as JsonObject;
  resources.push(
    { _id: "env_1", _type: "environment", parentId: "wrk_1", data },
    ...(subEnvironments as object[]).map((it) => ({
      ...it,
      _type: "environment",
      parentId: "env_1",
    })),
    { ...(root["cookieJar"] as object), _id: "jar_1", _type: "cookie_jar" },
    {
      _id: "crt_1",
      _type: "client_certificate",
      ...(root["certificates"] as object[])[0],
    },
    {
      _id: "wsp_1",
      _type: "websocket_payload",
      parentId: "ws-req_1",
      value: "x",
    },
    {
      _id: "wrk_1",
      _type: "workspace",
      parentId: null,
      name: root["name"],
      description: (root["meta"] as JsonObject)["description"],
      headers: root["headers"],
      authentication: root["authentication"],
      preRequestScript: "a()",
    },
  );
  return JSON.stringify({ _type: "export", __export_format: 4, resources });
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "import-insomnia-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function cli(...args: string[]) {
  let out = "";
  let err = "";
  const status = await run(
    ["import", "insomnia", ...args],
    { stdout: (t) => void (out += t), stderr: (t) => void (err += t) },
    { cwd: dir, env: {} },
  );
  return { status, out, err };
}
const save = (content: string) => writeFileSync(join(dir, "in.yaml"), content);

const request = (name: string, url: string, more: object = {}) => ({
  name,
  url,
  method: "GET",
  meta: { id: "req_1" },
  ...more,
});
const collection = (items: object[], more: object = {}) =>
  JSON.stringify({
    type: "collection.insomnia.rest/5.0",
    name: "Test",
    collection: items,
    ...more,
  });

/** Converts, and reads the result with the loader. */
function convert(source: string) {
  const converted = convertCollection(parseInsomnia(source));
  const bytes = new TextEncoder().encode(JSON.stringify(converted.document));
  const loaded = loadOpenApiBytes(bytes, "json");
  expect(loaded.warnings).toEqual([]);
  const paths = converted.document["paths"] as Record<string, JsonObject>;
  const operations = Object.entries(paths).flatMap(([path, item]) =>
    Object.entries(item).map(([method, it]) => {
      const { parameters = [], requestBody } = it as {
        parameters?: { name: string; in: string }[];
        requestBody?: { content: object };
      };
      return {
        call: `${method} ${path}`,
        parameters: parameters.map((p) => `${p.in} ${p.name}`),
        body: requestBody?.content,
      };
    }),
  );
  return { ...converted, calls: operations };
}

describe.each([
  ["version 5", V5],
  ["version 5 as JSON", JSON.stringify(parse(V5))],
  ["version 4", asVersion4(V5)],
  ["version 4 as YAML", stringify(JSON.parse(asVersion4(V5)))],
])("the fixture with a secret in every place, %s", (_, source) => {
  const SECRET = /secret|url-user|confidential|\/home\/ana|AbCd1234/;

  it("puts none in the file, the text or the JSON", async () => {
    save(source);
    const text = await cli("in.yaml");
    expect(text.err).toBe("");
    expect(text.status).toBe(0);
    const file = readFileSync(join(dir, "openapi.yaml"), "utf8");
    expect(file + text.out).not.toMatch(SECRET);
    expect(file).toContain("Imported from an Insomnia export by instant-mcp.");
    expect(file).toContain("Pets of a kennel. The key is [removed].");
    expect(file + text.out).not.toMatch(/postman/i);
    expect(text.out).toContain("The requests go to {{host}}.");

    const { out } = await cli("in.yaml", "--json", "--force");
    expect(out).not.toMatch(SECRET);
    const doc = JSON.parse(out) as Record<string, unknown>;
    expect(matchesSchema(doc)).toBe(true);
    expect(doc).toMatchObject({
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
    expect(DOCS).toContain("`not-http`");
  });

  it("has the operations", () => {
    const { calls, document } = convert(source);
    expect(calls).toEqual([
      {
        call: "get /pets",
        parameters: [
          "query limit",
          "query tag",
          "header X-Trace",
          "header X-Workspace-Key",
        ],
        body: undefined,
      },
      {
        call: "post /pets/{petId}/{part_name}/{pets_value}",
        parameters: [
          "path petId",
          "path part_name",
          "path pets_value",
          "header X-Trace",
          "header X-Workspace-Key",
        ],
        body: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                name: { type: "string" },
                age: {},
                chip: { type: "string" },
                password: { type: "string" },
              },
            },
          },
        },
      },
      {
        call: "post /login",
        parameters: ["header X-Trace", "header X-Workspace-Key"],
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
    expect(document["paths"]).toMatchObject({
      "/pets": {
        get: {
          operationId: "listPets",
          tags: ["Animals"],
          description: "Lists pets. Try [removed] or [removed] or [removed].",
        },
      },
    });
  });
});

describe("the file", () => {
  it.each([
    ["nope: [", "parse-error"],
    ['{"token": "sk-secret" oops: [', "parse-error"],
    ["just text", "not-an-insomnia-export"],
    ["openapi: 3.1.0", "not-an-insomnia-export"],
    ["type: 5", "not-an-insomnia-export"],
    ["type: environment.insomnia.rest/5.0", "not-an-insomnia-export"],
    ["type: mcpClient.insomnia/5.0", "not-an-insomnia-export"],
    ["type: collection.insomnia.rest/6.0", "unsupported-version"],
    [
      "{_type: export, __export_format: 3, resources: []}",
      "unsupported-version",
    ],
  ])("%j is refused as %s", async (content, code) => {
    save(content);
    const { status, out } = await cli("in.yaml", "--json");
    expect(status).toBe(1);
    const doc = JSON.parse(out) as { errors: { code: string }[] };
    expect(doc.errors.map((it) => it.code)).toEqual([code]);
    expect(DOCS).toContain(`\`${code}\``);
    expect(out).not.toContain("sk-secret");
    expect(readdirSync(dir)).toEqual(["in.yaml"]);
  });

  it("is read in the flow style that Insomnia once wrote", () => {
    const { calls } = convert(
      "{_type: export, __export_format: 4, resources: [{_type: request, _id: req_1, url: 'h/a', body: {}}]}",
    );
    expect(calls.map((it) => it.call)).toEqual(["get /a"]);
  });

  it("is refused when it is too large in some way", () => {
    let folder: object = request("a", "h/a");
    for (let i = 0; i < 70; i++) folder = { name: "f", children: [folder] };
    const group = (id: number, parentId: number) => ({
      _type: "request_group",
      _id: `fld_${id}`,
      parentId: `fld_${parentId}`,
    });
    const resources = [
      group(1, 2),
      group(2, 1),
      { _type: "request", _id: "req_1", parentId: "fld_1", url: "h/a" },
    ];
    const headers = Array.from({ length: 201 }, (_, i) => ({
      name: `X-${i}`,
      value: "",
    }));
    for (const [source, message] of [
      [collection([folder]), "nested deeper"],
      [
        JSON.stringify({ _type: "export", __export_format: 4, resources }),
        "nested deeper",
      ],
      [collection([], { headers }), "more than 200 headers"],
      [
        collection(Array.from({ length: 5001 }, () => request("a", "h/a"))),
        "more than 5000 requests",
      ],
    ] as const) {
      expect(() => parseInsomnia(source)).toThrow(InsomniaImportError);
      expect(() => parseInsomnia(source)).toThrow(message);
    }
  });
});

describe("a template", () => {
  it.each([
    ["{{ _.base_url }}/a", "{{base_url}}/a"],
    ["{{base_url}}{{ _.a.b | upper }}", "{{base_url}}{{a.b}}"],
    [`{{ _['a b'] }}{{_["c"]}}`, "{{a b}}{{c}}"],
    ["{{ f('x-secret') }}{{ _.a ~ 'x' }}", "{{value}}{{value}}"],
    ["{% uuid 'v4' %}-{%- now %}{% %}", "{{uuid}}-{{now}}{{value}}"],
    ["a{# note #}b", "ab"],
    ["{{ a", "{{ a"],
    ["{% a", "{% a"],
    ["{}", "{}"],
  ])("%j is %j", (text, expected) => {
    expect(plain(text)).toBe(expected);
  });

  it("has its arguments looked for", () => {
    expect(templateArguments(`{% a 'b', "c" %}'d'{{ e('f') }}`)).toEqual([
      ...["b", "c", "f"],
    ]);
  });

  it("takes time in proportion to its length", () => {
    const start = performance.now();
    for (const open of ["{%", "{{", "{#", "{% '", "{{ _['"])
      plain(open.repeat(200_000));
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe("a request", () => {
  const post = (body: unknown, more: object = {}) =>
    collection([request("Post", "h/a", { method: "POST", body, ...more })]);

  it("takes the headers of its folders, the nearest first", () => {
    const header = (name: string, value: string, disabled = false) => ({
      ...{ name, value, disabled },
    });
    const { calls } = convert(
      collection(
        [
          {
            name: "Folder",
            headers: [header("X-B", "true"), header("X-C", "1")],
            children: [
              request("A", "h/a", {
                headers: [header("x-c", "", true), header("X-D", "")],
              }),
            ],
          },
          request("B", "h/b"),
        ],
        { headers: [header("X-A", "1"), header("x-b", "1")] },
      ),
    );
    expect(calls.map((it) => it.parameters)).toEqual([
      ["header X-D", "header X-B", "header X-C", "header X-A"],
      ["header X-A", "header x-b"],
    ]);
  });

  it("leaves out what is switched off, and still looks for its value", () => {
    const fields = (kind: string) => [
      { name: `${kind}_on`, value: "1" },
      { name: `${kind}_off`, value: `${kind}-off-secret-1`, disabled: true },
    ];
    const { calls, document } = convert(
      collection([
        request("Send query-off-secret-1 header-off-secret-1", "h/a", {
          method: "POST",
          meta: { id: "req_1", description: "As form-off-secret-1" },
          parameters: fields("query"),
          headers: [
            ...fields("header"),
            { name: "Content-Type", value: "text/plain", disabled: true },
          ],
          body: {
            mimeType: "application/x-www-form-urlencoded",
            params: fields("form"),
          },
        }),
      ]),
    );
    expect(calls[0]?.parameters).toEqual([
      "query query_on",
      "header header_on",
    ]);
    expect(calls[0]?.body).toEqual({
      "application/x-www-form-urlencoded": {
        schema: { type: "object", properties: { form_on: { type: "number" } } },
      },
    });
    expect(JSON.stringify(document)).not.toMatch(/off/);
  });

  it.each([
    ["hawk", "id"],
    ["hawk", "key"],
    ["bearer", "token"],
    ["basic", "username"],
    ["basic", "password"],
    ["apikey", "value"],
    ["oauth2", "clientSecret"],
    ["asap", "issuer"],
  ])("has a URL as its %s %s removed as a credential", (type, member) => {
    const value = "https://secret.example/customer";
    const { document } = convert(
      collection([
        request("A", "h/a", {
          meta: { id: "req_1", description: `Use ${value} here` },
          authentication: { type, [member]: value },
        }),
      ]),
    );
    expect(JSON.stringify(document)).not.toContain("secret.example");
  });

  it("keeps the address of a sign-in, without the login in it", () => {
    const names = ["accessTokenUrl", "authorizationUrl", "redirectUrl"];
    for (const member of [...names, "callback", "audience"]) {
      const { document } = convert(
        collection([
          request("A", "h/oauth/token", {
            meta: { id: "req_1", description: "At id.example with pw-secret" },
            authentication: {
              type: "oauth2",
              [member]: "https://ana:pw-secret@id.example/oauth/token",
            },
          }),
        ]),
      );
      const text = JSON.stringify(document);
      expect(text).toContain("At id.example with [removed]");
      expect(text).toContain("/oauth/token");
    }
  });

  it("has its body read by its type", () => {
    const json = { "application/json": { schema: {} } };
    const of = (body: unknown, more?: object) =>
      convert(post(body, more)).calls[0]?.body;
    expect(of({ mimeType: "application/json", text: "{{ _.all }}" })).toEqual(
      json,
    );
    expect(of('{"a": 1}')).toMatchObject({
      "application/json": { schema: { properties: { a: { type: "number" } } } },
    });
    expect(
      of({ mimeType: "application/x-www-form-urlencoded", text: "a=1" }),
    ).toMatchObject({ "application/x-www-form-urlencoded": {} });
    expect(of({})).toBeUndefined();
    expect(of({ mimeType: "", text: "" })).toBeUndefined();
    expect(of(undefined)).toBeUndefined();
  });

  it.each([
    [{ mimeType: "application/graphql", text: "{}" }, "graphql-request"],
    [{ mimeType: "application/octet-stream", fileName: "a" }, "file-body"],
    [{ mimeType: "application/xml", text: "<a/>" }, "unsupported-body"],
  ])("is left out with the body %j", (body, code) => {
    const { leftOut } = convertCollection(
      parseInsomnia(
        collection([
          request("Good", "h/b"),
          request("Post", "h/a", { method: "POST", body }),
          { name: "Empty", url: "" },
          { name: "Listen", url: "h/s", eventListeners: [] },
        ]),
      ),
    );
    expect(leftOut.map((it) => it.code)).toEqual([code, "no-url", "not-http"]);
  });

  it("counts only a sign-in that is on", () => {
    const { authBlocks } = convert(
      collection(
        [
          { type: "none" },
          {},
          { type: "basic", disabled: true },
          { username: "ana" },
          { type: "bearer", token: 12345678 },
        ].map((authentication, i) =>
          request(`R${i}`, `h/${"a".repeat(i + 1)}`, { authentication }),
        ),
      ),
    );
    expect(authBlocks).toBe(2);
  });
});

describe("--host", () => {
  it("takes a variable as Insomnia writes it", async () => {
    save(
      collection([
        request("A", "{{ _.base_url }}/a"),
        request("B", "https://b.example.com/b"),
      ]),
    );
    const several = await cli("in.yaml");
    expect(several.status).toBe(1);
    expect(several.err).toContain("{{base_url}} (1), b.example.com (1)");
    for (const host of ["{{ _.base_url }}", "{{base_url}}"]) {
      const args = ["in.yaml", "--force", "--host", host];
      const { status, out } = await cli(...args);
      expect(status).toBe(0);
      expect(out).toContain("The requests go to {{base_url}}.");
    }
  });
});
