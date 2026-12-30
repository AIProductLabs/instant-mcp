// The files of a WSDL as small trees with their namespaces resolved
// (specs/302-soap-snapshot). A `DOCTYPE` is refused, so no entity exists but
// XML's own five and nothing is expanded or loaded. This module loads the XML
// parser, so src/soap is imported only on demand.
import { SaxesParser } from "saxes";
import { MAX_XML_DEPTH } from "../xml/read.js";

/** The prefixes in scope at an element: its own, then those around it. */
interface Scope {
  readonly own: Readonly<Record<string, string>>;
  readonly outer: Scope | undefined;
}

/**
 * One element. Text is kept only for `documentation`, all of it as one string,
 * and for each element of a policy, where it can be what is asked for.
 */
export interface XmlNode {
  /** The namespace, or "" for none. */
  readonly ns: string;
  readonly local: string;
  /** The attributes in no namespace, by name. */
  readonly attributes: ReadonlyMap<string, string>;
  /** The attributes in a namespace, by `{namespace}name`. */
  readonly foreign: ReadonlyMap<string, string>;
  readonly children: XmlNode[];
  readonly scope: Scope;
  /** Each `xml:base` in force here, the outermost first. */
  readonly bases: readonly string[];
  text: string;
}

export interface QName {
  readonly ns: string;
  readonly local: string;
}

/** A file that cannot be read as XML. The message never quotes the file. */
export class XmlTreeError extends Error {
  override readonly name = "XmlTreeError";
}

export const keyOf = ({ ns, local }: QName): string => `{${ns}}${local}`;

function lookup(scope: Scope | undefined, prefix: string): string | undefined {
  for (let s = scope; s !== undefined; s = s.outer)
    if (Object.hasOwn(s.own, prefix)) return s.own[prefix];
  return undefined;
}

const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";
const XML_BASE = keyOf({ ns: XML_NAMESPACE, local: "base" });
const NO_BASES: readonly string[] = [];

/** The name a QName in an attribute's value stands for; undefined for a prefix nothing declares. */
export function resolveQName(node: XmlNode, value: string): QName | undefined {
  const text = value.trim();
  const colon = text.indexOf(":");
  if (colon < 0) return { ns: lookup(node.scope, "") ?? "", local: text };
  const prefix = text.slice(0, colon);
  const ns = prefix === "xml" ? XML_NAMESPACE : lookup(node.scope, prefix);
  return ns === undefined ? undefined : { ns, local: text.slice(colon + 1) };
}

/**
 * The text of an element, such as an XPath, with the namespace in place of
 * each prefix, so that it is the same for every way to write its names. What
 * stands in quotes is a value, and is kept as it is.
 */
export const textIn = (node: XmlNode): string =>
  node.text
    .trim()
    // Each word is taken whole, so a long one is read once.
    .replace(
      /"[^"]*"|'[^']*'|\s+|([\p{L}\p{N}_.-]+)(:(?=[\p{L}_*]))?/gu,
      (
        written: string,
        prefix: string | undefined,
        colon: string | undefined,
      ) => {
        if (/^\s/.test(written)) return " ";
        if (prefix === undefined || colon === undefined) return written;
        const ns = lookup(node.scope, prefix);
        return ns === undefined ? written : `{${ns}}`;
      },
    );

/** Parse one file. Throws {@link XmlTreeError}. */
export function parseTree(text: string): XmlNode {
  const parser = new SaxesParser({ xmlns: true, position: false });
  const open: XmlNode[] = [];
  let root: XmlNode | undefined;
  /** Above zero inside a `documentation`, whose markup is dropped. */
  let inText = 0;
  /** How many of the open elements are a `Policy`. */
  let policies = 0;

  parser.on("doctype", () => {
    throw new XmlTreeError("it has a DOCTYPE, which is refused");
  });
  parser.on("opentag", (tag) => {
    if (inText > 0) {
      if (++inText > MAX_XML_DEPTH)
        throw new XmlTreeError(
          `it is nested more than ${MAX_XML_DEPTH} levels deep`,
        );
      return;
    }
    if (open.length === MAX_XML_DEPTH)
      throw new XmlTreeError(
        `it is nested more than ${MAX_XML_DEPTH} levels deep`,
      );
    const parent = open.at(-1);
    const attributes = new Map<string, string>();
    const foreign = new Map<string, string>();
    for (const attribute of Object.values(tag.attributes)) {
      if (attribute.prefix === "xmlns" || attribute.name === "xmlns") continue;
      if (attribute.uri === "")
        attributes.set(attribute.local, attribute.value);
      else
        foreign.set(
          keyOf({ ns: attribute.uri, local: attribute.local }),
          attribute.value,
        );
    }
    const base = foreign.get(XML_BASE);
    const outer = parent?.bases ?? NO_BASES;
    const node: XmlNode = {
      ns: tag.uri,
      local: tag.local,
      attributes,
      foreign,
      children: [],
      scope:
        parent !== undefined && Object.keys(tag.ns).length === 0
          ? parent.scope
          : { own: { ...tag.ns }, outer: parent?.scope },
      bases: base === undefined ? outer : [...outer, base],
      text: "",
    };
    if (parent === undefined) root = node;
    else parent.children.push(node);
    open.push(node);
    if (node.local === "documentation") inText = 1;
    if (node.local === "Policy") policies++;
  });
  const addText = (part: string) => {
    const node = open.at(-1);
    if ((inText > 0 || policies > 0) && node !== undefined) node.text += part;
  };
  parser.on("text", addText);
  parser.on("cdata", addText);
  parser.on("closetag", () => {
    if (inText > 1) {
      inText--;
      return;
    }
    inText = 0;
    if (open.pop()?.local === "Policy") policies--;
  });

  try {
    // Without an error handler the parser throws at the first error.
    parser.write(text).close();
  } catch (error) {
    if (error instanceof XmlTreeError) throw error;
    // The parser's own message can quote the text, so it is not kept.
    throw new XmlTreeError("it is not well-formed XML");
  }
  if (root === undefined) throw new XmlTreeError("it is not well-formed XML");
  return root;
}

/** The child elements with this name. */
export function childrenOf(
  node: XmlNode,
  ns: string,
  local: string,
): XmlNode[] {
  return node.children.filter((c) => c.ns === ns && c.local === local);
}

export function childOf(
  node: XmlNode,
  ns: string,
  local: string,
): XmlNode | undefined {
  return node.children.find((c) => c.ns === ns && c.local === local);
}

/** The attributes of XSD whose value is a name, or a list of names. */
const NAMING = new Set([
  "type",
  "ref",
  "base",
  "itemType",
  "substitutionGroup",
]);

/** An attribute's value, with each name in it by its namespace. */
function meaning(node: XmlNode, attribute: string, value: string): string {
  if (!NAMING.has(attribute)) return value;
  return value
    .trim()
    .split(/\s+/)
    .map((written) => {
      const name = resolveQName(node, written);
      return name === undefined ? written : keyOf(name);
    })
    .join(" ");
}

/** Two elements that say the same, whatever prefixes they use. */
export function sameTree(a: XmlNode, b: XmlNode): boolean {
  const sameMap = (
    x: ReadonlyMap<string, string>,
    y: ReadonlyMap<string, string>,
  ) => x.size === y.size && [...x].every(([k, v]) => y.get(k) === v);
  return (
    a.ns === b.ns &&
    a.local === b.local &&
    a.text === b.text &&
    a.attributes.size === b.attributes.size &&
    [...a.attributes].every(([name, value]) => {
      const other = b.attributes.get(name);
      return (
        other !== undefined &&
        meaning(a, name, value) === meaning(b, name, other)
      );
    }) &&
    sameMap(a.foreign, b.foreign) &&
    a.children.length === b.children.length &&
    a.children.every((child, i) => {
      const other = b.children[i];
      return other !== undefined && sameTree(child, other);
    })
  );
}
