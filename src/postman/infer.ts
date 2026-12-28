// Schemas guessed from example values. Only the type and the names are
// taken: no value becomes an example, a default or an enum.

import { isObject, type Json, type JsonObject } from "../openapi/refs.js";

const MAX_SCHEMA_DEPTH = 32;

/** A value that is nothing but one or more `{{variables}}`. */
const ONLY_VARIABLES = /^\s*(?:\{\{[^{}]*\}\}\s*)+$/;

/** The type of a value that is written as text: a query, header or form field. */
export function textSchema(value: Json | undefined): JsonObject {
  if (typeof value !== "string" || ONLY_VARIABLES.test(value))
    return { type: "string" };
  if (/^(?:true|false)$/.test(value)) return { type: "boolean" };
  // Not "007" and not an id too long for a number: those are text.
  if (/^-?(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,10})?$/.test(value))
    return { type: "number" };
  return { type: "string" };
}

/** One schema that accepts what both accept; `{}` when they differ in kind. */
function merge(a: JsonObject, b: JsonObject): JsonObject {
  const type = a["type"];
  if (type === undefined || type !== b["type"]) return {};
  if (type === "array")
    return {
      type,
      items: merge(a["items"] as JsonObject, b["items"] as JsonObject),
    };
  if (type !== "object") return a;
  const properties = new Map<string, Json>(
    Object.entries(a["properties"] as JsonObject),
  );
  for (const [name, schema] of Object.entries(b["properties"] as JsonObject)) {
    const known = properties.get(name);
    properties.set(
      name,
      known === undefined
        ? schema
        : merge(known as JsonObject, schema as JsonObject),
    );
  }
  return { type, properties: Object.fromEntries(properties) };
}

/**
 * The schema of a JSON example. Nothing is required, and null or an empty
 * list says nothing about its type. `refused` says which names to leave out.
 */
export function jsonSchema(
  value: Json,
  refused: (name: string) => boolean,
  depth = 0,
): JsonObject {
  if (value === null || depth > MAX_SCHEMA_DEPTH) return {};
  if (Array.isArray(value)) {
    const items = value.map((item) => jsonSchema(item, refused, depth + 1));
    return {
      type: "array",
      items: items.length > 0 ? items.reduce(merge) : {},
    };
  }
  if (isObject(value))
    return {
      type: "object",
      properties: Object.fromEntries(
        Object.entries(value)
          .filter(([name]) => !refused(name))
          .map(([name, child]) => [
            name,
            jsonSchema(child, refused, depth + 1),
          ]),
      ),
    };
  // A whole number in an example does not say that a fraction is refused.
  return { type: typeof value };
}

/**
 * An example body as Postman lets one be written: JSON with comments, and
 * with `{{variables}}` where a value goes. Undefined when it is not that.
 */
export function parseExample(text: string): Json | undefined {
  // A string is kept as it is; outside one a comment goes, and a variable is
  // a value of unknown type.
  let plain = "";
  for (let i = 0; i < text.length;) {
    const two = text.slice(i, i + 2);
    let end: number;
    if (text[i] === '"') {
      end = i + 1;
      while (end < text.length && text[end] !== '"')
        end += text[end] === "\\" ? 2 : 1;
      plain += text.slice(i, ++end);
    } else if (two === "//" || two === "/*" || two === "{{") {
      const close = two === "//" ? "\n" : two === "/*" ? "*/" : "}}";
      const at = text.indexOf(close, i + 2);
      // A `{{` that is never closed, or an open comment, is not JSON.
      if (at === -1 && two !== "//") return undefined;
      end = at === -1 ? text.length : at + close.length;
      plain += two === "{{" ? "null" : " ";
    } else {
      end = i + 1;
      plain += text[i];
    }
    i = end;
  }
  try {
    return JSON.parse(plain) as Json;
  } catch {
    // The parser's message quotes the text, so it is not passed on.
    return undefined;
  }
}
