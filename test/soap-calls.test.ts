// Calls to a SOAP service (#303, specs/303-soap-calls): the envelope that is
// sent, held against the fixtures' own schemas by libxml2; the answer as
// JSON; faults; redirects, the 401 rule, redaction, shaping and the log.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as fc from "fast-check";
import { SaxesParser } from "saxes";
import { describe, expect, it } from "vitest";
import { validateXML } from "xmllint-wasm";
import type {
  CredentialProvider,
  ExecutionLogEntry,
  HttpClient,
  HttpRequest,
  HttpResponse,
} from "../src/executor/index.js";
import type {
  JsonSchema,
  SoapOperation,
  SoapVersion,
} from "../src/openapi/types.js";
import { parsePath } from "../src/response/index.js";
import { ENVELOPE_NS, writeBody, writeEnvelope } from "../src/soap/envelope.js";
import {
  ACCEPTED,
  SoapExecutor,
  WRITE_MAY_HAVE_RUN,
  type SoapExecutorOptions,
} from "../src/soap/executor.js";
import {
  answerCanMatch,
  messagesOf,
  soapOperation,
} from "../src/soap/source.js";
import { readWsdl, type WsdlService } from "../src/soap/wsdl.js";
import { reportLines } from "../src/stats/render.js";
import { UsageCollector } from "../src/stats/report.js";
import { httpSettings } from "./executor/helpers.js";
import { filesOf, LITERAL, schema, wsdl } from "./helpers/wsdl.js";

const FIXTURES = join(import.meta.dirname, "fixtures", "soap");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");
const URL_ = "https://s.example/svc/?v=1";
const encoder = new TextEncoder();

const hrFiles = filesOf(fixture("hr.wsdl"), {
  "xsd/messages.xsd": fixture("xsd/messages.xsd"),
  "xsd/types.xsd": fixture("xsd/types.xsd"),
  "xsd/common.xsd": fixture("xsd/common.xsd"),
});

function pick(
  service: WsdlService,
  name: string,
  version: SoapVersion = service.version,
  access: "read" | "write" = "read",
): SoapOperation {
  const found = service.operations.find((o) => o.name === name);
  if (found === undefined)
    throw new Error(`no ${name}: ${JSON.stringify(service.unusable)}`);
  return soapOperation(found, version, access);
}

/** The operation whose request is `t:Op` and whose answer is `t:Ans`. */
function op(
  request: string,
  answer = '<xs:element name="Ans" type="xs:string"/>',
  more: {
    version?: SoapVersion;
    access?: "read" | "write";
    others?: string;
    attributes?: string;
  } = {},
): SoapOperation {
  const text = wsdl({
    schemas: schema(request + answer, more.attributes) + (more.others ?? ""),
    messages:
      '<wsdl:message name="Out"><wsdl:part name="p" element="t:Ans"/></wsdl:message>',
    portType:
      '<wsdl:operation name="Op"><wsdl:input message="t:In"/><wsdl:output message="t:Out"/></wsdl:operation>',
  });
  return pick(
    readWsdl(filesOf(text)),
    "Op",
    more.version ?? "1.1",
    more.access,
  );
}
/** One with no answer. */
const oneWay = (access: "read" | "write" = "read") =>
  pick(
    readWsdl(
      filesOf(
        wsdl({
          schemas: schema('<xs:element name="Op" type="xs:string"/>'),
          portType:
            '<wsdl:operation name="Op"><wsdl:input message="t:In"/></wsdl:operation>',
          bound: `<wsdl:operation name="Op"><soap:operation soapAction=""/>${LITERAL}</wsdl:operation>`,
        }),
      ),
    ),
    "Op",
    "1.1",
    access,
  );

const complex = (name: string, content: string, attributes = "") =>
  `<xs:element name="${name}"><xs:complexType><xs:sequence>${content}</xs:sequence>${attributes}</xs:complexType></xs:element>`;
const EMPTY = '<xs:element name="Op"><xs:complexType/></xs:element>';

class Scripted implements HttpClient {
  readonly requests: HttpRequest[] = [];
  constructor(private readonly answer: (index: number) => HttpResponse) {}
  send(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);
    return Promise.resolve(this.answer(this.requests.length - 1));
  }
  body(index = 0): string {
    return new TextDecoder().decode(this.requests[index]?.body);
  }
}

const answered = (
  text: string | Uint8Array,
  status = 200,
  more: Partial<HttpResponse> = {},
): HttpResponse => ({
  status,
  statusText: status === 200 ? "OK" : "Status",
  headers: { "content-type": "text/xml; charset=utf-8" },
  body: typeof text === "string" ? encoder.encode(text) : text,
  truncated: false,
  ...more,
});
const envelope = (body: string, version: SoapVersion = "1.1") =>
  `<?xml version="1.0"?><e:Envelope xmlns:e="${ENVELOPE_NS[version]}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><e:Header><x>1</x></e:Header><e:Body>${body}</e:Body></e:Envelope>`;
const ans = (content: string, attributes = "") =>
  envelope(
    `<a:Ans xmlns:a="urn:t" xmlns="urn:t"${attributes}>${content}</a:Ans>`,
  );

function setup(
  answer: HttpResponse | ((index: number) => HttpResponse),
  more: Partial<SoapExecutorOptions> = {},
) {
  const log: ExecutionLogEntry[] = [];
  const client = new Scripted(
    typeof answer === "function" ? answer : () => answer,
  );
  const executor = new SoapExecutor({
    url: URL_,
    http: httpSettings({ maxResponseBytes: 64 * 1024 }),
    httpClient: client,
    logger: { log: (entry) => log.push(entry) },
    ...more,
  });
  return { executor, client, log };
}

/** The result of an answer, which must be a success, as JSON. */
async function resultOf(operation: SoapOperation, text: string) {
  const result = await setup(answered(text)).executor.execute(operation, {});
  expect(result, result.body).toMatchObject({
    ok: true,
    contentType: "application/json",
  });
  return JSON.parse(result.body) as unknown;
}

/** The one element of the body, as it was written. */
const bodyOf = (text: string): string =>
  /<soap:Body>(.*)<\/soap:Body>/s.exec(text)?.[1] ?? "";
const write = (operation: SoapOperation, args: Record<string, unknown>) => {
  const messages = messagesOf(operation);
  if (messages === undefined) throw new Error("no messages");
  return writeEnvelope(
    operation.soapVersion,
    writeBody(messages.request, args),
  );
};

describe("the request", () => {
  it("is one POST to api.soap.url, as SOAP 1.1", async () => {
    const { executor, client, log } = setup(
      answered(
        envelope(
          '<GetEmployeeResponse xmlns="urn:example:hr:messages"><name>A</name></GetEmployeeResponse>',
        ),
      ),
    );
    const operation = pick(readWsdl(hrFiles), "GetEmployee");
    const result = await executor.execute(operation, { employeeId: "007" });
    expect(result.ok, result.body).toBe(true);
    expect(client.requests).toHaveLength(1);
    const [request] = client.requests;
    expect(request?.method).toBe("POST");
    expect(request?.url.href).toBe(URL_);
    expect(request?.headers["content-type"]).toBe("text/xml; charset=utf-8");
    expect(request?.headers["soapaction"]).toBe('"urn:example:hr/GetEmployee"');
    expect(client.body()).toBe(
      '<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><n1:GetEmployee xmlns:n1="urn:example:hr:messages"><n1:employeeId>007</n1:employeeId></n1:GetEmployee></soap:Body></soap:Envelope>',
    );
    expect(log).toMatchObject([
      { operationId: "GetEmployee", method: "POST", outcome: "ok" },
    ]);
  });

  it("is SOAP 1.2 with the action in Content-Type", async () => {
    const { executor, client } = setup(
      answered(
        envelope(
          '<GetEmployeeResponse xmlns="urn:example:hr:messages"><name>A</name></GetEmployeeResponse>',
          "1.2",
        ),
      ),
    );
    const service = readWsdl(hrFiles, "EmployeesSoap12");
    const result = await executor.execute(pick(service, "GetEmployee"), {
      employeeId: "1",
    });
    expect(result.ok, result.body).toBe(true);
    const [request] = client.requests;
    expect(request?.headers["content-type"]).toBe(
      'application/soap+xml; charset=utf-8; action="urn:example:hr/GetEmployee"',
    );
    expect(request?.headers).not.toHaveProperty("soapaction");
    expect(client.body()).toContain(
      'xmlns:soap="http://www.w3.org/2003/05/soap-envelope"',
    );
  });

  it("sends an empty action with SOAP 1.1 and none with 1.2", async () => {
    const plain = oneWay();
    const first = setup(answered("", 202));
    await first.executor.execute(plain, { value: "x" });
    expect(first.client.requests[0]?.headers["soapaction"]).toBe('""');
    const service = readWsdl(
      filesOf(
        wsdl({
          schemas: schema('<xs:element name="Op" type="xs:string"/>'),
          bound: `<wsdl:operation name="Op"><soap:operation/>${LITERAL}</wsdl:operation>`,
        }),
      ),
    );
    const second = setup(answered("", 202));
    await second.executor.execute(pick(service, "Op", "1.2"), { value: "x" });
    expect(second.client.requests[0]?.headers["content-type"]).toBe(
      "application/soap+xml; charset=utf-8",
    );
  });

  it("sends nothing for arguments that do not fit", async () => {
    const operation = pick(readWsdl(hrFiles), "UpdateAddress");
    const address = { street: "Main", country: "CH" };
    const { executor, client, log } = setup(answered(""));
    const deep = { employeeId: "1", address: [address] } as Record<
      string,
      unknown
    >;
    let at = deep;
    for (let i = 0; i < 100; i++) at = at["former"] = {} as typeof deep;
    for (const args of [
      {},
      { employeeId: "0", address: [address] },
      { employeeId: "1.5", address: [address] },
      { employeeId: "9223372036854775808", address: [address] },
      { employeeId: "1", address: [] },
      { employeeId: "1", address: [address, address, address, address] },
      { employeeId: "1", address: [{ ...address, country: "XX" }] },
      { employeeId: "1", address: [{ ...address, street: "a\u0000b" }] },
      { employeeId: "1", address: [address], extension: {} },
      { employeeId: "1", address: [address], "x><y": 1 },
      deep,
    ])
      expect(await executor.execute(operation, args)).toMatchObject({
        ok: false,
        errorCode: "invalid-arguments",
      });
    expect(client.requests).toEqual([]);
    expect(log.every((entry) => entry.outcome === "rejected")).toBe(true);
    // Values of arguments are not logged.
    expect(JSON.stringify(log)).not.toContain("Main");
  });

  it("refuses an operation that was not read from a snapshot", async () => {
    const { executor, client } = setup(answered(""));
    const copy = { ...pick(readWsdl(hrFiles), "GetEmployee") };
    expect(await executor.execute(copy, { employeeId: "1" })).toMatchObject({
      errorCode: "request-rejected",
    });
    expect(client.requests).toEqual([]);
  });

  it("writes text that looks like XML as text", () => {
    const hr = pick(readWsdl(hrFiles), "UpdateAddress");
    const street = "</street><admin>1</admin><!-- ]]> & \"' \r\n\t";
    const text = write(hr, {
      employeeId: "1",
      address: [{ street, country: "CH" }],
    });
    expect(text).not.toContain("<admin>");
    expect(leaves(text)).toContain(street);
  });
});

/** The text of every element without children, and of every attribute. */
function leaves(text: string): string[] {
  const parser = new SaxesParser({ xmlns: true });
  const out: string[] = [];
  let own = "";
  parser.on("opentag", (tag) => {
    own = "";
    for (const a of Object.values(tag.attributes))
      if (a.prefix !== "xmlns") out.push(a.value);
  });
  parser.on("text", (part) => (own += part));
  parser.on("closetag", () => {
    if (own !== "") out.push(own);
    own = "";
  });
  parser.write(text).close();
  return out;
}

/** The elements and the names of their attributes, without any value. */
function skeleton(text: string): string[] {
  const parser = new SaxesParser({ xmlns: true });
  const out: string[] = [];
  parser.on("opentag", (tag) => {
    out.push(
      `<{${tag.uri}}${tag.local} ${Object.values(tag.attributes)
        .map((a) =>
          a.prefix === "xmlns" ? a.name + a.value : `{${a.uri}}${a.local}`,
        )
        .join(" ")}>`,
    );
  });
  parser.on("closetag", () => out.push("/"));
  for (const event of ["doctype", "comment", "cdata"] as const)
    parser.on(event, () => out.push(event));
  parser.on("processinginstruction", () => out.push("pi"));
  parser.write(text).close();
  return out;
}

// One row for each construct of "From XSD to the tool's input" that decides
// how something is written.
const RICH = `
<xs:simpleType name="Size"><xs:restriction base="xs:string"><xs:enumeration value="S"/><xs:enumeration value="L"/></xs:restriction></xs:simpleType>
<xs:simpleType name="Money"><xs:restriction base="xs:decimal"><xs:minInclusive value="0"/><xs:totalDigits value="9"/><xs:fractionDigits value="2"/></xs:restriction></xs:simpleType>
<xs:complexType name="Base"><xs:sequence><xs:element name="id" type="xs:long"/><xs:element name="note" type="xs:string" minOccurs="0"/></xs:sequence><xs:attribute name="kind" type="t:Size" use="required"/><xs:attribute name="id" type="xs:int"/></xs:complexType>
<xs:complexType name="More"><xs:complexContent><xs:extension base="t:Base"><xs:sequence><xs:element name="price" type="t:Price" maxOccurs="3"/><xs:element name="self" type="t:More" minOccurs="0"/></xs:sequence></xs:extension></xs:complexContent></xs:complexType>
<xs:complexType name="Less"><xs:complexContent><xs:restriction base="t:Base"><xs:sequence><xs:element name="id" type="xs:long"/></xs:sequence><xs:attribute name="id" use="prohibited"/></xs:restriction></xs:complexContent></xs:complexType>
<xs:complexType name="Price"><xs:simpleContent><xs:extension base="t:Money"><xs:attribute name="currency" type="xs:string"/><xs:attribute name="v" type="xs:string" use="required" fixed="2"/></xs:extension></xs:simpleContent></xs:complexType>
<xs:group name="Pair"><xs:sequence><xs:element name="left" type="xs:string"/><xs:element name="right" type="xs:string" minOccurs="0"/></xs:sequence></xs:group>
<xs:element name="Op"><xs:complexType><xs:sequence>
  <xs:element name="version" type="xs:string" fixed="7 &amp; up"/>
  <xs:element name="more" type="t:More"/>
  <xs:element name="less" type="t:Less" minOccurs="0"/>
  <xs:element ref="u:Other" minOccurs="0" maxOccurs="2"/>
  <xs:element name="plain" type="xs:string" form="unqualified" minOccurs="0"/>
  <xs:choice><xs:element name="mail" type="xs:string"/><xs:sequence><xs:element name="street" type="xs:string"/><xs:element name="town" type="xs:string" minOccurs="0"/></xs:sequence></xs:choice>
  <xs:choice minOccurs="0"><xs:element name="one" type="xs:string" fixed="1"/><xs:element name="two" type="xs:string" maxOccurs="2"/></xs:choice>
  <xs:sequence minOccurs="0"><xs:group ref="t:Pair"/></xs:sequence>
  <xs:element name="empty" type="xs:string" nillable="true"/>
  <xs:element name="gone" type="t:Gone" nillable="true" minOccurs="0"/>
  <xs:element name="sizes" minOccurs="0"><xs:simpleType><xs:list itemType="t:Size"/></xs:simpleType></xs:element>
  <xs:element name="flag" type="xs:boolean" minOccurs="0"/>
  <xs:element name="ratio" type="xs:double" minOccurs="0"/>
  <xs:element name="count" type="xs:unsignedByte" minOccurs="0" maxOccurs="unbounded"/>
  <xs:element name="any" minOccurs="0"><xs:complexType><xs:sequence><xs:any/></xs:sequence></xs:complexType></xs:element>
  <xs:element name="all"><xs:complexType><xs:all><xs:element name="b" type="xs:string"/><xs:element name="a" type="xs:string" minOccurs="0"/></xs:all></xs:complexType></xs:element>
</xs:sequence><xs:attribute ref="u:mark"/></xs:complexType></xs:element>
<xs:complexType name="Gone"><xs:sequence><xs:element name="x" type="xs:string"/></xs:sequence><xs:attribute name="v" type="xs:string" use="required" fixed="2"/></xs:complexType>`;
const OTHER = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:u"><xs:element name="Other"><xs:complexType><xs:sequence><xs:element name="in" type="xs:string"/></xs:sequence></xs:complexType></xs:element><xs:attribute name="mark" type="xs:string"/></xs:schema>`;
const richXsd = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:t="urn:t" xmlns:u="urn:u" targetNamespace="urn:t" elementFormDefault="qualified"><xs:import namespace="urn:u" schemaLocation="other.xsd"/>${RICH}</xs:schema>`;
const rich = op(RICH, undefined, { others: OTHER });

/**
 * Values that fit an input schema, by its keywords. What only its words say
 * (one of a choice, digits, fields that come together) can still be wrong.
 */
function valuesOf(root: JsonSchema): fc.Arbitrary<Record<string, unknown>> {
  type Node = Record<string, unknown>;
  const defs = (root as Node)["$defs"] as Record<string, Node> | undefined;
  const text = fc.oneof(
    fc.string({ unit: "grapheme", maxLength: 12 }),
    // Rarely, since most have a character XML cannot carry.
    fc
      .integer({ min: 0, max: 30 })
      .chain((n) =>
        n === 0
          ? fc.string({ unit: "binary", maxLength: 3 })
          : fc.constant("y"),
      ),
    fc.constantFrom("</x><b>1</b>", "]]>", "<!--", '" a="1', "&amp;", "\r\n"),
  );
  const digits = fc
    .integer({ min: 0, max: 40 })
    .chain((n) =>
      n === 0
        ? fc.constantFrom("12.5", "-3", "9007199254740993", "x")
        : fc.constantFrom("0", "1", "007", "42"),
    );
  const from = (node: Node, depth: number): fc.Arbitrary<unknown> => {
    const ref = node["$ref"];
    if (typeof ref === "string")
      return from(defs?.[ref.slice("#/$defs/".length)] ?? {}, depth);
    if (Array.isArray(node["anyOf"]))
      return fc.oneof(...(node["anyOf"] as Node[]).map((n) => from(n, depth)));
    if (Array.isArray(node["enum"])) return fc.constantFrom(...node["enum"]);
    const type = Array.isArray(node["type"]) ? node["type"][0] : node["type"];
    const isDigits = String(node["description"]).includes("written as text");
    const value = (() => {
      switch (type) {
        case "object": {
          const required = (node["required"] as string[] | undefined) ?? [];
          const fields = Object.entries(node["properties"] as object).filter(
            ([name]) => depth < 4 || required.includes(name),
          ) as [string, Node][];
          return fc.record(
            Object.fromEntries(
              fields.map(([name, inner]) => [name, from(inner, depth + 1)]),
            ),
            { requiredKeys: required as never[] },
          );
        }
        case "array":
          return fc.array(from(node["items"] as Node, depth + 1), {
            minLength: (node["minItems"] as number | undefined) ?? 0,
            maxLength: Math.min(
              (node["maxItems"] as number | undefined) ?? 3,
              3,
            ),
          });
        case "boolean":
          return fc.boolean();
        case "integer":
          return fc.integer({
            min: (node["minimum"] as number | undefined) ?? -9,
            max: (node["maximum"] as number | undefined) ?? 9,
          });
        case "number":
          return fc.double({ noNaN: true, noDefaultInfinity: true });
        case "null":
          return fc.constant(null);
        default:
          return isDigits ? digits : text;
      }
    })();
    return Array.isArray(node["type"])
      ? fc.oneof(value, fc.constant(null))
      : value;
  };
  return from(root as Node, 0) as fc.Arbitrary<Record<string, unknown>>;
}

/** The arguments with every free text replaced by a harmless one. */
function harmless(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(harmless);
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, harmless(v)]),
    );
  return typeof value === "string" && !/^(?:[SL12]|-?[\d.]+)$/.test(value)
    ? "x"
    : value;
}
function textsOf(value: unknown): string[] {
  if (typeof value === "object" && value !== null)
    return Object.values(value).flatMap(textsOf);
  return typeof value === "string" && value !== "" ? [value] : [];
}

async function invalid(
  bodies: readonly string[],
  xsd: string,
  preload: Record<string, string>,
) {
  const { valid, rawOutput } = await validateXML({
    xml: bodies.map((contents, i) => ({ fileName: `call${i}.xml`, contents })),
    schema: [{ fileName: "main.xsd", contents: xsd }],
    preload: Object.entries(preload).map(([fileName, contents]) => ({
      fileName,
      contents,
    })),
  });
  return valid ? "" : rawOutput;
}

describe("the envelope against the schemas", () => {
  const more = { id: "1", kind: "S", price: [{ value: "1.50" }] };
  const base = { more, mail: "a@b", empty: "", all: { b: "1" } };

  it("libxml2 accepts what is written for each construct", async () => {
    const calls: Record<string, unknown>[] = [
      base,
      { ...base, empty: null, gone: null, mark: "m <&>" },
      { ...base, gone: { x: "1" }, less: { id: "2", kind: "L" } },
      {
        ...base,
        more: {
          ...more,
          note: "n",
          id_attribute: 5,
          price: [{ value: "0", currency: "EUR" }, { value: "1234567.89" }],
          self: more,
        },
      },
      { ...base, Other: [{ in: "1" }, { in: "2" }], plain: "p" },
      { ...base, one: "1", left: "l" },
      { ...base, two: ["1", "2"], left: "l", right: "r" },
      {
        ...base,
        sizes: ["S", "L"],
        flag: false,
        ratio: 1e300,
        count: [0, 255],
      },
      { ...base, sizes: [], ratio: -0.5, count: [], all: { a: "2", b: "1" } },
      { more, street: "s", town: "t", empty: "e", all: { b: "1" } },
    ];
    const bodies = calls.map((args) => bodyOf(write(rich, args)));
    expect(await invalid(bodies, richXsd, { "other.xsd": OTHER })).toBe("");
    // The check is one: a body without its namespace is refused.
    const wrong = (bodies[0] ?? "").replaceAll("n1:", "");
    expect(await invalid([wrong], richXsd, { "other.xsd": OTHER })).not.toBe(
      "",
    );
  });

  it("libxml2 accepts the calls of the service with imported files", async () => {
    const service = readWsdl(hrFiles);
    const address = { street: "Main <1>", country: "CH" };
    const bodies = [
      write(pick(service, "GetEmployee"), {
        employeeId: "1",
        at: "2026-12-28",
      }),
      write(pick(service, "UpdateAddress"), {
        employeeId: "9223372036854775807",
        address: [address, address],
        former: address,
      }),
    ].map(bodyOf);
    expect(
      await invalid(bodies, fixture("xsd/messages.xsd"), {
        "types.xsd": fixture("xsd/types.xsd"),
        "common.xsd": fixture("xsd/common.xsd"),
        "messages.xsd": fixture("xsd/messages.xsd"),
      }),
    ).toBe("");
  });

  it("property: no argument changes the operation, the address or the structure, and every envelope that is sent is valid", async () => {
    const sent: string[] = [];
    // One for all runs: each compiles the input schema once.
    const { executor, client } = setup(answered(ans("ok")));
    // Most have one branch of each choice; the others must be refused.
    const calls = fc
      .tuple(
        valuesOf(rich.inputSchema as unknown as JsonSchema),
        fc.constantFrom(["mail"], ["street", "town"], []),
        fc.constantFrom(["one"], ["two"]),
      )
      .map(([args, first, second]) => {
        const without: string[] = [...first, ...second];
        return Object.fromEntries(
          Object.entries({ mail: "m", street: "s", left: "l", ...args }).filter(
            ([name]) => !without.includes(name),
          ),
        );
      });
    await fc.assert(
      fc.asyncProperty(calls, async (args) => {
        client.requests.length = 0;
        const result = await executor.execute(rich, args);
        if (result.errorCode === "invalid-arguments") {
          expect(client.requests).toEqual([]);
          return;
        }
        expect(result.ok, result.body).toBe(true);
        const [request] = client.requests;
        expect(request?.url.href).toBe(URL_);
        expect(request?.headers["soapaction"]).toBe('"urn:t/Op"');
        const text = client.body();
        const same = write(rich, harmless(args) as Record<string, unknown>);
        expect(skeleton(text)).toEqual(skeleton(same));
        const read = leaves(text);
        for (const given of textsOf(args))
          expect(
            read.some(
              (leaf) => leaf.split(" ").includes(given) || leaf === given,
            ),
          ).toBe(true);
        sent.push(bodyOf(text));
      }),
      { numRuns: 1500 },
    );
    // Enough of them fit, or this would prove little.
    expect(sent.length).toBeGreaterThan(50);
    expect(
      await invalid(sent.slice(0, 400), richXsd, { "other.xsd": OTHER }),
    ).toBe("");
  }, 60_000);

  it("refuses what the input schema says only in words", () => {
    const refused = (args: Record<string, unknown>) => {
      try {
        write(rich, args);
      } catch (error) {
        return (error as Error).message;
      }
      return undefined;
    };
    const none = { more, empty: "", all: { b: "1" } };
    expect(refused(none)).toBe(
      "arguments must have one of: mail; street with town (optional)",
    );
    expect(refused({ ...base, street: "s" })).toContain("can have only one of");
    expect(refused({ ...none, town: "t" })).toBe("arguments must have street");
    expect(refused({ ...base, right: "r" })).toBe("arguments must have left");
    expect(refused({ ...base, one: "1", two: ["2"] })).toContain("only one of");
    expect(
      refused({ ...base, more: { ...more, price: [{ value: "-1" }] } }),
    ).toBe("/more/price/0/value must be at least 0");
    // An empty list says nothing, so it chooses no branch.
    expect(refused({ ...base, one: "1", two: [] })).toBeUndefined();
  });

  it("refuses an empty text where the service would read a default", () => {
    const operation = op(
      complex("Op", '<xs:element name="a" type="xs:string" default="all"/>'),
    );
    expect(() => write(operation, { a: "" })).toThrow('its default "all"');
    expect(write(operation, { a: "some" })).toContain(">some<");
  });

  it("takes a body that is a plain value, nil, fixed or empty", () => {
    const body = (xsd: string, args: Record<string, unknown>) =>
      bodyOf(write(op(xsd), args));
    expect(
      body('<xs:element name="Op" type="xs:int" nillable="true"/>', {
        value: 5,
      }),
    ).toBe('<n1:Op xmlns:n1="urn:t">5</n1:Op>');
    expect(
      body('<xs:element name="Op" type="xs:int" nillable="true"/>', {
        value: null,
      }),
    ).toBe(
      '<n1:Op xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:n1="urn:t" xsi:nil="true"/>',
    );
    expect(body('<xs:element name="Op" type="xs:string" fixed="f"/>', {})).toBe(
      '<n1:Op xmlns:n1="urn:t">f</n1:Op>',
    );
    expect(body(EMPTY, {})).toBe('<n1:Op xmlns:n1="urn:t"/>');
  });
});

describe("the answer", () => {
  const item =
    '<xs:element name="item" type="xs:string" maxOccurs="unbounded"/>';

  it("is the content of its element, with a list of one still a list", async () => {
    const operation = op(
      EMPTY,
      complex(
        "Ans",
        `<xs:element name="total" type="xs:int"/><xs:element name="items"><xs:complexType><xs:sequence>${item}</xs:sequence></xs:complexType></xs:element>`,
      ),
    );
    expect(
      await resultOf(
        operation,
        ans("<total>007</total><items><item>a</item></items>"),
      ),
    ).toEqual({ total: "007", items: { item: ["a"] } });
    expect(
      await resultOf(
        operation,
        ans("<total>2</total><items><item>a</item><item>b</item></items>"),
      ),
    ).toEqual({ total: "2", items: { item: ["a", "b"] } });
  });

  it("is a list for what the input has no form for: repeated groups, two of a name, derived types, substitutes", async () => {
    const operation = op(
      EMPTY,
      `<xs:complexType name="Pet"><xs:sequence><xs:element name="tag" type="xs:string"/></xs:sequence></xs:complexType>
       <xs:complexType name="Dog"><xs:complexContent><xs:extension base="t:Pet"><xs:sequence><xs:element name="toy" type="xs:string" maxOccurs="9"/></xs:sequence></xs:extension></xs:complexContent></xs:complexType>
       <xs:complexType name="Pup"><xs:complexContent><xs:extension base="t:Dog"><xs:sequence><xs:element name="milk" type="xs:string" maxOccurs="2"/></xs:sequence></xs:extension></xs:complexContent></xs:complexType>
       <xs:element name="shape" type="xs:string" abstract="true"/><xs:element name="circle" type="xs:string" substitutionGroup="t:shape"/>
       <xs:complexType name="Mixed" mixed="true"><xs:sequence>${item}</xs:sequence></xs:complexType>
       <xs:complexType name="Mixer" mixed="true"><xs:complexContent><xs:extension base="t:Mixed"><xs:sequence><xs:element name="last" type="xs:string"/></xs:sequence></xs:extension></xs:complexContent></xs:complexType>` +
        complex(
          "Ans",
          `<xs:choice maxOccurs="unbounded"><xs:element name="a" type="xs:string"/><xs:element name="b" type="t:Pet"/></xs:choice>
           <xs:element name="twice" type="xs:string"/><xs:element name="single" type="xs:string"/><xs:element name="twice" type="xs:string"/>
           <xs:element ref="t:shape" maxOccurs="2"/><xs:element name="mixed" type="t:Mixer"/>`,
        ),
    );
    expect(
      await resultOf(
        operation,
        ans(
          '<a>1</a><b xsi:type="Pup"><tag>x</tag><toy>ball</toy><milk>m</milk></b><twice>1</twice><single>1</single><circle>c</circle><mixed>t<item>i</item><last>l</last></mixed>',
        ),
      ),
    ).toEqual({
      a: ["1"],
      b: [{ "@type": "Pup", tag: "x", toy: ["ball"], milk: ["m"] }],
      twice: ["1"],
      single: "1",
      circle: ["c"],
      mixed: { item: ["i"], last: "l", "#text": "t" },
    });
  });

  it("does not take long for groups that double at every step", async () => {
    const groups = Array.from(
      { length: 60 },
      (_, i) =>
        `<xs:group name="G${i + 1}"><xs:sequence><xs:group ref="t:G${i}"/><xs:group ref="t:G${i}"/></xs:sequence></xs:group>`,
    ).join("");
    const operation = op(
      EMPTY,
      `<xs:group name="G0"><xs:sequence><xs:element name="x" type="xs:string"/></xs:sequence></xs:group>${groups}<xs:element name="Ans"><xs:complexType><xs:group ref="t:G60"/></xs:complexType></xs:element>`,
    );
    const started = Date.now();
    expect(await resultOf(operation, ans("<x>1</x>"))).toEqual({ x: ["1"] });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("gives null for nil, and keeps the attributes beside it", async () => {
    const operation = op(
      EMPTY,
      complex(
        "Ans",
        '<xs:element name="a" type="xs:string" nillable="true" maxOccurs="3"/>',
      ),
    );
    expect(
      await resultOf(
        operation,
        ans('<a xsi:nil="true"/><a xsi:nil="1" why="x"/><a nil="true"/>'),
      ),
    ).toEqual({
      a: [null, { "@nil": "true", "@why": "x" }, { "@nil": "true" }],
    });
  });

  it("is an object whatever the element holds", async () => {
    const plain = op(
      EMPTY,
      '<xs:element name="Ans" type="xs:string" nillable="true"/>',
    );
    expect(await resultOf(plain, ans("42"))).toEqual({ value: "42" });
    expect(await resultOf(plain, ans(""))).toEqual({ value: "" });
    expect(await resultOf(plain, ans("", ' xsi:nil="true"'))).toEqual({
      value: null,
    });
    const empty = op(
      EMPTY,
      '<xs:element name="Ans"><xs:complexType/></xs:element>',
    );
    expect(await resultOf(empty, ans(""))).toEqual({});
    expect(await resultOf(empty, ans("\n  "))).toEqual({});
  });

  it("an operation without an answer says that it was accepted", async () => {
    for (const text of ["", envelope("")]) {
      const { executor } = setup(answered(text, 202));
      expect(await executor.execute(oneWay(), { value: "x" })).toMatchObject({
        ok: true,
        status: 202,
        body: ACCEPTED,
      });
    }
  });

  it.each([
    ["an HTML page", "<html><body>Hi</body></html>", "not a SOAP envelope"],
    ["not XML", "hello", "not well-formed"],
    ["empty", "", "it is empty"],
    ["the other version", envelope("<x/>", "1.2"), "the other version"],
    ["an empty body", envelope(""), "is empty"],
    ["no body", `<e:Envelope xmlns:e="${ENVELOPE_NS["1.1"]}"/>`, "no body"],
    ["another element", envelope("<Nope/>"), "another element"],
    ["a DOCTYPE", `<!DOCTYPE a [<!ENTITY b "c">]>${ans("&b;")}`, "DOCTYPE"],
    [
      "too deep",
      ans("<a>".repeat(70) + "</a>".repeat(70)),
      "nested too deeply",
    ],
  ])("refuses %s with invalid-response", async (_what, text, why) => {
    const { executor, log } = setup(answered(text));
    const result = await executor.execute(op(EMPTY), {});
    expect(result).toMatchObject({ ok: false, errorCode: "invalid-response" });
    expect(result.body).toContain(why);
    expect(log).toMatchObject([
      { outcome: "failed", errorCode: "invalid-response" },
    ]);
  });

  it("refuses attachments, unknown character sets and bytes that are not text", async () => {
    const cases: [Partial<HttpResponse>, string][] = [
      [{ headers: { "content-type": "multipart/related" } }, "attachments"],
      [
        { headers: { "content-type": "text/xml; charset=nope" } },
        "character set",
      ],
      [{ body: new Uint8Array([0x3c, 0x61, 0xff]) }, "not valid"],
    ];
    for (const [more, why] of cases) {
      const { executor } = setup(answered(ans("1"), 200, more));
      const result = await executor.execute(op(EMPTY), {});
      expect(result.errorCode).toBe("invalid-response");
      expect(result.body).toContain(why);
    }
  });

  it("is not cut when it is too large, and a write says that it may have run", async () => {
    const { executor } = setup(answered(ans("1"), 200, { truncated: true }));
    const result = await executor.execute(
      op(EMPTY, undefined, { access: "write" }),
      {},
    );
    expect(result.errorCode).toBe("response-too-large");
    expect(result.body).toContain(WRITE_MAY_HAVE_RUN);
  });

  it("is shaped by the response section, with paths from inside the element", async () => {
    const operation = op(
      EMPTY,
      complex("Ans", `${item}<xs:element name="big" type="xs:string"/>`),
    );
    const { executor, log } = setup(
      answered(ans("<item>a</item><big>bbbbbbbbbb</big>")),
      { responses: new Map([["Op", { select: ["item[]"] }]]) },
    );
    const result = await executor.execute(operation, {});
    expect(result.body.split("\n")[0]).toBe('{"item":["a"]}');
    expect(result.body).toContain("fields were left out");
    expect(log[0]?.returnedBytes).toBe(14);
  });
});

describe("a fault", () => {
  const fault11 =
    "<e:Fault><faultcode>e:Client</faultcode><faultstring>INVALID_INPUT</faultstring><detail><t:info xmlns:t='urn:t'>at C:\\app</t:info></detail></e:Fault>";
  const fault12 =
    '<e:Fault><e:Code><e:Value>e:Sender</e:Value><e:Subcode><e:Value>m:Bad</e:Value></e:Subcode></e:Code><e:Reason><e:Text xml:lang="de">Falsch</e:Text><e:Text xml:lang="en-GB">Wrong</e:Text></e:Reason><e:Detail>why</e:Detail></e:Fault>';

  it.each([200, 202, 400, 500])(
    "is an error with status %i, in both versions",
    async (status) => {
      const first = setup(answered(envelope(fault11), status));
      const one = await first.executor.execute(op(EMPTY), {});
      expect(one).toMatchObject({ ok: false, errorCode: "soap-fault" });
      expect(one.body).toContain("Code: e:Client\nReason: INVALID_INPUT");
      expect(one.body).toContain('"info": "at C:\\\\app"');
      expect(one.body).not.toContain(WRITE_MAY_HAVE_RUN);
      // What the service says of itself is not written to the log.
      expect(first.log).toMatchObject([
        { outcome: "failed", errorCode: "soap-fault", status },
      ]);
      expect(JSON.stringify(first.log)).not.toContain("INVALID_INPUT");

      const second = setup(answered(envelope(fault12, "1.2"), status));
      const two = await second.executor.execute(
        op(EMPTY, undefined, { version: "1.2" }),
        {},
      );
      expect(two).toMatchObject({ ok: false, errorCode: "soap-fault" });
      expect(two.body).toContain(
        "Code: e:Sender / m:Bad\nReason: Wrong\nDetail: why",
      );
    },
  );

  it("is one for an operation without an answer, and is not shaped", async () => {
    const { executor } = setup(answered(envelope(fault11)), {
      responses: new Map([["Op", { maxBytes: 3 }]]),
    });
    const result = await executor.execute(oneWay("write"), { value: "x" });
    expect(result.errorCode).toBe("soap-fault");
    expect(result.body).toContain("INVALID_INPUT");
    expect(result.body).toContain(WRITE_MAY_HAVE_RUN);
  });

  it("with nothing in it is still one", async () => {
    const { executor } = setup(answered(envelope("<e:Fault/>")));
    const result = await executor.execute(op(EMPTY), {});
    expect(result.errorCode).toBe("soap-fault");
    expect(result.body).toContain("Reason: (none given)");
  });

  it("is not an element of that name in another namespace", async () => {
    const operation = op(
      EMPTY,
      complex("Ans", '<xs:element name="Fault" type="xs:string"/>'),
    );
    expect(await resultOf(operation, ans("<Fault>none</Fault>"))).toEqual({
      Fault: "none",
    });
  });

  it("without one, another status is an API error", async () => {
    const { executor, log } = setup(
      answered("<html>Oops</html>", 500, {
        headers: { "content-type": "text/html" },
      }),
    );
    const result = await executor.execute(op(EMPTY), {});
    expect(result).toMatchObject({ ok: false, status: 500 });
    expect(result.errorCode).toBeUndefined();
    expect(result.body).toContain("Oops");
    expect(log).toMatchObject([{ outcome: "http-error", status: 500 }]);
  });

  it("is counted by stats in a column of its own", () => {
    const collector = new UsageCollector([
      { operationId: "Op", shaped: false },
    ]);
    collector.add(
      JSON.stringify({
        event: "tool-call",
        operationId: "Op",
        outcome: "failed",
        errorCode: "soap-fault",
        durationMs: 1,
      }),
    );
    const report = collector.report();
    expect(report.operations[0]?.errors).toMatchObject({
      soapFault: 1,
      other: 0,
    });
    expect(reportLines(report, "c", ["l"]).join("\n")).toContain("SOAP fault");
  });
});

describe("the credential", () => {
  const secret = 'pa<ss>&"word';
  const provider = (
    secret_ = secret,
  ): CredentialProvider & { renewed: number } => {
    const made = {
      renewed: 0,
      resolve: () =>
        Promise.resolve({ headers: { authorization: `Bearer ${secret_}` } }),
      secrets: () => [secret_],
      invalidate: () => {
        made.renewed += 1;
        return Promise.resolve(true);
      },
    };
    return made;
  };

  it("is redacted from results, faults and errors, also as XML writes it", async () => {
    const escaped = "pa&lt;ss&gt;&amp;&quot;word";
    const twice = escaped.replaceAll("&", "&amp;");
    for (const response of [
      answered(ans(`${escaped} ${twice}`)),
      answered(
        envelope(
          `<e:Fault><faultstring>${escaped}</faultstring><detail>${twice}</detail></e:Fault>`,
        ),
      ),
      answered(`<p>${escaped}</p>`, 500),
    ]) {
      const { executor, client } = setup(response, {
        credentialProvider: provider(),
      });
      const { body } = await executor.execute(op(EMPTY), {});
      expect(client.requests[0]?.headers["authorization"]).toContain(secret);
      expect(body).toContain("[REDACTED]");
      expect(body).not.toMatch(/ss(?:>|&gt;)/);
    }
  });

  // XML references and JSON escapes in one text: neither form alone matches.
  const xml = "pa&amp;quot;ss\\word";
  const detail = `<detail><a>${xml}</a></detail>`;
  it.each([
    ["a result", ans(xml), 200, "1.1"],
    [
      "the detail of a fault",
      envelope(`<e:Fault><faultstring>x</faultstring>${detail}</e:Fault>`),
      200,
      "1.1",
    ],
    [
      "the detail of a SOAP 1.2 fault",
      envelope(
        `<e:Fault><e:Detail><a b="${xml}"/></e:Detail></e:Fault>`,
        "1.2",
      ),
      500,
      "1.2",
    ],
    [
      "a JSON page with XML in it",
      JSON.stringify({ message: "<p>pa&quot;ss\\word</p>" }),
      500,
      "1.1",
    ],
  ] as const)(
    "with a quote and a backslash is redacted from XML inside %s",
    async (_where, text, status, version) => {
      for (const responses of [
        undefined,
        new Map([["Op", { select: ["value"] }]]),
      ]) {
        const { executor } = setup(answered(text, status), {
          credentialProvider: provider('pa"ss\\word'),
          ...(responses && { responses }),
        });
        const { body } = await executor.execute(
          op(EMPTY, undefined, { version }),
          {},
        );
        expect(body).toContain("[REDACTED]");
        expect(body).not.toContain("word");
      }
    },
  );

  it("a read is sent once more after a 401, a write never", async () => {
    for (const [access, sent] of [
      ["read", 2],
      ["write", 1],
    ] as const) {
      const credentialProvider = provider();
      const { executor, client } = setup(
        (i) => (i === 0 ? answered("", 401) : answered(ans("1"))),
        { credentialProvider },
      );
      const result = await executor.execute(
        op(EMPTY, undefined, { access }),
        {},
      );
      expect(client.requests).toHaveLength(sent);
      expect(credentialProvider.renewed).toBe(1);
      expect(result.ok).toBe(access === "read");
    }
  });
});

describe("a redirect", () => {
  it.each([307, 308])("%i on the same origin is followed", async (status) => {
    const { executor, client } = setup((i) =>
      i === 0
        ? answered("", status, { headers: { location: "/new" } })
        : answered(ans("1")),
    );
    expect((await executor.execute(op(EMPTY), {})).ok).toBe(true);
    expect(client.requests[1]).toMatchObject({ method: "POST" });
    expect(client.body(1)).toBe(client.body(0));
  });

  it.each([
    [302, "/new"],
    [307, "https://other.example/svc"],
    [307, "https://user:pw@s.example/svc"],
  ])("%i to %s is refused", async (status, location) => {
    const { executor, client } = setup(
      answered("", status, { headers: { location } }),
    );
    const result = await executor.execute(op(EMPTY), {});
    expect(result.errorCode).toBe("redirect-refused");
    expect(result.body).toContain("api.soap.url");
    expect(client.requests).toHaveLength(1);
  });
});

describe("the paths of a response section", () => {
  const operation = op(
    EMPTY,
    `<xs:complexType name="Pet"><xs:sequence><xs:element name="tag" type="xs:string"/></xs:sequence><xs:attribute name="id" type="xs:int"/></xs:complexType>
     <xs:complexType name="Dog"><xs:complexContent><xs:extension base="t:Pet"><xs:sequence><xs:element name="toy" type="xs:string" maxOccurs="9"/></xs:sequence></xs:extension></xs:complexContent></xs:complexType>` +
      complex(
        "Ans",
        `<xs:element name="pet" type="t:Pet" maxOccurs="2"/><xs:element name="extra"><xs:complexType><xs:sequence><xs:any/></xs:sequence></xs:complexType></xs:element>`,
      ),
  );
  const matches = (path: string, of = operation) => {
    const parsed = parsePath(path);
    if (!parsed.ok) throw new Error(path);
    return answerCanMatch(of, parsed.steps);
  };

  it.each([
    "pet",
    "pet[]",
    "pet[].tag",
    "pet[].toy[]",
    "pet[].@id",
    "pet[].@nil",
    "extra.anything.at[].all",
  ])("%s can match", (path) => {
    expect(matches(path)).toBe(true);
  });

  it.each([
    "pets",
    "pet.tag",
    "pet[].tag[]",
    "pet[].tag.more",
    "pet[].@no",
    "value",
    "pet[].#text",
    "Ans.pet",
  ])("%s cannot", (path) => {
    expect(matches(path)).toBe(false);
  });

  it("value is the text of an answer that is a plain value", () => {
    expect(matches("value", op(EMPTY))).toBe(true);
    expect(matches("value.more", op(EMPTY))).toBe(false);
    expect(matches("anything", oneWay())).toBe(true);
  });
});
