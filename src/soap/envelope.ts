// Writes the envelope of a call from the schemas and the arguments
// (specs/303-soap-calls). Every name, namespace and place comes from the
// snapshot; an argument is only ever the text of an element or an attribute.
// Nothing here can write a DTD, a comment, a processing instruction or CDATA.
import { ArgumentError } from "../executor/argument-error.js";
import { escapeXml } from "../executor/xml.js";
import { quote } from "../openapi/sanitize.js";
import type { SoapVersion } from "../openapi/types.js";
import { isXmlText } from "../openapi/xml-text.js";
import {
  acceptsNil,
  branchInWords,
  fieldNames,
  inWords,
  mayBeEmpty,
} from "./input-schema.js";
import type { ComplexType, ElementPart, Particle } from "./schemas.js";
import { limitProblem, type SimpleType } from "./simple.js";

export const ENVELOPE_NS: Readonly<Record<SoapVersion, string>> = {
  "1.1": "http://schemas.xmlsoap.org/soap/envelope/",
  "1.2": "http://www.w3.org/2003/05/soap-envelope",
};
export const XSI_NS = "http://www.w3.org/2001/XMLSchema-instance";
const XML_NS = "http://www.w3.org/XML/1998/namespace";

type Fields = Readonly<Record<string, unknown>>;

/**
 * Stands for a value that is given later, to try whether the rest can be
 * written. No argument is ever one: they are read from JSON.
 */
export const UNKNOWN_VALUE = Symbol("unknown value");

/** Most names one message lists. */
const MAX_NAMED = 10;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const has = (fields: Fields, name: string): boolean =>
  Object.hasOwn(fields, name) && fields[name] !== undefined;

/** Whether anything is given for a part. An empty list writes nothing. */
function isGiven(part: Particle, fields: Fields): boolean {
  if (part.kind === "group")
    return part.items.some((item) => isGiven(item, fields));
  if (part.kind === "refused" || part.field === undefined) return false;
  if (!has(fields, part.field)) return false;
  const value = fields[part.field];
  return !(part.max > 1 && Array.isArray(value) && value.length === 0);
}

const at = (path: string) => (path === "" ? "arguments" : path);

class BodyWriter {
  readonly #prefixes = new Map([
    [XML_NS, "xml"],
    [XSI_NS, "xsi"],
  ]);
  #usesXsi = false;

  /** A name of the snapshot, with the prefix its namespace has here. */
  #name(ns: string, local: string): string {
    // No default namespace is ever declared, so no prefix is no namespace.
    if (ns === "") return local;
    let prefix = this.#prefixes.get(ns);
    if (prefix === undefined) {
      prefix = `n${this.#prefixes.size - 1}`;
      this.#prefixes.set(ns, prefix);
    }
    if (prefix === "xsi") this.#usesXsi = true;
    return `${prefix}:${local}`;
  }

  /** The one element of the body, with every namespace declared on it. */
  root(part: ElementPart, args: Fields): string {
    const type = part.type();
    // A plain value is given as `value`; a fixed one is not given.
    const value = type.kind === "simple" ? args["value"] : args;
    const written = this.#element(
      part,
      value,
      type.kind === "simple" ? "/value" : "",
    );
    const declared = [...this.#prefixes]
      .filter(([ns]) => ns !== XML_NS && (ns !== XSI_NS || this.#usesXsi))
      .map(([ns, prefix]) => ` xmlns:${prefix}="${escapeXml(ns)}"`)
      .join("");
    const end = 1 + this.#name(part.ns, part.name).length;
    return written.slice(0, end) + declared + written.slice(end);
  }

  /** One occurrence of an element. */
  #element(part: ElementPart, value: unknown, path: string): string {
    const type = part.type();
    const name = this.#name(part.ns, part.name);
    if (value === null) {
      if (!acceptsNil(part))
        throw new ArgumentError(`${at(path)} cannot be null`);
      const fixed =
        type.kind === "complex" ? this.#attributes(type, {}, path, true) : "";
      return `<${name}${fixed} ${this.#name(XSI_NS, "nil")}="true"/>`;
    }
    if (type.kind === "refused")
      throw new ArgumentError(`${at(path)} cannot be given`);
    let attributes = "";
    let content: string;
    if (type.kind === "simple") {
      content = this.#elementText(part, type, value, path);
    } else {
      // An element that is fixed and leaves nothing to decide has no value.
      const fields = value ?? {};
      if (!isFields(fields))
        throw new ArgumentError(`${at(path)} must be an object`);
      attributes = this.#attributes(type, fields, path);
      content =
        type.text !== undefined
          ? this.#elementText(part, type.text, fields["value"], `${path}/value`)
          : type.content === undefined
            ? ""
            : this.#particle(type.content, fields, path);
    }
    return content === ""
      ? `<${name}${attributes}/>`
      : `<${name}${attributes}>${content}</${name}>`;
  }

  #elementText(
    part: ElementPart,
    type: SimpleType,
    value: unknown,
    path: string,
  ): string {
    if (part.fixed !== undefined) return escapeXml(part.fixed);
    const text = this.#text(type, value, path);
    // The service would read another value than the one that was given.
    if (text === "" && part.default !== undefined && part.default !== "")
      throw new ArgumentError(
        `${at(path)} is empty, which this service reads as its default ${quote(part.default)}; give another value`,
      );
    return text;
  }

  /** The escaped text of a plain value or a list of them. */
  #text(type: SimpleType, value: unknown, path: string): string {
    if (value === undefined || value === null)
      throw new ArgumentError(`${at(path)} is required`);
    if (value === UNKNOWN_VALUE) return "-";
    const problem = limitProblem(type, value);
    if (problem !== undefined)
      throw new ArgumentError(`${at(path)} ${problem}`);
    const items: readonly unknown[] = Array.isArray(value) ? value : [value];
    const text = items
      .map((item) => {
        if (
          typeof item !== "string" &&
          typeof item !== "boolean" &&
          !(typeof item === "number" && Number.isFinite(item))
        )
          throw new ArgumentError(`${at(path)} must be a plain value`);
        return String(item);
      })
      .join(" ");
    if (!isXmlText(text))
      throw new ArgumentError(
        `${at(path)} has a character that XML cannot carry, such as a control character`,
      );
    return escapeXml(text);
  }

  /** `onlyFixed`: those of an element that is nil. */
  #attributes(
    type: ComplexType,
    fields: Fields,
    path: string,
    onlyFixed = false,
  ): string {
    let out = "";
    for (const a of type.attributes) {
      if (a.refused !== undefined || a.type === undefined) continue;
      let text: string;
      if (a.field === undefined || onlyFixed) {
        // Required and fixed: there is nothing to decide.
        if (a.fixed === undefined || !a.required) continue;
        text = escapeXml(a.fixed);
      } else if (has(fields, a.field))
        text =
          a.fixed !== undefined
            ? escapeXml(a.fixed)
            : this.#text(a.type, fields[a.field], `${path}/${a.field}`);
      else if (a.required)
        throw new ArgumentError(`${at(path)} must have ${a.field}`);
      else continue;
      out += ` ${this.#name(a.ns, a.name)}="${text}"`;
    }
    return out;
  }

  /**
   * A part that its place asks for, in the schema's order. What the input
   * schema says only in words is checked here: one branch of a choice, and
   * the fields that come together.
   */
  #particle(part: Particle, fields: Fields, path: string): string {
    if (part.kind === "refused") return "";
    if (part.kind === "element") {
      const { field } = part;
      // Fixed, and nothing to decide.
      if (field === undefined) return this.#element(part, undefined, path);
      if (!has(fields, field)) {
        if (part.min === 0) return "";
        throw new ArgumentError(`${at(path)} must have ${field}`);
      }
      const value = fields[field];
      const here = `${path}/${field}`;
      if (part.max <= 1) return this.#element(part, value, here);
      if (!Array.isArray(value))
        throw new ArgumentError(`${here} must be a list`);
      return value
        .map((item, index) => this.#element(part, item, `${here}/${index}`))
        .join("");
    }
    if (part.order === "choice")
      return this.#choice(part.items, part, fields, path);
    if (part.min === 0 && !isGiven(part, fields)) return "";
    return part.items
      .map((item) => this.#particle(item, fields, path))
      .join("");
  }

  #choice(
    items: readonly Particle[],
    part: Particle,
    fields: Fields,
    path: string,
  ): string {
    const given = items.filter((item) => isGiven(item, fields));
    const [only] = given;
    if (only !== undefined && given.length === 1)
      return this.#particle(only, fields, path);
    if (only === undefined && mayBeEmpty(part)) return "";
    const words = (parts: readonly Particle[]) =>
      parts
        .filter((item) => fieldNames(item).length > 0)
        .slice(0, MAX_NAMED)
        .map(branchInWords)
        .join("; ");
    throw new ArgumentError(
      only === undefined
        ? `${at(path)} must have ${inWords(part).length > 0 ? `one of: ${words(items)}` : "a part that cannot be given"}`
        : `${at(path)} can have only one of: ${words(given)}`,
    );
  }
}

/**
 * The content of the request's body. `args` must fit the operation's input
 * schema; what that schema cannot carry is checked here. Throws
 * {@link ArgumentError}.
 */
export function writeBody(request: ElementPart, args: Fields): string {
  return new BodyWriter().root(request, args);
}

/**
 * The envelope around a body from {@link writeBody}. `header` is the header
 * blocks, written by this server; `soap` is the envelope's prefix in them.
 */
export function writeEnvelope(
  version: SoapVersion,
  body: string,
  header?: string,
): string {
  return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="${ENVELOPE_NS[version]}">${header === undefined || header === "" ? "" : `<soap:Header>${header}</soap:Header>`}<soap:Body>${body}</soap:Body></soap:Envelope>`;
}
