// An XML text as a JSON value, by the rules in docs/configuration.md ("An XML
// answer as JSON"). This module loads the XML parser, so it is imported only
// where `response.xmlToJson` is set.
import { SaxesParser } from "saxes";

/** Most elements inside one another, the root included. */
export const MAX_XML_DEPTH = 64;

/** Why a text was not converted. */
export type XmlProblem = "doctype" | "too-deep" | "not-well-formed";

export type XmlResult =
  | { readonly ok: true; readonly value: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly problem: XmlProblem };

/**
 * Whether the element at `path` (names from the root, without prefixes) is an
 * array also when there is one of it. XML does not say, so the caller does.
 */
export type XmlListRule = (path: readonly string[]) => boolean;

class Refused extends Error {
  constructor(readonly problem: XmlProblem) {
    super(problem);
  }
}

/** One open element. Maps, because a name can be `__proto__`. */
export interface Frame {
  readonly name: string;
  readonly attributes: Map<string, string[]>;
  readonly children: Map<string, unknown[]>;
  text: string;
}

/** `soap:Body` is `Body`: the prefix is the server's choice and can change. */
function localName(name: string): string {
  return name.slice(name.lastIndexOf(":") + 1) || name;
}

function openFrame(
  name: string,
  attributes: Readonly<Record<string, string>>,
): Frame {
  const kept = new Map<string, string[]>();
  for (const [attribute, value] of Object.entries(attributes))
    if (attribute !== "xmlns" && !attribute.startsWith("xmlns:"))
      append(kept, `@${localName(attribute)}`, value);
  return {
    name: localName(name),
    attributes: kept,
    children: new Map(),
    text: "",
  };
}

export function append<T>(into: Map<string, T[]>, key: string, value: T): void {
  const values = into.get(key);
  if (values === undefined) into.set(key, [value]);
  else values.push(value);
}

/** The value of a closed element. `isList` is asked for each child's name. */
export function valueOf(
  frame: Omit<Frame, "name">,
  isList: (name: string) => boolean,
): unknown {
  const { attributes, children, text } = frame;
  if (attributes.size === 0 && children.size === 0) return text;
  const members: [string, unknown][] = [];
  for (const [key, values] of attributes)
    members.push([key, values.length === 1 ? values[0] : values]);
  for (const [key, values] of children)
    members.push([
      key,
      values.length === 1 && !isList(key) ? values[0] : values,
    ]);
  // Between child elements, white space alone is only the layout.
  if (children.size === 0 ? text !== "" : /[^ \t\r\n]/.test(text))
    members.push(["#text", text]);
  // Defines own members, also one named `__proto__`.
  return Object.fromEntries(members);
}

/**
 * Convert `text`. It never throws for what the text holds. A `DOCTYPE` is
 * refused, so no entity exists but XML's own five and nothing is expanded or
 * loaded.
 */
export function xmlToJson(
  text: string,
  isList: XmlListRule = () => false,
): XmlResult {
  // Undeclared prefixes are accepted, since prefixes are dropped anyway.
  const parser = new SaxesParser({ xmlns: false, position: false });
  const open: Frame[] = [];
  let root: Record<string, unknown> = {};

  parser.on("doctype", () => {
    throw new Refused("doctype");
  });
  parser.on("opentag", (tag) => {
    if (open.length === MAX_XML_DEPTH) throw new Refused("too-deep");
    open.push(openFrame(tag.name, tag.attributes));
  });
  const addText = (part: string) => {
    const frame = open.at(-1);
    if (frame !== undefined) frame.text += part;
  };
  parser.on("text", addText);
  parser.on("cdata", addText);
  parser.on("closetag", () => {
    const path = open.map((frame) => frame.name);
    const frame = open.pop();
    if (frame === undefined) return;
    const value = valueOf(frame, (key) => isList([...path, key]));
    const parent = open.at(-1);
    if (parent !== undefined) append(parent.children, frame.name, value);
    else
      root = Object.fromEntries([[frame.name, isList(path) ? [value] : value]]);
  });

  try {
    // Without an error handler the parser throws at the first error.
    parser.write(text).close();
  } catch (error) {
    // The parser's own message can quote the text, so it is not kept.
    return {
      ok: false,
      problem: error instanceof Refused ? error.problem : "not-well-formed",
    };
  }
  return { ok: true, value: root };
}
