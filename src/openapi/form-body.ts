// What of an `application/x-www-form-urlencoded` or `multipart/form-data` body
// can be sent (part.ts reads a field of the latter). A form has
// names and values and nothing else; how a list or an object becomes names
// and values is what the description's `encoding` says. What it does not
// define is not guessed: that field is left out, or the operation is skipped.
// The input is untrusted and already inlined (see inlineSchema).

import { isPartName } from "./media-type.js";
import {
  COMPOSITION,
  conjuncts,
  mergeDeclarations,
  PartReader,
  withoutFileRules,
  partTypes,
  type Kinds,
  type MultipartRules,
  type Narrowed,
} from "./part.js";
import { isObject, UnsupportedConstructError, type Json } from "./refs.js";
import { requestSchema } from "./request-schema.js";
import { quote } from "./sanitize.js";
import type { FormField, JsonSchema } from "./types.js";

export type Kind = "scalar" | "array" | "object";
type SchemaObject = Readonly<Record<string, unknown>>;

const SCALAR: ReadonlySet<Kind> = new Set<Kind>(["scalar"]);

/** How one field is written, and which kinds of value that is defined for. */
type FieldEncoding =
  | {
      readonly ok: true;
      readonly style: FormField["style"];
      readonly explode: boolean;
      readonly allowed: ReadonlySet<Kind>;
      /** For multipart: reads the field as parts. */
      readonly part?: PartReader;
      /** For multipart: `style` or `explode` is given, and applies. */
      readonly styled?: boolean;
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

/** The same for a field of a multipart body. */
function multipartEncoding(
  encoding: Json | undefined,
  name: string,
  rules: MultipartRules,
): FieldEncoding {
  if (!isPartName(name))
    return {
      ok: false,
      reason: "its name has a character that a part's name cannot carry",
    };
  const raw =
    isObject(encoding) && Object.hasOwn(encoding, name)
      ? encoding[name]
      : undefined;
  const entry = isObject(raw) ? raw : {};
  const read = partTypes(entry, rules.resolve);
  if ("reason" in read) return { ok: false, reason: read.reason };
  const part = new PartReader(read.types, rules.untypedIsFile);
  const styled =
    rules.styles &&
    (entry["style"] !== undefined || entry["explode"] !== undefined);
  if (!styled)
    return { ok: true, style: "form", explode: true, allowed: SCALAR, part };
  const how = fieldEncoding(encoding, name);
  return how.ok ? { ...how, part, styled } : how;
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
export function narrow(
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

/** What of a field's schema can be sent, given how the field is written. */
function fieldSchema(
  schema: JsonSchema,
  how: FieldEncoding & { readonly ok: true },
): Narrowed | undefined {
  if (how.part === undefined) return narrow(schema, how.allowed);
  if (how.styled !== true) return how.part.narrow(schema);
  // A style says how a list or an object is written. Generators also give
  // one to a file, which has no style and is still a file.
  const file = how.part.narrow(schema);
  return how.part.takesFiles ? file : narrow(schema, how.allowed);
}

function requiredNames(part: SchemaObject): string[] {
  const list = part["required"];
  return Array.isArray(list)
    ? list.filter((name): name is string => typeof name === "string")
    : [];
}

/** Bounds the work for a description whose alternatives exclude each other in a chain. */
const MAX_PASSES = 16;

/**
 * Reads the fields of one body schema. A requirement inside `anyOf` or
 * `oneOf` holds for that alternative only: one that needs a field which
 * cannot be sent is removed, and the others stay.
 */
class FieldReader {
  /** Why a field, or one of its declarations, cannot be sent. */
  readonly reasons = new Map<string, string>();
  /** Fields offered without some kinds of value. */
  readonly lossy = new Set<string>();
  /** Fields with a rule that was removed around a file. */
  readonly unchecked = new Set<string>();
  /** The fields that can be sent, found by the last pass. */
  fields = new Set<string>();
  /** The last required field that could not be sent. */
  blocked: string | undefined;
  private readonly encodings = new Map<string, FieldEncoding>();
  /** Alternatives that require a field no alternative offers. */
  private readonly dropped = new Set<JsonSchema>();
  /** Each declaration of a field is read as if it were the only one. */
  private alone = false;

  constructor(
    private readonly encoding: Json | undefined,
    private readonly multipart: MultipartRules | undefined,
  ) {}

  encodingOf(name: string): FieldEncoding {
    let found = this.encodings.get(name);
    if (found === undefined) {
      found =
        this.multipart === undefined
          ? fieldEncoding(this.encoding, name)
          : multipartEncoding(this.encoding, name, this.multipart);
      this.encodings.set(name, found);
    }
    return found;
  }

  /** The body schema with what can be sent, or undefined when nothing fits it. */
  read(source: JsonSchema): JsonSchema | undefined {
    // First without regard to what a field takes elsewhere, so that an
    // alternative that cannot be sent is gone before the others share their
    // fields' kinds of value.
    this.alone = true;
    const schema = this.settle(source);
    if (schema === undefined || this.multipart === undefined) return schema;
    this.alone = false;
    return this.settle(source);
  }

  /**
   * Removing an alternative can remove the only declaration of a field that
   * another one requires, so this repeats until the fields stay the same. An
   * alternative removed for a missing field stays removed, so that it ends.
   */
  private settle(source: JsonSchema): JsonSchema | undefined {
    let known: ReadonlySet<string> | undefined;
    for (let pass = 0; pass < MAX_PASSES; pass++) {
      this.fields = new Set();
      this.lossy.clear();
      this.unchecked.clear();
      this.restoreParts(new Map());
      const schema = this.scope(source, known, new Set(), this.fields);
      if (schema === undefined) return undefined;
      if (
        known?.size === this.fields.size &&
        [...this.fields].every((name) => known?.has(name))
      )
        return schema;
      known = this.fields;
    }
    throw new UnsupportedConstructError(
      "the form body's alternatives depend on each other too deeply",
    );
  }

  private saveParts(): Map<string, Kinds> {
    const saved = new Map<string, Kinds>();
    for (const [name, how] of this.encodings)
      if (how.ok && how.part !== undefined) saved.set(name, how.part.save());
    return saved;
  }

  private restoreParts(saved: ReadonlyMap<string, Kinds>): void {
    for (const [name, how] of this.encodings)
      if (how.ok) how.part?.restore(saved.get(name));
  }

  private declaration(name: string, schema: JsonSchema): Narrowed | undefined {
    const how = this.encodingOf(name);
    if (this.alone && how.ok) how.part?.restore();
    const before = how.ok ? how.part?.save() : undefined;
    const part = how.ok ? fieldSchema(schema, how) : undefined;
    if (part === undefined && how.ok) how.part?.restore(before);
    if (part === undefined && !this.reasons.has(name))
      this.reasons.set(
        name,
        !how.ok
          ? how.reason
          : how.style === "deepObject"
            ? 'style "deepObject" is defined only for an object of plain values'
            : (how.part?.reason ??
              "the description defines no encoding for its nested value"),
      );
    return part;
  }

  /**
   * One schema and what is composed into it. `known` are the fields of the
   * previous pass; `outer` those that cannot be sent where this applies.
   * What it offers is added to `offered`. When it is removed, nothing of it
   * stays: what its fields take must not decide what another one's may.
   */
  private scope(
    schema: JsonSchema,
    known: ReadonlySet<string> | undefined,
    outer: ReadonlySet<string>,
    offered: Set<string>,
  ): JsonSchema | undefined {
    if (this.dropped.has(schema)) return undefined;
    const parts = this.saveParts();
    const lossy = [...this.lossy];
    const unchecked = [...this.unchecked];
    const out = this.readScope(schema, known, outer, offered);
    if (out === undefined) {
      this.restoreParts(parts);
      this.lossy.clear();
      for (const name of lossy) this.lossy.add(name);
      this.unchecked.clear();
      for (const name of unchecked) this.unchecked.add(name);
    }
    return out;
  }

  private readScope(
    schema: JsonSchema,
    known: ReadonlySet<string> | undefined,
    outer: ReadonlySet<string>,
    offered: Set<string>,
  ): JsonSchema | undefined {
    if (schema === false) return undefined;
    if (schema === true) return schema;
    const parts = conjuncts(schema);
    const dead = new Set(outer);
    for (const part of parts)
      for (const [name, value] of Object.entries(
        asObject(part["properties"]) ?? {},
      ))
        if (
          !dead.has(name) &&
          this.declaration(name, value as JsonSchema) === undefined
        )
          dead.add(name);
    for (const name of parts.flatMap(requiredNames)) {
      if (dead.has(name) || known?.has(name) === false) {
        this.blocked = name;
        if (!dead.has(name)) this.dropped.add(schema);
        return undefined;
      }
    }

    const found = new Set<string>();
    const out: Record<string, unknown> = { ...schema };
    for (const key of COMPOSITION) {
      const list = schema[key];
      if (!Array.isArray(list)) continue;
      const kept = (list as JsonSchema[])
        .map((item) => this.scope(item, known, dead, found))
        .filter((item) => item !== undefined);
      if (list.length > 0 && kept.length < (key === "allOf" ? list.length : 1))
        return undefined;
      out[key] = kept;
    }
    const properties = asObject(schema["properties"]);
    if (properties !== undefined)
      out["properties"] = Object.fromEntries(
        Object.entries(properties).flatMap(
          ([name, value]): [string, JsonSchema][] => {
            const part = dead.has(name)
              ? undefined
              : this.declaration(name, value as JsonSchema);
            if (part === undefined) {
              // Another alternative may offer the field; this one does not.
              return known?.has(name) === true ? [[name, false]] : [];
            }
            found.add(name);
            if (part.lossy) this.lossy.add(name);
            if (part.unchecked === true) this.unchecked.add(name);
            return [[name, part.schema]];
          },
        ),
      );
    for (const name of found) offered.add(name);
    return out;
  }
}

/**
 * Every name a body schema gives a property; with `conditions` also inside a
 * condition, where a property is not read as a field.
 */
function propertyNames(
  schema: unknown,
  names: Set<string>,
  conditions = true,
): void {
  const part = asObject(schema);
  if (part === undefined) return;
  for (const name of Object.keys(asObject(part["properties"]) ?? {}))
    names.add(name);
  for (const key of COMPOSITION) {
    const list = part[key];
    if (Array.isArray(list))
      for (const item of list as unknown[])
        propertyNames(item, names, conditions);
  }
  if (!conditions) return;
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
 * cannot be sent, or when the body declares no field that can be. With
 * `multipart` the body is `multipart/form-data`, and its fields can be files.
 */
export function formBody(
  inlined: JsonSchema,
  encoding: Json | undefined,
  multipart?: MultipartRules,
): FormBody {
  // A `readOnly` property is not required in a request.
  const request = requestSchema(inlined);
  const source = multipart === undefined ? request : mergeDeclarations(request);
  const bodyType = asObject(source)?.["type"];
  if (
    typeof source === "boolean" ||
    (bodyType !== undefined && ![bodyType].flat().includes("object"))
  )
    throw new UnsupportedConstructError(
      "the form body's schema does not describe an object",
    );

  const reader = new FieldReader(encoding, multipart);
  const read = reader.read(source);
  if (read === undefined) {
    const name = reader.blocked;
    const reason = name === undefined ? undefined : reader.reasons.get(name);
    throw new UnsupportedConstructError(
      name === undefined
        ? "the form body's schema accepts no value"
        : reason === undefined
          ? `required form field ${quote(name)} is not described`
          : `required form field ${quote(name)} cannot be sent: ${reason}`,
    );
  }
  const declared = new Set<string>();
  propertyNames(source, declared, false);
  const fields: FormField[] = [];
  const notes: string[] = [];
  for (const name of declared) {
    const how = reader.encodingOf(name);
    if (how.ok && reader.fields.has(name)) {
      const asPart =
        how.part !== undefined && (how.styled !== true || how.part.takesFiles);
      fields.push({
        name,
        style: how.style,
        explode: how.explode,
        ...(asPart && { part: how.part.part() }),
      });
      if (reader.lossy.has(name) || reader.reasons.has(name))
        notes.push(
          `form field ${quote(name)} is offered without the kinds of value the description defines no encoding for`,
        );
    } else
      notes.push(
        `optional form field ${quote(name)} cannot be sent and was left out: ${
          reader.reasons.get(name) ??
          "it belongs to an alternative that requires a field that cannot be sent"
        }`,
      );
  }
  if (fields.length === 0)
    throw new UnsupportedConstructError(
      notes[0] ?? "the form body declares no fields",
    );

  const rules = withoutFileRules(
    read,
    new Set(
      fields.filter((f) => f.part?.file !== undefined).map((f) => f.name),
    ),
  );
  for (const { name } of fields)
    if (reader.unchecked.has(name) || rules.unchecked.has(name))
      notes.push(
        `form field ${quote(name)} takes a file, and what the description's conditions, patterns or fixed values say of it is not checked before the call`,
      );
  const schema: Record<string, unknown> = {
    ...(rules.schema as SchemaObject),
    type: "object",
  };
  if (
    COMPOSITION.some((key) => Object.hasOwn(schema, key)) ||
    // A name that a pattern matches is not an additional one either.
    (multipart !== undefined && Object.hasOwn(schema, "patternProperties"))
  ) {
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
