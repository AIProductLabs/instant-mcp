// Makes a schema fit the size limit when writing every type once is not
// enough (specs/344-large-schemas): what lies deeper than some level accepts
// any value there. A value the API takes must never be refused because of it,
// so every change makes the schema accept more, never less.

import {
  define,
  isObject,
  mapSchemaChildren,
  schemaChildren,
  type Json,
  type JsonObject,
} from "./refs.js";
import { definitionOf } from "./definitions.js";
import { MAX_DESCRIPTION_LENGTH, sanitizeText } from "./sanitize.js";
import type { JsonSchema } from "./types.js";

const NOTE =
  "Simplified, because the full schema is too large: the API checks this value.";

/** A part without subschemas is kept when it is at most this large. */
const PLAIN_NODES = 20;

/** What stays of a simplified part, besides its type and description. */
const KEPT = ["title", "readOnly", "writeOnly", "deprecated"];

/** Making these accept more can make the whole schema accept less. */
const EXACT = ["not", "if", "contains", "propertyNames"];

export interface Simplified {
  readonly schema: JsonSchema;
  /** Where the simplified parts are, such as `filter.and[]`. */
  readonly parts: readonly string[];
}

/** The values in a schema, itself included. */
export function sizeOf(value: Json, stopAbove = Infinity): number {
  let size = 0;
  const pending: Json[] = [value];
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    if (++size > stopAbove) break;
    if (typeof at === "object" && at !== null)
      for (const inner of Object.values(at)) pending.push(inner);
  }
  return size;
}

function hasReference(schema: Json): boolean {
  if (!isObject(schema)) return false;
  if (typeof schema["$ref"] === "string") return true;
  for (const child of schemaChildren(schema))
    if (hasReference(child.schema)) return true;
  return false;
}

function isPlain(schema: Json): boolean {
  if (!isObject(schema)) return true;
  if (typeof schema["$ref"] === "string") return false;
  for (const child of schemaChildren(schema))
    if (isObject(child.schema)) return false;
  return sizeOf(schema, PLAIN_NODES) <= PLAIN_NODES;
}

/** The reference's name and what it leads to. */
function follow(
  schema: Json,
  definitions: JsonObject,
): { readonly name: string; readonly target: Json } | undefined {
  const target = definitionOf(schema, definitions);
  if (target === undefined || !isObject(schema)) return undefined;
  const ref = schema["$ref"] as string;
  return {
    name: ref.slice(ref.lastIndexOf("/") + 1),
    target: target as Json,
  };
}

/** One part, as a value of the same type about which nothing else is said. */
function anyValue(from: JsonObject): JsonObject {
  const out: JsonObject = {};
  if (from["type"] !== undefined) out["type"] = from["type"];
  for (const key of KEPT) {
    const value = from[key];
    if (value !== undefined) out[key] = value;
  }
  const { description } = from;
  out["description"] =
    typeof description === "string"
      ? // The note comes first: a long description is cut at its end.
        (sanitizeText(`${NOTE} ${description}`, MAX_DESCRIPTION_LENGTH) ?? NOTE)
      : NOTE;
  return out;
}

interface Cut extends Simplified {
  /** The deepest level there is. */
  readonly deepest: number;
}

/**
 * The schema with everything optional below `limit` levels simplified.
 *
 * A reference always stays, and the definition is simplified in its place: the
 * reference is shorter than what would replace it. So the size never shrinks
 * when `limit` grows, which `simplifySchema` relies on.
 * A definition that is only a reference would break that; `inlineSchema`
 * writes none when it writes every type once.
 */
export function cutAt(
  root: JsonObject,
  definitions: JsonObject,
  limit: number,
  /** The work ends, with no result, when the schema is larger than this. */
  maxNodes: number,
): Cut | undefined {
  const parts: string[] = [];
  /** The definitions to write, by the levels where they are used. */
  const waiting: {
    readonly name: string;
    readonly target: Json;
    readonly path: string;
    readonly optional: boolean;
  }[][] = [];
  const written = new Map<string, Json>();
  /** Where the definitions are used that are simplified so far. */
  const simplified = new Map<string, string[]>();
  let exact = true;
  let deepest = 0;
  /** At most the values written so far. */
  let nodes = 0;

  const walk = (
    schema: Json,
    level: number,
    path: string,
    optional: boolean,
  ): Json => {
    if (++nodes > maxNodes || !isObject(schema)) return schema;
    deepest = Math.max(deepest, level);
    const found = follow(schema, definitions);
    if (found !== undefined)
      (waiting[level] ??= []).push({ ...found, path, optional });
    else if (optional && level >= limit && !isPlain(schema)) {
      parts.push(path);
      return anyValue(schema);
    }

    // Everything but the keywords below is handled by position alone.
    const { properties, ...others } = schema;
    const held: JsonObject = {};
    for (const key of EXACT) {
      const value = others[key];
      if (value === undefined) continue;
      if (hasReference(value)) exact = false;
      held[key] = value;
      Reflect.deleteProperty(others, key);
    }
    const out: JsonObject = {};
    let alternatives: Json | undefined;
    for (const [key, value] of Object.entries(others)) {
      if (typeof value !== "object" || value === null) {
        nodes++;
        define(out, key, value);
        continue;
      }
      const one = { [key]: value };
      const [child] = schemaChildren(one);
      if (child === undefined) {
        define(out, key, value);
        continue;
      }
      const inner = child.samePlace ? level : level + 1;
      const at = child.samePlace
        ? path
        : `${path}${key === "items" || key === "prefixItems" ? "[]" : ".*"}`;
      const changed = mapSchemaChildren(one, (sub) =>
        walk(sub, inner, at, !child.samePlace),
      )[key] as Json;
      if (key !== "oneOf") out[key] = changed;
      // Of alternatives that accept more, a value can match two.
      else if (others["anyOf"] === undefined) out["anyOf"] = changed;
      else alternatives = changed;
    }
    if (alternatives !== undefined)
      out["allOf"] = [
        ...((out["allOf"] as Json[] | undefined) ?? []),
        { anyOf: alternatives },
      ];
    if (isObject(properties)) {
      const required = Array.isArray(schema["required"])
        ? new Set(schema["required"])
        : new Set<Json>();
      out["properties"] = Object.fromEntries(
        Object.entries(properties).map(([name, sub]) => [
          name,
          walk(
            sub,
            level + 1,
            path === "" ? name : `${path}.${name}`,
            !required.has(name),
          ),
        ]),
      );
    } else if (properties !== undefined) out["properties"] = properties;
    return { ...out, ...held };
  };

  const schema = walk(root, 0, "", false) as JsonObject;
  // A definition is written for the least deep place that uses it, and in full
  // when a required part does. The list grows while it is read, never before
  // the level being read.
  for (let level = 0; level < waiting.length && nodes <= maxNodes; level++) {
    const here = waiting[level] ?? [];
    for (let i = 0; i < here.length; i++) {
      const next = here[i];
      if (next === undefined) continue;
      const { name, target, path } = next;
      const paths = simplified.get(name);
      if (written.has(name) && paths === undefined) continue;
      if (
        next.optional &&
        level >= limit &&
        isObject(target) &&
        !isPlain(target)
      ) {
        if (paths === undefined) {
          simplified.set(name, [path]);
          written.set(name, anyValue(target));
        } else paths.push(path);
        continue;
      }
      simplified.delete(name);
      written.set(name, true);
      written.set(name, walk(target, level, path, false));
    }
  }
  if (!exact || nodes > maxNodes) return undefined;
  return {
    schema: (written.size === 0
      ? schema
      : { ...schema, $defs: Object.fromEntries(written) }) as JsonSchema,
    parts: [...new Set([...parts, ...[...simplified.values()].flat()])],
    deepest,
  };
}

/**
 * The schema with as many levels as fit in `maxNodes`, and at least `least`;
 * undefined when even those do not fit. A required part is never simplified.
 */
export function simplifySchema(
  schema: JsonSchema,
  maxNodes: number,
  least: number,
): Simplified | undefined {
  if (!isObject(schema)) return undefined;
  const { $defs, ...root } = schema as JsonObject;
  const definitions = isObject($defs) ? $defs : {};
  const whole = cutAt(root, definitions, Infinity, Infinity);
  if (whole === undefined) return undefined;
  const fits = (limit: number): Simplified | undefined => {
    const cut = cutAt(root, definitions, limit, maxNodes);
    return cut !== undefined && sizeOf(cut.schema as Json, maxNodes) <= maxNodes
      ? cut
      : undefined;
  };
  let low = least;
  let best = fits(low);
  if (best === undefined) return undefined;
  // Below the deepest level there is nothing to simplify.
  let high = whole.deepest + 2;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    const cut = fits(middle);
    if (cut === undefined) high = middle;
    else {
      low = middle;
      best = cut;
    }
  }
  return best;
}
