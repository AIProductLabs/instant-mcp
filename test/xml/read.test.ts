// XML to JSON: the rules, and what is refused.
import { describe, expect, it } from "vitest";
import { ResponseShaper } from "../../src/response/index.js";
import {
  MAX_XML_DEPTH,
  xmlToJson,
  type XmlListRule,
} from "../../src/xml/read.js";

function json(text: string, isList?: XmlListRule): unknown {
  const result = xmlToJson(text, isList);
  if (!result.ok) throw new Error(result.problem);
  return result.value;
}

const problem = (text: string) => {
  const result = xmlToJson(text);
  return result.ok ? undefined : result.problem;
};

describe("xmlToJson: the rules", () => {
  it.each<[string, string, unknown]>([
    ["text is a string, never a number", "<a>007</a>", { a: "007" }],
    ["true stays text", "<a>true</a>", { a: "true" }],
    ["white space in text is kept", "<a> x </a>", { a: " x " }],
    ["an empty element", "<a><b/><c></c></a>", { a: { b: "", c: "" } }],
    ["children", "<a><b>1</b><c>2</c></a>", { a: { b: "1", c: "2" } }],
    [
      "a repeated element",
      "<a><b>1</b><c/><b>2</b></a>",
      { a: { b: ["1", "2"], c: "" } },
    ],
    [
      "attributes beside text",
      '<a id="7">x</a>',
      { a: { "@id": "7", "#text": "x" } },
    ],
    ["attributes alone", '<a id="7"/>', { a: { "@id": "7" } }],
    [
      "mixed text",
      "<a>one <b>two</b> three</a>",
      { a: { b: "two", "#text": "one  three" } },
    ],
    ["layout between elements", "<a>\n  <b>1</b>\n</a>", { a: { b: "1" } }],
    [
      "prefixes and xmlns are dropped",
      '<s:Envelope xmlns:s="urn:s" xmlns="urn:d"><s:Body x:id="1"/></s:Envelope>',
      { Envelope: { Body: { "@id": "1" } } },
    ],
    [
      "an element with xmlns only is text",
      '<a xmlns="urn:a">x</a>',
      { a: "x" },
    ],
    [
      "names equal without their prefixes",
      '<a id="1" x:id="2"><p:b>1</p:b><q:b>2</q:b></a>',
      { a: { "@id": ["1", "2"], b: ["1", "2"] } },
    ],
    [
      "comments and processing instructions are dropped",
      '<?xml version="1.0"?><!-- c --><a>x<!-- c -->y<?p i?>z</a>',
      { a: "xyz" },
    ],
    [
      "CDATA and XML's own entities are text",
      "<a><![CDATA[<b>&amp;]]>&lt;&#65;&amp;</a>",
      { a: "<b>&amp;<A&" },
    ],
  ])("%s", (_name, text, expected) => {
    expect(json(text)).toEqual(expected);
  });

  it("keeps an element named __proto__ as an own member", () => {
    const value = json("<a><__proto__><x>1</x></__proto__></a>");
    expect(JSON.stringify(value)).toBe('{"a":{"__proto__":{"x":"1"}}}');
    expect(({} as Record<string, unknown>)["x"]).toBeUndefined();
  });

  it("makes a list of one where the paths say []", () => {
    const shaper = new ResponseShaper({
      select: ["order.item[].tag[]", "order.id"],
      omit: ["order.note[]"],
    });
    const rule = (path: readonly string[]) => shaper.isList(path);
    expect(
      json(
        "<order><id>1</id><item><tag>x</tag></item><note>n</note></order>",
        rule,
      ),
    ).toEqual({ order: { id: "1", item: [{ tag: ["x"] }], note: ["n"] } });
    // The same name elsewhere is not a list.
    expect(json("<item><tag>x</tag></item>", rule)).toEqual({
      item: { tag: "x" },
    });
  });

  it("applies the list rule to the root as well", () => {
    expect(json("<a>x</a>", () => true)).toEqual({ a: ["x"] });
  });
});

describe("xmlToJson: what is refused", () => {
  const nested = (depth: number) => "<a>".repeat(depth) + "</a>".repeat(depth);

  it.each<[string, string, string]>([
    ["a DOCTYPE", "<!DOCTYPE a><a/>", "doctype"],
    [
      "entities that expand",
      '<!DOCTYPE a [<!ENTITY x "xx"><!ENTITY y "&x;&x;">]><a>&y;</a>',
      "doctype",
    ],
    [
      "an external entity",
      '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>',
      "doctype",
    ],
    ["an unknown entity", "<a>&nbsp;</a>", "not-well-formed"],
    ["an open element", "<a><b></b>", "not-well-formed"],
    ["crossed elements", "<a><b></a></b>", "not-well-formed"],
    ["a repeated attribute", '<a b="1" b="2"/>', "not-well-formed"],
    ["text that is not XML", '{"a":1}', "not-well-formed"],
    ["white space only", "  ", "not-well-formed"],
    ["two roots", "<a/><b/>", "not-well-formed"],
    ["one element too deep", nested(MAX_XML_DEPTH + 1), "too-deep"],
    ["a very deep text", "<a>".repeat(200_000), "too-deep"],
  ])("%s", (_name, text, expected) => {
    expect(problem(text)).toBe(expected);
  });

  it("accepts elements up to the limit", () => {
    expect(problem(nested(MAX_XML_DEPTH))).toBeUndefined();
  });
});
