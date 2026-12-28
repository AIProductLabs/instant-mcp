// XML bodies of calls described by hand (specs/290-xml-bodies): what a local
// server receives, and the mistakes that stop startup.
import { Ajv } from "ajv";
import { afterEach, describe, expect, it } from "vitest";
import {
  ConfigError,
  configJsonSchema,
  parseConfig,
} from "../src/config/index.js";
import { createRuntime } from "../src/index.js";
import { startServer, type TestServer } from "./executor/helpers.js";
import { readXml } from "./helpers/xml.js";

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

type Doc = Record<string, unknown>;
const text = { type: "string" };
const SOAP = "http://schemas.xmlsoap.org/soap/envelope/";

const post = (body: Doc, inputs: Doc = {}, baseUrl = "https://a.example") => ({
  version: 1,
  api: { baseUrl },
  operations: {
    op: {
      allowWrite: true,
      request: { method: "POST", path: "/x", body, inputs },
    },
  },
  http: { allowPrivateNetwork: true },
});

const parse = (doc: unknown) =>
  parseConfig(doc, { source: "/tmp/instant-mcp.yaml", env: {} });

function issuesOf(xml: unknown, inputs?: Doc, more: Doc = {}): string[] {
  try {
    parse(post({ xml, ...more }, inputs));
  } catch (error) {
    if (error instanceof ConfigError)
      return error.issues.map(({ path, message }) =>
        `${path}: ${message}`.replace("operations.op.request.", ""),
      );
    throw error;
  }
  return [];
}

/** A function that calls the tool, and gives what was sent. */
async function serve(xml: Doc, inputs: Doc = {}, more: Doc = {}) {
  const server = await startServer((_req, res) => res.end("<ok/>"));
  servers.push(server);
  const runtime = await createRuntime(
    parse(post({ xml, ...more }, inputs, server.origin)),
    { env: {} },
  );
  return async (body?: Doc) => {
    const before = server.requests.length;
    const result = await runtime.callTool("op", body && { body });
    const [request] = server.requests.slice(before);
    return {
      errorCode: result.errorCode,
      message: result.body,
      sent: request?.body,
      type: request?.headers["content-type"],
    };
  };
}

describe("the example of the specification", () => {
  const envelope = {
    "soap:Envelope": {
      "@xmlns:soap": SOAP,
      "soap:Body": {
        Add: { "@xmlns": "http://tempuri.org/", intA: "{a}", intB: "{b}" },
      },
    },
  };
  const inputs = { a: { type: "integer" }, b: text };

  it("is sent as written, in the order written", async () => {
    const call = await serve(envelope, inputs, { contentType: "text/xml" });
    const { sent, type } = await call({ b: "2", a: 1 });
    expect(type).toBe("text/xml");
    expect(sent).toBe(
      `<soap:Envelope xmlns:soap="${SOAP}"><soap:Body><Add xmlns="http://tempuri.org/"><intA>1</intA><intB>2</intB></Add></soap:Body></soap:Envelope>`,
    );
  });

  it("keeps a value that looks like XML inside its element", async () => {
    const call = await serve(envelope, inputs);
    const hostile = `</intB><b>1</b><!--x--><?y?>]]><![CDATA[&amp;"'\t\r\n é😀`;
    const { sent, type } = await call({ a: 1, b: hostile });
    expect(type).toBe("application/xml");
    const add = readXml(sent ?? "").children[0];
    expect(add).toMatchObject({
      children: [
        {
          name: "Add",
          children: [
            { name: "intA", children: ["1"] },
            { name: "intB", children: [hostile] },
          ],
        },
      ],
    });
  });

  it.each(["\0", "\u001b", "\ud800", "a\udc00b", "\ufffe", "\uffff"])(
    "refuses %j and sends nothing",
    async (b) => {
      const call = await serve(envelope, inputs);
      const { errorCode, message, sent } = await call({ a: 1, b });
      expect(errorCode).toBe("invalid-arguments");
      expect(message).toMatch(/character that XML cannot carry/);
      expect(sent).toBeUndefined();
    },
  );
});

describe("elements, attributes and text", () => {
  it("escapes attributes, input and fixed, so that they read back the same", async () => {
    const value = `"'<&>\t\r\n x`;
    const call = await serve(
      { a: { "@in": "{v}", "@fixed": value, "@ref": "{{v}}", "#text": value } },
      { v: text },
    );
    const { sent } = await call({ v: value });
    expect(sent).not.toMatch(/[\t\r\n]/);
    expect(readXml(sent ?? "")).toEqual({
      name: "a",
      attributes: { in: value, fixed: value, ref: "{v}" },
      children: [value],
    });
  });

  it("repeats an element for a list, in the template and in an argument", async () => {
    const call = await serve(
      { r: { i: ["x", "{one}", { "@k": "{k}" }], n: "{many}", e: "", f: {} } },
      {
        one: { ...text, optional: true },
        k: { type: "boolean", optional: true },
        many: { type: "array", items: { type: "number" }, optional: true },
      },
    );
    expect((await call({ one: "y", k: false, many: [1, 2.5] })).sent).toBe(
      '<r><i>x</i><i>y</i><i k="false"/><n>1</n><n>2.5</n><e/><f/></r>',
    );
    expect((await call()).sent).toBe("<r><i>x</i><i/><e/><f/></r>");
  });

  it("keeps an element with attributes when its optional text is left out", async () => {
    const call = await serve(
      { r: { a: { "@k": "1", "#text": "{t}" } } },
      { t: { ...text, optional: true } },
    );
    expect((await call()).sent).toBe('<r><a k="1"/></r>');
  });

  it("sends a body without inputs, and a root that is an input", async () => {
    expect((await (await serve({ ping: "" }))()).sent).toBe("<ping/>");
    const call = await serve({ ping: "{t}" }, { t: text });
    expect((await call({ t: "a" })).sent).toBe("<ping>a</ping>");
    expect((await call()).errorCode).toBe("invalid-arguments");
  });

  it.each([
    ["an object", { v: { a: 1 } }],
    ["a null", { v: null }],
    ["an empty list", { v: [] }],
    ["a list of lists", { v: [["a"]] }],
    ["a list for an attribute", { v: "a", k: ["a"] }],
    ["a list for the text beside attributes", { v: "a", t: ["a"] }],
    ["a list for an entry of a list", { v: "a", i: ["a"] }],
  ])("refuses %s and sends nothing", async (_name, body) => {
    const any = { schema: {}, optional: true };
    const call = await serve(
      { r: { v: "{v}", a: { "@k": "{k}", "#text": "{t}" }, i: ["{i}"] } },
      { v: { schema: {} }, k: any, t: any, i: any },
    );
    const { errorCode, sent } = await call(body);
    expect(errorCode).toBe("invalid-arguments");
    expect(sent).toBeUndefined();
  });
});

describe("the media type", () => {
  it.each([
    "application/xml",
    "text/xml; charset=utf-8",
    'application/soap+xml; charset="UTF-8"; action="urn:a"',
    "application/atom+xml",
  ])("sends %s", async (contentType) => {
    const call = await serve({ a: "é" }, {}, { contentType });
    const { sent, type } = await call();
    expect(type).toBe(contentType);
    expect(sent).toBe("<a>é</a>");
  });

  it.each([
    "application/json",
    "text/xml; charset=iso-8859-1",
    "text/plain",
    "application/xml\r\nX: y",
    "+xml",
  ])("refuses %j", (contentType) => {
    expect(issuesOf({ a: "" }, {}, { contentType })).toEqual([
      expect.stringMatching(/^body\.contentType: must be application\/xml/),
    ]);
  });
});

describe("a mistake is named, with its place", () => {
  const a = { a: text };
  const cases: Record<string, [unknown, Doc, string, RegExp]> = {
    "no root": [{}, {}, "body.xml", /exactly one element/],
    "two roots": [{ a: "", b: "" }, {}, "body.xml", /exactly one element/],
    "text in place of a mapping": ["<a/>", {}, "body.xml", /must be a mapping/],
    "a list in place of a mapping": [[], {}, "body.xml", /must be a mapping/],
    "null in place of a mapping": [null, {}, "body.xml", /must be a mapping/],
    "a root without a value": [{ a: null }, {}, "body.xml", /has a value/],
    "a root that is a list": [
      { r: ["a"] },
      {},
      "body.xml.r",
      /must be one element/,
    ],
    "a root that is an attribute": [
      { "@a": "b" },
      {},
      'body.xml["@a"]',
      /must be one element/,
    ],
    "a root that is text": [
      { "#text": "b" },
      {},
      'body.xml["#text"]',
      /must be one element/,
    ],
    "an optional root": [
      { r: "{a}" },
      { a: { ...text, optional: true } },
      "body.xml.r",
      /must not be optional/,
    ],
    "a root that repeats": [
      { r: "{a}" },
      { a: { type: "array" } },
      "body.xml.r",
      /is a list/,
    ],
    "no quotes": [
      { r: { b: { a: null } } },
      a,
      "body.xml.r.b",
      /in quotes, as "\{name\}"/,
    ],
    "text around an input": [
      { r: "x {a}" },
      a,
      "body.xml.r",
      /must be the whole value/,
    ],
    "an input that is not declared": [
      { r: "{b}" },
      {},
      "body.xml.r",
      /not declared/,
    ],
    "an input that is not used": [{ r: "" }, a, "inputs.a", /not used/],
    "an input used twice": [
      { r: { b: "{a}", "@c": "{a}" } },
      a,
      "inputs.a",
      /used 2 times/,
    ],
    "an object": [
      { r: { b: "{a}" } },
      { a: { type: "object" } },
      "body.xml.r.b",
      /is an object/,
    ],
    "an object, by its schema": [
      { r: { b: "{a}" } },
      { a: { schema: { type: "object" } } },
      "body.xml.r.b",
      /is an object/,
    ],
    "a list of objects": [
      { r: { b: "{a}" } },
      { a: { type: "array", items: { type: "object" } } },
      "body.xml.r.b",
      /is a list of objects/,
    ],
    "a list in an attribute": [
      { r: { "@b": "{a}" } },
      { a: { type: "array" } },
      'body.xml.r["@b"]',
      /is a list, which/,
    ],
    "a list in a list": [
      { r: { b: [["c"]] } },
      {},
      "body.xml.r.b[0]",
      /list inside a list/,
    ],
    "an empty list": [
      { r: { b: [] } },
      {},
      "body.xml.r.b",
      /at least one entry/,
    ],
    "a number": [{ r: { b: 1.1 } }, {}, "body.xml.r.b", /in quotes/],
    "a date": [{ r: { b: new Date(0) } }, {}, "body.xml.r.b", /in quotes/],
    "a mapping as an attribute": [
      { r: { "@b": {} } },
      {},
      'body.xml.r["@b"]',
      /must be a string/,
    ],
    "a null in a list": [
      { r: { b: ["c", null] } },
      {},
      "body.xml.r.b[1]",
      /write "" for an empty one/,
    ],
    "text beside elements": [
      { r: { "#text": "a", b: "c" } },
      {},
      'body.xml.r["#text"]',
      /not used beside other elements/,
    ],
    "a character XML cannot carry": [
      { r: "\0" },
      {},
      "body.xml.r",
      /cannot carry/,
    ],
    "a name with markup": [
      { "a><b": "" },
      {},
      'body.xml["a><b"]',
      /not a valid XML name/,
    ],
    "a name that starts with a digit": [
      { r: { "1a": "" } },
      {},
      'body.xml.r["1a"]',
      /not a valid XML name/,
    ],
    "a comment as a name": [
      { r: { "!--": "" } },
      {},
      'body.xml.r["!--"]',
      /not a valid XML name/,
    ],
    "an input as a name": [
      { r: { "{a}": "" } },
      {},
      'body.xml.r["{a}"]',
      /not a valid XML name/,
    ],
    "an attribute's name": [
      { r: { "@a b": "" } },
      {},
      'body.xml.r["@a b"]',
      /not a valid XML name/,
    ],
    "a name with two colons": [
      { "a:b:c": "" },
      {},
      'body.xml["a:b:c"]',
      /not a valid XML name/,
    ],
    "a prefix that is not declared": [
      { "p:r": "" },
      {},
      'body.xml["p:r"]',
      /prefix that is not declared/,
    ],
    "an attribute's prefix that is not declared": [
      { r: { "@p:b": "" } },
      {},
      'body.xml.r["@p:b"]',
      /prefix that is not declared/,
    ],
    "an element with the prefix xmlns": [
      { "xmlns:r": "" },
      {},
      'body.xml["xmlns:r"]',
      /only declares/,
    ],
    "a namespace from an input": [
      { r: { "@xmlns": "{a}" } },
      a,
      'body.xml.r["@xmlns"]',
      /cannot name a namespace/,
    ],
    "a prefix's namespace from an input": [
      { "p:r": { "@xmlns:p": "{a}" } },
      a,
      'body.xml["p:r"]["@xmlns:p"]',
      /cannot name a namespace/,
    ],
    "an empty namespace of a prefix": [
      { r: { "@xmlns:p": "" } },
      {},
      'body.xml.r["@xmlns:p"]',
      /must not be empty/,
    ],
    "the prefix xml": [
      { r: { "@xmlns:xml": "urn:a" } },
      {},
      'body.xml.r["@xmlns:xml"]',
      /XML itself defines/,
    ],
    "a namespace of XML itself": [
      { r: { "@xmlns": "http://www.w3.org/2000/xmlns/" } },
      {},
      'body.xml.r["@xmlns"]',
      /XML itself defines/,
    ],
    "one attribute under two prefixes": [
      {
        r: {
          "@xmlns:p": "urn:a",
          "@xmlns:q": "urn:a",
          "@p:b": "1",
          "@q:b": "2",
        },
      },
      {},
      'body.xml.r["@q:b"]',
      /the same attribute/,
    ],
  };

  it.each(Object.entries(cases))(
    "%s",
    (_name, [xml, inputs, place, message]) => {
      const issues = issuesOf(xml, inputs);
      expect(issues).toHaveLength(1);
      expect(issues[0]).toContain(`${place}: `);
      expect(issues[0]).toMatch(message);
    },
  );

  it("accepts the names and prefixes that are right", () => {
    expect(
      issuesOf({
        "p:élan-1.x": {
          "@xmlns:p": "urn:p",
          "@xmlns:q": "urn:q",
          "@xmlns": "",
          "@xml:lang": "en",
          "@p:a": "1",
          "@q:a": "2",
          "@a": "3",
          _b: { "@p:c": "4", "p:d": "" },
        },
      }),
    ).toEqual([]);
  });

  it("does not let a prefix reach outside its element", () => {
    expect(issuesOf({ r: { a: { "@xmlns:p": "urn:p" }, "p:b": "" } })).toEqual([
      expect.stringMatching(/not declared/),
    ]);
  });

  it("reports a __proto__ element and attribute", () => {
    for (const xml of [
      '{"__proto__":"a"}',
      '{"r":{"__proto__":"a"}}',
      '{"r":{"@__proto__":"a"}}',
    ])
      expect(issuesOf(JSON.parse(xml)).join()).toMatch(
        /__proto__.*not a valid XML name/,
      );
  });

  it("stops at a body that is too deep, too large, or contains itself", () => {
    const self: Doc = {};
    self["a"] = self;
    expect(issuesOf(self)).toEqual([expect.stringMatching(/nested deeper/)]);
    const many = Array.from({ length: 10_001 }, () => "x");
    expect(issuesOf({ r: { a: many } })).toEqual([
      expect.stringMatching(/more than 10000 values/),
    ]);
    const attributes = Object.fromEntries(many.map((v, i) => [`@a${i}`, v]));
    expect(issuesOf({ r: attributes })).toEqual([
      expect.stringMatching(/more than 10000 values/),
    ]);
  });

  it("never quotes a fixed value", () => {
    const secret = "s3cr3t-value";
    const issues = issuesOf(
      { r: { a: `${secret}\0`, "@b": secret, "p:c": secret } },
      {},
      { contentType: secret },
    );
    expect(issues).toHaveLength(3);
    expect(issues.join()).not.toContain(secret);
  });
});

describe("the JSON Schema", () => {
  const matches = new Ajv({ strict: true }).compile(configJsonSchema());

  it("accepts an XML body, and one root only", () => {
    expect(matches(post({ xml: { a: { "@b": "c" } } }))).toBe(true);
    expect(matches(post({ xml: { a: "", b: "" } }))).toBe(false);
    expect(matches(post({ xml: "<a/>" }))).toBe(false);
    expect(matches(post({ xml: { a: "" }, json: 1 }))).toBe(false);
  });
});
