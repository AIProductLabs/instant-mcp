// Reads the envelope a service answered with (specs/303-soap-calls): the
// content of the answer's element as a JSON value, or its fault. The text is
// untrusted. A `DOCTYPE` is refused, so no entity exists but XML's own five
// and nothing is expanded or loaded.
import { SaxesParser } from "saxes";
import type { SoapVersion } from "../openapi/types.js";
import {
  append,
  MAX_XML_DEPTH,
  valueOf,
  type Frame,
  type XmlProblem,
} from "../xml/read.js";
import { AnswerPlace } from "./answer-shape.js";
import { ENVELOPE_NS, XSI_NS } from "./envelope.js";
import type { ElementPart } from "./schemas.js";

export interface SoapFault {
  /** The code, with the subcodes of SOAP 1.2 after it. */
  readonly code?: string;
  readonly reason?: string;
  /**
   * Text, or the value of a detail with elements. Not made into JSON here:
   * secrets are looked for in its strings before they are escaped.
   */
  readonly detail?: unknown;
}

export type EnvelopeProblem =
  | XmlProblem
  | "not-an-envelope"
  /** An envelope of the version that was not sent. */
  | "other-version"
  | "no-body"
  | "empty-body"
  /** The body has another element than the WSDL says. */
  | "other-element";

export type SoapAnswer =
  | { readonly fault: SoapFault }
  | { readonly value: Readonly<Record<string, unknown>> }
  /** The body is there, and the operation has no answer to read. */
  | { readonly accepted: true }
  | { readonly problem: EnvelopeProblem };

class Refused extends Error {
  constructor(readonly problem: EnvelopeProblem) {
    super(problem);
  }
}

interface Open extends Frame {
  readonly ns: string;
  /** Absent outside the answer's element: nothing says what repeats there. */
  readonly place?: AnswerPlace;
  readonly isNil: boolean;
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const member = (value: unknown, name: string): unknown =>
  isObject(value) && Object.hasOwn(value, name) ? value[name] : undefined;

/** The text of an element, which can have attributes: `xml:lang`. */
function textOf(value: unknown): string | undefined {
  const text = isObject(value) ? member(value, "#text") : value;
  return typeof text === "string" && text.trim() !== ""
    ? text.trim()
    : undefined;
}

function detailOf(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return value;
  return value.trim() === "" ? undefined : value.trim();
}

/** The fault, from its element as JSON. */
function faultOf(value: unknown, version: SoapVersion): SoapFault {
  let code: string | undefined;
  let reason: string | undefined;
  let detail: unknown;
  if (version === "1.1") {
    code = textOf(member(value, "faultcode"));
    reason = textOf(member(value, "faultstring"));
    detail = detailOf(member(value, "detail"));
  } else {
    const codes: string[] = [];
    // As deep as the reader lets an element be, and no deeper.
    for (
      let at = member(value, "Code");
      at !== undefined;
      at = member(at, "Subcode")
    )
      codes.push(textOf(member(at, "Value")) ?? "?");
    if (codes.length > 0) code = codes.join(" / ");
    const text = member(member(value, "Reason"), "Text");
    const texts: readonly unknown[] = Array.isArray(text) ? text : [text];
    const english = texts.find((t) => {
      const lang = member(t, "@lang");
      return typeof lang === "string" && /^en\b/i.test(lang);
    });
    reason = textOf(english ?? texts[0]);
    detail = detailOf(member(value, "Detail"));
  }
  return {
    ...(code !== undefined && { code }),
    ...(reason !== undefined && { reason }),
    ...(detail !== undefined && { detail }),
  };
}

/** The value of a closed element, with `null` for one that is nil. */
function closed(frame: Open): unknown {
  const { attributes, place } = frame;
  if (frame.isNil) {
    if (attributes.size === 1) return null;
    attributes.set("@nil", ["true"]);
  }
  return valueOf(frame, (name) => place?.repeats(name) === true);
}

/** The result, which is an object whatever the element holds. */
function resultOf(frame: Open): Readonly<Record<string, unknown>> {
  const value = closed(frame);
  if (isObject(value)) return value;
  if (
    typeof value === "string" &&
    value.trim() === "" &&
    frame.place?.hasFields === true
  )
    return {};
  return { value };
}

/**
 * Read an answer to a request of `version`. A fault is found by the
 * envelope's namespace, never by the word alone: a service can have an
 * element of that name. `answer` is absent for an operation that has none.
 */
export function readAnswer(
  text: string,
  version: SoapVersion,
  answer: ElementPart | undefined,
): SoapAnswer {
  const envelope = ENVELOPE_NS[version];
  const parser = new SaxesParser({ xmlns: true, position: false });
  const open: Open[] = [];
  let hasBody = false;
  /** Whether the open element of the envelope is its body. */
  let inBody = false;
  let first: Open | undefined;
  let fault: SoapFault | undefined;

  parser.on("doctype", () => {
    throw new Refused("doctype");
  });
  parser.on("opentag", (tag) => {
    if (open.length === MAX_XML_DEPTH) throw new Refused("too-deep");
    const { uri: ns, local: name } = tag;
    if (open.length === 0 && (ns !== envelope || name !== "Envelope"))
      throw new Refused(
        name === "Envelope" && Object.values(ENVELOPE_NS).includes(ns)
          ? "other-version"
          : "not-an-envelope",
      );
    if (open.length === 1) {
      inBody = ns === envelope && name === "Body" && !hasBody;
      hasBody ||= inBody;
    }
    const attributes = new Map<string, string[]>();
    let isNil = false;
    for (const a of Object.values(tag.attributes)) {
      if (a.prefix === "xmlns" || a.name === "xmlns") continue;
      append(attributes, `@${a.local}`, a.value);
      if (a.uri === XSI_NS && a.local === "nil")
        isNil = /^\s*(?:true|1)\s*$/.test(a.value);
    }
    const parent = open.at(-1);
    const isAnswer =
      open.length === 2 &&
      inBody &&
      first === undefined &&
      name === answer?.name;
    const place =
      isAnswer && answer !== undefined
        ? AnswerPlace.of(answer)
        : parent?.place?.child(name);
    open.push({
      ns,
      name,
      attributes,
      children: new Map(),
      text: "",
      isNil,
      ...(place !== undefined && { place }),
    });
  });
  const addText = (part: string) => {
    const frame = open.at(-1);
    if (frame !== undefined) frame.text += part;
  };
  parser.on("text", addText);
  parser.on("cdata", addText);
  parser.on("closetag", () => {
    const frame = open.pop();
    if (frame === undefined) return;
    if (open.length > 2) {
      const parent = open.at(-1);
      if (parent !== undefined)
        append(parent.children, frame.name, closed(frame));
    } else if (open.length === 2 && inBody) {
      if (frame.ns === envelope && frame.name === "Fault")
        fault ??= faultOf(closed(frame), version);
      else first ??= frame;
    }
  });

  try {
    // Without an error handler the parser throws at the first error.
    parser.write(text).close();
  } catch (error) {
    // The parser's own message can quote the text, so it is not kept.
    return {
      problem: error instanceof Refused ? error.problem : "not-well-formed",
    };
  }
  if (fault !== undefined) return { fault };
  if (!hasBody) return { problem: "no-body" };
  if (answer === undefined) return { accepted: true };
  if (first === undefined) return { problem: "empty-body" };
  if (first.name !== answer.name) return { problem: "other-element" };
  return { value: resultOf(first) };
}
