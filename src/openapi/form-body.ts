// What of an `application/x-www-form-urlencoded` body can be sent. A form has
// names and values and nothing else; how a list or an object becomes names
// and values is what the description's `encoding` says. What it does not
// define is not guessed: that field is left out, or the operation is skipped.
// The input is untrusted and already inlined (see inlineSchema).

import { isObject, UnsupportedConstructError, type Json } from "./refs.js";
import { requestSchema } from "./request-schema.js";
import { quote } from "./sanitize.js";
import type { FormField, JsonSchema } from "./types.js";

type Kind = "scalar" | "array" | "object";
type SchemaObject = Readonly<Record<string, unknown>>;

const SCALAR: ReadonlySet<Kind> = new Set<Kind>(["scalar"]);
const COMPOSITION = ["allOf", "anyOf", "oneOf"] as const;

/** How one field is written, and which kinds of value that is defined for. */
type FieldEncoding =
  | {
      readonly ok: true;
      readonly style: FormField["style"];
      readonly explode: boolean;
      readonly allowed: ReadonlySet<Kind>;
    }
  | { readonly ok: false; readonly reason: string };

function fieldEncoding(
  encoding: Json | undefined,
  name: string,
): FieldEncoding {
  const raw =
    isObject(encoding) && Object.hasOwn(encoding, name)
      ? encoding[name]
      : undefined;
  const entry = isObject(raw) ? raw : {};
  const { style, explode, contentType } = entry;
  if (style === undefined && explode === undefined) {
    if (
      contentType !== undefined &&
      !(
        typeof contentType === "string" &&
        /^text\/plain\s*(;|$)/i.test(contentType)
      )
    )
      return {
        ok: false,
        reason: `its encoding has contentType ${quote(contentType)}, which is not supported`,
      };
    // A list is the name repeated in every version of the specification. For
    // an object the versions differ (exploded, or JSON text), so it has no
    // defined form until the description gives a style.
    return {
      ok: true,
      style: "form",
      explode: true,
      allowed: new Set<Kind>(["scalar", "array"]),
    };
  }
  if (explode !== undefined && typeof explode !== "boolean")
    return { ok: false, reason: 'its encoding has a non-boolean "explode"' };
  if (style === undefined || style === "form")
    return {
      ok: true,
      style: "form",
      explode: explode ?? true,
      allowed: new Set<Kind>(["scalar", "array", "object"]),
    };
  if (style === "deepObject") {
    // The specification defines deepObject for exploded objects only. With
    // no `explode` there is still one way to write it; `false` has none.
    if (explode === false)
      return {
        ok: false,
        reason: 'style "deepObject" is not defined with "explode: false"',
      };
    return {
      ok: true,
      style: "deepObject",
      explode: true,
      allowed: new Set<Kind>(["object"]),
    };
  }
  return {
    ok: false,
    reason: `its encoding uses style ${quote(style)}; only "form" and "deepObject" are supported`,
  };
}

interface Narrowed {
  readonly schema: JsonSchema;
  /** An alternative other than null was removed. */
  readonly lossy: boolean;
}

function asObject(schema: unknown): SchemaObject | undefined {
  return isObject(schema) ? (schema as SchemaObject) : undefined;
}

function isNullSchema(schema: unknown): boolean {
  return asObject(schema)?.["type"] === "null";
}

/**
 * The part of a field's schema whose values can be written, or undefined
 * when there is none. A list or an object may hold scalars only. Null has no
 * form, so it is removed. A schema that does not say what its values are is
 * kept; the encoder refuses a value it cannot write.
 */
function narrow(
  schema: JsonSchema,
  allowed: ReadonlySet<Kind>,
): Narrowed | undefined {
  if (schema === false) return undefined;
  if (schema === true) return { schema, lossy: false };
  const out: Record<string, unknown> = { ...schema };
  let lossy = false;
  const take = (value: unknown): JsonSchema | undefined => {
    const child = narrow(value as JsonSchema, SCALAR);
    if (child?.lossy === true) lossy = true;
    return child?.schema;
  };

  const objectFits = (): boolean => {
    for (const key of ["properties", "patternProperties"]) {
      const map = asObject(schema[key]);
      if (map === undefined) continue;
      const entries: [string, JsonSchema][] = [];
      for (const [name, value] of Object.entries(map)) {
        const child = take(value);
        if (child === undefined) return false;
        entries.push([name, child]);
      }
      out[key] = Object.fromEntries(entries);
    }
    const additional = asObject(schema["additionalProperties"]);
    if (additional !== undefined) {
      const child = take(additional);
      if (child === undefined) return false;
      out["additionalProperties"] = child;
    }
    return true;
  };
  const arrayFits = (): boolean => {
    if (Array.isArray(schema["prefixItems"])) {
      const items = schema["prefixItems"].map(take);
      if (items.includes(undefined)) return false;
      out["prefixItems"] = items;
    }
    if (schema["items"] !== undefined && schema["items"] !== false) {
      const child = take(schema["items"]);
      if (child === undefined) return false;
      out["items"] = child;
    }
    return true;
  };
  const fits = (type: unknown): boolean => {
    if (type === "object") return allowed.has("object") && objectFits();
    if (type === "array") return allowed.has("array") && arrayFits();
    return (
      allowed.has("scalar") &&
      ["string", "number", "integer", "boolean"].includes(type as string)
    );
  };

  const type = schema["type"];
  if (type !== undefined) {
    const types: unknown[] = Array.isArray(type) ? type : [type];
    const kept = types.filter((t) => t !== "null" && fits(t));
    if (kept.length === 0) return undefined;
    if (kept.length < types.filter((t) => t !== "null").length) lossy = true;
    out["type"] = kept.length === 1 ? kept[0] : kept;
  } else if (
    ["properties", "patternProperties", "additionalProperties"].some((key) =>
      Object.hasOwn(schema, key),
    )
  ) {
    if (!fits("object")) return undefined;
  } else if (
    ["items", "prefixItems"].some((key) => Object.hasOwn(schema, key))
  ) {
    if (!fits("array")) return undefined;
  }

  for (const key of COMPOSITION) {
    const list = schema[key];
    if (!Array.isArray(list)) continue;
    const kept: JsonSchema[] = [];
    for (const item of list as JsonSchema[]) {
      const child = narrow(item, allowed);
      if (child !== undefined) {
        kept.push(child.schema);
        if (child.lossy) lossy = true;
      } else if (key === "allOf") return undefined;
      else if (!isNullSchema(item)) lossy = true;
    }
    if (kept.length === 0 && list.length > 0) return undefined;
    out[key] = kept;
  }
  return { schema: out, lossy };
}

/** Calls `visit` for a body schema and every schema composed into it. */
function eachPart(
  schema: JsonSchema,
  visit: (part: SchemaObject) => void,
): void {
  if (typeof schema === "boolean") return;
  visit(schema);
  for (const key of COMPOSITION) {
    const list = schema[key];
    if (Array.isArray(list))
      for (const item of list as JsonSchema[]) eachPart(item, visit);
  }
}

/**
 * Every name a body schema gives a property, also inside a condition, where
 * a property is not read as a field.
 */
function propertyNames(schema: unknown, names: Set<string>): void {
  const part = asObject(schema);
  if (part === undefined) return;
  for (const name of Object.keys(asObject(part["properties"]) ?? {}))
    names.add(name);
  for (const key of COMPOSITION) {
    const list = part[key];
    if (Array.isArray(list))
      for (const item of list as unknown[]) propertyNames(item, names);
  }
  for (const key of ["if", "then", "else"]) propertyNames(part[key], names);
  for (const item of Object.values(asObject(part["dependentSchemas"]) ?? {}))
    propertyNames(item, names);
}

export interface FormBody {
  readonly schema: JsonSchema;
  readonly fields: readonly FormField[];
  /** Names the description gives to fields that are not in `fields`. */
  readonly omitted: readonly string[];
  /** What was left out, each a sentence that names the field. */
  readonly notes: readonly string[];
}

/**
 * The fields of a form body, and its schema without what cannot be written.
 * The schema accepts the declared fields only: an undeclared one has no
 * encoding. Throws {@link UnsupportedConstructError} when a required field
 * cannot be sent, or when the body declares no field that can be.
 */
export function formBody(
  inlined: JsonSchema,
  encoding: Json | undefined,
): FormBody {
  // A `readOnly` property is not required in a request.
  const source = requestSchema(inlined);
  const bodyType = asObject(source)?.["type"];
  if (
    typeof source === "boolean" ||
    (bodyType !== undefined && ![bodyType].flat().includes("object"))
  )
    throw new UnsupportedConstructError(
      "the form body's schema does not describe an object",
    );

  const required = new Set<string>();
  const declared = new Map<string, JsonSchema[]>();
  eachPart(source, (part) => {
    if (Array.isArray(part["required"]))
      for (const name of part["required"] as unknown[])
        if (typeof name === "string") required.add(name);
    for (const [name, schema] of Object.entries(
      asObject(part["properties"]) ?? {},
    ))
      declared.set(name, [...(declared.get(name) ?? []), schema as JsonSchema]);
  });

  const fields: FormField[] = [];
  const notes: string[] = [];
  const kinds = new Map<string, ReadonlySet<Kind>>();
  for (const [name, schemas] of declared) {
    const how = fieldEncoding(encoding, name);
    let reason: string | undefined;
    if (!how.ok) reason = how.reason;
    else {
      const parts = schemas.map((schema) => narrow(schema, how.allowed));
      if (parts.includes(undefined))
        reason =
          how.style === "deepObject"
            ? 'style "deepObject" is defined only for an object of plain values'
            : "the description defines no encoding for its nested value";
      else {
        fields.push({ name, style: how.style, explode: how.explode });
        kinds.set(name, how.allowed);
        if (parts.some((part) => part?.lossy === true))
          notes.push(
            `form field ${quote(name)} is offered without the kinds of value the description defines no encoding for`,
          );
      }
    }
    if (reason === undefined) continue;
    if (required.has(name))
      throw new UnsupportedConstructError(
        `required form field ${quote(name)} cannot be sent: ${reason}`,
      );
    notes.push(
      `optional form field ${quote(name)} cannot be sent and was left out: ${reason}`,
    );
  }
  for (const name of required) {
    if (!declared.has(name))
      throw new UnsupportedConstructError(
        `required form field ${quote(name)} is not described`,
      );
  }
  if (fields.length === 0)
    throw new UnsupportedConstructError(
      notes[0] ?? "the form body declares no fields",
    );

  const rewrite = (schema: JsonSchema): JsonSchema => {
    if (typeof schema === "boolean") return schema;
    const out: Record<string, unknown> = { ...schema };
    const properties = asObject(schema["properties"]);
    if (properties !== undefined)
      out["properties"] = Object.fromEntries(
        Object.entries(properties).flatMap(([name, value]) => {
          const allowed = kinds.get(name);
          const part =
            allowed === undefined
              ? undefined
              : narrow(value as JsonSchema, allowed);
          return part === undefined ? [] : [[name, part.schema]];
        }),
      );
    for (const key of COMPOSITION) {
      const list = schema[key];
      if (Array.isArray(list)) out[key] = (list as JsonSchema[]).map(rewrite);
    }
    return out;
  };
  const schema: Record<string, unknown> = {
    ...(rewrite(source) as SchemaObject),
    type: "object",
  };
  if (COMPOSITION.some((key) => Object.hasOwn(schema, key))) {
    // `additionalProperties` does not see the properties of `allOf`: it
    // constrains their values, so it is kept, and so is every other keyword.
    // The names alone are limited to the fields.
    const names = { enum: fields.map((field) => field.name) };
    schema["propertyNames"] = Object.hasOwn(schema, "propertyNames")
      ? { allOf: [schema["propertyNames"], names] }
      : names;
  } else schema["additionalProperties"] = false;

  const omitted = new Set(isObject(encoding) ? Object.keys(encoding) : []);
  propertyNames(source, omitted);
  for (const field of fields) omitted.delete(field.name);
  return { schema, fields, omitted: [...omitted], notes };
}

/** True for a form schema that says it has no fields: there is nothing to send. */
export function isEmptyForm(schema: JsonSchema): boolean {
  return (
    typeof schema === "object" &&
    isObject(schema["properties"]) &&
    Object.keys(schema["properties"]).length === 0 &&
    !COMPOSITION.some((key) => Object.hasOwn(schema, key)) &&
    !isObject(schema["additionalProperties"]) &&
    schema["additionalProperties"] !== true
  );
}
