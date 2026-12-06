// Local `$ref` resolution. Only same-document JSON Pointer fragments
// ("#/components/...") are followed; anything else is rejected so the loader
// never reads another file or fetches a URL.

import type { JsonSchema } from "./types.js";
import {
  hasUnsafeNameChars,
  MAX_DESCRIPTION_LENGTH,
  MAX_SUMMARY_LENGTH,
  quote,
  sanitizeLine,
  sanitizeText,
} from "./sanitize.js";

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
  /**
   * Maximum nodes emitted for one inlined schema, counting both subschemas
   * and copied data (enum, default, example, ...).
   */
  readonly maxSchemaNodes: number;
  /** Maximum nodes emitted across every schema inlined from one document. */
  readonly maxTotalSchemaNodes: number;
  /** Maximum nesting depth while inlining. */
  readonly maxDepth: number;
}

export const DEFAULT_RESOLVE_LIMITS: ResolveLimits = {
  maxSchemaNodes: 10_000,
  maxTotalSchemaNodes: 1_000_000,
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

export interface ResolvedPathItem {
  readonly pathItem: JsonObject;
  /** Fields defined both next to a `$ref` and in its target; the local one is kept. */
  readonly overlaps: readonly string[];
}

/**
 * Resolve a Path Item that may carry a local `$ref`. Unlike a Reference
 * Object, a Path Item keeps the fields next to `$ref`: they are merged with
 * the referenced Path Item. The OpenAPI spec leaves overlapping fields
 * undefined; the local field wins and its name is reported in `overlaps`.
 */
export function resolvePathItem(root: Json, value: Json): ResolvedPathItem {
  const overlaps = new Set<string>();
  const seen = new Set<string>();
  const resolve = (current: Json, hops: number): JsonObject => {
    if (!isObject(current))
      throw new UnsupportedConstructError("path item must be an object");
    const ref = current["$ref"];
    if (ref === undefined) return current;
    if (typeof ref !== "string")
      throw new UnsupportedConstructError('path item "$ref" must be a string');
    if (seen.has(ref) || hops >= MAX_REFERENCE_HOPS) {
      throw new UnsupportedConstructError(
        `circular "$ref" chain at ${quote(ref)}`,
      );
    }
    seen.add(ref);
    const target = resolve(resolvePointer(root, ref), hops + 1);
    const merged: JsonObject = {};
    for (const [key, item] of Object.entries(target)) define(merged, key, item);
    for (const [key, item] of Object.entries(current)) {
      if (key === "$ref") continue;
      if (Object.hasOwn(target, key)) overlaps.add(key);
      define(merged, key, item);
    }
    return merged;
  };
  const pathItem = resolve(value, 0);
  return { pathItem, overlaps: [...overlaps] };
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

/** Thrown when the document-wide schema budget is spent; the whole document is rejected. */
export class SchemaBudgetError extends Error {
  override readonly name = "SchemaBudgetError";
}

/** Nodes emitted so far across every schema inlined from one document. */
export interface SchemaBudget {
  used: number;
}

export interface SchemaInlineOptions {
  readonly root: Json;
  /**
   * OpenAPI 3.0 schemas use `nullable` and boolean exclusive bounds, ignore
   * siblings of `$ref`, and allow booleans only for `additionalProperties`.
   */
  readonly openapi30: boolean;
  readonly limits: ResolveLimits;
  /** Shared across one document so many small schemas cannot add up unbounded. */
  readonly budget: SchemaBudget;
}

// Free-text schema annotations that end up in tool metadata.
const TEXT_ANNOTATIONS: ReadonlyMap<string, (value: unknown) => unknown> =
  new Map([
    ["title", (value: unknown) => sanitizeLine(value, MAX_SUMMARY_LENGTH)],
    [
      "description",
      (value: unknown) => sanitizeText(value, MAX_DESCRIPTION_LENGTH),
    ],
    [
      "$comment",
      (value: unknown) => sanitizeText(value, MAX_DESCRIPTION_LENGTH),
    ],
  ]);

/**
 * Produce a self-contained JSON Schema: every local `$ref` is inlined,
 * recursive schemas are rejected, and the output size is bounded.
 */
export function inlineSchema(
  schema: Json,
  options: SchemaInlineOptions,
): JsonSchema {
  const { root, openapi30, limits, budget } = options;
  let nodes = 0;
  const refStack: string[] = [];

  // Every emitted node, schema or copied data, is charged to both budgets.
  const charge = (depth: number): void => {
    if (++nodes > limits.maxSchemaNodes) {
      throw new UnsupportedConstructError(
        `schema expands to more than ${limits.maxSchemaNodes} nodes`,
      );
    }
    if (++budget.used > limits.maxTotalSchemaNodes) {
      throw new SchemaBudgetError(
        `schemas expand to more than ${limits.maxTotalSchemaNodes} nodes in total`,
      );
    }
    if (depth > limits.maxDepth) {
      throw new UnsupportedConstructError(
        `schema nesting exceeds ${limits.maxDepth} levels`,
      );
    }
  };

  /** Deep copy of plain JSON data (enum, default, example, ...). */
  const copyData = (value: Json, depth: number): Json => {
    charge(depth);
    if (Array.isArray(value))
      return value.map((item) => copyData(item, depth + 1));
    if (isObject(value)) {
      const out: JsonObject = {};
      for (const [key, item] of Object.entries(value))
        define(out, key, copyData(item, depth + 1));
      return out;
    }
    return value;
  };

  const visit = (value: Json, depth: number): JsonSchema => {
    charge(depth);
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
      if (key === "additionalProperties" && typeof item === "boolean") {
        // Valid in both 3.0 and 3.1, unlike standalone boolean schemas.
        define(out, key, item);
      } else if (SCHEMA_KEYWORDS.has(key)) {
        define(out, key, visit(item, depth + 1));
      } else if (SCHEMA_ARRAY_KEYWORDS.has(key)) {
        if (!Array.isArray(item)) {
          throw new UnsupportedConstructError(
            `schema keyword "${key}" must be an array`,
          );
        }
        define(
          out,
          key,
          item.map((sub) => visit(sub, depth + 1)),
        );
      } else if (SCHEMA_MAP_KEYWORDS.has(key)) {
        if (!isObject(item)) {
          throw new UnsupportedConstructError(
            `schema keyword "${key}" must be an object`,
          );
        }
        const map: Record<string, unknown> = {};
        for (const [name, sub] of Object.entries(item)) {
          if (key === "properties" && hasUnsafeNameChars(name)) {
            throw new UnsupportedConstructError(
              `property name ${quote(name)} has control characters`,
            );
          }
          define(map, name, visit(sub, depth + 1));
        }
        define(out, key, map);
      } else if (TEXT_ANNOTATIONS.has(key)) {
        const text = TEXT_ANNOTATIONS.get(key)?.(item);
        if (text !== undefined) define(out, key, text);
      } else if (
        openapi30 &&
        (key === "nullable" ||
          ((key === "exclusiveMinimum" || key === "exclusiveMaximum") &&
            typeof item === "boolean"))
      ) {
        // Converted below.
      } else {
        define(out, key, copyData(item, depth + 1));
      }
    }

    if (openapi30) {
      // 3.0 exclusive bounds are boolean modifiers of minimum/maximum;
      // JSON Schema uses the bound itself as the exclusive value.
      for (const [flag, bound] of [
        ["exclusiveMinimum", "minimum"],
        ["exclusiveMaximum", "maximum"],
      ] as const) {
        if (value[flag] === true && typeof out[bound] === "number") {
          define(out, flag, out[bound]);
          Reflect.deleteProperty(out, bound);
        }
      }
    }

    if (openapi30 && value["nullable"] === true) {
      const type = out["type"];
      if (typeof type === "string") {
        define(out, "type", [type, "null"]);
      } else if (type === undefined) {
        // Untyped schema already accepts null unless its enum says otherwise.
      } else {
        throw new UnsupportedConstructError(
          `"nullable" with non-string "type" is not supported`,
        );
      }
      // `nullable` widens only the type; an `enum` stays as written, so a
      // schema whose enum omits null still rejects null (OpenAPI 3.0.3).
    }
    return out;
  };

  return visit(schema, 0);
}
