// Reads the `body.xml` template of a `request` (specs/290-xml-bodies). A key
// is an element, "@name" an attribute and "#text" the text beside attributes.
// Names and namespaces are checked here and are fixed from then on: an input
// can only be the text of an element or the value of an attribute.
import { isUnquotedReference, UNQUOTED_REFERENCE } from "../config/schema.js";
import type { RequestInput } from "../config/schema.js";
import type { XmlElement, XmlValue } from "../openapi/types.js";
import { isXmlText } from "../openapi/xml-text.js";
import {
  isPlain,
  MAX_BODY_DEPTH,
  MAX_BODY_VALUES,
  readText,
} from "./reference.js";

type Path = readonly (string | number)[];

export interface XmlReader {
  readonly inputs: ReadonlyMap<string, RequestInput>;
  /** Notes the use of an input. */
  use(name: string, path: Path): void;
  problem(path: Path, message: string): void;
}

// NameStartChar and NameChar without the colon: a name of "Namespaces in XML".
const START =
  "A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}";
const PART = `[${START}][${START}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F\\u2040]*`;
// The ranges are the ones of the XML specification, joiners included.
// eslint-disable-next-line no-misleading-character-class
const NAME = new RegExp(`^(?:(${PART}):)?(${PART})$`, "u");

const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";
const XMLNS_NAMESPACE = "http://www.w3.org/2000/xmlns/";

/** The namespace of each prefix that is declared at some place. */
type Scope = ReadonlyMap<string, string>;

/** The type an input's schema names, when it names one. */
function typeOf(schema: unknown): unknown {
  return typeof schema === "object" && schema !== null
    ? (schema as { readonly type?: unknown }).type
    : undefined;
}

/**
 * The root element of a template, or undefined when there is a mistake, which
 * was then reported.
 */
export function readXml(
  xml: unknown,
  at: Path,
  { inputs, use, problem }: XmlReader,
): XmlElement | undefined {
  let values = 0;

  /** False for a value past a limit. This also ends one that contains itself. */
  const counted = (path: Path, depth: number): boolean => {
    if (depth > MAX_BODY_DEPTH) {
      problem(path, `is nested deeper than ${MAX_BODY_DEPTH} levels`);
      return false;
    }
    if (++values === MAX_BODY_VALUES + 1)
      problem(path, `has more than ${MAX_BODY_VALUES} values`);
    return values <= MAX_BODY_VALUES;
  };

  /** An input or fixed text. `list` says that a list of values has a meaning. */
  const readValue = (
    value: unknown,
    path: Path,
    list = false,
  ): XmlValue | undefined => {
    if (typeof value !== "string") {
      problem(
        path,
        isUnquotedReference(value)
          ? UNQUOTED_REFERENCE
          : value === null
            ? 'must have a value; write "" for an empty one'
            : "must be a string; write a number, true or false in quotes",
      );
      return undefined;
    }
    const text = readText(value);
    if (text.kind === "refused") {
      problem(path, text.problem);
      return undefined;
    }
    if (text.kind === "text") {
      if (!isXmlText(text.value)) {
        problem(path, "has a character that XML cannot carry");
        return undefined;
      }
      return { kind: "fixed", value: text.value };
    }
    use(text.name, path);
    const input = inputs.get(text.name);
    const schema = input?.schema ?? input;
    const type = typeOf(schema);
    const items = typeOf((schema as { items?: unknown } | undefined)?.items);
    if (type === "object" || (list && type === "array" && items === "object"))
      problem(
        path,
        `the input {${text.name}} ${type === "object" ? "is an object" : "is a list of objects"}, which XML cannot carry; use a plain type`,
      );
    else if (type === "array" && (!list || items === "array"))
      problem(
        path,
        `the input {${text.name}} is a list, which only an element that is not the root and not in a list can be`,
      );
    return {
      kind: "input",
      name: text.name,
      optional: input?.optional === true,
    };
  };

  /** Why a name cannot be written here, if it cannot. */
  const nameProblem = (name: string, scope: Scope): string | undefined => {
    const [, prefix, local] = NAME.exec(name) ?? [];
    if (local === undefined || name === "__proto__")
      return "is not a valid XML name";
    if (prefix === undefined || prefix === "xml" || scope.has(prefix))
      return undefined;
    return prefix === "xmlns"
      ? "must not have the prefix xmlns, which only declares other prefixes"
      : `has a prefix that is not declared: add "@xmlns:${prefix}" to it or to an element around it`;
  };

  /** Adds the namespaces the attributes of an element declare. */
  const declare = (
    attributes: readonly (readonly [string, unknown])[],
    path: Path,
    scope: Scope,
  ): Scope => {
    const inner = new Map(scope);
    for (const [key, value] of attributes) {
      const [, prefix, local] = NAME.exec(key.slice(1)) ?? [];
      const isDefault = prefix === undefined && local === "xmlns";
      if (local === undefined || (!isDefault && prefix !== "xmlns")) continue;
      const refuse = (message: string) => problem([...path, key], message);
      // So that an unknown prefix is not reported as well.
      if (!isDefault) inner.set(local, "");
      if (typeof value !== "string") continue;
      const text = readText(value);
      if (text.kind === "input")
        refuse("must be fixed text: an input cannot name a namespace");
      if (text.kind !== "text") continue;
      if (!isDefault && (local === "xml" || local === "xmlns"))
        refuse(`declares the prefix ${local}, which XML itself defines`);
      else if (text.value === XML_NAMESPACE || text.value === XMLNS_NAMESPACE)
        refuse("is a namespace that XML itself defines");
      else if (!isDefault && text.value === "")
        refuse("must not be empty: a prefix needs a namespace");
      else if (!isDefault) inner.set(local, text.value);
    }
    return inner;
  };

  /** The element of one key and one value that is not a list. */
  const readElement = (
    name: string,
    value: unknown,
    path: Path,
    depth: number,
    scope: Scope,
    place: "root" | "entry" | "member",
  ): XmlElement | undefined => {
    if (!counted(path, depth)) return undefined;
    const checkName = (known: Scope) => {
      const wrong = nameProblem(name, known);
      if (wrong !== undefined) problem(path, wrong);
    };
    if (
      typeof value !== "object" ||
      value === null ||
      !isPlain(value) ||
      isUnquotedReference(value)
    ) {
      checkName(scope);
      const text = readValue(value, path, place === "member");
      if (text === undefined) return undefined;
      if (text.kind === "input" && place === "root" && text.optional)
        problem(
          path,
          `is the input {${text.name}} alone, which must not be optional: there would be no body to send`,
        );
      return {
        name,
        attributes: [],
        text,
        children: [],
        ...(text.kind === "input" &&
          place !== "root" && {
            stands: place === "member" ? "elements" : "element",
          }),
      };
    }

    const entries = Object.entries(value);
    const own = entries.filter(([key]) => key.startsWith("@"));
    const inner = declare(own, path, scope);
    checkName(inner);

    const attributes: (readonly [string, XmlValue])[] = [];
    const seen = new Set<string>();
    for (const [key, attribute] of own) {
      const place = [...path, key];
      if (!counted(place, depth)) break;
      const written = key.slice(1);
      const [, prefix, local] = NAME.exec(written) ?? [];
      if (prefix !== "xmlns") {
        const wrong = nameProblem(written, inner);
        if (wrong !== undefined) problem(place, wrong);
        // Two prefixes of one namespace make two attributes the same one.
        const namespace = prefix === undefined ? "" : inner.get(prefix);
        const full = JSON.stringify([namespace ?? prefix, local]);
        if (wrong === undefined && namespace !== "" && seen.has(full))
          problem(place, "is the same attribute as another one, by namespace");
        seen.add(full);
      }
      // An input here was reported when the namespaces were read.
      const isDeclaration = prefix === "xmlns" || written === "xmlns";
      if (
        isDeclaration &&
        typeof attribute === "string" &&
        readText(attribute).kind === "input"
      )
        continue;
      const text = readValue(attribute, place);
      if (text !== undefined) attributes.push([written, text]);
    }

    const children: XmlElement[] = [];
    let text: XmlValue | undefined;
    for (const [key, child] of entries) {
      if (key.startsWith("@")) continue;
      const place = [...path, key];
      if (key === "#text") {
        if (!counted(place, depth)) break;
        text = readValue(child, place);
        if (entries.length > own.length + 1)
          problem(place, "is not used beside other elements");
        continue;
      }
      if (!Array.isArray(child)) {
        const read = readElement(key, child, place, depth + 1, inner, "member");
        if (read !== undefined) children.push(read);
        continue;
      }
      if (child.length === 0) problem(place, "must have at least one entry");
      for (const [i, item] of child.entries()) {
        const at = [...place, i];
        if (Array.isArray(item)) {
          problem(at, "must not be a list inside a list");
          continue;
        }
        const read = readElement(key, item, at, depth + 1, inner, "entry");
        if (read !== undefined) children.push(read);
        if (values > MAX_BODY_VALUES) break;
      }
    }
    return { name, attributes, ...(text && { text }), children };
  };

  if (typeof xml !== "object" || xml === null || !isPlain(xml)) {
    problem(at, "must be a mapping with one element, the root");
    return undefined;
  }
  // Without its quotes, a reference in place of the root is one too.
  if (isUnquotedReference(xml)) {
    problem(
      at,
      'must be a mapping with one element that has a value; write "" for an empty one',
    );
    return undefined;
  }
  const roots = Object.entries(xml);
  const [root] = roots;
  if (root === undefined || roots.length > 1) {
    problem(at, "must have exactly one element, the root");
    return undefined;
  }
  const [name, value] = root;
  if (name.startsWith("@") || name === "#text" || Array.isArray(value)) {
    problem(
      [...at, name],
      "must be one element, the root: not an attribute, text or a list",
    );
    return undefined;
  }
  return readElement(name, value, [...at, name], 1, new Map(), "root");
}
