// Reading a WSDL 1.1 (#302): the port, which operations can be used, what
// is said of the others, the snapshot, and what `refresh` compares.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compareServices } from "../src/soap/diff.js";
import { resolveLocation } from "../src/soap/files.js";
import {
  parseSnapshot,
  renderSnapshot,
  WsdlError,
} from "../src/soap/snapshot.js";
import { describeSoap } from "../src/soap/source.js";
import { MAX_XML_DEPTH } from "../src/xml/read.js";
import { parseTree, resolveQName } from "../src/soap/tree.js";
import { readWsdl } from "../src/soap/wsdl.js";
import {
  filesOf,
  LITERAL,
  schema,
  wsdl,
  type WsdlParts,
} from "./helpers/wsdl.js";

const FIXTURES = join(import.meta.dirname, "fixtures", "soap");
const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");
const HR = filesOf(fixture("hr.wsdl"), {
  "xsd/messages.xsd": fixture("xsd/messages.xsd"),
  "xsd/types.xsd": fixture("xsd/types.xsd"),
  "xsd/common.xsd": fixture("xsd/common.xsd"),
});

const OP = '<xs:element name="Op" type="xs:string"/>';
const read = (parts: Partial<WsdlParts>, port?: string) =>
  readWsdl(filesOf(wsdl({ schemas: schema(OP), ...parts })), port);
const problem = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof WsdlError) return error.message;
    throw error;
  }
  throw new Error("nothing was thrown");
};
const ruleOf = (parts: Partial<WsdlParts>) => {
  const service = read(parts);
  expect(service.operations).toEqual([]);
  return service.unusable[0]?.rule;
};

describe("a WSDL with imports, an include and a cycle", () => {
  it("gives the operations of its SOAP 1.1 port", () => {
    const service = readWsdl(HR);
    expect(service).toMatchObject({
      title: "Employees",
      port: "EmployeesSoap",
      version: "1.1",
      address: "https://hr.example.com/services/Employees/",
      unusable: [{ name: "Attach", rule: "content: it has mixed content" }],
    });
    const [get, update] = service.operations;
    expect(get).toMatchObject({
      name: "GetEmployee",
      doc: "Read one employee.",
      action: "urn:example:hr/GetEmployee",
      element: { namespace: "urn:example:hr:messages", name: "GetEmployee" },
    });
    expect(update?.headers).toMatchObject([
      { name: "Session", security: false },
    ]);
    expect(update?.notes.leftOut).toEqual([
      "extension: (any element): it is xs:any, which has no known content",
    ]);
    expect(get?.inputSchema).toEqual({
      type: "object",
      properties: {
        // From the file that is included without a namespace of its own.
        employeeId: {
          type: "string",
          description:
            "A whole number, written as text.\nAt least 1.\nAt most 9223372036854775807.",
        },
        at: { type: "string", description: "A date, such as 2026-12-28." },
      },
      required: ["employeeId"],
      additionalProperties: false,
    });
  });

  it("gives SOAP 1.2 for the port that has it", () => {
    const service = readWsdl(HR, "EmployeesSoap12");
    expect(service.version).toBe("1.2");
    expect(service.operations.map((o) => o.name)).toEqual(["GetEmployee"]);
  });
});

describe("a WSDL that imports another", () => {
  const main = (more = "") =>
    `<wsdl:definitions name="M" targetNamespace="urn:m" xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/" xmlns:soap="http://schemas.xmlsoap.org/wsdl/soap/" xmlns:t="urn:t"><wsdl:import namespace="urn:t" location="sub/abstract.wsdl"/>${more}<wsdl:service name="S"><wsdl:port name="P" binding="t:B"><soap:address location="https://x.example/"/></wsdl:port></wsdl:service></wsdl:definitions>`;

  it("has the parts of both, and is read once in a cycle", () => {
    const inner = wsdl({
      schemas: schema(OP),
      service: "",
      extra: '<wsdl:import namespace="urn:m" location="../service.wsdl"/>',
    });
    expect(
      readWsdl(filesOf(main(), { "sub/abstract.wsdl": inner })).operations,
    ).toHaveLength(1);
  });

  it("can import a schema, and says when a file is not there", () => {
    const outside = wsdl({
      schemas: "",
      extra: '<wsdl:import namespace="urn:t" location="t.xsd"/>',
    });
    const xsd = schema(OP).replace(
      "<xs:schema",
      '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"',
    );
    expect(
      readWsdl(filesOf(outside, { "t.xsd": xsd })).operations,
    ).toHaveLength(1);
    expect(readWsdl(filesOf(outside)).unusable[0]?.rule).toContain(
      "t.xsd was not read",
    );
  });
});

describe("the port", () => {
  const port = (name: string, binding = "t:B") =>
    `<wsdl:port name="${name}" binding="${binding}"><soap:address location="https://x.example/${name}"/></wsdl:port>`;
  const service = (name: string, ports: string) =>
    `<wsdl:service name="${name}">${ports}</wsdl:service>`;

  it("must be named when there are several, and is found by its name", () => {
    const two = { service: service("S", port("A") + port("B")) };
    expect(problem(() => read(two))).toContain(
      "several SOAP ports; name one with api.soap.port (--soap-port): S/A (SOAP 1.1), S/B (SOAP 1.1)",
    );
    expect(read(two, "B").port).toBe("B");
    expect(problem(() => read(two, "C"))).toContain('no SOAP port "C"');
  });

  it("is named with its service when two services have one of that name", () => {
    const two = { service: service("S", port("A")) + service("T", port("A")) };
    expect(problem(() => read(two, "A"))).toContain("<service>/<port>");
    expect(read(two, "T/A").title).toBe("T");
  });

  it("is only one for SOAP over HTTP", () => {
    expect(
      problem(() =>
        read({
          extra:
            '<wsdl:binding name="Get" type="t:PT"><h:binding xmlns:h="http://schemas.xmlsoap.org/wsdl/http/" verb="GET"/></wsdl:binding><wsdl:binding name="Jms" type="t:PT"><soap:binding transport="http://www.w3.org/2010/soapjms/"/></wsdl:binding>',
          service: service("S", port("A", "t:Get") + port("B", "t:Jms")),
        }),
      ),
    ).toContain("no port for SOAP 1.1 or 1.2 over HTTP");
  });

  it("comes from the only binding of a file without a service", () => {
    const found = read({ service: "" });
    expect(found).toMatchObject({ title: "B", version: "1.1" });
    expect(found.port).toBeUndefined();
    expect(found.address).toBeUndefined();
    expect(problem(() => read({ service: "" }, "P"))).toContain("no service");
  });
});

describe("an operation that cannot be used", () => {
  const bound = (operation: string) =>
    `<wsdl:operation name="Op">${operation}</wsdl:operation>`;

  it("has a message, an element or an answer that cannot be read", () => {
    const io = (input: string, output: string) =>
      ruleOf({
        messages:
          '<wsdl:message name="Bad"><wsdl:part name="p" element="t:Gone"/></wsdl:message><wsdl:message name="Pre"><wsdl:part name="p" element="zz:Op"/></wsdl:message>',
        portType: `<wsdl:operation name="Op"><wsdl:input message="t:${input}"/><wsdl:output message="t:${output}"/></wsdl:operation>`,
      });
    expect(io("None", "In")).toContain("input message is not in the WSDL");
    expect(io("Bad", "In")).toContain('element "Gone"');
    expect(io("Pre", "In")).toContain("prefix that is not declared");
    expect(io("In", "Bad")).toContain("its answer: Gone");
    expect(ruleOf({ bound: bound("") })).toContain(
      "does not say what the body",
    );
    expect(
      ruleOf({ bound: `<wsdl:operation>${LITERAL}</wsdl:operation>` }),
    ).toContain("its name");
  });

  it("is rpc, encoded, or has attachments", () => {
    const rpc = (use: string) =>
      ruleOf({
        style: "rpc",
        bound: bound(
          `<wsdl:input><soap:body use="${use}"/></wsdl:input><wsdl:output><soap:body use="${use}"/></wsdl:output>`,
        ),
      });
    expect(rpc("encoded")).toBe(
      "it is rpc/encoded, which is not supported and will not be",
    );
    expect(rpc("literal")).toBe(
      "it is rpc/literal, which is not supported yet",
    );
    expect(
      ruleOf({ bound: bound(LITERAL.replaceAll("literal", "encoded")) }),
    ).toContain("encoded");
    expect(
      ruleOf({
        bound: bound(
          '<wsdl:input><m:multipartRelated xmlns:m="http://schemas.xmlsoap.org/wsdl/mime/"/></wsdl:input>',
        ),
      }),
    ).toContain("attachments (MIME)");
  });

  it("has no body part, two, or one that is a type", () => {
    const parts = (content: string) =>
      ruleOf({
        messages: `<wsdl:message name="X">${content}</wsdl:message>`,
        portType:
          '<wsdl:operation name="Op"><wsdl:input message="t:X"/></wsdl:operation>',
      });
    expect(parts("")).toContain("has 0 parts");
    expect(
      parts(
        '<wsdl:part name="a" element="t:Op"/><wsdl:part name="b" element="t:Op"/>',
      ),
    ).toContain("has 2 parts");
    expect(parts('<wsdl:part name="a" type="xs:string"/>')).toContain(
      "by a type and not by an element",
    );
  });

  it("has a name that is there twice, or is not in the port type", () => {
    const twice = `${bound(LITERAL)}${bound(LITERAL)}`;
    expect(ruleOf({ bound: twice })).toContain("overloading");
    expect(read({ bound: twice }).unusable).toHaveLength(1);
    expect(ruleOf({ portType: "" })).toContain("port type");
    expect(
      ruleOf({
        portType:
          '<wsdl:operation name="Op"><wsdl:output message="t:In"/></wsdl:operation>',
      }),
    ).toContain("no input");
  });

  it("is one where the service asks, which only the order says", () => {
    const input = '<wsdl:input message="t:In"/>';
    const output = '<wsdl:output message="t:In"/>';
    const portType = (content: string) => ({
      portType: `<wsdl:operation name="Op">${content}</wsdl:operation>`,
    });
    expect(ruleOf(portType(output + input))).toContain(
      "output comes before its input",
    );
    expect(read(portType(output + input)).operations).toEqual([]);
    expect(read(portType(input + output)).operations).toHaveLength(1);
  });

  it("has an action that cannot be put in a header", () => {
    for (const action of ["a&#10;b", "a&quot;b", "caf\u00e9"])
      expect(
        ruleOf({
          bound: bound(`<soap:operation soapAction="${action}"/>${LITERAL}`),
        }),
        action,
      ).toContain("SOAP action");
    expect(read({ bound: bound(LITERAL) }).operations[0]?.action).toBe("");
  });

  it("stops startup when it is listed, and is a warning when it is not", () => {
    const service = readWsdl(HR);
    const { warnings, operations } = describeSoap(
      "https://hr.example.com/services/Employees/",
      service,
      new Map([["UpdateAddress", {}]]),
    );
    expect(operations.every((o) => o.isWrite)).toBe(true);
    expect(warnings.map((w) => w.code)).toEqual([
      "soap-part-left-out",
      "soap-header-not-sent",
      "unusable-soap-operation",
    ]);
    expect(() =>
      describeSoap("https://x.example/", service, new Map([["Attach", {}]])),
    ).toThrow(/"Attach" cannot be used: content: it has mixed content/);
  });
});

describe("a write", () => {
  it("is every operation whose entry does not say access: read", () => {
    const { operations } = describeSoap(
      "https://x.example/",
      readWsdl(HR),
      new Map([
        ["GetEmployee", { access: "read" as const }],
        ["UpdateAddress", { access: "write" as const }],
      ]),
    );
    expect(operations.map((o) => [o.operationId, o.isWrite])).toEqual([
      ["GetEmployee", false],
      ["UpdateAddress", true],
    ]);
  });
});

describe("what the operator is told of the whole service", () => {
  const warnings = (
    parts: Partial<WsdlParts>,
    url = "https://soap.example.com/s",
  ) => describeSoap(url, read(parts), new Map()).warnings;

  it("the address in the WSDL has no effect, and a different one is shown", () => {
    expect(warnings({})).toEqual([]);
    expect(warnings({}, "https://other.example/")).toEqual([
      {
        code: "soap-address-differs",
        message:
          'the WSDL gives the address "https://soap.example.com/s"; calls go to api.soap.url, https://other.example/',
      },
    ]);
  });

  it("a policy that asks for signing, encryption or WS-Addressing", () => {
    const policy = (body: string) => ({
      extra: `<p:Policy xmlns:p="http://schemas.xmlsoap.org/ws/2004/09/policy" xmlns:u="urn:wsu" u:Id="Pol">${body}</p:Policy>`,
      service:
        '<wsdl:service name="S"><wsdl:port name="P" binding="t:B"><p:PolicyReference xmlns:p="http://schemas.xmlsoap.org/ws/2004/09/policy" URI="#Pol"/><soap:address location="https://soap.example.com/s"/></wsdl:port></wsdl:service>',
    });
    const sp =
      'xmlns:sp="http://docs.oasis-open.org/ws-sx/ws-securitypolicy/200702"';
    const found = warnings(
      policy(
        `<sp:SignedParts ${sp}/><a:UsingAddressing xmlns:a="http://www.w3.org/2006/05/addressing/wsdl"/>`,
      ),
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      code: "soap-policy",
      message: expect.stringContaining("WS-Addressing and signing") as string,
    });
    // Optional addressing, and an unknown and a circular reference.
    const optional = (value: string) =>
      warnings(
        policy(
          `<p:PolicyReference URI="#None"/><p:PolicyReference URI="#Pol"/><sp:SymmetricBinding ${sp}/><sp:EncryptedParts ${sp}/><a:Addressing xmlns:a="http://www.w3.org/2007/05/addressing/metadata" p:Optional="${value}"/>`,
        ),
      )[0]?.message;
    expect(optional("true")).toContain(
      "asks for encryption and signing or encryption,",
    );
    expect(optional("false")).toContain("WS-Addressing");
    // TLS and a username token ask for neither.
    expect(
      warnings(policy(`<sp:TransportBinding ${sp}/><sp:UsernameToken ${sp}/>`)),
    ).toEqual([]);
  });
});

describe("a file that is not a WSDL 1.1", () => {
  const of = (text: string) => problem(() => readWsdl(filesOf(text)));

  it("is refused with what it is", () => {
    expect(of('<description xmlns="http://www.w3.org/ns/wsdl"/>')).toContain(
      "WSDL 2.0",
    );
    expect(of("<html/>")).toContain("not wsdl:definitions");
    expect(of("not xml")).toContain("service.wsdl");
    expect(of('<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>')).toContain("DOCTYPE");
    const deep = MAX_XML_DEPTH + 1;
    expect(of("<a>".repeat(deep) + "</a>".repeat(deep))).toContain(
      String(MAX_XML_DEPTH),
    );
  });
});

describe("a name with a prefix", () => {
  it("is resolved where it is written", () => {
    const root = parseTree(
      '<a xmlns="urn:d" xmlns:p="urn:1"><b xmlns:p="urn:2"/></a>',
    );
    const inner = root.children[0];
    if (inner === undefined) throw new Error("no child");
    expect(resolveQName(root, "p:x")).toEqual({ ns: "urn:1", local: "x" });
    expect(resolveQName(inner, "p:x")).toEqual({ ns: "urn:2", local: "x" });
    expect(resolveQName(inner, "x")).toEqual({ ns: "urn:d", local: "x" });
    expect(resolveQName(inner, "q:x")).toBeUndefined();
  });
});

describe("the address of another file", () => {
  it("of a download is a URL from the file that names it", () => {
    const base = "https://a.example/dir/s?wsdl";
    expect(resolveLocation(base, "../x.xsd#f")).toEqual({
      address: "https://a.example/x.xsd",
    });
    expect(resolveLocation(base, "?xsd=1")).toEqual({
      address: "https://a.example/dir/s?xsd=1",
    });
    expect(resolveLocation(base, "file:///etc/passwd")).toHaveProperty(
      "refused",
    );
  });

  it("of a local file stays in the folder of the WSDL", () => {
    expect(resolveLocation("xsd/a.xsd", "../b.xsd")).toEqual({
      address: "b.xsd",
    });
    for (const out of [
      "../../b.xsd",
      "/etc/passwd",
      "..\\b.xsd",
      "%2e%2e/%2e%2e/b.xsd",
      "https://a.example/b.xsd",
      "//a.example/b.xsd",
      "file:///b.xsd",
      "",
    ])
      expect(resolveLocation("xsd/a.xsd", out), out).toHaveProperty("refused");
  });
});

describe("the snapshot", () => {
  it("gives back the files, with a line of a file on a line of its own", () => {
    const files = {
      files: [
        { address: "a.wsdl", text: "one\r\ntwo \u00e9\n" },
        { address: "b", base: "https://b.example/", text: "" },
      ],
      missing: [{ address: "c", reason: "gone" }],
    };
    const bytes = renderSnapshot(files);
    expect(parseSnapshot(bytes, 1000)).toEqual(files);
    expect(new TextDecoder().decode(bytes)).toContain('    "two \u00e9",\n');
  });

  it("is refused when it is something else, or holds too much", () => {
    const bytes = (value: unknown) =>
      new TextEncoder().encode(JSON.stringify(value));
    expect(problem(() => parseSnapshot(bytes({ files: [] }), 99))).toContain(
      "not a snapshot",
    );
    const whole = {
      format: "instant-mcp-wsdl",
      files: [{ address: "a", lines: [] }],
      missing: [],
    };
    expect(
      problem(() => parseSnapshot(bytes({ ...whole, version: 2 }), 99)),
    ).toContain("version 1");
    expect(problem(() => parseSnapshot(new Uint8Array([123]), 99))).toBe(
      "it is not JSON",
    );
    expect(
      problem(() =>
        parseSnapshot(renderSnapshot(filesOf("x".repeat(100))), 99),
      ),
    ).toContain("api.maxDocumentBytes");
  });
});

describe("what changed", () => {
  const of = (body: string, more: Partial<WsdlParts> = {}) =>
    read({
      schemas: schema(
        `<xs:element name="Op"><xs:complexType><xs:sequence>${body}</xs:sequence></xs:complexType></xs:element>`,
      ),
      ...more,
    });
  const a = '<xs:element name="a" type="xs:string"/>';
  const was = of(a);
  const diff = (now: ReturnType<typeof of>, listed = ["Op"]) =>
    compareServices(was, now, new Set(listed));

  it("is nothing for other words, prefixes and type names", () => {
    const now = read({
      schemas: `<x:schema xmlns:x="http://www.w3.org/2001/XMLSchema" xmlns:q="urn:t" targetNamespace="urn:t" elementFormDefault="qualified">
        <x:element name="Op" type="q:Named"/><x:complexType name="Named"><x:annotation><x:documentation>New.</x:documentation></x:annotation><x:sequence><x:element name="a" type="x:string"/></x:sequence></x:complexType></x:schema>`,
    });
    expect(diff(now).operations).toEqual([]);
  });

  it("sees the default of an element, and a rule about it", () => {
    const by = (value: string) => of(a.replace("/>", ` default="${value}"/>`));
    expect(
      compareServices(by("A"), by("A"), new Set(["Op"])).operations,
    ).toEqual([]);
    const unique = of(
      a.replace(
        "/>",
        '><xs:unique name="U"><xs:selector xpath="b"/><xs:field xpath="c"/></xs:unique></xs:element>',
      ),
    );
    for (const [before, now] of [
      [by("A"), by("B")],
      [was, by("A")],
      [was, unique],
    ] as const)
      expect(
        compareServices(before, now, new Set(["Op"])).operations,
      ).toMatchObject([{ inputChanged: true, newRequired: [] }]);
  });

  it("sees what a rule says, and not how it is written", () => {
    const by = (rule: string) => of(a.replace("/>", `>${rule}</xs:element>`));
    const key = (selector: string, field: string, more = "") =>
      `<xs:key name="K" ${more}><xs:selector xpath="${selector}"/><xs:field xpath="${field}"/></xs:key>`;
    const ref = (refer: string) =>
      `<xs:keyref name="R" refer="${refer}"><xs:selector xpath="t:c"/><xs:field xpath="@id"/></xs:keyref>`;
    const before = by(key("t:b", "@id"));
    const changed = (x: typeof before, y: typeof before) =>
      compareServices(x, y, new Set(["Op"])).operations.length > 0;
    for (const same of [
      key("child::t:b", "attribute::id"),
      key(" t:b ", "@id"),
      key("q:b", "@id", 'xmlns:q="urn:t"'),
    ])
      expect(changed(before, by(same)), same).toBe(false);
    for (const other of [
      key("t:b", "@code"),
      key("t:c", "@id"),
      key(".//t:b", "@id"),
      key("u:b", "@id"),
      key("b", "@id"),
      key("t:b|t:c", "@id"),
      key("t:b", "@id").replace("</xs:key>", '<xs:field xpath="@x"/></xs:key>'),
      key("t:b", "@id").replaceAll("xs:key", "xs:unique"),
    ])
      expect(changed(before, by(other)), other).toBe(true);
    expect(changed(by(ref("t:K")), by(ref("t:L")))).toBe(true);
    expect(changed(by(ref("t:K")), by(ref("t:K")))).toBe(false);
  });

  it("is nothing for another order where order says nothing", () => {
    const type = (values: string[], attributes: string[], all: string[]) =>
      read({
        schemas: schema(
          `<xs:element name="Op"><xs:complexType><xs:all>${all.map((n) => `<xs:element name="${n}" type="t:${n}"/>`).join("")}</xs:all>${attributes.map((n) => `<xs:attribute name="${n}" type="t:x"/>`).join("")}</xs:complexType></xs:element><xs:simpleType name="x"><xs:restriction base="xs:string">${values.map((v) => `<xs:enumeration value="${v}"/>`).join("")}</xs:restriction></xs:simpleType><xs:simpleType name="y"><xs:restriction base="xs:int"/></xs:simpleType>`,
        ),
      });
    const one = type(["1", "2"], ["m", "n"], ["x", "y"]);
    const two = type(["2", "1"], ["n", "m"], ["y", "x"]);
    expect(compareServices(one, two, new Set(["Op"])).operations).toEqual([]);
    const three = type(["2", "3"], ["n", "m"], ["y", "x"]);
    expect(
      compareServices(one, three, new Set(["Op"])).operations,
    ).toHaveLength(1);
    // In a sequence the order is part of the message.
    const b = a.replace('"a"', '"b"');
    expect(
      compareServices(of(a + b), of(b + a), new Set(["Op"])).operations,
    ).toHaveLength(1);
  });

  it("names new required input, also inside a list", () => {
    const now = of(
      `${a}<xs:element name="b" maxOccurs="9"><xs:complexType><xs:sequence><xs:element name="c" type="xs:int"/><xs:element name="d" type="xs:int" minOccurs="0"/></xs:sequence></xs:complexType></xs:element>`,
    );
    expect(diff(now).operations).toMatchObject([
      { usable: true, inputChanged: true, newRequired: ["b", "b[].c"] },
    ]);
  });

  it("sees a limit, a namespace and an action", () => {
    expect(
      diff(of(a.replace("/>", ' form="unqualified"/>'))).operations,
    ).toMatchObject([{ inputChanged: true, newRequired: [] }]);
    expect(
      diff(
        of(a, {
          bound: `<wsdl:operation name="Op"><soap:operation soapAction="new"/>${LITERAL}</wsdl:operation>`,
        }),
      ).operations,
    ).toMatchObject([
      { actionChanged: true, inputChanged: false, answerChanged: false },
    ]);
  });

  it("names a listed operation that can be used now and could not before", () => {
    const broken = of('<xs:element name="a" type="t:Gone"/>');
    const change = {
      operationId: "Op",
      usable: true,
      wasUsable: false,
      newRequired: ["a"],
      inputChanged: true,
      answerChanged: true,
      actionChanged: true,
      headersChanged: true,
      newHeaders: [],
    };
    expect(compareServices(broken, was, new Set(["Op"])).operations).toEqual([
      change,
    ]);
    // Also when it was not there at all.
    expect(
      compareServices(readWsdl(HR), was, new Set(["Op"])).operations,
    ).toEqual([change]);
    // Nothing is known of what it was.
    expect(compareServices(undefined, was, new Set(["Op"])).operations).toEqual(
      [],
    );
  });

  it("says why an operation cannot be used, or that it is gone", () => {
    expect(diff(of("<xs:any/>")).operations).toMatchObject([
      { usable: false, problem: expect.stringContaining("xs:any") as string },
    ]);
    expect(diff(was, ["Op", "Old"]).operations).toMatchObject([
      {
        operationId: "Old",
        usable: false,
        problem: "it is gone from the WSDL",
      },
    ]);
  });

  it("names what becomes required inside a group that may be left out", () => {
    const group = (min: string, order = "sequence") =>
      of(
        `${a}<xs:${order} minOccurs="0"><xs:element name="b" type="xs:string"/><xs:element name="c" type="xs:string" ${min}/></xs:${order}>`,
      );
    const names = (x: typeof was, y: typeof was) =>
      compareServices(x, y, new Set(["Op"])).operations.map(
        (o) => o.newRequired,
      );
    const optional = 'minOccurs="0"';
    expect(names(group(optional), group(""))).toEqual([["c"]]);
    // Not a new demand: it had to be given before, or need not be now.
    expect(names(group(""), group(optional))).toEqual([[]]);
    // A branch of a choice is asked for by nothing beside it.
    expect(names(group(optional, "choice"), group("", "choice"))).toEqual([[]]);
    // Inside an element that can be null, and is written as a copy.
    const inside = (min: string) =>
      of(
        `<xs:element name="o" nillable="true" maxOccurs="2"><xs:complexType><xs:sequence minOccurs="0"><xs:element name="b" type="xs:string"/><xs:element name="c" type="xs:string" ${min}/></xs:sequence></xs:complexType></xs:element>`,
      );
    expect(names(inside(optional), inside(""))).toEqual([["o[].c"]]);
  });

  describe("types", () => {
    const typed = (body: string, types: string) =>
      read({
        schemas: schema(
          `<xs:element name="Op"><xs:complexType><xs:sequence>${body}</xs:sequence></xs:complexType></xs:element>${types}`,
        ),
      });
    const changed = (x: typeof was, y: typeof was) =>
      compareServices(x, y, new Set(["Op"])).operations.length > 0;
    const node = (name: string, next: string, more = "") =>
      `<xs:complexType name="${name}"><xs:sequence><xs:element name="n" type="t:${next}" minOccurs="0"/>${more}</xs:sequence></xs:complexType>`;
    const two = (x: string, y: string) =>
      `<xs:element name="x" type="t:${x}"/><xs:element name="y" type="t:${y}"/>`;

    it("are the same when they are equal, whatever they are called", () => {
      const one = typed(two("A", "A"), node("A", "A"));
      for (const [body, types] of [
        [two("A", "B"), node("A", "A") + node("B", "B")],
        // Two that hold one another are one that holds itself.
        [two("A", "B"), node("A", "B") + node("B", "A")],
        [two("C", "A"), node("A", "A") + node("C", "A")],
      ] as const)
        expect(changed(one, typed(body, types)), types).toBe(false);
      const extra = '<xs:element name="m" type="xs:int" minOccurs="0"/>';
      for (const types of [
        node("A", "A") + node("B", "B", extra),
        // The difference is one type further.
        node("A", "A") + node("B", "C") + node("C", "C", extra),
      ])
        expect(changed(one, typed(two("A", "B"), types)), types).toBe(true);
    });

    it("are compared by themselves when there is too much to compare", () => {
      // In the answer: an input as deep as this is refused.
      const extra = '<xs:element name="m" type="xs:int" minOccurs="0"/>';
      const chain = Array.from({ length: 150 }, (_, i) =>
        i < 149 ? node(`N${i}`, `N${i + 1}`) : node(`N${i}`, `N${i}`, extra),
      ).join("");
      const long = (x: string, y: string, beside = "") =>
        read({
          schemas: schema(
            `${OP}<xs:element name="Out"><xs:complexType><xs:sequence>${two(x, y)}</xs:sequence></xs:complexType></xs:element>${chain}${beside}`,
          ),
          messages:
            '<wsdl:message name="Out"><wsdl:part name="p" element="t:Out"/></wsdl:message>',
          portType:
            '<wsdl:operation name="Op"><wsdl:input message="t:In"/><wsdl:output message="t:Out"/></wsdl:operation>',
        });
      expect(long("N0", "N0").operations).toHaveLength(1);
      expect(changed(long("N0", "N0"), long("N0", "N0"))).toBe(false);
      expect(changed(long("N0", "N0"), long("N0", "N1"))).toBe(true);
      // An equal type is then told apart by its name, and never missed.
      expect(changed(long("N0", "N0"), long("N0", "M", node("M", "N1")))).toBe(
        true,
      );
    });

    const text = (facets: string, base = "string") =>
      typed(
        '<xs:element name="a" type="t:T"/>',
        `<xs:simpleType name="T"><xs:restriction base="xs:${base}">${facets}</xs:restriction></xs:simpleType>`,
      );
    it("differ by what xs:whiteSpace does", () => {
      const space = (value: string) => `<xs:whiteSpace value="${value}"/>`;
      expect(changed(text(space("preserve")), text(space("replace")))).toBe(
        true,
      );
      expect(changed(text(space("preserve")), text(""))).toBe(false);
      expect(
        changed(
          text(space("replace"), "normalizedString"),
          text("", "normalizedString"),
        ),
      ).toBe(false);
    });

    it("differ by each pattern, and not by the words that join them", () => {
      const patterns = (...all: string[]) =>
        text(all.map((p) => `<xs:pattern value="${p}"/>`).join(""));
      expect(changed(patterns("a", "b"), patterns("a or b"))).toBe(true);
      expect(changed(patterns("a", "b"), patterns("b", "a"))).toBe(false);
      expect(
        patterns("a", "b").operations[0]?.inputSchema.properties["a"],
      ).toMatchObject({
        description:
          "Must match the XSD pattern a or b (not checked before the call).",
      });
    });

    it("mentions what may newly stand in place of one, and changes nothing", () => {
      const pet =
        '<xs:complexType name="Pet"><xs:sequence><xs:element name="n" type="xs:string"/></xs:sequence></xs:complexType>';
      const made = (name: string, base: string, more = "") =>
        `<xs:complexType name="${name}" ${more}><xs:complexContent><xs:extension base="t:${base}"/></xs:complexContent></xs:complexType>`;
      const heads =
        '<xs:element name="H" type="xs:string"/><xs:element name="M1" substitutionGroup="t:H" type="xs:string"/>';
      const body = '<xs:element name="p" type="t:Pet"/><xs:element ref="t:H"/>';
      const old = typed(body, pet + made("Cat", "Pet") + heads);
      const now = typed(
        body,
        pet +
          made("Cat", "Pet") +
          made("Hound", "Pet", 'abstract="true"') +
          made("Dog", "Hound") +
          heads +
          '<xs:element name="M2" substitutionGroup="t:H" type="xs:string"/>',
      );
      expect(compareServices(old, now, new Set(["Op"]))).toMatchObject({
        operations: [],
        newSubstitutes: [
          {
            operationId: "Op",
            names: ["Dog in place of Pet", "M2 in place of H"],
          },
        ],
      });
      expect(compareServices(now, old, new Set(["Op"])).newSubstitutes).toEqual(
        [],
      );
    });
  });

  it("sees the headers, the address and the policies", () => {
    const header = (part: string) =>
      of(a, {
        messages: `<wsdl:message name="H"><wsdl:part name="h" element="${part}"/></wsdl:message>`,
        bound: `<wsdl:operation name="Op"><soap:operation soapAction="urn:t/Op"/><wsdl:input><soap:body use="literal"/><soap:header message="t:H" part="h" use="literal"/></wsdl:input><wsdl:output><soap:body use="literal"/></wsdl:output></wsdl:operation>`,
      });
    const change = (x: typeof was, y: typeof was) =>
      compareServices(x, y, new Set(["Op"]));
    expect(change(was, header("t:Auth")).operations).toMatchObject([
      { headersChanged: true, newHeaders: ["Auth"], inputChanged: false },
    ]);
    // Another namespace is another header.
    expect(change(header("t:Auth"), header("u:Auth")).operations).toMatchObject(
      [{ newHeaders: ["Auth"] }],
    );
    expect(change(header("t:Auth"), was).operations).toMatchObject([
      { headersChanged: true, newHeaders: [] },
    ]);
    expect(change(header("t:Auth"), header("t:Auth")).operations).toEqual([]);

    const moved = of(a, {
      service:
        '<wsdl:service name="S"><wsdl:port name="P" binding="t:B"><soap:address location="https://new.example.com/s"/></wsdl:port></wsdl:service>',
    });
    expect(change(was, moved)).toMatchObject({
      operations: [],
      address: {
        old: "https://soap.example.com/s",
        new: "https://new.example.com/s",
      },
      policies: null,
    });
    expect(change(was, was)).toMatchObject({ address: null, policies: null });

    const policy = (content: string, id = "P1") =>
      of(a, {
        extra: `<wsp:Policy xmlns:wsp="urn:wsp" xmlns:wsu="urn:wsu" xmlns:sp="http://docs.oasis-open.org/ws-sx/ws-securitypolicy/200702" wsu:Id="${id}">${content}</wsp:Policy>`,
        service: `<wsdl:service name="S"><wsdl:port name="P" binding="t:B"><wsp:PolicyReference xmlns:wsp="urn:wsp" URI="#${id}"/><soap:address location="https://soap.example.com/s"/></wsdl:port></wsdl:service>`,
      });
    expect(change(was, policy("<sp:SignedParts/>")).policies).toEqual({
      old: [],
      new: ["signing"],
    });
    // Its name says nothing. Something that is not warned of still counts.
    expect(
      change(policy("<sp:SignedParts/>"), policy("<sp:SignedParts/>", "Q"))
        .policies,
    ).toBeNull();
    expect(
      change(policy(""), policy("<sp:TransportBinding/>")).policies,
    ).toEqual({ old: [], new: [] });

    // What is signed can be said by the text of an assertion alone.
    const signed = (path: string, ns = 'xmlns:m="urn:m"', more = "") =>
      policy(
        `<sp:SignedElements ${ns}><sp:XPath>${path}</sp:XPath>${more}</sp:SignedElements>`,
      );
    const signs = signed("//m:Order/child::m:Id");
    for (const other of [
      signed("//m:Order/child::m:Total"),
      signed("<![CDATA[//m:Order]]>"),
      // The same text, about another namespace.
      signed("//m:Order/child::m:Id", 'xmlns:m="urn:other"'),
    ])
      expect(change(signs, other).policies).toEqual({
        old: ["signing"],
        new: ["signing"],
      });
    for (const same of [
      signed("\n  //m:Order/child::m:Id\n"),
      signed("//q:Order/child::q:Id", 'xmlns:q="urn:m"'),
      signed(
        "//m:Order/child::m:Id",
        'xmlns:m="urn:m"',
        "<wsdl:documentation>Words.</wsdl:documentation>",
      ),
    ])
      expect(change(signs, same).policies).toBeNull();
    // In quotes, each space and each prefix is part of a value.
    const both = 'xmlns:m="urn:m" xmlns:n="urn:m"';
    const having = (literal: string) =>
      signed(`//m:Order[@id=${literal}]`, both);
    for (const [x, y] of [
      ["'a  b'", "'a b'"],
      ["'m:x'", "'n:x'"],
      ['"m:x"', '"n:x"'],
      [`"it's  m:x"`, `"it's  n:x"`],
    ] as const)
      expect(change(having(x), having(y)).policies, x).not.toBeNull();
    // Outside them nothing changed, also after a quote that does not end.
    expect(
      change(
        having("'a  b']  /m:Id[.='c'"),
        signed("//n:Order[@id='a  b'] /n:Id[.='c']", both),
      ).policies,
    ).toBeNull();
    expect(
      change(signed("it's m:x", both), signed("it's  n:x", both)).policies,
    ).toBeNull();
    // A long word is read once, not once from each of its letters.
    const started = performance.now();
    expect(
      change(signs, signed("a".repeat(1_000_000))).policies,
    ).not.toBeNull();
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it("sees where a policy is attached", () => {
    const ref = '<wsp:PolicyReference xmlns:wsp="urn:wsp" URI="#P1"/>';
    const operation = (name: string, on = "", input = "", output = "") =>
      `<wsdl:operation name="${name}">${on}<soap:operation soapAction="urn:t/${name}"/><wsdl:input>${input}<soap:body use="literal"/></wsdl:input><wsdl:output>${output}<soap:body use="literal"/></wsdl:output></wsdl:operation>`;
    const service = (names: string[], bound: string) =>
      of(a, {
        extra:
          '<wsp:Policy xmlns:wsp="urn:wsp" xmlns:wsu="urn:wsu" xmlns:sp="http://docs.oasis-open.org/ws-sx/ws-securitypolicy/200702" wsu:Id="P1"><sp:SignedParts/></wsp:Policy>',
        portType: names
          .map(
            (n) =>
              `<wsdl:operation name="${n}"><wsdl:input message="t:In"/><wsdl:output message="t:In"/></wsdl:operation>`,
          )
          .join(""),
        bound,
      });
    const policies = (x: typeof was, y: typeof was) =>
      compareServices(x, y, new Set(["Op"])).policies;
    const signing = { old: ["signing"], new: ["signing"] };
    const two = ["Op", "B"];
    const one = service(two, operation("Op", ref) + operation("B"));
    for (const other of [
      operation("Op", ref) + operation("B", ref),
      operation("Op") + operation("B", ref),
      operation("Op", "", ref) + operation("B"),
      ref + operation("Op", ref) + operation("B"),
    ])
      expect(policies(one, service(two, other)), other).toEqual(signing);
    expect(
      policies(
        service(two, operation("Op", "", ref) + operation("B")),
        service(two, operation("Op", "", "", ref) + operation("B")),
      ),
    ).toEqual(signing);
    // However deep, a place takes no more room.
    const deep = (n: number) =>
      service(
        two,
        operation("Op", `${"<x>".repeat(n)}${ref}${"</x>".repeat(n)}`) +
          operation("B"),
      );
    expect(policies(deep(50), deep(50))).toBeNull();
    expect(policies(deep(50), deep(49))).toEqual(signing);
    // The order of operations is none, and a new one is no change of a policy,
    expect(
      policies(one, service(two, operation("B") + operation("Op", ref))),
    ).toBeNull();
    const three = [...two, "C"];
    const more = service(
      three,
      operation("Op", ref) + operation("B") + operation("C", ref),
    );
    expect(policies(one, more)).toBeNull();
    expect(policies(more, one)).toBeNull();
    // unless it asks for what none did.
    expect(
      policies(
        service(two, operation("Op") + operation("B")),
        service(three, operation("Op") + operation("B") + operation("C", ref)),
      ),
    ).toEqual({ old: [], new: ["signing"] });
  });

  it("counts what is not listed", () => {
    expect(diff(of("<xs:any/>"), []).other).toEqual({
      added: 0,
      removed: 0,
      changed: 1,
    });
    expect(compareServices(was, readWsdl(HR), new Set()).other).toEqual({
      added: 3,
      removed: 1,
      changed: 0,
    });
  });
});
