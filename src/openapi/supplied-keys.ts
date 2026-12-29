// The keys of a whole query (`in: querystring`) that the server sends itself,
// because they carry the credential. The agent neither knows nor gives them,
// so the schema it is held to must be the description's with those keys
// already there: it accepts an argument when the description accepts the
// argument with the keys added.
import { sameQueryName } from "./query-name.js";
import { isObject, type JsonObject } from "./refs.js";
import type { JsonSchema } from "./types.js";

/** The keywords whose schemas apply to the same object. */
const LISTS = ["allOf", "anyOf", "oneOf"];
const SCHEMAS = ["if", "then", "else", "not"];
const ANNOTATIONS = new Set(["title", "description", "$comment"]);

/** The schemas written in `schema` that apply to the same object. */
function sameObject(schema: JsonObject): unknown[] {
  return [
    ...LISTS.flatMap((key) => {
      const list = schema[key];
      return Array.isArray(list) ? list : [];
    }),
    ...SCHEMAS.map((key) => schema[key]),
    ...Object.values(
      isObject(schema["dependentSchemas"]) ? schema["dependentSchemas"] : {},
    ),
  ];
}

class Supplied {
  /** Those of the names that the description knows, each once. */
  readonly known = new Set<string>();

  constructor(private readonly names: readonly string[]) {}

  has(key: unknown): boolean {
    return this.nameOf(key) !== undefined;
  }

  private nameOf(key: unknown): string | undefined {
    return typeof key === "string"
      ? this.names.find((name) => sameQueryName(key, name))
      : undefined;
  }

  /** Finds the names, wherever a rule of the object has one. */
  learn(schema: unknown): void {
    if (!isObject(schema)) return;
    const { properties, required, dependentRequired, dependentSchemas } =
      schema;
    const keys: unknown[] = [
      ...(isObject(properties) ? Object.keys(properties) : []),
      ...(Array.isArray(required) ? required : []),
      ...(isObject(dependentRequired)
        ? Object.entries(dependentRequired).flat(2)
        : []),
      ...(isObject(dependentSchemas) ? Object.keys(dependentSchemas) : []),
    ];
    for (const key of keys) {
      const name = this.nameOf(key);
      if (name !== undefined) this.known.add(name);
    }
    sameObject(schema).forEach((child) => this.learn(child));
  }

  /** Whether a rule is about the value of a key, which is not known here. */
  private asksValue(schema: unknown): boolean {
    if (!isObject(schema)) return false;
    const { properties } = schema;
    return (
      (isObject(properties) &&
        Object.keys(properties).some((key) => this.has(key))) ||
      sameObject(schema).some((child) => this.asksValue(child))
    );
  }

  apply(schema: unknown): unknown {
    if (!isObject(schema)) return schema;
    const out: Record<string, unknown> = { ...schema };
    const others = (list: readonly unknown[]) =>
      list.filter((key) => !this.has(key));

    if (isObject(schema["properties"]))
      out["properties"] = Object.fromEntries(
        Object.entries(schema["properties"]).filter(([key]) => !this.has(key)),
      );
    for (const key of ["minProperties", "maxProperties"]) {
      const count = schema[key];
      if (typeof count === "number")
        out[key] = Math.max(0, count - this.known.size);
    }
    for (const key of LISTS) {
      const list = schema[key];
      if (Array.isArray(list)) out[key] = list.map((item) => this.apply(item));
    }

    // What depends on a key that is always there always applies.
    const required = new Set<unknown>(
      Array.isArray(schema["required"]) ? others(schema["required"]) : [],
    );
    if (isObject(schema["dependentRequired"])) {
      const kept: [string, unknown][] = [];
      for (const [key, list] of Object.entries(schema["dependentRequired"])) {
        const needed = Array.isArray(list) ? others(list) : [];
        if (this.has(key)) needed.forEach((name) => required.add(name));
        else if (needed.length > 0) kept.push([key, needed]);
      }
      if (kept.length > 0) out["dependentRequired"] = Object.fromEntries(kept);
      else delete out["dependentRequired"];
    }
    if (required.size > 0) out["required"] = [...required];
    else delete out["required"];
    if (isObject(schema["dependentSchemas"])) {
      const kept: [string, unknown][] = [];
      const always: unknown[] = [];
      for (const [key, value] of Object.entries(schema["dependentSchemas"])) {
        if (this.has(key)) always.push(this.apply(value));
        else kept.push([key, this.apply(value)]);
      }
      if (kept.length > 0) out["dependentSchemas"] = Object.fromEntries(kept);
      else delete out["dependentSchemas"];
      if (always.length > 0)
        out["allOf"] = [
          ...(Array.isArray(out["allOf"]) ? (out["allOf"] as unknown[]) : []),
          ...always,
        ];
    }

    // A condition on the value of the key cannot be decided here. It is left
    // to the API, and not taken as met.
    if (this.asksValue(schema["if"]))
      for (const key of ["if", "then", "else"])
        Reflect.deleteProperty(out, key);
    else
      for (const key of ["if", "then", "else"])
        if (Object.hasOwn(schema, key)) out[key] = this.apply(schema[key]);
    if (Object.hasOwn(schema, "not")) {
      const not = this.apply(schema["not"]);
      // "Without the key" would refuse every call: the credential is sent.
      if (
        this.asksValue(schema["not"]) ||
        (schema["not"] !== true && acceptsAll(not))
      )
        delete out["not"];
      else out["not"] = not;
    }
    return out;
  }
}

/** Whether every object is valid, as far as it can be read off the schema. */
function acceptsAll(schema: unknown): boolean {
  if (schema === true) return true;
  if (!isObject(schema)) return false;
  return Object.entries(schema).every(([key, value]) => {
    if (ANNOTATIONS.has(key)) return true;
    switch (key) {
      case "type":
        return value === "object";
      case "properties":
        return isObject(value) && Object.keys(value).length === 0;
      case "minProperties":
        return value === 0;
      case "allOf":
        return Array.isArray(value) && value.every(acceptsAll);
      case "anyOf":
        return Array.isArray(value) && value.some(acceptsAll);
      default:
        return false;
    }
  });
}

/**
 * The schema of a whole query for an agent that does not give the keys
 * `names`, which are always sent. Returned as it is when no rule names one.
 */
export function withoutSuppliedKeys(
  schema: JsonSchema,
  names: readonly string[],
): JsonSchema {
  const supplied = new Supplied(names);
  supplied.learn(schema);
  return supplied.known.size === 0
    ? schema
    : (supplied.apply(schema) as JsonSchema);
}
