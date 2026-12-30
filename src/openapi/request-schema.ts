import { definitionOf } from "./definitions.js";
import type { JsonSchema } from "./types.js";

const SUBSCHEMA_KEYWORDS = [
  "items",
  "additionalProperties",
  "unevaluatedProperties",
  "unevaluatedItems",
  "not",
  "if",
  "then",
  "else",
  "contains",
  "propertyNames",
] as const;
const SUBSCHEMA_LIST_KEYWORDS = ["allOf", "anyOf", "oneOf", "prefixItems"];
const SUBSCHEMA_MAP_KEYWORDS = [
  "properties",
  "patternProperties",
  "dependentSchemas",
  "$defs",
  "definitions",
];

/** True for a schema marked `readOnly`, or one that only refers to such a one. */
function isReadOnly(schema: unknown, definitions: unknown): boolean {
  const seen = new Set<unknown>();
  let at = schema;
  while (typeof at === "object" && at !== null && !seen.has(at)) {
    if ((at as Record<string, unknown>)["readOnly"] === true) return true;
    // A chain of references can be of any length, and can end where it began.
    seen.add(at);
    at = definitionOf(at, definitions);
  }
  return false;
}

/**
 * The request-context view of a schema shared between requests and
 * responses: a property marked `readOnly` is never required in a request
 * (OpenAPI 3.0 "readOnly"; JSON Schema 2020-12 annotation), so it is dropped
 * from every `required` list, at every depth. The input is not modified.
 *
 * The catalog advertises this view and the executor validates against it, so
 * an agent is never told to send a field the upstream API generates.
 */
export function requestSchema(schema: JsonSchema): JsonSchema {
  return typeof schema === "object" && schema !== null
    ? view(schema, (schema as Record<string, unknown>)["$defs"])
    : schema;
}

/** `definitions`: the `$defs` of the whole schema, which references look in. */
function view(schema: JsonSchema, definitions: unknown): JsonSchema {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema))
    return schema;
  const source = schema as Record<string, unknown>;
  const out: Record<string, unknown> = { ...source };
  for (const key of SUBSCHEMA_KEYWORDS) {
    if (Object.hasOwn(source, key) && typeof source[key] === "object")
      out[key] = view(source[key] as JsonSchema, definitions);
  }
  for (const key of SUBSCHEMA_LIST_KEYWORDS) {
    const list = source[key];
    if (Object.hasOwn(source, key) && Array.isArray(list))
      out[key] = list.map((s) => view(s as JsonSchema, definitions));
  }
  for (const key of SUBSCHEMA_MAP_KEYWORDS) {
    const map = source[key];
    if (
      Object.hasOwn(source, key) &&
      typeof map === "object" &&
      map !== null &&
      !Array.isArray(map)
    ) {
      out[key] = Object.fromEntries(
        Object.entries(map).map(([k, s]) => [
          k,
          view(s as JsonSchema, definitions),
        ]),
      );
    }
  }
  const props = source["properties"];
  if (
    Array.isArray(source["required"]) &&
    typeof props === "object" &&
    props !== null
  ) {
    const required = (source["required"] as unknown[]).filter(
      (name) =>
        typeof name !== "string" ||
        !Object.hasOwn(props, name) ||
        !isReadOnly((props as Record<string, unknown>)[name], definitions),
    );
    if (required.length > 0) out["required"] = required;
    else delete out["required"];
  }
  return out as JsonSchema;
}
