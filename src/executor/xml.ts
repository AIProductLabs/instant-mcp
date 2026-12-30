// Writes an XML body from the operator's template and the arguments of a call
// (specs/290-xml-bodies). Every name is the template's; an argument is only
// ever text, and what could end that text is written as a reference. Nothing
// here can write a DTD, a comment, a processing instruction or CDATA.
import type { XmlElement, XmlValue } from "../openapi/index.js";
import { quote } from "../openapi/sanitize.js";
import { isXmlText } from "../openapi/xml-text.js";
import { ArgumentError } from "./argument-error.js";

type Arguments = Readonly<Record<string, unknown>>;

// A parser turns a line break or a tab in an attribute into a space, and
// "\r\n" in text into "\n". As references they are read back as they were.
const REFERENCES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
  "\t": "&#9;",
  "\n": "&#10;",
  "\r": "&#13;",
};

/** Text as it stands in an element or a quoted attribute. */
export function escapeXml(text: string): string {
  return text.replace(/[&<>"'\t\n\r]/g, (char) => REFERENCES[char] ?? char);
}

/** The escaped text of a plain argument. Anything else has no form in XML. */
function argumentText(name: string, value: unknown): string {
  const label = `body ${quote(name)}`;
  if (
    typeof value !== "string" &&
    typeof value !== "boolean" &&
    !(typeof value === "number" && Number.isFinite(value))
  )
    throw new ArgumentError(
      value === null
        ? `${label} has a null, which XML cannot carry; leave it out`
        : `${label} must be a plain value here: a string, a number, or true or false`,
    );
  const text = String(value);
  if (!isXmlText(text))
    throw new ArgumentError(
      `${label} has a character that XML cannot carry, such as a control character`,
    );
  return escapeXml(text);
}

/** The argument for a place, or undefined when an optional one was not given. */
function argumentFor(
  { name, optional }: Extract<XmlValue, { kind: "input" }>,
  args: Arguments,
): unknown {
  if (Object.hasOwn(args, name) && args[name] !== undefined) return args[name];
  if (optional) return undefined;
  throw new ArgumentError(`body ${quote(name)} is required`);
}

/** The escaped text of a place, or undefined when it is left out. */
function textOf(value: XmlValue, args: Arguments): string | undefined {
  if (value.kind === "fixed") return escapeXml(value.value);
  const given = argumentFor(value, args);
  return given === undefined ? undefined : argumentText(value.name, given);
}

function tag(name: string, attributes: string, content: string): string {
  return content === ""
    ? `<${name}${attributes}/>`
    : `<${name}${attributes}>${content}</${name}>`;
}

/** The element as text: nothing when left out, several when repeated. */
export function writeXml(element: XmlElement, args: Arguments): string {
  const { name, text, stands } = element;
  if (stands !== undefined && text?.kind === "input") {
    const given = argumentFor(text, args);
    if (given === undefined) return "";
    if (stands === "elements" && Array.isArray(given)) {
      if (given.length === 0)
        throw new ArgumentError(
          `body ${quote(text.name)} is an empty list, which XML cannot carry; leave it out`,
        );
      return given
        .map((item) => tag(name, "", argumentText(text.name, item)))
        .join("");
    }
    return tag(name, "", argumentText(text.name, given));
  }
  const attributes = element.attributes.map(([attribute, value]) => {
    const written = textOf(value, args);
    return written === undefined ? "" : ` ${attribute}="${written}"`;
  });
  const content =
    text === undefined
      ? element.children.map((child) => writeXml(child, args)).join("")
      : (textOf(text, args) ?? "");
  return tag(name, attributes.join(""), content);
}
