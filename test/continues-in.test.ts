// `operations.<id>.continuesIn` (specs/313-finish-later): the answer of a
// start names the next call. Against a local API that counts what it gets.
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { responsePathWarnings } from "../src/cli/response-check.js";
import { ConfigError, parseConfig } from "../src/config/index.js";
import type { ExecutionLogEntry } from "../src/executor/index.js";
import { createRuntime } from "../src/index.js";
import { matchPath } from "../src/openapi/address.js";
import type { ApiDescription } from "../src/openapi/index.js";
import { startServer, type TestServer } from "./executor/helpers.js";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

const load = (text: string, env: Record<string, string> = {}) =>
  parseConfig(parse(text), { source: "/x/instant-mcp.yaml", env });

interface Doc {
  /** The `continuesIn` section, on one line. */
  next?: string;
  /** More lines of the start's entry. */
  start?: string[];
  /** The path of the status operation, and its inputs. */
  path?: string;
  inputs?: string;
  /** More lines of the status operation's entry. */
  status?: string[];
  /** More lines at the root. */
  root?: string[];
  http?: string;
}

const doc = (d: Doc = {}, origin = "https://api.example.com") => `
version: 1
api: { baseUrl: "${origin}/v1" }
http: { allowPrivateNetwork: true${d.http ?? ""} }
operations:
  createExport:
    allowWrite: true
    description: Start an export.
    request: { method: POST, path: /exports, inputs: { project: { type: string, optional: true } }, query: { project: "{project}" } }
    continuesIn: ${d.next ?? "{ operation: getExport, arguments: { exportId: { json: id } } }"}
${(d.start ?? []).map((line) => `    ${line}`).join("\n")}
  getExport:
    description: The state of an export.
    request: { method: GET, path: "${d.path ?? "/exports/{exportId}"}", ${d.inputs ?? "inputs: { exportId: { type: string } }"} }
${(d.status ?? []).map((line) => `    ${line}`).join("\n")}
${(d.root ?? []).join("\n")}
`;

interface Reply {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
  hold?: boolean;
}

async function setup(
  reply: Reply | ((origin: string) => Reply),
  d: Doc = {},
  env: Record<string, string> = {},
) {
  const upstream: TestServer = await startServer((req, res) => {
    const start = req.method === "POST";
    const { status, body, headers, hold } = start
      ? typeof reply === "function"
        ? reply(upstream.origin)
        : reply
      : { body: '{"status":"succeeded"}' };
    if (hold === true) return;
    res.writeHead(status ?? 202, {
      "content-type": "application/json",
      ...headers,
    });
    res.end(body ?? "{}");
  });
  cleanup.push(() => upstream.close());
  const entries: ExecutionLogEntry[] = [];
  const runtime = await createRuntime(load(doc(d, upstream.origin), env), {
    env,
    logger: { log: (entry) => entries.push(entry) },
  });
  const start = async (args: Record<string, unknown> = {}) => {
    const result = await runtime.callTool("createExport", args);
    return { ...result, note: result.body.split("\n\n").at(-1) ?? "" };
  };
  return { upstream, runtime, entries, start };
}

/** The tool and the arguments a note names. */
function callIn(note: string): { tool: string; args: Record<string, unknown> } {
  const [, tool = "", args = ""] =
    /Call (\S+) with (\{.*\}): it /.exec(note) ?? [];
  if (tool === "") throw new Error(`no call in ${note}`);
  return { tool, args: JSON.parse(args) as Record<string, unknown> };
}

const AGAIN =
  "The work may go on after this answer. Do not call createExport again for it";
const noCall = (problem: string) =>
  `[${AGAIN}, also not to find out how it stands. The next call is getExport, but its argument "exportId" ${problem}.]`;
const MISSING = noCall("was not found in the answer");
const UNUSABLE = noCall("has a value in the answer that cannot be used");
const INEXACT = noCall(
  "is a number that cannot be repeated here exactly, so take it from the answer",
);

const ADDRESS = "{ operation: getExport, address: { header: Location } }";

describe("the answer of a start", () => {
  it("is returned at once, with the next call after it, and sent once", async () => {
    const { start, upstream, entries } = await setup(
      { body: '{"id":"42","status":"queued"}' },
      { status: ["wait: { state: status, finished: [succeeded] }"] },
    );
    const result = await start();
    expect(result).toMatchObject({ ok: true, status: 202 });
    expect(result.body).toBe(
      `{"id":"42","status":"queued"}\n\n[${AGAIN}. Call getExport with {"exportId":"42"}: it waits up to 45 seconds for the end.]`,
    );
    expect(upstream.requests.map((r) => r.method)).toEqual(["POST"]);
    expect(entries).toMatchObject([{ outcome: "ok", status: 202 }]);
  });

  it("names a call that works", async () => {
    const { start, runtime, upstream } = await setup({ body: '{"id":"a b"}' });
    const { note } = await start();
    expect(note).toContain("it says how the work stands");
    const { tool, args } = callIn(note);
    expect((await runtime.callTool(tool, args)).ok).toBe(true);
    expect(upstream.requests.map((r) => r.url)).toEqual([
      "/v1/exports",
      "/v1/exports/a%20b",
    ]);
  });

  it.each([
    ["getExport is searched", "", "call_operation"],
    ["getExport is a tool of its own", ", direct: [getExport]", "getExport"],
  ])("with tools.mode: search, when %s", async (_name, direct, named) => {
    const { start, runtime, upstream } = await setup(
      { body: '{"id":"42"}' },
      { root: [`tools: { mode: search${direct} }`] },
    );
    const { tool, args } = callIn((await start()).note);
    expect(tool).toBe(named);
    if (named === "call_operation")
      expect(args).toEqual({
        operation: "getExport",
        arguments: { exportId: "42" },
      });
    expect((await runtime.callTool(tool, args)).ok).toBe(true);
    expect(upstream.requests.at(-1)?.url).toBe("/v1/exports/42");
  });

  it("names call_operation when an argument was not found", async () => {
    const { start } = await setup({}, { root: ["tools: { mode: search }"] });
    expect((await start()).note).toContain(
      "The next call is getExport, through call_operation, but its argument",
    );
  });

  it("uses the names the operator gave the tools", async () => {
    const { start } = await setup(
      { body: '{"id":"42"}' },
      { status: ["name: export_state"] },
    );
    expect((await start()).note).toContain(
      'Call export_state with {"exportId"',
    );
  });

  it("reads the field before select, and shapes the answer", async () => {
    const { start } = await setup(
      { body: '{"id":"42","status":"queued"}' },
      { start: ["response: { select: [status] }"] },
    );
    const result = await start();
    expect(result.body).toMatch(/^\{"status":"queued"\}\n\n\[response shaped/);
    expect(callIn(result.note).args).toEqual({ exportId: "42" });
  });

  it("does not depend on the status of a success, and says nothing after an error", async () => {
    const ok = await setup({ status: 200, body: '{"id":"42"}' });
    expect((await ok.start()).note).toContain("Call getExport");
    const failed = await setup({ status: 500, body: '{"id":"42"}' });
    expect((await failed.start()).body).toBe('{"id":"42"}');
  });

  it("says that the work may have started when no answer came in time", async () => {
    const { start, upstream } = await setup(
      { hold: true },
      { http: ", timeoutMs: 200" },
    );
    expect(await start()).toMatchObject({
      ok: false,
      errorCode: "timeout",
      body: "no complete response within 200 ms. The work may have started all the same: do not call createExport again just to find out",
    });
    expect(upstream.requests).toHaveLength(1);
  });
});

describe("where an argument is", () => {
  const from = (source: string) =>
    `{ operation: getExport, arguments: { exportId: ${source} } }`;

  it.each([
    ["a field", "{ json: job.id }", { body: '{"job":{"id":"7"}}' }],
    ["a header", "{ header: X-Job }", { headers: { "x-job": "7" } }],
    ["an argument of the start", "{ argument: project }", {}],
  ] as [string, string, Reply][])("%s", async (_name, source, reply) => {
    const { start } = await setup(reply, { next: from(source) });
    expect(callIn((await start({ project: "7" })).note).args).toEqual({
      exportId: "7",
    });
  });

  it("a field of XML", async () => {
    const { start } = await setup(
      {
        body: "<job><id>7</id></job>",
        headers: { "content-type": "application/xml" },
      },
      {
        next: from("{ json: job.id }"),
        start: ["response: { xmlToJson: true }"],
      },
    );
    expect(callIn((await start()).note).args).toEqual({ exportId: "7" });
  });

  it.each([
    ["{ json: id }", { body: "{}" }],
    ["{ json: id }", { body: '{"id":null}' }],
    ["{ json: id }", { body: "not JSON" }],
    ["{ json: id }", { body: "[1]" }],
    ["{ header: X-Job }", {}],
    ["{ argument: project }", {}],
  ] as [string, Reply][])("not there: %s in %j", async (source, reply) => {
    const { start } = await setup(reply, { next: from(source) });
    expect((await start()).note).toBe(MISSING);
  });

  it("leaves out an optional argument that the start was not given", async () => {
    const { start } = await setup(
      { body: '{"id":"42"}' },
      {
        next: "{ operation: getExport, arguments: { exportId: { json: id }, project: { argument: project } } }",
        inputs:
          'inputs: { exportId: { type: string }, project: { type: string, optional: true } }, query: { project: "{project}" }',
      },
    );
    expect(callIn((await start()).note).args).toEqual({ exportId: "42" });
    expect(callIn((await start({ project: "p" })).note).args).toEqual({
      exportId: "42",
      project: "p",
    });
  });
});

describe("an address", () => {
  it.each([
    ["absolute", (o: string) => `${o}/v1/exports/42`, "42"],
    ["a path", () => "/v1/exports/42", "42"],
    ["relative", () => "exports/42", "42"],
    ["with a query and a fragment", () => "/v1/exports/42?x=..#../y", "42"],
    ["with an escape", () => "/v1/exports/a%20b", "a b"],
  ])("%s", async (_name, address, id) => {
    const { start, upstream } = await setup(
      (origin) => ({ headers: { location: address(origin) } }),
      { next: ADDRESS },
    );
    expect(callIn((await start()).note).args).toEqual({ exportId: id });
    expect(upstream.requests).toHaveLength(1);
  });

  it("in a field, with a query parameter the operation has", async () => {
    const { start } = await setup(
      { body: '{"links":{"self":"/v1/exports/42?view=full&other=1"}}' },
      {
        next: "{ operation: getExport, address: { json: links.self } }",
        inputs:
          'inputs: { exportId: { type: string }, view: { type: string, optional: true } }, query: { view: "{view}" }',
      },
    );
    expect(callIn((await start()).note).args).toEqual({
      exportId: "42",
      view: "full",
    });
  });

  it("beside arguments, which win", async () => {
    const { start } = await setup(
      { body: '{"id":"7"}', headers: { location: "/v1/exports/42/p" } },
      {
        next: "{ operation: getExport, arguments: { exportId: { json: id } }, address: { header: Location } }",
        path: "/exports/{exportId}/{part}",
        inputs:
          "inputs: { exportId: { type: string }, part: { type: string } }",
      },
    );
    expect(callIn((await start()).note).args).toEqual({
      exportId: "7",
      part: "p",
    });
  });

  // Another server that would count a request, were one sent.
  it.each([
    ["another origin", (_o: string, other: string) => `${other}/v1/exports/42`],
    [
      "another origin, without a scheme",
      (_o: string, other: string) => `${other.slice(5)}/v1/exports/42`,
    ],
    [
      "another scheme",
      (o: string) => `${o.replace("http:", "https:")}/v1/exports/42`,
    ],
    ["a scheme without a host", () => "javascript:/v1/exports/42"],
    [
      "user info before another host",
      (o: string, other: string) =>
        `http://${o.slice(7)}@${other.slice(7)}/v1/exports/42`,
    ],
    [
      "user info",
      (o: string) => `http://user:pass@${o.slice(7)}/v1/exports/42`,
    ],
    ["..", () => "/v1/x/../exports/42"],
    [".. out of the base path", () => "/v1/../v1/exports/42"],
    ["%2e%2e", () => "/v1/x/%2e%2e/exports/42"],
    ["%2E.", () => "/v1/x/%2E./exports/42"],
    ["a backslash", () => "/v1\\exports/42"],
    ["another path", () => "/v1/reports/42"],
    ["a longer path", () => "/v1/exports/42/files"],
    ["a path outside the base path", () => "/v2/exports/42"],
    ["a base path that only begins the same", () => "/v11/exports/42"],
    ["no id", () => "/v1/exports/"],
    ["a space", () => "/v1/exports/4 2"],
    ["nothing", () => ""],
    ["no URL", () => "http://["],
  ])(
    "with %s gives no argument and is not requested",
    async (_name, address) => {
      const other = await startServer((_req, res) => res.end("{}"));
      cleanup.push(() => other.close());
      const { start, upstream } = await setup(
        (origin) => ({
          body: JSON.stringify({ link: address(origin, other.origin) }),
        }),
        { next: "{ operation: getExport, address: { json: link } }" },
      );
      expect((await start()).note).toBe(MISSING);
      expect(upstream.requests).toHaveLength(1);
      expect(other.requests).toHaveLength(0);
    },
  );

  it.each(["a%2Fb", "%252e%252e", "a%0Ab", "%ff"])(
    "with the id %s, which cannot be sent",
    async (id) => {
      const { start } = await setup(
        { headers: { location: `/v1/exports/${id}` } },
        { next: ADDRESS },
      );
      expect((await start()).note).toBe(UNUSABLE);
    },
  );

  it("with a query parameter given twice", async () => {
    const { start } = await setup(
      { headers: { location: "/v1/state?exportId=1&exportId=2" } },
      {
        next: ADDRESS,
        path: "/state",
        inputs:
          'inputs: { exportId: { type: string } }, query: { exportId: "{exportId}" }',
      },
    );
    expect((await start()).note).toBe(UNUSABLE);
  });
});

it("compares a path with a template", () => {
  const match = (template: string, path: string) => {
    const found = matchPath(template, path);
    return found && Object.fromEntries(found);
  };
  expect(match("/a/{x}.json", "/a/1.json")).toEqual({ x: "1" });
  expect(match("/a/{x}.json", "/a/.json")).toBeUndefined();
  expect(match("/a/{x}/", "/a/1/")).toEqual({ x: "1" });
  expect(match("/a/{x}/", "/a/1")).toBeUndefined();
  expect(match("/a/{x/y}", "/a/1")).toEqual({ "x/y": "1" });
  expect(match("/{x}/{x}", "/1/1")).toEqual({ x: "1" });
  expect(match("/{x}/{x}", "/1/2")).toBeUndefined();
  expect(match("/{x}-{y}", "/1-2")).toBeUndefined();
  expect(match("/", "/")).toEqual({});
});

describe("an id is untrusted text", () => {
  const id = (value: string) => ({ body: `{"id":${value}}` });
  const INTEGER = "inputs: { exportId: { type: integer } }";

  it.each([
    [
      "200 characters",
      JSON.stringify("x".repeat(200)),
      undefined,
      "x".repeat(200),
    ],
    ["quotes, written as JSON", '"a\\"}]b"', undefined, 'a"}]b'],
    ["a number for a text", "42", undefined, "42"],
    ["a number for a number", "42", INTEGER, 42],
    ["a text for a number", '"42"', INTEGER, 42],
    ["the largest exact number", "9007199254740991", INTEGER, 9007199254740991],
    [
      "a long number in a text",
      '"12345678901234567890"',
      undefined,
      "12345678901234567890",
    ],
  ])("%s", async (_name, value, inputs, expected) => {
    const { start } = await setup(id(value), inputs ? { inputs } : {});
    expect(callIn((await start()).note).args).toEqual({ exportId: expected });
  });

  it.each([
    ["too long", JSON.stringify("x".repeat(201)), undefined],
    ["a line break", '"a\\nb"', undefined],
    ["U+2028", '"a\\u2028b"', undefined],
    ["a zero-width space", '"a\\u200bb"', undefined],
    ["text that runs backwards", '"a\\u202eb"', undefined],
    ["tag characters", '"a\\udb40\\udc41"', undefined],
    ["a variation selector", '"a\\ufe01"', undefined],
    ["half a pair", '"a\\ud800"', undefined],
    ["empty", '""', undefined],
    ["a path", '"../users"', undefined],
    ["an object", '{"a":1}', undefined],
    ["true", "true", undefined],
    ["not valid for the argument", '"abc"', INTEGER],
    ["a number written another way", '"0x2a"', INTEGER],
  ])("%s is not in the note", async (_name, value, inputs) => {
    const { start } = await setup(id(value), inputs ? { inputs } : {});
    expect((await start()).note).toBe(UNUSABLE);
  });

  it.each([
    ["12345678901234567890", undefined],
    ["12345678901234567890", INTEGER],
    ["9007199254740992", INTEGER],
    ['"12345678901234567890"', INTEGER],
    ['"9007199254740992"', INTEGER],
  ])(
    "the number %s is not changed and not in the note",
    async (value, inputs) => {
      const { start } = await setup(id(value), inputs ? { inputs } : {});
      const result = await start();
      expect(result.note).toBe(INEXACT);
      expect(result.body).toContain(`{"id":${value}}`);
    },
  );

  it("the credential is not in the note", async () => {
    const env = { KEY: "s3cret/key" };
    const { start } = await setup(
      id('"x-s3cret%2Fkey"'),
      { root: ["credentials: { type: header, header: X-Key, env: KEY }"] },
      env,
    );
    const result = await start();
    expect(result.note).toBe(UNUSABLE);
    expect(result.body).not.toContain("s3cret");
  });
});

describe("what is refused", () => {
  const issuesOf = (d: Doc) => {
    try {
      load(doc(d), { KEY: "k" });
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      return (error as ConfigError).issues;
    }
    throw new Error("expected ConfigError");
  };

  it.each([
    [{ next: "getExport" }, "", "must be a mapping with operation"],
    [{ next: "{ operation: gone }" }, ".operation", "listed under operations"],
    [
      { next: "{ operation: createExport }" },
      ".operation",
      "another operation",
    ],
    [
      { next: "{ operation: getExport, arguments: { exportId: {} } }" },
      ".arguments.exportId",
      "must have one of json, header and argument",
    ],
    [
      {
        next: "{ operation: getExport, arguments: { exportId: { json: a, argument: b } } }",
      },
      ".arguments.exportId",
      "must have one of",
    ],
    [
      { next: "{ operation: getExport, address: { argument: a } }" },
      ".address",
      "",
    ],
    [
      { next: "{ operation: getExport, address: { json: 'a[]' } }" },
      ".address.json",
      "without '[]'",
    ],
    [
      { next: "{ operation: getExport, address: { header: Set-Cookie } }" },
      ".address.header",
      "carries a credential",
    ],
    [
      {
        next: "{ operation: getExport, address: { header: x-key } }",
        root: ["credentials: { type: header, header: X-Key, env: KEY }"],
      },
      ".address.header",
      "which carries the credential",
    ],
    [{ start: ["wait: { runningStatus: [202] }"] }, "", "together with wait"],
    [{ start: ["response: { stream: {} }"] }, "", "response.stream"],
  ] as [Doc, string, string][])("%j", (d, path, message) => {
    const issue = issuesOf(d).find(
      (one) => one.path === `operations.createExport.continuesIn${path}`,
    );
    expect(issue?.message).toContain(message);
  });

  it.each([
    ["api.mcp", "mcp: { url: 'https://a.example/mcp', tools: t.json"],
    [
      "api.graphql",
      "graphql: { url: 'https://a.example/g', schema: s.json, documents: d.graphql",
    ],
    ["api.soap", "soap: { url: 'https://a.example/s', wsdl: w.json"],
  ])("with %s", (name, api) => {
    const text = `
version: 1
api: { ${api}, sha256: ${"a".repeat(64)} } }
operations: { a: { continuesIn: { operation: b } }, b: }
`;
    expect(() => load(text)).toThrow(
      `is not used with ${name}: only an operation of an HTTP API names the next call`,
    );
  });

  it.each([
    [
      "a status operation that is a write",
      { status: ["access: write"] },
      /continuesIn\.operation must be a read: "getExport" is a write/,
    ],
    [
      "an argument the status tool does not have",
      {
        next: "{ operation: getExport, arguments: { exportId: { json: id }, x: { json: x } } }",
      },
      /"x" is not an argument of getExport/,
    ],
    [
      "an argument the start does not have",
      {
        next: "{ operation: getExport, arguments: { exportId: { argument: x } } }",
      },
      /"x" is not an argument of createExport/,
    ],
    [
      "a required argument with no source",
      { next: "{ operation: getExport }" },
      /nothing says where "exportId" is, a required argument of getExport/,
    ],
    [
      "an address that cannot be compared",
      {
        next: ADDRESS,
        path: "/exports/{exportId}-{part}",
        inputs:
          "inputs: { exportId: { type: string }, part: { type: string } }",
      },
      /no argument of getExport can be read out of an address/,
    ],
  ] as [string, Doc, RegExp][])("%s", async (_name, d, message) => {
    const text = doc(d);
    await expect(createRuntime(load(text))).rejects.toThrow(message);
    // Also when the start is not exposed, but for its own arguments.
    if (!message.source.includes("createExport"))
      await expect(
        createRuntime(
          load(text.replace("allowWrite: true", "allowWrite: false")),
        ),
      ).rejects.toThrow(message);
  });
});

it("warns when the description has no such field", () => {
  const config = load(doc());
  const warnings = (properties: Record<string, unknown>) =>
    responsePathWarnings(config, {
      operations: [
        {
          operationId: "createExport",
          method: "POST",
          pathTemplate: "/exports",
          parameters: [],
          isWrite: true,
          documentedResponse: {
            document: {},
            schemas: [{ type: "object", properties }],
          },
        },
      ],
    } as unknown as ApiDescription);
  expect(warnings({ name: {} })).toEqual([
    expect.stringContaining(
      'operations.createExport.continuesIn.arguments.exportId.json: path "id"',
    ),
  ]);
  expect(warnings({ id: {} })).toEqual([]);
});
