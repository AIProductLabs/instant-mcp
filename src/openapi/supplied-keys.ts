// The keys of a whole query (`in: querystring`) that the server sends itself,
// because they carry the credential. The agent neither knows nor gives them,
// so its argument cannot be held to the description's whole schema. One rule
// decides what is left: a call that the description accepts, once the keys are
// added, is never refused here. The API checks the rest.
import { sameQueryName } from "./query-name.js";
import { isObject } from "./refs.js";
import type { JsonSchema } from "./types.js";

/**
 * The keywords that are kept as they are: text, and rules on each key that is
 * given. The ones `loosen` names are kept without the server's keys. Any
 * other is left out, since without those keys it could refuse a correct call:
 * it counts the keys, compares the whole object, or asks that a rule is not
 * met (`not`, `if`, `unevaluatedProperties`).
 */
const KEPT = [
  "title",
  "description",
  "$comment",
  "deprecated",
  "type",
  "patternProperties",
  "additionalProperties",
  "propertyNames",
  "$defs",
];

function loosen(
  schema: unknown,
  isSupplied: (key: string) => boolean,
): unknown {
  if (!isObject(schema)) return schema;
  const inner = (value: unknown) => loosen(value, isSupplied);
  const entries = (key: string): [string, unknown][] => {
    const map = schema[key];
    return isObject(map) ? Object.entries(map) : [];
  };
  const names = (list: unknown): string[] =>
    Array.isArray(list)
      ? list.filter(
          (key): key is string => typeof key === "string" && !isSupplied(key),
        )
      : [];
  const list = (key: string): unknown[] => {
    const schemas = schema[key];
    return Array.isArray(schemas) ? schemas.map(inner) : [];
  };

  const out: Record<string, unknown> = {};
  for (const key of KEPT)
    if (Object.hasOwn(schema, key)) out[key] = schema[key];

  if (isObject(schema["properties"]))
    out["properties"] = Object.fromEntries(
      entries("properties").filter(([key]) => !isSupplied(key)),
    );

  // What depends on a key that is always sent always applies.
  const required = new Set(names(schema["required"]));
  const dependentRequired: [string, string[]][] = [];
  for (const [key, needed] of entries("dependentRequired")) {
    if (isSupplied(key)) names(needed).forEach((name) => required.add(name));
    else dependentRequired.push([key, names(needed)]);
  }
  const all = list("allOf");
  const dependentSchemas: [string, unknown][] = [];
  for (const [key, value] of entries("dependentSchemas")) {
    if (isSupplied(key)) all.push(inner(value));
    else dependentSchemas.push([key, inner(value)]);
  }

  // Alternatives that differ only in a key left out are all met at once, so
  // `oneOf` asks for one or more.
  const one = list("oneOf");
  if (list("anyOf").length > 0) {
    out["anyOf"] = list("anyOf");
    if (one.length > 0) all.push({ anyOf: one });
  } else if (one.length > 0) out["anyOf"] = one;

  if (required.size > 0) out["required"] = [...required];
  if (dependentRequired.length > 0)
    out["dependentRequired"] = Object.fromEntries(dependentRequired);
  if (dependentSchemas.length > 0)
    out["dependentSchemas"] = Object.fromEntries(dependentSchemas);
  if (all.length > 0) out["allOf"] = all;
  return out;
}

/**
 * The schema of a whole query for an agent that does not give the keys
 * `names`, which the server always sends. Without names it is not changed.
 */
export function withoutSuppliedKeys(
  schema: JsonSchema,
  names: readonly string[],
): JsonSchema {
  if (names.length === 0) return schema;
  return loosen(schema, (key) =>
    names.some((name) => sameQueryName(key, name)),
  ) as JsonSchema;
}
