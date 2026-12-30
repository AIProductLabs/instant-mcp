// From XSD to the tool's input (#302, specs/271-soap-wsdl): one schema for
// each row of its table and for each refusal, the names, and the limits.
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { validateXML } from "xmllint-wasm";
import {
  builtinType,
  limitProblem,
  type SimpleType,
} from "../src/soap/simple.js";
import { Schemas } from "../src/soap/schemas.js";
import { readWsdl, type UsableSoapOperation } from "../src/soap/wsdl.js";
import { filesOf, schema, serviceOf, wsdl } from "./helpers/wsdl.js";

/** `t:Op` with this content, and other definitions beside it. */
const op = (content: string, beside = "") =>
  serviceOf(
    `<xs:element name="Op"><xs:complexType>${content}</xs:complexType></xs:element>${beside}`,
  );
const seq = (items: string, beside = "") =>
  op(`<xs:sequence>${items}</xs:sequence>`, beside);

function usable(service: ReturnType<typeof serviceOf>): UsableSoapOperation {
  const [operation] = service.operations;
  if (operation === undefined)
    throw new Error(service.unusable[0]?.rule ?? "no operation");
  return operation;
}
const input = (service: ReturnType<typeof serviceOf>) =>
  usable(service).inputSchema;
const rule = (service: ReturnType<typeof serviceOf>) => {
  expect(service.operations).toEqual([]);
  return service.unusable[0]?.rule ?? "";
};
const accepts = (service: ReturnType<typeof serviceOf>) => {
  const check = new Ajv2020({ strict: false }).compile(input(service));
  return (value: unknown) => check(value);
};
const el = (name: string, type = "xs:string", more = "") =>
  `<xs:element name="${name}" type="${type}" ${more}/>`;

describe("each row of the XSD table", () => {
  it("sequence and all: a closed object, required by minOccurs", () => {
    for (const order of ["sequence", "all"]) {
      const made = input(
        op(
          `<xs:${order}>${el("a")}${el("b", "xs:int", 'minOccurs="0"')}</xs:${order}>`,
        ),
      );
      expect(made).toMatchObject({
        type: "object",
        required: ["a"],
        additionalProperties: false,
      });
      expect(Object.keys(made.properties)).toEqual(["a", "b"]);
    }
  });

  it("choice: says which fields of a branch may be left out", () => {
    const optional = 'minOccurs="0"';
    const of = (branch: string) =>
      input(op(`<xs:choice>${branch}${el("z")}</xs:choice>`)).description;
    const sequence = (items: string, more = "") =>
      `<xs:sequence ${more}>${items}</xs:sequence>`;
    expect(of(sequence(el("a", "xs:string", optional) + el("b")))).toBe(
      "Give exactly one of: a (optional) with b; z.\nWhen any of a, b is given, b must be given.",
    );
    // Also in a group that may be left out, and in one inside a choice.
    expect(of(sequence(sequence(el("a") + el("b"), optional) + el("c")))).toBe(
      "Give exactly one of: a (optional) with b (optional) with c; z.\nWhen any of a, b, c is given, c must be given.\nWhen any of a, b is given, a, b must be given.",
    );
    const inner = `<xs:choice>${sequence(el("a", "xs:string", optional) + el("b"))}${el("c")}</xs:choice>`;
    expect(of(sequence(inner + el("d")))).toContain(
      "Give exactly one of: one of (a (optional) with b; c) with d; z.",
    );
    expect(of(sequence(sequence(inner, optional) + el("d")))).toContain(
      "one of (a (optional) with b; c) (optional) with d; z.",
    );
    // With one field there is nothing to tell apart.
    expect(of(el("a", "xs:string", optional))).toBe(
      "Give at most one of: a; z.",
    );
  });

  it("maxOccurs: an array with its limits; 0 is no field", () => {
    const { properties, required } = input(
      seq(
        el("a", "xs:string", 'minOccurs="2" maxOccurs="5"') +
          el("b", "xs:string", 'minOccurs="0" maxOccurs="unbounded"') +
          el("c", "xs:string", 'minOccurs="0" maxOccurs="0"'),
      ),
    );
    expect(properties).toEqual({
      a: {
        type: "array",
        items: { type: "string" },
        minItems: 2,
        maxItems: 5,
      },
      b: { type: "array", items: { type: "string" } },
    });
    expect(required).toEqual(["a"]);
  });

  it("choice: every branch optional, and the description says how many", () => {
    const one = input(
      op(
        `<xs:choice>${el("a")}<xs:sequence>${el("b")}${el("c")}</xs:sequence></xs:choice>`,
      ),
    );
    expect(one.required).toBeUndefined();
    expect(one.description).toContain("Give exactly one of: a; b with c.");
    expect(one.description).toContain(
      "When any of b, c is given, b, c must be given.",
    );
    expect(
      input(op(`<xs:choice minOccurs="0">${el("a")}${el("b")}</xs:choice>`))
        .description,
    ).toContain("Give at most one of: a; b.");
  });

  it("an optional group of several: what comes together is said", () => {
    const made = input(
      op(
        `<xs:sequence minOccurs="0">${el("a")}${el("b", "xs:string", 'minOccurs="0"')}</xs:sequence>`,
      ),
    );
    expect(made.required).toBeUndefined();
    expect(made.description).toBe(
      "When any of a, b is given, a must be given.",
    );
  });

  it("the rules are said to the end, however long", () => {
    const pairs = (count: number) =>
      op(
        `<xs:sequence><xs:annotation/>${Array.from(
          { length: count },
          (_, i) =>
            `<xs:choice>${el(`left${i}`)}${el(`right${i}`)}</xs:choice>`,
        ).join("")}</xs:sequence>`,
      );
    const { description } = input(pairs(110));
    expect(description?.length).toBeGreaterThan(4096);
    expect(description?.split("\n")).toHaveLength(110);
    expect(description).toMatch(/exactly one of: left109; right109\.$/);
    // Rules that do not fit at all make the operation unusable.
    expect(rule(pairs(3000))).toContain("its input schema is");
    // So for the patterns of a value.
    const pattern = `[a-z]{1,9}${"x".repeat(5000)}`;
    expect(
      input(
        seq(
          `<xs:element name="a"><xs:simpleType><xs:restriction base="xs:string"><xs:pattern value="${pattern}"/></xs:restriction></xs:simpleType></xs:element>`,
        ),
      ).properties["a"],
    ).toMatchObject({
      description: expect.stringContaining(pattern) as string,
    });
  });

  it("a choice stays one where the fields around it are named", () => {
    const described = (content: string) => input(op(content)).description;
    const choice = (items: string, more = "") =>
      `<xs:choice ${more}>${items}</xs:choice>`;
    const ab = el("a") + el("b");
    expect(
      described(
        `<xs:sequence minOccurs="0">${choice(ab)}${el("c")}</xs:sequence>`,
      ),
    ).toBe(
      "When any of a, b, c is given, one of (a; b), c must be given.\nGive at most one of: a; b.",
    );
    // Alone in its group, it says all there is to say.
    expect(
      described(`<xs:sequence minOccurs="0">${choice(ab)}</xs:sequence>`),
    ).toBe("Give at most one of: a; b.");
    // As a branch, and in one.
    expect(described(choice(choice(ab) + el("c")))).toBe(
      "Give exactly one of: one of (a; b); c.\nGive at most one of: a; b.",
    );
    expect(
      described(
        choice(
          `<xs:sequence>${choice(ab, 'minOccurs="0"')}${el("c")}</xs:sequence>${el("d")}`,
        ),
      ),
    ).toBe(
      "Give exactly one of: at most one of (a; b) with c; d.\nWhen any of a, b, c is given, c must be given.\nGive at most one of: a; b.",
    );
    // What a group inside may leave out is not needed either.
    expect(
      described(
        `<xs:sequence minOccurs="0"><xs:sequence>${el("a")}${el("b", "xs:string", 'minOccurs="0"')}</xs:sequence>${el("c")}</xs:sequence>`,
      ),
    ).toContain("When any of a, b, c is given, a, c must be given.");
  });

  it("a repeated group of one element is that element, more often", () => {
    expect(
      input(op(`<xs:sequence maxOccurs="unbounded">${el("a")}</xs:sequence>`))
        .properties["a"],
    ).toEqual({ type: "array", items: { type: "string" }, minItems: 1 });
  });

  it("extension: the fields of the base, then its own", () => {
    const made = input(
      seq(
        el("x", "t:Derived"),
        `<xs:complexType name="Base"><xs:sequence>${el("a")}</xs:sequence><xs:attribute name="p"/></xs:complexType>
         <xs:complexType name="Derived"><xs:complexContent><xs:extension base="t:Base"><xs:sequence>${el("b")}</xs:sequence><xs:attribute name="q" use="required"/></xs:extension></xs:complexContent></xs:complexType>`,
      ),
    );
    const x = made.properties["x"] as Record<string, object>;
    expect(Object.keys(x["properties"] ?? {})).toEqual(["a", "b", "p", "q"]);
    expect(x["required"]).toEqual(["a", "b", "q"]);
  });

  it("restriction: its own elements in place of the base's", () => {
    // `dropped` goes, `kept` stays, `narrowed` gets another type; of the
    // attributes one is inherited, one restated, one prohibited.
    const made = input(
      seq(
        el("x", "t:Less"),
        `<xs:complexType name="Base"><xs:sequence>
           ${el("dropped", "xs:string", 'minOccurs="0"')}${el("kept")}${el("narrowed", "xs:string", 'minOccurs="0"')}</xs:sequence>
           <xs:attribute name="inherited"/><xs:attribute name="restated"/><xs:attribute name="prohibited"/></xs:complexType>
         <xs:complexType name="Less"><xs:complexContent><xs:restriction base="t:Base"><xs:sequence>
           ${el("kept")}${el("narrowed", "xs:token")}</xs:sequence>
           <xs:attribute name="restated" use="required"/><xs:attribute name="prohibited" use="prohibited"/>
         </xs:restriction></xs:complexContent></xs:complexType>`,
      ),
    );
    const x = made.properties["x"] as Record<string, object>;
    expect(Object.keys(x["properties"] ?? {})).toEqual([
      "kept",
      "narrowed",
      "inherited",
      "restated",
    ]);
    expect(x["required"]).toEqual(["kept", "narrowed", "restated"]);
  });

  it("group and attributeGroup: their content", () => {
    const made = input(
      op(
        `<xs:sequence><xs:group ref="t:G"/></xs:sequence><xs:attributeGroup ref="t:A"/>`,
        `<xs:group name="G"><xs:sequence>${el("a")}${el("b")}</xs:sequence></xs:group>
         <xs:attributeGroup name="A"><xs:attribute name="c"/></xs:attributeGroup>`,
      ),
    );
    expect(Object.keys(made.properties)).toEqual(["a", "b", "c"]);
    expect(made.required).toEqual(["a", "b"]);
  });

  it("text beside attributes: the field value, with the limits of both", () => {
    const made = input(
      seq(
        el("amount", "t:Price"),
        `<xs:complexType name="Amount"><xs:simpleContent><xs:extension base="xs:int"><xs:attribute name="currency" type="xs:string" use="required"/></xs:extension></xs:simpleContent></xs:complexType>
         <xs:complexType name="Price"><xs:simpleContent><xs:restriction base="t:Amount"><xs:minInclusive value="0"/></xs:restriction></xs:simpleContent></xs:complexType>`,
      ),
    );
    expect(made.properties["amount"]).toEqual({
      type: "object",
      properties: {
        value: { type: "integer", minimum: 0, maximum: 2147483647 },
        currency: { type: "string" },
      },
      required: ["value", "currency"],
      additionalProperties: false,
    });
  });

  it("list: an array", () => {
    expect(
      input(
        seq(
          el("x", "t:L"),
          `<xs:simpleType name="L"><xs:restriction><xs:simpleType><xs:list itemType="xs:int"/></xs:simpleType><xs:maxLength value="3"/></xs:restriction></xs:simpleType>`,
        ),
      ).properties["x"],
    ).toMatchObject({
      type: "array",
      items: { type: "integer" },
      maxItems: 3,
    });
  });

  it("long, integer and decimal are text; int is an integer", () => {
    const { properties } = input(
      seq(
        ["long", "integer", "decimal", "unsignedLong", "int", "double"]
          .map((t) => el(t, `xs:${t}`))
          .join(""),
      ),
    );
    for (const text of ["long", "integer", "decimal", "unsignedLong"])
      expect(properties[text]).toMatchObject({ type: "string" });
    expect(properties["int"]).toMatchObject({ type: "integer" });
    expect(properties["double"]).toMatchObject({ type: "number" });
    expect(properties["long"]).toMatchObject({
      description: expect.stringContaining(
        "At most 9223372036854775807.",
      ) as string,
    });
  });

  it("recursion and a type used twice: $defs, with numbers for one name", () => {
    const made = input(
      seq(
        `${el("a", "t:N")}${el("b", "t:N", 'minOccurs="0"')}
         <xs:element name="c" type="u:N" xmlns:u="urn:u"/><xs:element name="d" type="u:N" xmlns:u="urn:u"/>`,
        `<xs:complexType name="N"><xs:sequence>${el("next", "t:N", 'minOccurs="0"')}</xs:sequence></xs:complexType></xs:schema>
         <xs:schema targetNamespace="urn:u"><xs:complexType name="N"><xs:sequence>${el("other")}</xs:sequence></xs:complexType>`,
      ),
    );
    expect(Object.keys(made.$defs ?? {})).toEqual(["N", "N2"]);
    expect(made.properties["a"]).toEqual({ $ref: "#/$defs/N" });
    expect(made.properties["d"]).toEqual({ $ref: "#/$defs/N2" });
    expect(made.$defs?.["N"]).toMatchObject({
      properties: { next: { $ref: "#/$defs/N" } },
    });
  });

  it("an enumeration used twice is written once, wherever it is used", () => {
    const value = "x".repeat(140_000);
    const E = `<xs:simpleType name="E"><xs:annotation><xs:documentation>Of E.</xs:documentation></xs:annotation><xs:restriction base="xs:string"><xs:enumeration value="${value}"/><xs:enumeration value="y"/></xs:restriction></xs:simpleType>`;
    const list = (name: string) =>
      `<xs:simpleType name="${name}"><xs:list itemType="t:E"/></xs:simpleType>`;
    const text = (name: string) =>
      `<xs:complexType name="${name}"><xs:simpleContent><xs:extension base="t:E"><xs:attribute name="k"/></xs:extension></xs:simpleContent></xs:complexType>`;
    const attributes =
      '<xs:attribute name="p" type="t:E" default="y"><xs:annotation><xs:documentation>Of p.</xs:documentation></xs:annotation></xs:attribute><xs:attribute name="q" type="t:E" use="required"/>';
    const ref = { $ref: "#/$defs/E" };

    const both = op(attributes, E);
    expect(input(both).properties).toEqual({
      p: { ...ref, default: "y", description: "Of p." },
      q: ref,
    });
    expect(input(both).$defs?.["E"]).toMatchObject({
      enum: [value, "y"],
      description: "Of E.",
    });
    expect(accepts(both)({ p: "y", q: value })).toBe(true);
    expect(accepts(both)({ q: "z" })).toBe(false);

    for (const [content, beside] of [
      // An element and an attribute.
      [
        `<xs:sequence>${el("a", "t:E")}</xs:sequence><xs:attribute name="p" type="t:E"/>`,
        "",
      ],
      // The text of two types.
      [
        `<xs:sequence>${el("a", "t:A")}${el("b", "t:B")}</xs:sequence>`,
        text("A") + text("B"),
      ],
      // The items of two lists, and of one list used twice.
      [
        `<xs:sequence>${el("a", "t:A")}${el("b", "t:B")}</xs:sequence>`,
        list("A") + list("B"),
      ],
      [
        `<xs:sequence>${el("a", "t:A")}${el("b", "t:A")}</xs:sequence>`,
        list("A"),
      ],
      // The attributes of an element whose text is fixed.
      [
        `<xs:sequence>${el("a", "t:F", 'fixed="1"')}${el("b", "t:F", 'fixed="2"')}</xs:sequence>`,
        '<xs:complexType name="F"><xs:simpleContent><xs:extension base="xs:string"><xs:attribute name="k" type="t:E"/></xs:extension></xs:simpleContent></xs:complexType>',
      ],
    ] as const) {
      const made = JSON.stringify(input(op(content, E + beside)));
      expect(made.split(value)).toHaveLength(2);
    }
    // Used once, it stays where it is.
    expect(
      input(op('<xs:attribute name="p" type="t:E"/>', E)),
    ).not.toHaveProperty("$defs");
  });

  it("attribute groups that share a group have its attributes once", () => {
    const group = (name: string, content: string) =>
      `<xs:attributeGroup name="${name}">${content}</xs:attributeGroup>`;
    const ref = (name: string) => `<xs:attributeGroup ref="t:${name}"/>`;
    const id = '<xs:attribute name="id" use="required"/>';
    const groups =
      group("Common", id) +
      group("A", `${ref("Common")}<xs:attribute name="a"/>`) +
      group("B", `${ref("Common")}<xs:attribute name="b"/>`);
    for (const service of [
      op(ref("A") + ref("B"), groups),
      // Also when a type and the one it is made from share it.
      op(
        `<xs:complexContent><xs:extension base="t:Base">${ref("B")}</xs:extension></xs:complexContent>`,
        `${groups}<xs:complexType name="Base">${ref("A")}</xs:complexType>`,
      ),
    ]) {
      expect(Object.keys(input(service).properties)).toEqual(["id", "a", "b"]);
      expect(input(service).required).toEqual(["id"]);
    }
    // Two declarations of one name are still two.
    expect(
      rule(op(ref("C") + ref("D"), group("C", id) + group("D", id))),
    ).toContain("another field of the type has its name");
  });

  it("documentation: the description, cleaned and shortened", () => {
    const made = input(
      seq(
        `<xs:element name="a" type="xs:date"><xs:annotation><xs:documentation>When\u200b. ${"long ".repeat(200)}</xs:documentation></xs:annotation></xs:element>`,
      ),
    );
    const { description } = made.properties["a"] as { description: string };
    expect(description).toMatch(/^When\. long/);
    expect(description).not.toContain("\u200b");
    expect(description.length).toBeLessThan(400);
    // What the value must be is not what is cut.
    expect(description).toContain("A date, such as 2026-12-28.");
  });
});

describe("the root", () => {
  const root = (attributes: string, body = "", beside = "") =>
    serviceOf(
      `<xs:element name="Op" ${attributes}>${body}</xs:element>${beside}`,
    );

  it("a plain value or a list is the field value, and null when nillable", () => {
    expect(input(root('type="xs:int"'))).toMatchObject({
      type: "object",
      properties: { value: { type: "integer" } },
      required: ["value"],
    });
    expect(input(root('type="xs:NMTOKENS"')).properties["value"]).toMatchObject(
      { type: "array", minItems: 1 },
    );
    const check = accepts(root('type="xs:int" nillable="true"'));
    expect(check({ value: null })).toBe(true);
    expect(check({ value: 1 })).toBe(true);
    expect(check({})).toBe(false);
  });

  it("nillable with fields offers the fields, and says so", () => {
    const service = root(
      'nillable="true"',
      `<xs:complexType><xs:sequence>${el("a")}</xs:sequence></xs:complexType>`,
    );
    expect(input(service)).toMatchObject({ type: "object", required: ["a"] });
    expect(usable(service).notes.noNull).toEqual(["Op"]);
  });

  it("without content is an object with no fields", () => {
    expect(input(root("", "<xs:complexType/>"))).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });
  });

  it("is written out when it is recursive", () => {
    const made = input(
      root(
        'type="t:R"',
        "",
        `<xs:complexType name="R"><xs:sequence>${el("again", "t:R", 'minOccurs="0"')}</xs:sequence></xs:complexType>`,
      ),
    );
    expect(made).toMatchObject({
      type: "object",
      properties: { again: { $ref: "#/$defs/R" } },
    });
  });
});

describe("what has no safe form", () => {
  const abstractType = `<xs:complexType name="Abs" abstract="true"><xs:sequence/></xs:complexType>`;
  const cases: readonly [string, string, string, RegExp][] = [
    ["xs:any", "<xs:any OCCURS/>", "", /xs:any/],
    [
      "anyType",
      '<xs:element name="x" type="xs:anyType" OCCURS/>',
      "",
      /xs:anyType/,
    ],
    ["no type", '<xs:element name="x" OCCURS/>', "", /xs:anyType/],
    [
      "an abstract type",
      '<xs:element name="x" type="t:Abs" OCCURS/>',
      abstractType,
      /abstract/,
    ],
    [
      "an abstract element",
      '<xs:element ref="t:e" OCCURS/>',
      '<xs:element name="e" abstract="true" type="xs:string"/>',
      /abstract element/,
    ],
    [
      "mixed content",
      '<xs:element name="x" OCCURS><xs:complexType mixed="true"/></xs:element>',
      "",
      /mixed content/,
    ],
    [
      "a union",
      '<xs:element name="x" OCCURS><xs:simpleType><xs:union memberTypes="xs:int xs:string"/></xs:simpleType></xs:element>',
      "",
      /xs:union/,
    ],
    ["QName", '<xs:element name="x" type="xs:QName" OCCURS/>', "", /xs:QName/],
    [
      "NOTATION",
      '<xs:element name="x" type="xs:NOTATION" OCCURS/>',
      "",
      /xs:NOTATION/,
    ],
    [
      "a type that is not there",
      '<xs:element name="x" type="t:Gone" OCCURS/>',
      "",
      /"Gone" of "urn:t" is not in the files/,
    ],
    [
      "a prefix that is not declared",
      '<xs:element name="x" type="zz:T" OCCURS/>',
      "",
      /prefix/,
    ],
    [
      "an unknown facet",
      '<xs:element name="x" OCCURS><xs:simpleType><xs:restriction base="xs:string"><xs:assertion test="1"/></xs:restriction></xs:simpleType></xs:element>',
      "",
      /xs:assertion/,
    ],
    [
      "XSD 1.1 alternatives",
      '<xs:element name="x" type="xs:string" OCCURS><xs:alternative type="xs:int"/></xs:element>',
      "",
      /xs:alternative/,
    ],
    [
      "an assertion",
      '<xs:element name="x" OCCURS><xs:complexType><xs:sequence/><xs:assert test="1"/></xs:complexType></xs:element>',
      "",
      /xs:assert/,
    ],
    [
      "a type defined twice",
      '<xs:element name="x" type="t:D" OCCURS/>',
      '<xs:simpleType name="D"><xs:restriction base="xs:int"/></xs:simpleType><xs:simpleType name="D"><xs:restriction base="xs:string"/></xs:simpleType>',
      /defined twice/,
    ],
    [
      "a type made from itself",
      '<xs:element name="x" type="t:D" OCCURS/>',
      '<xs:complexType name="D"><xs:complexContent><xs:extension base="t:D"/></xs:complexContent></xs:complexType>',
      /made from itself/,
    ],
    [
      "a group made from itself",
      '<xs:group ref="t:G" OCCURS/>',
      '<xs:group name="G"><xs:sequence><xs:element name="q" type="xs:string"/><xs:group ref="t:G"/></xs:sequence></xs:group>',
      /made from itself/,
    ],
  ];
  it.each(cases)(
    "%s: optional is left out, required refuses",
    (_, part, beside, why) => {
      const optional = seq(
        el("ok") + part.replace("OCCURS", 'minOccurs="0"'),
        beside,
      );
      expect(Object.keys(input(optional).properties)).toEqual(["ok"]);
      expect(usable(optional).notes.leftOut.join()).toMatch(why);
      expect(rule(seq(el("ok") + part.replace("OCCURS", ""), beside))).toMatch(
        why,
      );
    },
  );

  it.each([
    [
      "an attribute group made from itself",
      '<xs:attributeGroup ref="t:A"/>',
      '<xs:attributeGroup name="A"><xs:attributeGroup ref="t:A"/></xs:attributeGroup>',
      /made from itself/,
    ],
    [
      "an attribute group that is not there",
      '<xs:attributeGroup ref="t:A"/>',
      "",
      /attributeGroup "A"/,
    ],
    [
      "a required attribute with no form",
      '<xs:attribute name="q" type="xs:QName" use="required"/>',
      "",
      /required attribute q: it is xs:QName/,
    ],
    [
      "a required attribute that is not there",
      '<xs:attribute ref="t:q" use="required"/>',
      "",
      /attribute "q" of "urn:t"/,
    ],
    [
      "elements added to plain text",
      '<xs:complexContent><xs:extension base="xs:string"><xs:sequence/></xs:extension></xs:complexContent>',
      "",
      /has plain text/,
    ],
    [
      "text of a type that has none",
      '<xs:simpleContent><xs:extension base="t:C"/></xs:simpleContent>',
      '<xs:complexType name="C"/>',
      /no plain text/,
    ],
    [
      "mixed complexContent",
      '<xs:complexContent mixed="true"><xs:extension base="t:C"/></xs:complexContent>',
      '<xs:complexType name="C"/>',
      /mixed/,
    ],
    ["content that names no base", "<xs:complexContent/>", "", /made from/],
    [
      "occurrences that are not numbers",
      '<xs:sequence minOccurs="x"/>',
      "",
      /minOccurs/,
    ],
    [
      "a type that is no type",
      '<xs:sequence><xs:element name="a"><xs:simpleType/></xs:element></xs:sequence>',
      "",
      /xs:nothing/,
    ],
    [
      "a list of lists",
      '<xs:sequence><xs:element name="a"><xs:simpleType><xs:list itemType="xs:NMTOKENS"/></xs:simpleType></xs:element></xs:sequence>',
      "",
      /not a plain value/,
    ],
    [
      "a limit that is no number",
      '<xs:sequence><xs:element name="a"><xs:simpleType><xs:restriction base="xs:int"><xs:minInclusive value="x"/></xs:restriction></xs:simpleType></xs:element></xs:sequence>',
      "",
      /not a number/,
    ],
    [
      "a length that is no number",
      '<xs:sequence><xs:element name="a"><xs:simpleType><xs:restriction base="xs:string"><xs:length value="x"/></xs:restriction></xs:simpleType></xs:element></xs:sequence>',
      "",
      /not a number/,
    ],
    [
      "a value that cannot be given",
      '<xs:sequence><xs:element name="a"><xs:simpleType><xs:restriction base="xs:int"><xs:enumeration value="x"/></xs:restriction></xs:simpleType></xs:element></xs:sequence>',
      "",
      /xs:enumeration/,
    ],
  ])("%s", (_, content, beside, why) => {
    expect(rule(op(content, beside))).toMatch(why);
  });

  it("a repeated choice or sequence of several elements", () => {
    for (const order of ["choice", "sequence"]) {
      const group = (occurs: string) =>
        seq(
          `${el("ok")}<xs:${order} ${occurs}>${el("a")}${el("b")}</xs:${order}>`,
        );
      const optional = group('minOccurs="0" maxOccurs="unbounded"');
      expect(Object.keys(input(optional).properties)).toEqual(["ok"]);
      expect(rule(group('maxOccurs="2"'))).toContain(
        `a, b: it is a repeated xs:${order} of several elements`,
      );
    }
  });

  it("a type that requires itself never ends", () => {
    expect(
      rule(
        seq(
          el("x", "t:R"),
          `<xs:complexType name="R"><xs:sequence>${el("again", "t:R")}</xs:sequence></xs:complexType>`,
        ),
      ),
    ).toContain("requires itself");
  });

  it("a choice loses a branch that cannot be given and keeps the others", () => {
    const service = op(
      `<xs:choice>${el("a")}<xs:element name="b" type="xs:anyType"/></xs:choice>`,
    );
    // The one that is left acts as an element.
    expect(input(service).required).toEqual(["a"]);
    expect(usable(service).notes.leftOut).toEqual([
      "b: it is xs:anyType, which has no known content",
    ]);
  });

  it("a choice that could be empty still can, without the branch that was", () => {
    const any = '<xs:element name="x" minOccurs="0"/>';
    for (const branch of [any, `<xs:sequence>${any}</xs:sequence>`]) {
      const check = accepts(op(`<xs:choice>${branch}${el("a")}</xs:choice>`));
      expect(check({})).toBe(true);
      expect(check({ a: "1" })).toBe(true);
    }
    const two = op(`<xs:choice>${any}${el("a")}${el("b")}</xs:choice>`);
    expect(input(two)).toMatchObject({
      description: "Give at most one of: a; b.",
    });
    // Nested deeply, each level is still looked at once.
    let nested = `${any}${el("a")}`;
    for (let i = 0; i < 40; i++) nested = `<xs:choice>${nested}</xs:choice>`;
    expect(accepts(op(nested))({})).toBe(true);
    // A branch that had to be given leaves the other one required.
    expect(
      accepts(op(`<xs:choice><xs:element name="x"/>${el("a")}</xs:choice>`))(
        {},
      ),
    ).toBe(false);
  });

  it("anyAttribute is left out, with a note", () => {
    const service = op(
      `<xs:sequence>${el("a")}</xs:sequence><xs:anyAttribute/>`,
    );
    expect(Object.keys(input(service).properties)).toEqual(["a"]);
    expect(usable(service).notes.leftOut.join()).toContain("xs:anyAttribute");
  });

  it("the way to the part is in the message", () => {
    expect(
      rule(
        seq(
          el("outer", "t:Outer"),
          `<xs:complexType name="Outer"><xs:sequence><xs:element name="inner"><xs:complexType><xs:sequence><xs:any/></xs:sequence></xs:complexType></xs:element></xs:sequence></xs:complexType>`,
        ),
      ),
    ).toMatch(/^outer\.inner: .*xs:any/);
  });

  it("redefine: what it redefines is refused, the rest is read", () => {
    const main = wsdl({
      schemas: schema(
        `<xs:redefine schemaLocation="b.xsd"><xs:complexType name="R"><xs:complexContent><xs:extension base="t:R"/></xs:complexContent></xs:complexType></xs:redefine>
         <xs:element name="Op"><xs:complexType><xs:sequence>${el("a", "t:R", 'minOccurs="0"')}${el("b", "t:K")}</xs:sequence></xs:complexType></xs:element>`,
      ),
    });
    const other = `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:t"><xs:complexType name="R"/><xs:simpleType name="K"><xs:restriction base="xs:string"/></xs:simpleType></xs:schema>`;
    const schemas = new Schemas(filesOf(main, { "b.xsd": other }));
    expect(schemas.find("type", { ns: "urn:t", local: "R" })).toMatchObject({
      why: expect.stringContaining("xs:redefine") as string,
    });
    expect(
      schemas.find("type", { ns: "urn:t", local: "K" }),
    ).not.toHaveProperty("why");
  });

  it("a derived type is not offered in place of its base, and it is said", () => {
    const service = seq(
      el("x", "t:Base"),
      `<xs:complexType name="Base"><xs:sequence>${el("a")}</xs:sequence></xs:complexType>
       <xs:complexType name="More"><xs:complexContent><xs:extension base="t:Base"/></xs:complexContent></xs:complexType>`,
    );
    expect(usable(service).notes.asThemselves).toEqual(["Base"]);
  });

  it("a substitution group is its head", () => {
    const service = seq(
      '<xs:element ref="t:head"/>',
      `${el("head")}<xs:element name="other" substitutionGroup="t:head"/>`,
    );
    expect(Object.keys(input(service).properties)).toEqual(["head"]);
    expect(usable(service).notes.asThemselves).toEqual(["head"]);
  });
});

describe("sizes that would take too long", () => {
  // Each names the next one twice: 2^40 parts, if they were all made.
  const doubling = (element: string, wrap: (inner: string) => string) =>
    Array.from({ length: 40 }, (_, i) => {
      const ref = `<xs:${element} ref="t:G${i + 1}"/>`;
      return `<xs:${element} name="G${i}">${wrap(ref + ref)}</xs:${element}>`;
    }).join("");

  it("groups that double are refused, and attribute groups read, at once", () => {
    const started = Date.now();
    const groups = op(
      '<xs:group ref="t:G0"/>',
      doubling("group", (inner) => `<xs:sequence>${inner}</xs:sequence>`) +
        `<xs:group name="G40"><xs:sequence>${el("a")}</xs:sequence></xs:group>`,
    );
    expect(rule(groups)).toContain("more than 10000 parts");
    const attributes = op(
      '<xs:attributeGroup ref="t:G0"/>',
      doubling("attributeGroup", (inner) => inner) +
        '<xs:attributeGroup name="G40"><xs:attribute name="a"/></xs:attributeGroup>',
    );
    // The same attribute each time, so the type has one.
    expect(Object.keys(input(attributes).properties)).toEqual(["a"]);
    // Also when they hold nothing.
    const empty = op(
      '<xs:attributeGroup ref="t:G0"/>',
      `${doubling("attributeGroup", (inner) => inner)}<xs:attributeGroup name="G40"/>`,
    );
    expect(input(empty).properties).toEqual({});
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("a chain of types, and an input that is too deep", () => {
    const chain = (length: number) =>
      seq(
        el("x", "t:T0"),
        Array.from(
          { length },
          (_, i) =>
            `<xs:simpleType name="T${i}"><xs:restriction base="${i + 1 === length ? "xs:string" : `t:T${i + 1}`}"/></xs:simpleType>`,
        ).join(""),
      );
    expect(chain(60).operations).toHaveLength(1);
    expect(rule(chain(70))).toContain("made from one another");
    const deep = (length: number) =>
      seq(
        el("x", "t:D0"),
        Array.from(
          { length },
          (_, i) =>
            `<xs:complexType name="D${i}"><xs:sequence>${el("x", i + 1 === length ? "xs:string" : `t:D${i + 1}`)}</xs:sequence></xs:complexType>`,
        ).join(""),
      );
    expect(deep(20).operations).toHaveLength(1);
    for (const levels of [40, 80])
      expect(rule(deep(levels))).toContain("more than 64 levels");
  });

  it("documentation gives way before an operation is refused", () => {
    const fields = (count: number, name: string) =>
      seq(
        Array.from(
          { length: count },
          (_, i) =>
            `<xs:element name="${name}${i}" type="xs:string"><xs:annotation><xs:documentation>${"word ".repeat(80)}</xs:documentation></xs:annotation></xs:element>`,
        ).join(""),
      );
    const shortened = usable(fields(1000, "f"));
    expect(shortened.notes.withoutDocumentation).toBe(true);
    expect(shortened.inputSchema.properties["f0"]).toEqual({ type: "string" });
    expect(usable(fields(10, "f")).notes.withoutDocumentation).toBe(false);
    expect(rule(fields(3000, "f".repeat(100)))).toContain("more than 262144");
  });
});

describe("a small file that would be written out many times", () => {
  const LONG = "v".repeat(155_000);
  const named = (facet: string) =>
    `<xs:simpleType name="Long"><xs:restriction base="xs:string"><xs:${facet} value="${LONG}"/></xs:restriction></xs:simpleType>`;
  const times = (count: number, make: (n: number) => string) =>
    Array.from({ length: count }, (_, n) => make(n)).join("");
  const inline = `<xs:simpleType><xs:restriction base="t:Long"><xs:maxLength value="200000"/></xs:restriction></xs:simpleType>`;
  /** Each is a few hundred KB, and over 500 MB with every use written out. */
  const parts: Record<string, readonly [content: string, beside: string]> = {
    "one type for many attributes": [
      times(3500, (n) => `<xs:attribute name="a${n}" type="t:Long"/>`),
      named("enumeration"),
    ],
    "types made from one with a long value": [
      times(3500, (n) => `<xs:attribute name="a${n}">${inline}</xs:attribute>`),
      named("enumeration"),
    ],
    "types made from one with a long pattern": [
      times(3500, (n) => `<xs:attribute name="a${n}">${inline}</xs:attribute>`),
      named("pattern"),
    ],
    "one default in many types": [
      `<xs:sequence>${times(3500, (n) => `<xs:element name="e${n}"><xs:complexType><xs:attributeGroup ref="t:G"/></xs:complexType></xs:element>`)}</xs:sequence>`,
      `<xs:attributeGroup name="G"><xs:attribute name="a" type="xs:string" default="${LONG}"/></xs:attributeGroup>`,
    ],
    "one fixed value in many types": [
      `<xs:sequence>${times(3500, (n) => `<xs:element name="e${n}"><xs:complexType><xs:attributeGroup ref="t:G"/></xs:complexType></xs:element>`)}</xs:sequence>`,
      `<xs:attributeGroup name="G"><xs:attribute name="a" type="xs:string" use="required"/><xs:attribute name="b" type="xs:string" fixed="${LONG}"/></xs:attributeGroup>`,
    ],
    "one element with a long rule in many types": [
      `<xs:sequence>${times(3500, (n) => `<xs:element name="e${n}"><xs:complexType><xs:sequence><xs:element ref="t:Ruled"/></xs:sequence></xs:complexType></xs:element>`)}</xs:sequence>`,
      `<xs:element name="Ruled" type="xs:string"><xs:unique name="u"><xs:selector xpath="${LONG}"/><xs:field xpath="@a"/></xs:unique></xs:element>`,
    ],
  };
  const answering = (content: string, beside: string) =>
    readWsdl(
      filesOf(
        wsdl({
          schemas: schema(
            `<xs:element name="Op" type="xs:string"/><xs:element name="OpResponse"><xs:complexType>${content}</xs:complexType></xs:element>${beside}`,
          ),
          portType:
            '<wsdl:operation name="Op"><wsdl:input message="t:In"/><wsdl:output message="t:Out"/></wsdl:operation>',
          messages:
            '<wsdl:message name="Out"><wsdl:part name="p" element="t:OpResponse"/></wsdl:message>',
        }),
      ),
    );

  it.each(Object.entries(parts))("%s, in the answer", (_, part) => {
    expect(usable(answering(...part)).answerShape.length).toBeLessThan(100);
  });

  it.each(Object.entries(parts))("%s, in the request", (_, part) => {
    expect(rule(op(...part))).toContain("more than 262144");
  });

  it("says so when an element is too large to compare", () => {
    // Each type has all the parts of one group, which is a few MB in all.
    const group = `<xs:group name="G"><xs:sequence>${times(5000, (n) => el(`p${n}`))}</xs:sequence></xs:group>`;
    const content = `<xs:sequence>${times(600, (n) => `<xs:element name="e${n}"><xs:complexType><xs:group ref="t:G"/></xs:complexType></xs:element>`)}</xs:sequence>`;
    expect(rule(answering(content, group))).toContain(
      "its answer has too many parts",
    );
  });
});

describe("less common forms", () => {
  it("an attribute by reference, xml:lang, and one with a default", () => {
    const { properties } = input(
      op(
        '<xs:attribute ref="t:q"/><xs:attribute ref="xml:lang"/><xs:attribute name="n" type="xs:boolean" default="1"/>',
        '<xs:attribute name="q" type="xs:int"/>',
      ),
    );
    expect(properties["q"]).toMatchObject({ type: "integer" });
    expect(properties["lang"]).toEqual({ type: "string" });
    expect(properties["n"]).toEqual({ type: "boolean", default: true });
  });

  it("an element without a type has that of its substitution head", () => {
    const service = seq(
      '<xs:element ref="t:member"/>',
      `${el("head", "xs:int")}<xs:element name="member" substitutionGroup="t:head"/>`,
    );
    expect(input(service).properties["member"]).toMatchObject({
      type: "integer",
    });
    expect(
      rule(
        seq(
          '<xs:element ref="t:a"/>',
          '<xs:element name="a" substitutionGroup="t:b"/><xs:element name="b" substitutionGroup="t:a"/>',
        ),
      ),
    ).toContain("that of itself");
  });

  it("a rule such as xs:key is said, since it is not checked", () => {
    const { properties } = input(
      seq(
        `<xs:element name="a"><xs:complexType/><xs:unique name="U"><xs:selector xpath="b"/><xs:field xpath="c"/></xs:unique></xs:element>`,
      ),
    );
    expect(properties["a"]).toMatchObject({
      description: expect.stringContaining('xs:unique "U"') as string,
    });
  });

  it("a type that states anyType as its base", () => {
    expect(
      Object.keys(
        input(
          op(
            `<xs:complexContent><xs:restriction base="xs:anyType"><xs:sequence>${el("a")}</xs:sequence></xs:restriction></xs:complexContent>`,
          ),
        ).properties,
      ),
    ).toEqual(["a"]);
  });

  it("a simpleContent restriction with a type written in place", () => {
    expect(
      input(
        op(
          `<xs:simpleContent><xs:restriction base="t:A"><xs:simpleType><xs:restriction base="xs:string"><xs:maxLength value="5"/></xs:restriction></xs:simpleType><xs:minLength value="2"/></xs:restriction></xs:simpleContent>`,
          '<xs:complexType name="A"><xs:simpleContent><xs:extension base="xs:string"/></xs:simpleContent></xs:complexType>',
        ),
      ).properties["value"],
    ).toEqual({ type: "string", minLength: 2, maxLength: 5 });
  });

  it("groups that repeat, around one element", () => {
    const group = `<xs:group name="G"><xs:sequence>${el("a")}</xs:sequence></xs:group>`;
    const a = (content: string) => input(op(content, group)).properties["a"];
    expect(a('<xs:group ref="t:G" maxOccurs="4"/>')).toMatchObject({
      type: "array",
      maxItems: 4,
    });
    expect(
      a(
        `<xs:sequence maxOccurs="3"><xs:choice minOccurs="0">${el("a")}</xs:choice></xs:sequence>`,
      ),
    ).toEqual({ type: "array", items: { type: "string" }, maxItems: 3 });
    // Used twice, it gives two elements of one name.
    expect(
      rule(
        op(
          '<xs:sequence><xs:group ref="t:G"/><xs:group ref="t:G"/></xs:sequence>',
          group,
        ),
      ),
    ).toContain("two elements of this name");
  });
});

describe("names", () => {
  it("elements first, then value, then attributes with _attribute", () => {
    const made = input(
      op(
        `<xs:sequence>${el("id")}</xs:sequence><xs:attribute name="id" use="required"/><xs:attribute name="other"/>`,
      ),
    );
    expect(Object.keys(made.properties)).toEqual([
      "id",
      "id_attribute",
      "other",
    ]);
    expect(
      Object.keys(
        input(
          op(
            '<xs:simpleContent><xs:extension base="xs:string"><xs:attribute name="value"/></xs:extension></xs:simpleContent>',
          ),
        ).properties,
      ),
    ).toEqual(["value", "value_attribute"]);
  });

  it("two elements of one name are refused, required when either is", () => {
    const two = (occurs: string) =>
      seq(
        el("ok") +
          el("a", "xs:string", 'minOccurs="0"') +
          el("a", "xs:int", occurs),
      );
    expect(Object.keys(input(two('minOccurs="0"')).properties)).toEqual(["ok"]);
    expect(rule(two(""))).toContain("two elements of this name");
  });

  it("an attribute whose second name is taken is refused, not renamed again", () => {
    const service = op(
      `<xs:sequence>${el("a")}${el("a_attribute")}</xs:sequence><xs:attribute name="a"/>`,
    );
    expect(Object.keys(input(service).properties)).toEqual([
      "a",
      "a_attribute",
    ]);
    expect(usable(service).notes.leftOut.join()).toContain("has its name");
  });

  it("__proto__ stays a field", () => {
    const made = input(seq(el("__proto__")));
    expect(Object.keys(made.properties)).toEqual(["__proto__"]);
    expect(made.required).toEqual(["__proto__"]);
  });

  it("a name with a hidden character is refused", () => {
    expect(rule(seq(el("a\u200db")))).toContain("name is not one");
  });
});

describe("an xs:float with values and limits", () => {
  const limited = (base: string, facets: string) =>
    seq(
      `<xs:element name="x"><xs:simpleType><xs:restriction base="xs:${base}">${facets}</xs:restriction></xs:simpleType></xs:element>`,
    );
  const values = (...all: string[]) =>
    all.map((v) => `<xs:enumeration value="${v}"/>`).join("");

  it("compares them in single precision, as the service does", () => {
    const min = '<xs:minInclusive value="0.100000001"/>';
    const service = limited("float", min + values("0.1", "0.05", "2"));
    expect(input(service).properties["x"]).toMatchObject({
      type: "number",
      enum: [0.1, 2],
    });
    expect(input(service).properties["x"]).not.toHaveProperty("minimum");
    expect(accepts(service)({ x: 0.1 })).toBe(true);
    // The two are one value, which is not more than itself.
    expect(
      rule(
        limited(
          "float",
          `<xs:minExclusive value="0.1"/>${values("0.100000001")}`,
        ),
      ),
    ).toContain("no value within its limits");
    const both =
      '<xs:minExclusive value="-INF"/><xs:maxExclusive value="5"/><xs:maxInclusive value="4"/>';
    expect(
      input(limited("float", both + values("1", "4", "5"))).properties["x"],
    ).toMatchObject({ enum: [1, 4] });
  });

  it("keeps the limits of a float without values, and of a double", () => {
    const min = '<xs:minInclusive value="0.5"/>';
    expect(input(limited("float", min)).properties["x"]).toMatchObject({
      minimum: 0.5,
    });
    expect(
      input(limited("double", min + values("1"))).properties["x"],
    ).toMatchObject({ minimum: 0.5, enum: [1] });
  });
});

describe("a number JSON does not have", () => {
  const HUGE = `1${"0".repeat(400)}`;
  const limited = (base: string, facets: string) =>
    seq(
      `<xs:element name="x" minOccurs="0"><xs:simpleType><xs:restriction base="xs:${base}">${facets}</xs:restriction></xs:simpleType></xs:element>${el("a")}`,
    );
  const facet = (name: string, value: string) =>
    `<xs:${name} value="${value}"/>`;

  it.each([
    ["double", facet("enumeration", "1e400")],
    ["float", facet("enumeration", "1.5") + facet("enumeration", "abc")],
    ["double", facet("enumeration", "NaN") + facet("enumeration", "-INF")],
    ["double", facet("enumeration", "INF")],
    ["int", facet("enumeration", HUGE)],
    ["double", facet("minInclusive", "1e400")],
    ["double", facet("minExclusive", "INF")],
    ["double", facet("maxInclusive", "-1e400")],
    ["double", facet("maxExclusive", "-INF")],
    ["int", facet("minInclusive", HUGE)],
    ["int", facet("maxInclusive", HUGE)],
  ])("is no value and no limit of xs:%s: %s", (base, facets) => {
    const made = usable(limited(base, facets));
    expect(Object.keys(made.inputSchema.properties)).toEqual(["a"]);
    expect(made.notes.leftOut.join()).toMatch(/^x: .*xs:(enum|min|max)/);
  });

  it("leaves INF and NaN out of a list of values with others", () => {
    const x = (facets: string, base = "double") =>
      input(limited(base, facets)).properties["x"];
    const values = ["INF", "1.5", "NaN", "-INF"]
      .map((value) => facet("enumeration", value))
      .join("");
    for (const base of ["double", "float"])
      expect(x(values, base)).toMatchObject({
        enum: [1.5],
        description: "INF and NaN cannot be given.",
      });
    const list = input(
      seq(
        el("x", "t:T"),
        `<xs:simpleType name="L"><xs:list itemType="xs:double"/></xs:simpleType><xs:simpleType name="T"><xs:restriction base="t:L">${facet("enumeration", "1 INF")}${facet("enumeration", "1 2")}</xs:restriction></xs:simpleType>`,
      ),
    );
    expect(list.properties["x"]).toMatchObject({ enum: [[1, 2]] });
  });

  it("keeps the values and limits that JSON has", () => {
    const x = (facets: string) =>
      input(limited("double", facets)).properties["x"];
    expect(x(facet("enumeration", "1e300"))).toMatchObject({ enum: [1e300] });
    // Limits that leave out no number.
    for (const facets of [
      facet("minInclusive", "-1e400") + facet("maxInclusive", "1e400"),
      facet("minExclusive", "-INF") + facet("maxExclusive", "INF"),
    ]) {
      const made = x(facets);
      expect(made).toMatchObject({ type: "number" });
      expect(JSON.stringify(made)).not.toMatch(/imum|null/i);
    }
  });

  it("is no default, and leaves out what it is fixed to", () => {
    const made = usable(
      op(
        `<xs:sequence>${el("v", "xs:double", 'fixed="1e400" minOccurs="0"')}${el("a")}</xs:sequence>` +
          '<xs:attribute name="s" type="xs:double" fixed="INF"/>' +
          '<xs:attribute name="d" type="xs:double" default="1e400"/>',
      ),
    );
    const { properties } = made.inputSchema;
    expect(Object.keys(properties)).toEqual(["a", "d"]);
    expect(properties["d"]).not.toHaveProperty("default");
    expect(made.notes.leftOut).toEqual([
      "v: its fixed value cannot be given",
      "s: its fixed value cannot be given",
    ]);
    // Where the message must have it, it is written as the schema has it.
    expect(
      Object.keys(
        input(seq(el("v", "xs:double", 'fixed="1e400"') + el("a"))).properties,
      ),
    ).toEqual(["a"]);
  });
});

describe("fixed", () => {
  it("is not shown when there is nothing to decide", () => {
    const made = input(
      op(
        `<xs:sequence>${el("v", "xs:string", 'fixed="1.0"')}${el("a")}</xs:sequence><xs:attribute name="s" fixed="x" use="required"/>`,
      ),
    );
    expect(Object.keys(made.properties)).toEqual(["a"]);
  });

  it("is a field with one value when it can be left out or chosen, never null", () => {
    const check = {
      optional: seq(
        el("v", "xs:int", 'fixed="7" minOccurs="0" nillable="true"'),
      ),
      chosen: op(
        `<xs:choice>${el("v", "xs:int", 'fixed="7"')}${el("a")}</xs:choice>`,
      ),
    };
    for (const service of Object.values(check))
      expect(input(service).properties["v"]).toEqual({
        type: "integer",
        enum: [7],
      });
    expect(
      input(op('<xs:attribute name="s" fixed="x"/>')).properties["s"],
    ).toEqual({ type: "string", enum: ["x"] });
  });
});

describe("fixed text beside attributes", () => {
  const typed = (attributes: string) =>
    `<xs:complexType name="T"><xs:simpleContent><xs:extension base="xs:string">${attributes}</xs:extension></xs:simpleContent></xs:complexType>`;
  const free = '<xs:attribute name="k" type="xs:int" use="required"/>';

  it("leaves the attributes to give, and not the text", () => {
    const service = seq(el("v", "t:T", 'fixed="x"'), typed(free));
    expect(input(service)).toMatchObject({ required: ["v"] });
    const check = accepts(service);
    expect(check({ v: { k: 1 } })).toBe(true);
    for (const bad of [{}, { v: {} }, { v: { k: 1, value: "x" } }, { v: null }])
      expect(check(bad)).toBe(false);
    // An optional attribute is a choice too.
    expect(
      input(seq(el("v", "t:T", 'fixed="x"'), typed('<xs:attribute name="k"/>')))
        .properties,
    ).toHaveProperty("v");
  });

  it("is not shown when the attributes leave nothing to decide", () => {
    const service = seq(
      el("v", "t:T", 'fixed="x"') + el("a"),
      typed(
        '<xs:attribute name="k" fixed="1" use="required"/><xs:anyAttribute/>',
      ),
    );
    expect(Object.keys(input(service).properties)).toEqual(["a"]);
    expect(usable(service).notes.leftOut.join()).toContain("v.(any attribute)");
  });

  it("is never null or free text, also when optional or the body", () => {
    const optional = accepts(
      seq(
        el("v", "t:T", 'fixed="x" minOccurs="0" nillable="true"') +
          el("w", "t:T", 'minOccurs="0"'),
        typed('<xs:attribute name="k"/>'),
      ),
    );
    for (const good of [{}, { v: {} }, { v: { k: "1" } }, { w: { value: "" } }])
      expect(optional(good)).toBe(true);
    for (const bad of [{ v: null }, { v: { value: "x" } }, { w: {} }])
      expect(optional(bad)).toBe(false);
    expect(
      Object.keys(
        input(serviceOf(`${el("Op", "t:T", 'fixed="x"')}${typed(free)}`))
          .properties,
      ),
    ).toEqual(["k"]);
  });

  it("looks at the type of an element that is still being made", () => {
    const service = seq(
      el("n", "t:N"),
      `<xs:complexType name="N"><xs:sequence>${el("v", "t:T", 'fixed="x"')}${el("n", "t:N", 'minOccurs="0"')}</xs:sequence></xs:complexType>${typed(free)}`,
    );
    expect(accepts(service)({ n: { v: { k: 1 }, n: { v: { k: 2 } } } })).toBe(
      true,
    );
  });
});

describe("a schema without a namespace, included in two", () => {
  const files = (common: string) =>
    readWsdl(
      filesOf(
        wsdl({
          schemas:
            schema(
              `<xs:import namespace="urn:u"/><xs:include schemaLocation="c.xsd"/><xs:simpleType name="Id"><xs:restriction base="xs:int"/></xs:simpleType><xs:element name="Op"><xs:complexType><xs:sequence>${el("a", "t:Pair")}${el("b", "u:Pair")}<xs:element ref="t:G"/><xs:group ref="u:Grp"/></xs:sequence><xs:attributeGroup ref="u:At"/></xs:complexType></xs:element>`,
            ) +
            '<xs:schema targetNamespace="urn:u"><xs:include schemaLocation="c.xsd"/><xs:simpleType name="Id"><xs:restriction base="xs:boolean"/></xs:simpleType></xs:schema>',
        }),
        {
          "c.xsd": `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">${common}</xs:schema>`,
        },
      ),
    );

  it("has the names and types of each", () => {
    const service = files(
      `<xs:complexType name="Pair"><xs:sequence>${el("id", "Id")}</xs:sequence></xs:complexType>${el("G", "Id")}<xs:group name="Grp"><xs:sequence>${el("g", "Id")}</xs:sequence></xs:group><xs:attributeGroup name="At"><xs:attribute name="at" type="Id"/></xs:attributeGroup>`,
    );
    const check = accepts(service);
    const good = { a: { id: 1 }, b: { id: true }, G: 1, g: true, at: true };
    expect(check(good)).toBe(true);
    for (const bad of [
      { a: { id: true } },
      { b: { id: 1 } },
      { G: true },
      { g: 1 },
      { at: 1 },
    ])
      expect(check({ ...good, ...bad })).toBe(false);
  });
});

describe("one definition in two files", () => {
  const twice = (first: string, second: string, body: string) =>
    readWsdl(
      filesOf(
        wsdl({
          schemas: `<xs:schema targetNamespace="urn:t" ${first}>${body}<xs:element name="Op" type="t:T"/></xs:schema><xs:schema targetNamespace="urn:t" ${second}>${body}</xs:schema>`,
        }),
      ),
    );
  const type = `<xs:complexType name="T"><xs:sequence>${el("a")}</xs:sequence></xs:complexType>`;

  it("is one when both mean the same, and refused otherwise", () => {
    const qualified = 'elementFormDefault="qualified"';
    expect(twice(qualified, qualified, type).operations).toHaveLength(1);
    expect(rule(twice(qualified, "", type))).toContain("defined twice");
    const prefixed = type.replace("xs:string", "p:string");
    expect(
      rule(
        twice(
          'xmlns:p="http://www.w3.org/2001/XMLSchema"',
          'xmlns:p="urn:u"',
          prefixed,
        ),
      ),
    ).toContain("defined twice");
    // The same names, by another prefix.
    const list = (prefix: string) =>
      type.replace("xs:string", `${prefix}:string`);
    const files = (second: string) =>
      readWsdl(
        filesOf(
          wsdl({
            schemas:
              schema(`${list("xs")}<xs:element name="Op" type="t:T"/>`) +
              schema(second, 'xmlns:xsd="http://www.w3.org/2001/XMLSchema"'),
          }),
        ),
      );
    expect(files(list("xsd")).operations).toHaveLength(1);
    expect(rule(files(type.replace("xs:string", "xsd:int")))).toContain(
      "defined twice",
    );
  });
});

describe("nillable that ends a value", () => {
  const node = (attributes: string, more = "") =>
    seq(
      el("n", "t:Node"),
      `<xs:complexType name="Node"><xs:sequence>${el("next", "t:Node", 'nillable="true"')}${more}</xs:sequence>${attributes}</xs:complexType>`,
    );

  it("a type that requires itself can end with null", () => {
    const check = accepts(node(""));
    expect(check({ n: { next: null } })).toBe(true);
    expect(check({ n: { next: { next: null } } })).toBe(true);
    expect(check({ n: {} })).toBe(false);
    expect(
      accepts(node('<xs:attribute name="k" fixed="1" use="required"/>'))({
        n: { next: null },
      }),
    ).toBe(true);
  });

  it("not when an attribute has no place, or for an abstract type", () => {
    expect(
      rule(node('<xs:attribute name="k" type="xs:int" use="required"/>')),
    ).toContain("requires itself");
    expect(
      rule(
        seq(
          el("a", "t:A", 'nillable="true"'),
          '<xs:complexType name="A" abstract="true"/>',
        ),
      ),
    ).toContain("abstract");
  });

  it("takes only null when nothing else can be given, and says so", () => {
    const beside = `<xs:complexType name="X"><xs:sequence><xs:any/></xs:sequence></xs:complexType>`;
    const service = seq(
      el("x", "t:X", 'nillable="true"') +
        el("y", "t:X", 'nillable="true" minOccurs="0"'),
      beside,
    );
    expect(input(service).properties).toEqual({ x: { type: "null" } });
    expect(usable(service).notes.leftOut).toEqual([
      expect.stringMatching(/^y: .*xs:any/),
      expect.stringMatching(/^x: only null can be given, because .*xs:any/),
    ]);
  });
});

describe("nillable", () => {
  const typed = (use: string) =>
    seq(
      el("x", "t:T", 'nillable="true"'),
      `<xs:complexType name="T"><xs:sequence>${el("a")}</xs:sequence><xs:attribute name="k" ${use}/></xs:complexType>`,
    );

  it("accepts null, also for an enumeration", () => {
    const check = accepts(
      seq(
        `<xs:element name="x" nillable="true"><xs:simpleType><xs:restriction base="xs:string"><xs:enumeration value="A"/></xs:restriction></xs:simpleType></xs:element>`,
      ),
    );
    expect(check({ x: null })).toBe(true);
    expect(check({ x: "A" })).toBe(true);
    expect(check({ x: "B" })).toBe(false);
    expect(accepts(typed(""))({ x: null })).toBe(true);
    expect(accepts(typed('use="required" fixed="1"'))({ x: null })).toBe(true);
  });

  it("does not when a required attribute has no place, and says so", () => {
    const service = typed('use="required"');
    expect(accepts(service)({ x: null })).toBe(false);
    expect(usable(service).notes.noNull).toEqual(["x"]);
  });

  it("keeps the name of a type in $defs", () => {
    const service = seq(
      el("x", "t:T", 'nillable="true"') + el("y", "t:T"),
      `<xs:complexType name="T"><xs:sequence>${el("a")}</xs:sequence></xs:complexType>`,
    );
    const check = accepts(service);
    expect(check({ x: null, y: { a: "1" } })).toBe(true);
    expect(check({ x: null, y: null })).toBe(false);
  });
});

/** The type `t:T`, restricted by these facets. */
function limited(base: string, facets: string): SimpleType {
  const schemas = new Schemas(
    filesOf(
      wsdl({
        schemas: schema(
          `<xs:element name="Op" type="t:T"/><xs:simpleType name="T"><xs:restriction base="xs:${base}">${facets}</xs:restriction></xs:simpleType>`,
        ),
      }),
    ),
  );
  const element = schemas.element({ ns: "urn:t", local: "Op" });
  if (element.kind === "refused") throw new Error(element.reason);
  const type = element.type();
  if (type.kind !== "simple") throw new Error("not a simple type");
  return type;
}

describe("limits on a value", () => {
  const rows: readonly [string, string, string, string[], string[]][] = [
    [
      "a decimal at or above 0",
      "decimal",
      '<xs:minInclusive value="0"/>',
      ["0", "-0", "-0.0", "0.01"],
      ["-1", "-0.0001"],
    ],
    [
      "exclusive bounds",
      "decimal",
      '<xs:minExclusive value="1.5"/><xs:maxExclusive value="2"/>',
      ["1.51", "1.999999999999999999999"],
      ["1.5", "1.50", "2", "2.0"],
    ],
    [
      "a long above 2^53",
      "long",
      '<xs:maxInclusive value="9007199254740993"/>',
      ["9007199254740993", "9007199254740992"],
      ["9007199254740994"],
    ],
    [
      "the range of long",
      "long",
      "",
      ["9223372036854775807", "-9223372036854775808"],
      ["9223372036854775808", "-9223372036854775809", "1.5", "1.0", "abc", ""],
    ],
    [
      "unsignedLong",
      "unsignedLong",
      "",
      ["18446744073709551615", "0"],
      ["18446744073709551616", "-1"],
    ],
    [
      "nonNegativeInteger",
      "nonNegativeInteger",
      "",
      ["0", "9".repeat(60)],
      ["-1"],
    ],
    ["negativeInteger", "negativeInteger", "", ["-1"], ["0"]],
    [
      "totalDigits",
      "decimal",
      '<xs:totalDigits value="4"/>',
      ["12.34", "0012.3400", "-1234"],
      ["123.45", "12345"],
    ],
    // XSD: i / 10^n with |i| < 1000 and n <= 3. So 0.00123 has five digits,
    // as libxml2 has it too.
    [
      "totalDigits of a small fraction",
      "decimal",
      '<xs:totalDigits value="3"/>',
      ["0.123", ".123", "0.001", "0.1230", "0", "100"],
      ["0.00123", "0.0123", "0.0001", "1230"],
    ],
    [
      "fractionDigits on a whole number, which stays one",
      "integer",
      '<xs:fractionDigits value="2"/>',
      ["5"],
      ["1.5", "5.0"],
    ],
    [
      "a number with spaces around it, of the four XML has",
      "decimal",
      "",
      [" 5\t"],
      ["\u00a05", "5 5"],
    ],
    [
      "fractionDigits",
      "decimal",
      '<xs:fractionDigits value="2"/>',
      ["1.25", "1.2500"],
      ["1.255"],
    ],
    // Its value has no fraction, however it is written.
    [
      "fractionDigits of 0",
      "decimal",
      '<xs:fractionDigits value="0"/><xs:maxInclusive value="10"/>',
      ["1", "1.0", "-1.000", "1.", "10.0"],
      ["1.5", "0.01", "11.0"],
    ],
    // 3 bytes are 4 characters, and 6 characters of hexadecimal.
    [
      "bytes of base64",
      "base64Binary",
      '<xs:maxLength value="3"/>',
      ["AAAA", "AA==", "", "AA AA"],
      ["AAAAAA==", "AAA", "????"],
    ],
    // The bits left over in the last character are zero.
    [
      "the end of base64",
      "base64Binary",
      "",
      ["AQ==", "AAE="],
      ["AB==", "AAB="],
    ],
    ["spaces in hex", "hexBinary", "", [" 00ff "], ["00 ff"]],
    [
      "bytes of hex",
      "hexBinary",
      '<xs:length value="2"/>',
      ["00ff"],
      ["00", "00ffff", "0", "zz"],
    ],
    // XSD takes the spaces out before it counts.
    [
      "the least length of a token",
      "token",
      '<xs:minLength value="3"/>',
      ["abc", " abc ", "a b"],
      [" a ", "a   ", "a  ", "    "],
    ],
    [
      "the length of a token",
      "token",
      '<xs:length value="3"/>',
      ["abc", "a b"],
      [" a ", "a  "],
    ],
    [
      "the length of a string, where each space counts",
      "string",
      '<xs:minLength value="3"/>',
      [" a ", "   "],
      [],
    ],
  ];
  it.each(rows)("%s", (_, base, facets, good, bad) => {
    const type = limited(base, facets);
    for (const value of good)
      expect(limitProblem(type, value), value).toBeUndefined();
    for (const value of bad)
      expect(limitProblem(type, value), value).toEqual(expect.any(String));
  });

  it("judges an xs:float in single precision, beside the keywords", () => {
    const type = limited("float", '<xs:minExclusive value="0.1"/>');
    expect(limitProblem(type, 0.2)).toBeUndefined();
    // More than 0.1 as JSON has it, and the same number to the service.
    expect(limitProblem(type, 0.100000001)).toContain("single precision");
    expect(
      limitProblem(
        limited("double", '<xs:minExclusive value="0.1"/>'),
        0.100000001,
      ),
    ).toBeUndefined();
  });

  it("keeps the narrower limit of a type and of its base", () => {
    const f = (name: string, value: string) => `<xs:${name} value="${value}"/>`;
    expect(
      limited("unsignedByte", f("minInclusive", "-5") + f("maxInclusive", "9"))
        .facets,
    ).toMatchObject({ minInclusive: "0", maxInclusive: "9" });
    const made = (base: string, first: string, second: string) =>
      input(
        seq(
          el("x", "t:T") + el("a"),
          `<xs:simpleType name="B"><xs:restriction base="xs:${base}">${first}</xs:restriction></xs:simpleType><xs:simpleType name="T"><xs:restriction base="t:B">${second}</xs:restriction></xs:simpleType>`,
        ),
      ).properties["x"];
    expect(
      made(
        "string",
        f("minLength", "2") + f("maxLength", "5"),
        f("minLength", "1") + f("maxLength", "9"),
      ),
    ).toMatchObject({ minLength: 2, maxLength: 5 });
    expect(
      made("double", f("maxExclusive", "5"), f("maxExclusive", "INF")),
    ).toMatchObject({ exclusiveMaximum: 5 });
    expect(
      made("long", f("maxInclusive", "10"), f("maxInclusive", "9")),
    ).toMatchObject({
      description: expect.stringContaining("At most 9.") as string,
    });
    expect(
      rule(
        seq(
          el("x", "t:T"),
          `<xs:simpleType name="B"><xs:restriction base="xs:string">${f("length", "2")}</xs:restriction></xs:simpleType><xs:simpleType name="T"><xs:restriction base="t:B">${f("length", "3")}</xs:restriction></xs:simpleType>`,
        ),
      ),
    ).toContain("xs:length");
  });

  it("checks the form of names, dates and times as libxml2 does", async () => {
    const names = [
      "a",
      "a b",
      " a ",
      "",
      "1a",
      "-a",
      ".a",
      "_a",
      "a:b",
      ":a",
      "a.b-c_1",
      "\u00e9t\u00e9",
      "a\u00b7",
      "\u00b7a",
      "a/b",
      "en",
      "en-US",
      "en_US",
      "abcdefghi",
      "i-klingon",
      "e1",
    ];
    const times = [
      "",
      "x",
      "2026-12-28",
      "2026-12-28Z",
      "2026-12-28+14:00",
      "2026-12-28+14:01",
      "2026-12-28-05:30",
      "2026-2-8",
      "26-12-28",
      "2026-13-01",
      "2026-04-31",
      "2026-02-29",
      "2024-02-29",
      "1900-02-29",
      "2000-02-29",
      "12026-01-01",
      "02026-01-01",
      "-0044-03-15",
      "2026-12-28T09:30:00",
      "2026-12-28T09:30:00.123Z",
      "2026-12-28T09:30",
      "2026-12-28 09:30:00",
      "2026-12-28T24:00:00",
      "2026-12-28T24:00:01",
      "2026-12-28T25:00:00",
      "2026-12-28T09:60:00",
      "2026-12-28T09:30:60",
      "09:30:00",
      "09:30:00Z",
      "9:30:00",
      "09:30:00.",
      "2026",
      "2026Z",
      "2026-12",
      "2026-00",
      "--12",
      "--13",
      "--12-28",
      "--02-29",
      "--02-30",
      "--04-31",
      "---28",
      "---32",
      "---31Z",
      "P1DT2H",
      "P",
      "PT",
      "P1Y2M3DT4H5M6.7S",
      "-P1D",
      "P-1D",
      "P1H",
      "PT1D",
      "P1.5D",
      "PT1.5S",
      "PT.5S",
      "PT1.S",
      "PT1H.5S",
      "PT.S",
      "PT.",
      "PT1.5M",
      "P1DT",
      "1D",
      "P1M2Y",
    ];
    const cases = [
      ...["NMTOKEN", "Name", "NCName", "ID", "language"].map(
        (type) => [type, names] as const,
      ),
      ...[
        "dateTime",
        "date",
        "time",
        "gYear",
        "gYearMonth",
        "gMonth",
        "gMonthDay",
        "gDay",
        "duration",
      ].map((type) => [type, times] as const),
    ];
    for (const [name, values] of cases) {
      const type = limited(name, "");
      const { errors } = await validateXML({
        xml: values.map((value, i) => ({
          fileName: `v${i}.xml`,
          contents: `<v>${value}</v>`,
        })),
        schema: [
          {
            fileName: "v.xsd",
            contents: `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="v" type="xs:${name}"/></xs:schema>`,
          },
        ],
      });
      const refused = new Set(errors.map((e) => e.loc?.fileName));
      expect(refused.size, name).toBeGreaterThan(0);
      for (const [i, value] of values.entries())
        expect(
          limitProblem(type, value) !== undefined,
          `${name} ${JSON.stringify(value)}`,
        ).toBe(refused.has(`v${i}.xml`));
    }
  });

  it("takes the spaces around a date out, as XSD does", () => {
    // libxml2 does not, so this is not in the table above.
    expect(limitProblem(limited("date", ""), " 2026-12-28 ")).toBeUndefined();
    // The versions of XSD disagree on it, so the service decides.
    expect(limitProblem(limited("gYear", ""), "0000")).toBeUndefined();
  });

  it("says the form of a name, and not beside its values", () => {
    const made = (type: string, beside = "") =>
      input(seq(el("a", type), beside)).properties["a"];
    expect(made("xs:NMTOKEN")).toEqual({
      type: "string",
      description: "A word of letters, digits, . - _ and :, with no space.",
    });
    expect(made("xs:IDREFS")).toMatchObject({
      type: "array",
      description: expect.stringMatching(/^Each: A name: /) as string,
    });
    expect(
      made(
        "t:T",
        '<xs:simpleType name="T"><xs:restriction base="xs:NMTOKEN"><xs:enumeration value="a"/></xs:restriction></xs:simpleType>',
      ),
    ).toEqual({ type: "string", enum: ["a"] });
  });

  it("uses keywords where they mean the same", () => {
    const made = (base: string, facets: string) =>
      input(
        serviceOf(
          `<xs:element name="Op" type="t:T"/><xs:simpleType name="T"><xs:restriction base="xs:${base}">${facets}</xs:restriction></xs:simpleType>`,
        ),
      ).properties["value"];
    expect(
      made("string", '<xs:minLength value="1"/><xs:maxLength value="5"/>'),
    ).toEqual({ type: "string", minLength: 1, maxLength: 5 });
    expect(
      made("int", '<xs:minExclusive value="0"/><xs:maxInclusive value="9"/>'),
    ).toMatchObject({ exclusiveMinimum: 0, maximum: 9 });
    expect(
      made("long", '<xs:enumeration value="1"/><xs:enumeration value="2"/>'),
    ).toMatchObject({ type: "string", enum: ["1", "2"] });
    // A length in bytes is not one in characters, and a pattern is XSD's.
    const bytes = made("base64Binary", '<xs:maxLength value="3"/>');
    expect(bytes).not.toHaveProperty("maxLength");
    expect(bytes).toMatchObject({
      description: "Bytes, as Base64.\nAt most 3 bytes.",
    });
    const pattern = made("string", '<xs:pattern value="[A-Z]\\d"/>');
    expect(pattern).not.toHaveProperty("pattern");
    expect(pattern).toMatchObject({
      description:
        "Must match the XSD pattern [A-Z]\\d (not checked before the call).",
    });
  });

  it("says that spaces do not count for the length of a token", () => {
    const made = (base: string, facets: string) =>
      input(
        seq(
          el("a", "t:T"),
          `<xs:simpleType name="T"><xs:restriction base="xs:${base}">${facets}</xs:restriction></xs:simpleType>`,
        ),
      ).properties["a"];
    expect(made("token", '<xs:minLength value="3"/>')).toEqual({
      type: "string",
      minLength: 3,
      description:
        "Spaces at the ends, and all but one between words, do not count for the length.",
    });
    for (const [base, facets] of [
      ["string", '<xs:minLength value="3"/>'],
      ["token", '<xs:maxLength value="3"/>'],
      ["token", ""],
    ] as const)
      expect(made(base, facets)).not.toHaveProperty("description");
  });

  it("takes a limit of ten digits, as some tools write for none", () => {
    const max = "2147483647";
    expect(limited("string", `<xs:maxLength value="${max}"/>`).facets).toEqual({
      maxLength: Number(max),
    });
    expect(
      input(seq(el("a", "xs:string", `minOccurs="0" maxOccurs="${max}"`)))
        .properties["a"],
    ).toMatchObject({ type: "array", maxItems: Number(max) });
  });

  it("counts an item of a list of strings without the spaces around it", () => {
    const item = limited("string", '<xs:minLength value="3"/>');
    expect(limitProblem(item, " a ")).toBeUndefined();
    const list = { ...item, item };
    expect(limitProblem(list, ["abc"])).toBeUndefined();
    expect(limitProblem(list, [" a "])).toContain("at least 3");
  });

  it("says that the zeros of a small fraction count", () => {
    const said = (base: string) =>
      input(
        seq(
          el("a", "t:T"),
          `<xs:simpleType name="T"><xs:restriction base="xs:${base}"><xs:totalDigits value="3"/></xs:restriction></xs:simpleType>`,
        ),
      ).properties["a"];
    expect(said("decimal")).toMatchObject({
      description:
        "A decimal number, written as text.\nAt most 3 digits, with the zeros right after the decimal point.",
    });
    expect(said("integer")).toMatchObject({
      description: "A whole number, written as text.\nAt most 3 digits.",
    });
  });

  it("refuses an item of a list that would be none or several", () => {
    const list = builtinType("NMTOKENS");
    if (list === undefined) throw new Error("no type");
    expect(limitProblem(list, ["a", " b "])).toBeUndefined();
    for (const item of ["", " ", "a b", "a\nb"])
      expect(limitProblem(list, ["a", item]), item).toContain("an item");
  });

  it("checks the members of a list, and the digits of an int", () => {
    const longs = input(
      serviceOf(
        '<xs:element name="Op"><xs:simpleType><xs:list itemType="xs:long"/></xs:simpleType></xs:element>',
      ),
    );
    expect(longs.properties["value"]).toMatchObject({
      description: expect.stringContaining("Each: ") as string,
    });
    const long = builtinType("long");
    if (long === undefined) throw new Error("no type");
    const list: SimpleType = { ...long, item: long, facets: {} };
    expect(limitProblem(list, ["1", "2"])).toBeUndefined();
    expect(limitProblem(list, ["1", "9".repeat(30)])).toContain("at most");
    const int = limited("int", '<xs:totalDigits value="2"/>');
    expect(limitProblem(int, 99)).toBeUndefined();
    expect(limitProblem(int, -100)).toBe("has more than 2 digits");
    expect(limitProblem(limited("string", ""), "x")).toBeUndefined();
    expect(limitProblem(long, 5)).toContain("written as text");
    expect(limitProblem(limited("hexBinary", ""), 5)).toContain("as text");
  });

  it("compares any two numbers as BigInt does", () => {
    // A fixed generator: the same numbers in every run.
    let state = 302n;
    const next = (bits: number) => {
      state = (state * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n;
      return (state >> 3n) % 2n ** BigInt(bits);
    };
    const long = builtinType("long");
    if (long === undefined) throw new Error("no type");
    for (let i = 0; i < 3000; i++) {
      const bits = 1 + (i % 60);
      const [a, b] = [next(bits) - next(bits), next(bits) - next(bits)];
      const bounded: SimpleType = {
        ...long,
        facets: { fractionDigits: 0, maxInclusive: String(b) },
      };
      expect(limitProblem(bounded, String(a)) === undefined).toBe(a <= b);
    }
  });
});
