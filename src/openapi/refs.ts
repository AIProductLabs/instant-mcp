// Local `$ref` resolution. Only same-document JSON Pointer fragments
// ("#/components/...") are followed; anything else is rejected so the loader
// never reads another file or fetches a URL.

import {
  definitionRef,
  ReferenceGraph,
  type DefinitionNames,
} from "./definitions.js";
import { simplifySchema } from "./simplify.js";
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

/** Written out, the schema has more nodes than one may have. */
class SchemaTooLargeError extends UnsupportedConstructError {}

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Assign without invoking the `__proto__` setter on untrusted keys. */
export function define(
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

/** True for a document that declares OpenAPI 3.2. */
export function isOpenApi32(root: Json): root is JsonObject {
  return (
    isObject(root) &&
    typeof root["openapi"] === "string" &&
    root["openapi"].startsWith("3.2.")
  );
}

/** Stands for the address of a document whose `$self` is relative. Never requested. */
const NO_BASE = "https://document.invalid/";

/**
 * A reference as one inside the document (`#/...`) when it names the document
 * by its own address, `$self` of OpenAPI 3.2. Any other is returned as it is.
 * Addresses are only compared; nothing is requested.
 */
export function localRef(root: Json, ref: string): string {
  if (ref.startsWith("#") || !isOpenApi32(root)) return ref;
  const self = root["$self"];
  if (typeof self !== "string") return ref;
  try {
    const own = new URL(self, NO_BASE);
    own.hash = "";
    const target = new URL(ref, own);
    const { hash } = target;
    target.hash = "";
    return target.href === own.href ? hash || "#" : ref;
  } catch {
    return ref;
  }
}

export function decodePointer(ref: string): string[] {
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
  for (const token of decodePointer(localRef(root, ref))) {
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
// Keywords whose subschemas apply to the value itself, not to one inside it.
const SAME_PLACE_KEYWORDS = new Set([
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "if",
  "then",
  "else",
  "dependentSchemas",
]);
// Keywords that hold schemas and apply none of them.
const DEFINITION_KEYWORDS = new Set(["$defs", "definitions"]);

/** The subschemas written directly in a schema; what is malformed is left out. */
export function* schemaChildren(
  schema: JsonObject,
): Generator<{ readonly schema: Json; readonly samePlace: boolean }> {
  for (const [key, item] of Object.entries(schema)) {
    const samePlace = SAME_PLACE_KEYWORDS.has(key);
    if (SCHEMA_KEYWORDS.has(key)) yield { schema: item, samePlace };
    else if (SCHEMA_ARRAY_KEYWORDS.has(key) && Array.isArray(item))
      for (const sub of item) yield { schema: sub, samePlace };
    else if (SCHEMA_MAP_KEYWORDS.has(key) && isObject(item))
      for (const sub of Object.values(item)) yield { schema: sub, samePlace };
  }
}

/** A copy of an inlined schema with `change` applied to its direct subschemas. */
export function mapSchemaChildren(
  schema: JsonObject,
  change: (child: Json) => Json,
): JsonObject {
  const out: JsonObject = {};
  for (const [key, item] of Object.entries(schema)) {
    let value = item;
    if (SCHEMA_KEYWORDS.has(key)) value = change(item);
    else if (SCHEMA_ARRAY_KEYWORDS.has(key) && Array.isArray(item))
      value = item.map(change);
    else if (SCHEMA_MAP_KEYWORDS.has(key) && isObject(item)) {
      value = {};
      for (const [name, sub] of Object.entries(item))
        define(value, name, change(sub));
    }
    define(out, key, value);
  }
  return out;
}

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
  /**
   * Nodes of the schemas that were written a second time, to make them
   * smaller. When as many as `maxTotalSchemaNodes` are used, the next schema
   * that is too large is refused; the document still loads.
   */
  rewritten?: number;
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
  /** Shared by the schemas of one operation. */
  readonly names: DefinitionNames;
  /** False: a schema that is too large is refused, not made smaller. */
  readonly rewrite?: boolean;
  /** Called with the parts of a schema that had to be simplified. */
  readonly onSimplified?: (parts: readonly string[]) => void;
}

/** How much larger than the limit a schema may be before it is simplified. */
const MAX_SIMPLIFIED_FACTOR = 10;

/** What a type may take, in characters, to be repeated and not referred to. */
const MAX_REPEATED_LENGTH = 60;

/** True for a type such as `{ type: string }`: a reference is not shorter. */
function isShort(schema: JsonObject): boolean {
  let length = 0;
  for (const [key, value] of Object.entries(schema)) {
    if (typeof value === "object" && value !== null) return false;
    length += key.length + (typeof value === "string" ? value.length : 5);
    if (key === "$ref" || length > MAX_REPEATED_LENGTH) return false;
  }
  return true;
}

/** One graph for each document, read once for all of its operations. */
const graphs = new WeakMap<object, ReferenceGraph>();

function graphOf({
  root,
  openapi30,
  limits,
}: SchemaInlineOptions): ReferenceGraph {
  const known = isObject(root) ? graphs.get(root) : undefined;
  if (known !== undefined) return known;
  const graph = new ReferenceGraph(root, openapi30, limits.maxDepth);
  if (isObject(root)) graphs.set(root, graph);
  return graph;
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
 * Produce a self-contained JSON Schema: every local `$ref` is inlined, and
 * the output size is bounded. A schema that contains itself is written once in
 * the result's `$defs` and referred to. It is still inlined where it applies
 * to a value at most `exposed` levels inside the whole one, so that what reads
 * the result finds the types there without following a reference.
 *
 * A schema that is too large this way is written again with every type once
 * in `$defs`. If it still is, its deepest optional parts accept any value
 * (specs/344-large-schemas).
 */
export function inlineSchema(
  schema: Json,
  options: SchemaInlineOptions,
  exposed = 0,
): JsonSchema {
  const { limits, budget } = options;
  try {
    return writeSchema(schema, options, exposed, limits.maxSchemaNodes).schema;
  } catch (error) {
    if (!(error instanceof SchemaTooLargeError) || options.rewrite === false)
      throw error;
    const left = limits.maxTotalSchemaNodes - (budget.rewritten ?? 0);
    const most = Math.min(left, limits.maxSchemaNodes * MAX_SIMPLIFIED_FACTOR);
    let written: ReturnType<typeof writeSchema>;
    try {
      written = writeSchema(schema, options, exposed, most, true);
    } catch (again) {
      // The limit to name is the one for a schema, not the one for this try.
      throw again instanceof SchemaTooLargeError ? error : again;
    }
    if (written.nodes <= limits.maxSchemaNodes) return written.schema;
    const simplified = simplifySchema(
      written.schema,
      limits.maxSchemaNodes,
      exposed + 1,
    );
    if (simplified === undefined) throw error;
    options.onSimplified?.(simplified.parts);
    return simplified.schema;
  }
}

/** `once`: write every type once, not only those that contain themselves. */
function writeSchema(
  schema: Json,
  options: SchemaInlineOptions,
  exposed: number,
  maxNodes: number,
  once = false,
): { readonly schema: JsonSchema; readonly nodes: number } {
  const { root, openapi30, limits, budget, names } = options;
  const graph = graphOf(options);
  let nodes = 0;
  const definitions = new Map<string, JsonSchema | undefined>();
  /** The definitions still to be made. */
  const pending: { readonly name: string; readonly target: JsonObject }[] = [];

  // Every emitted node, schema or copied data, is charged to both budgets.
  const charge = (depth: number): void => {
    if (++nodes > maxNodes) {
      throw new SchemaTooLargeError(
        `schema expands to more than ${limits.maxSchemaNodes} nodes`,
      );
    }
    // What is written again was charged when it turned out too large.
    if (once) budget.rewritten = (budget.rewritten ?? 0) + 1;
    else if (++budget.used > limits.maxTotalSchemaNodes) {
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

  const ends = new Map<string, { ref: string; resolved: Json }>();
  /**
   * What a reference leads to. When every type is written once, one that only
   * refers to another one is passed over, however many there are in a row.
   */
  const targetOf = (ref: string): { ref: string; resolved: Json } => {
    const passed: string[] = [];
    let end = ends.get(ref);
    for (let at = ref; end === undefined;) {
      const resolved = resolvePointer(root, at);
      passed.push(at);
      const next = isObject(resolved) ? resolved["$ref"] : undefined;
      if (
        once &&
        isObject(resolved) &&
        typeof next === "string" &&
        (openapi30 || Object.keys(resolved).length === 1) &&
        !graph.isEndless(resolved)
      ) {
        end = ends.get(next);
        at = next;
      } else end = { ref: at, resolved };
    }
    for (const at of passed) ends.set(at, end);
    return end;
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

  /** `level`: how far inside the whole value the schema applies. */
  const visit = (value: Json, depth: number, level: number): JsonSchema => {
    charge(depth);
    if (typeof value === "boolean") {
      if (openapi30)
        throw new UnsupportedConstructError(
          "boolean schemas require OpenAPI 3.1 or later",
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
      const { ref, resolved } = targetOf(value["$ref"]);
      let target: JsonSchema;
      if (isObject(resolved) && graph.isEndless(resolved)) {
        throw new UnsupportedConstructError(
          `the schema at ${quote(ref)} refers to itself without describing a value inside it`,
        );
      } else if (
        level > exposed &&
        isObject(resolved) &&
        (graph.isRecursive(resolved) || (once && !isShort(resolved)))
      ) {
        const name = names.nameOf(resolved, ref);
        if (!definitions.has(name)) {
          definitions.set(name, undefined);
          pending.push({ name, target: resolved });
        }
        target = { $ref: definitionRef(name) };
      } else target = visit(resolved, depth + 1, level);
      const siblings = Object.keys(value).filter((key) => key !== "$ref");
      // OpenAPI 3.0: siblings of $ref are ignored. 3.1: they apply alongside it.
      if (openapi30 || siblings.length === 0) return target;
      const rest: JsonObject = {};
      for (const key of siblings) define(rest, key, value[key] as Json);
      const merged = visit(rest, depth + 1, level) as Record<string, unknown>;
      define(merged, "allOf", [
        target,
        ...((merged["allOf"] as JsonSchema[] | undefined) ?? []),
      ]);
      return merged;
    }

    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      // Nothing refers to these: every reference is resolved.
      if (once && DEFINITION_KEYWORDS.has(key)) continue;
      const inner = DEFINITION_KEYWORDS.has(key)
        ? Infinity
        : SAME_PLACE_KEYWORDS.has(key)
          ? level
          : level + 1;
      if (key === "additionalProperties" && typeof item === "boolean") {
        // Valid in both 3.0 and 3.1, unlike standalone boolean schemas.
        define(out, key, item);
      } else if (SCHEMA_KEYWORDS.has(key)) {
        define(out, key, visit(item, depth + 1, inner));
      } else if (SCHEMA_ARRAY_KEYWORDS.has(key)) {
        if (!Array.isArray(item)) {
          throw new UnsupportedConstructError(
            `schema keyword "${key}" must be an array`,
          );
        }
        define(
          out,
          key,
          item.map((sub) => visit(sub, depth + 1, inner)),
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
          define(map, name, visit(sub, depth + 1, inner));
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

  const out = visit(schema, 0, 0);
  for (let next = pending.pop(); next !== undefined; next = pending.pop())
    definitions.set(next.name, visit(next.target, 0, Infinity));
  if (definitions.size === 0 || typeof out === "boolean")
    return { schema: out, nodes };
  // Every reference is resolved, so a `$defs` of the description's own is not
  // referred to, and its place is free.
  return {
    schema: {
      ...out,
      $defs: Object.fromEntries(definitions),
    } as JsonSchema,
    nodes,
  };
}
