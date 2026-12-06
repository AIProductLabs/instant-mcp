// Local `$ref` resolution. Only same-document JSON Pointer fragments
// ("#/components/...") are followed; anything else is rejected so the loader
// never reads another file or fetches a URL.

import type { JsonSchema } from "./types.js";
import { quote } from "./sanitize.js";

/** An operation uses a construct the MVP does not support; the operation is skipped. */
export class UnsupportedConstructError extends Error {
  override readonly name = "UnsupportedConstructError";
}

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Assign without invoking the `__proto__` setter on untrusted keys. */
function define(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export interface ResolveLimits {
  /** Maximum schema nodes emitted for one inlined schema. */
  readonly maxSchemaNodes: number;
  /** Maximum nesting depth while inlining. */
  readonly maxDepth: number;
}

export const DEFAULT_RESOLVE_LIMITS: ResolveLimits = {
  maxSchemaNodes: 10_000,
  maxDepth: 64,
};

const MAX_REFERENCE_HOPS = 32;

function decodePointer(ref: string): string[] {
  if (!ref.startsWith("#/") && ref !== "#") {
    throw new UnsupportedConstructError(
      `only local "$ref" values starting with "#/" are supported, got ${quote(ref)}`,
    );
  }
  let fragment: string;
  try {
    fragment = decodeURIComponent(ref.slice(1));
  } catch {
    throw new UnsupportedConstructError(`malformed "$ref" ${quote(ref)}`);
  }
  if (fragment === "") return [];
  return fragment
    .slice(1)
    .split("/")
    .map((token) => token.replace(/~1/g, "/").replace(/~0/g, "~"));
}

/** Follow a local JSON Pointer using own properties only. */
export function resolvePointer(root: Json, ref: string): Json {
  let current: Json = root;
  for (const token of decodePointer(ref)) {
    if (Array.isArray(current)) {
      if (!/^(0|[1-9][0-9]*)$/.test(token) || Number(token) >= current.length) {
        throw new UnsupportedConstructError(
          `"$ref" ${quote(ref)} does not resolve`,
        );
      }
      current = current[Number(token)] as Json;
    } else if (isObject(current) && Object.hasOwn(current, token)) {
      current = current[token] as Json;
    } else {
      throw new UnsupportedConstructError(
        `"$ref" ${quote(ref)} does not resolve`,
      );
    }
  }
  return current;
}

/**
 * Dereference a Reference Object (parameter, request body, path item, media
 * type). Returns the value unchanged when it is not a reference.
 */
export function derefObject(root: Json, value: Json): Json {
  let current = value;
  const seen = new Set<string>();
  for (
    let hops = 0;
    isObject(current) && typeof current["$ref"] === "string";
    hops++
  ) {
    const ref = current["$ref"];
    if (seen.has(ref) || hops >= MAX_REFERENCE_HOPS) {
      throw new UnsupportedConstructError(
        `circular "$ref" chain at ${quote(ref)}`,
      );
    }
    seen.add(ref);
    current = resolvePointer(root, ref);
  }
  return current;
}

// Keywords whose values are a single subschema.
const SCHEMA_KEYWORDS = new Set([
  "items",
  "additionalItems",
  "additionalProperties",
  "not",
  "if",
  "then",
  "else",
  "contains",
  "propertyNames",
  "unevaluatedItems",
  "unevaluatedProperties",
  "contentSchema",
]);
// Keywords whose values are arrays of subschemas.
const SCHEMA_ARRAY_KEYWORDS = new Set([
  "allOf",
  "anyOf",
  "oneOf",
  "prefixItems",
]);
// Keywords whose values are maps of name -> subschema.
const SCHEMA_MAP_KEYWORDS = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas",
  "$defs",
  "definitions",
]);
// Keywords that change how references resolve; not supported in the MVP.
const UNSUPPORTED_KEYWORDS = [
  "$id",
  "$anchor",
  "$dynamicRef",
  "$dynamicAnchor",
  "$recursiveRef",
];

export interface SchemaInlineOptions {
  readonly root: Json;
  /** OpenAPI 3.0 schemas use `nullable` and ignore siblings of `$ref`. */
  readonly openapi30: boolean;
  readonly limits: ResolveLimits;
}

/** Deep copy of plain JSON data (enum, default, example, ...). */
function copyData(value: Json, depth: number, limits: ResolveLimits): Json {
  if (depth > limits.maxDepth) {
    throw new UnsupportedConstructError(
      `schema nesting exceeds ${limits.maxDepth} levels`,
    );
  }
  if (Array.isArray(value))
    return value.map((item) => copyData(item, depth + 1, limits));
  if (isObject(value)) {
    const out: JsonObject = {};
    for (const [key, item] of Object.entries(value))
      define(out, key, copyData(item, depth + 1, limits));
    return out;
  }
  return value;
}

/**
 * Produce a self-contained JSON Schema: every local `$ref` is inlined,
 * recursive schemas are rejected, and the output size is bounded.
 */
export function inlineSchema(
  schema: Json,
  options: SchemaInlineOptions,
): JsonSchema {
  const { root, openapi30, limits } = options;
  let nodes = 0;
  const refStack: string[] = [];

  const visit = (value: Json, depth: number): JsonSchema => {
    if (++nodes > limits.maxSchemaNodes) {
      throw new UnsupportedConstructError(
        `schema expands to more than ${limits.maxSchemaNodes} nodes`,
      );
    }
    if (depth > limits.maxDepth) {
      throw new UnsupportedConstructError(
        `schema nesting exceeds ${limits.maxDepth} levels`,
      );
    }
    if (typeof value === "boolean") {
      if (openapi30)
        throw new UnsupportedConstructError(
          "boolean schemas require OpenAPI 3.1",
        );
      return value;
    }
    if (!isObject(value))
      throw new UnsupportedConstructError("schema must be an object");

    for (const keyword of UNSUPPORTED_KEYWORDS) {
      if (Object.hasOwn(value, keyword)) {
        throw new UnsupportedConstructError(
          `schema keyword "${keyword}" is not supported`,
        );
      }
    }

    if (typeof value["$ref"] === "string") {
      const ref = value["$ref"];
      if (refStack.includes(ref)) {
        throw new UnsupportedConstructError(
          `recursive schema at ${quote(ref)} is not supported`,
        );
      }
      refStack.push(ref);
      const target = visit(resolvePointer(root, ref), depth + 1);
      refStack.pop();
      const siblings = Object.keys(value).filter((key) => key !== "$ref");
      // OpenAPI 3.0: siblings of $ref are ignored. 3.1: they apply alongside it.
      if (openapi30 || siblings.length === 0) return target;
      const rest: JsonObject = {};
      for (const key of siblings) define(rest, key, value[key] as Json);
      const merged = visit(rest, depth + 1) as Record<string, unknown>;
      define(merged, "allOf", [
        target,
        ...((merged["allOf"] as JsonSchema[] | undefined) ?? []),
      ]);
      return merged;
    }

    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (SCHEMA_KEYWORDS.has(key)) {
        define(out, key, visit(item, depth + 1));
      } else if (SCHEMA_ARRAY_KEYWORDS.has(key) && Array.isArray(item)) {
        define(
          out,
          key,
          item.map((sub) => visit(sub, depth + 1)),
        );
      } else if (SCHEMA_MAP_KEYWORDS.has(key) && isObject(item)) {
        const map: Record<string, unknown> = {};
        for (const [name, sub] of Object.entries(item))
          define(map, name, visit(sub, depth + 1));
        define(out, key, map);
      } else if (key === "nullable" && openapi30) {
        // Converted below.
      } else {
        define(out, key, copyData(item, depth + 1, limits));
      }
    }

    if (openapi30 && value["nullable"] === true) {
      const type = out["type"];
      if (typeof type === "string") {
        define(out, "type", [type, "null"]);
      } else if (type === undefined) {
        // Untyped schema already accepts null.
      } else {
        throw new UnsupportedConstructError(
          `"nullable" with non-string "type" is not supported`,
        );
      }
      if (Array.isArray(out["enum"]) && !out["enum"].includes(null)) {
        define(out, "enum", [...out["enum"], null]);
      }
    }
    return out;
  };

  return visit(schema, 0);
}
