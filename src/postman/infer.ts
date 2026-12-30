// Schemas guessed from example values. Only the type and the names are
// taken: no value becomes an example, a default or an enum.

import type { Json, JsonObject } from "../openapi/refs.js";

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

/** What the examples seen so far have in common. Filled in place. */
interface Shape {
  /** A JSON type; "any" once two examples differ, or one says nothing. */
  type?: string;
  readonly properties: Map<string, Shape>;
  items?: Shape;
}

const newShape = (): Shape => ({ properties: new Map() });

/** Adds one example, in time that depends on that example alone. */
function addTo(
  shape: Shape,
  value: Json,
  refused: (name: string) => boolean,
  depth: number,
): void {
  if (shape.type === "any") return;
  const type =
    value === null || depth > MAX_SCHEMA_DEPTH
      ? "any"
      : Array.isArray(value)
        ? "array"
        : typeof value;
  shape.type = shape.type === undefined || shape.type === type ? type : "any";
  if (shape.type === "array") {
    const items = (shape.items ??= newShape());
    const list = value as readonly Json[];
    if (list.length === 0) items.type = "any";
    for (const item of list) addTo(items, item, refused, depth + 1);
  } else if (shape.type === "object")
    for (const [name, child] of Object.entries(value as JsonObject)) {
      if (refused(name)) continue;
      let property = shape.properties.get(name);
      if (property === undefined)
        shape.properties.set(name, (property = newShape()));
      addTo(property, child, refused, depth + 1);
    }
}

function schemaOf({ type, items, properties }: Shape): JsonObject {
  if (type === undefined || type === "any") return {};
  if (type === "array")
    return { type, items: items === undefined ? {} : schemaOf(items) };
  // A whole number in an example does not say that a fraction is refused.
  if (type !== "object") return { type };
  return {
    type,
    properties: Object.fromEntries(
      [...properties].map(([name, shape]) => [name, schemaOf(shape)]),
    ),
  };
}

/**
 * The schema of a JSON example. Nothing is required, and null or an empty
 * list says nothing about its type. `refused` says which names to leave out.
 */
export function jsonSchema(
  value: Json,
  refused: (name: string) => boolean,
): JsonObject {
  const shape = newShape();
  addTo(shape, value, refused, 0);
  return schemaOf(shape);
}

/** What two guesses have in common, as if both examples had been one list. */
export function joinSchemas(one: JsonObject, other: JsonObject): JsonObject {
  const { type } = one;
  if (type === undefined || type !== other["type"]) return {};
  const part = (schema: JsonObject, name: string): JsonObject =>
    (schema[name] ?? {}) as JsonObject;
  if (type === "array")
    return {
      type,
      items: joinSchemas(part(one, "items"), part(other, "items")),
    };
  if (type !== "object") return one;
  const properties = new Map(Object.entries(part(one, "properties")));
  for (const [name, schema] of Object.entries(part(other, "properties"))) {
    const known = properties.get(name);
    properties.set(
      name,
      known === undefined
        ? schema
        : joinSchemas(known as JsonObject, schema as JsonObject),
    );
  }
  return { ...one, properties: Object.fromEntries(properties) };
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
