// The input schema of a SOAP operation, made from the element its message has
// (specs/271-soap-wsdl, "From XSD to the tool's input"), and what of the
// element the input leaves out. A part with no safe form is left out where it
// may be, and makes the operation unusable where it may not.
import { createHash } from "node:crypto";
import { byText, canonicalJson } from "../openapi/canonical.js";
import { sanitizeText } from "../openapi/sanitize.js";
import type { JsonSchema, SoapInputSchema } from "../openapi/types.js";
import {
  elementsOf,
  type AttributePart,
  type ComplexType,
  type ElementPart,
  type GroupPart,
  type Particle,
  type RefusedPart,
  type TypeModel,
} from "./schemas.js";
import {
  jsonValue,
  limitText,
  simpleSchema,
  type SimpleType,
} from "./simple.js";

/** Largest input schema, as canonical JSON: the limit of the other kinds. */
export const MAX_SOAP_INPUT_SCHEMA_BYTES = 256 * 1024;
/** Deepest input schema: the limit of the other kinds. */
export const MAX_SOAP_INPUT_SCHEMA_DEPTH = 64;

/**
 * Longest text of the WSDL's documentation in one place of an input schema.
 * Some services write pages for each field, and an agent reads all of it with
 * every tool list. What the schema requires is never shortened by this.
 */
export const MAX_FIELD_DOCUMENTATION = 300;

/**
 * Longest text that says what an element is, for `refresh`. Parts that many
 * types share are written for each, so a small file could ask for any length.
 */
const MAX_SHAPE_LENGTH = 8 * 1024 * 1024;

type Schema = Record<string, unknown>;

/** Define a member, so that a name such as `__proto__` stays a member. */
function define(target: Schema, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * The fields of an object that must be given when another of their group is.
 * Its schema says so only in words, and {@link requiredPaths} names them.
 */
const together = new WeakMap<object, readonly string[]>();

function withTogether<T extends object>(
  schema: T,
  fields: readonly string[] | undefined,
): T {
  if (fields !== undefined && fields.length > 0) together.set(schema, fields);
  return schema;
}

/** The same schema, which may also be `null`. */
function orNull(schema: Schema): Schema {
  if (typeof schema["type"] === "string" && schema["$ref"] === undefined)
    return withTogether(
      {
        ...schema,
        type: [schema["type"], "null"],
        ...(Array.isArray(schema["enum"]) && {
          enum: [...(schema["enum"] as unknown[]), null],
        }),
      },
      together.get(schema),
    );
  // The reference itself, not a copy: its name is written into it last.
  return { anyOf: [schema, { type: "null" }] };
}

/**
 * Which types a value can be given for. A complex type can when each part it
 * requires can, so the answer for one depends on others, and types can hold
 * one another: it starts from none and adds until nothing changes. A type
 * that requires itself is therefore never one, unless `null` can end it.
 * Shared by all operations.
 */
export class Usability {
  readonly #usable = new Map<TypeModel, boolean>();

  /** Settle every type that can be reached from these. */
  add(roots: readonly TypeModel[]): void {
    const found: TypeModel[] = [];
    const users = new Map<TypeModel, TypeModel[]>();
    const pending = [...roots];
    for (let type = pending.pop(); type !== undefined; type = pending.pop()) {
      if (this.#usable.has(type)) continue;
      this.#usable.set(type, false);
      found.push(type);
      if (type.kind !== "complex") continue;
      for (const part of elementsOf(type.content)) {
        if (part.kind !== "element") continue;
        const inner = part.type();
        const known = users.get(inner);
        if (known === undefined) users.set(inner, [type]);
        else known.push(type);
        pending.push(inner);
      }
    }
    let changed = new Set(found);
    while (changed.size > 0) {
      const next = new Set<TypeModel>();
      for (const type of changed) {
        if (this.#usable.get(type) === true || !this.#holds(type)) continue;
        this.#usable.set(type, true);
        for (const user of users.get(type) ?? []) next.add(user);
      }
      changed = next;
    }
  }

  usable(type: TypeModel): boolean {
    return this.#usable.get(type) === true;
  }

  /** Whether a particle can be given once. */
  fits(part: Particle): boolean {
    if (part.kind === "refused") return false;
    if (part.kind === "element")
      return this.usable(part.type()) || acceptsNil(part);
    return part.order === "choice"
      ? part.items.length === 0 ||
          part.items.some((item) => item.min === 0 || this.fits(item))
      : part.items.every((item) => item.min === 0 || this.fits(item));
  }

  #holds(type: TypeModel): boolean {
    if (type.kind !== "complex") return type.kind === "simple";
    const { content } = type;
    return (
      !type.abstract &&
      (content === undefined || content.min === 0 || this.fits(content)) &&
      type.attributes.every((a) => !a.required || a.refused === undefined)
    );
  }

  /** Why a type is not usable: the way to the part, and what is wrong with it. */
  why(type: TypeModel): string {
    const path: string[] = [];
    const seen = new Set<TypeModel>();
    let at = type;
    for (;;) {
      const where = path.length === 0 ? "" : `${path.join(".")}: `;
      if (at.kind === "refused") return `${where}${at.reason}`;
      if (at.kind === "simple") return `${where}it cannot be used`;
      if (at.abstract)
        return `${where}its type ${at.name ?? ""} is abstract, and only the operator could say which type stands for it`;
      if (seen.has(at) || path.length > 20)
        return `${where}it requires itself, so no value ends`;
      seen.add(at);
      const attribute = at.attributes.find(
        (a) => a.required && a.refused !== undefined,
      );
      if (attribute !== undefined)
        return `${where}the required attribute ${attribute.name}: ${attribute.refused ?? ""}`;
      const part = at.content && this.#blocking(at.content);
      if (part === undefined) return `${where}it cannot be used`;
      if (part.kind === "refused")
        return `${where}${part.name}: ${part.reason}`;
      path.push(part.name);
      at = part.type();
    }
  }

  /** Why a particle does not fit: the part it requires, and what is wrong with it. */
  whyNot(particle: Particle): string {
    const part = this.#blocking(particle);
    if (part === undefined) return "it cannot be used";
    return `${part.name}: ${part.kind === "refused" ? part.reason : this.why(part.type())}`;
  }

  #blocking(part: Particle): ElementPart | RefusedPart | undefined {
    if (part.kind !== "group") return part;
    for (const item of part.items)
      if (!this.fits(item) && (item.min > 0 || part.order === "choice"))
        return this.#blocking(item);
    return undefined;
  }
}

/** What `validate` says of an operation that is offered. */
export interface InputNotes {
  /** The parts that are not offered: `address.extra: it is xs:any…`. */
  readonly leftOut: readonly string[];
  /** Fields where the schema allows nil and `null` is not accepted. */
  readonly noNull: readonly string[];
  /** Types offered as themselves, though the schema allows others in their place. */
  readonly asThemselves: readonly string[];
  /** The documentation of the fields was left out, to fit the size limit. */
  readonly withoutDocumentation: boolean;
}

class TooDeep extends Error {}
class TooLarge extends Error {}

/** Whether nothing at all may be given for a particle. */
export const mayBeEmpty = (part: Particle): boolean =>
  part.min === 0 ||
  (part.kind === "group" &&
    (part.order === "choice"
      ? part.items.length === 0 || part.items.some(mayBeEmpty)
      : part.items.every(mayBeEmpty)));

export const fieldNames = (part: Particle): string[] =>
  elementsOf(part).flatMap((p) =>
    p.kind === "element" && p.field !== undefined ? [p.field] : [],
  );

/**
 * Whether `null` can be given for an element. It has no place for a fixed
 * text or for the value of an attribute that must be given, and an element
 * of an abstract type is not valid with it either.
 */
export function acceptsNil({ nillable, fixed, type }: ElementPart): boolean {
  if (!nillable || fixed !== undefined) return false;
  const of = type();
  return (
    of.kind === "simple" ||
    (of.kind === "complex" &&
      !of.abstract &&
      of.attributes.every(
        (a) =>
          !a.required || (a.fixed !== undefined && a.refused === undefined),
      ))
  );
}

const isNeeded = (part: Particle): boolean => !mayBeEmpty(part);
const hasFields = (part: Particle): boolean => fieldNames(part).length > 0;

/**
 * The fields of a particle in words, for each of its parts that `which` takes.
 * A choice stays one: its branches are never named as if all were given.
 */
export function inWords(
  part: Particle,
  which: (item: Particle) => boolean = hasFields,
): string[] {
  if (part.kind !== "group") return fieldNames(part);
  if (part.order !== "choice" || part.items.length === 1)
    return part.items.filter(which).flatMap((i) => inWords(i, which));
  const branches = part.items.filter(hasFields).map(branchInWords);
  return branches.length === 0
    ? []
    : [
        `${mayBeEmpty(part) ? "at most one" : "one"} of (${branches.join("; ")})`,
      ];
}

/**
 * A branch of a choice in words. In one of several fields, those that may be
 * left out are marked: the others are what choosing the branch asks for.
 */
export function branchInWords(branch: Particle): string {
  if (fieldNames(branch).length < 2) return inWords(branch).join(" with ");
  const words = (part: Particle, optional: boolean): string[] => {
    if (
      part.kind === "group" &&
      (part.order !== "choice" || part.items.length === 1)
    )
      return part.items
        .filter(hasFields)
        .flatMap((item) => words(item, optional || item.min === 0));
    // A choice that may be empty says so itself.
    const mark = optional && !(part.kind === "group" && mayBeEmpty(part));
    return inWords(part).map((text) => (mark ? `${text} (optional)` : text));
  };
  return words(branch, false).join(" with ");
}

class Writer {
  readonly leftOut: string[] = [];
  readonly noNull: string[] = [];
  readonly asThemselves = new Set<string>();
  /** The types in `$defs`, and the places that refer to each. */
  readonly refs = new Map<TypeModel, Schema[]>();
  readonly defs = new Map<TypeModel, Schema>();
  readonly #shared: ReadonlySet<TypeModel>;
  readonly #names = new Map<TypeModel, string>();
  readonly #docs = new Map<string, string | undefined>();
  #path: string[] = [];
  #length = 0;

  constructor(
    private readonly usability: Usability,
    root: TypeModel,
    private readonly maxDocumentation: number,
  ) {
    // The root is written out, so a type that refers to it is a second use.
    const uses = new Map<TypeModel, number>([[root, 1]]);
    const pending: TypeModel[] = [root];
    const use = (type: TypeModel, name: string) => {
      const count = (uses.get(type) ?? 0) + 1;
      uses.set(type, count);
      if (count === 1) pending.push(type);
      if (!this.#names.has(type)) this.#names.set(type, name);
    };
    const useAttributes = ({ attributes }: ComplexType) => {
      for (const { type, name, field, fixed, refused } of attributes)
        if (
          type !== undefined &&
          field !== undefined &&
          fixed === undefined &&
          refused === undefined
        )
          use(type, name);
    };
    for (let type = pending.pop(); type !== undefined; type = pending.pop()) {
      if (type.kind === "simple" && type.item !== undefined)
        use(type.item, "item");
      if (type.kind !== "complex") continue;
      useAttributes(type);
      if (type.text !== undefined) use(type.text, "value");
      for (const part of elementsOf(this.offered(type.content))) {
        if (part.kind !== "element" || part.field === undefined) continue;
        const inner = part.type();
        // Written in place, without its text; or only as null.
        if (!this.usability.usable(inner)) continue;
        if (part.fixed !== undefined && inner.kind === "complex")
          useAttributes(inner);
        else use(inner, part.name);
      }
    }
    this.#shared = new Set(
      [...uses]
        .filter(
          ([type, count]) =>
            count > 1 &&
            (type.kind === "complex" ||
              (type.kind === "simple" &&
                (type.values ?? type.item?.values) !== undefined)),
        )
        .map(([type]) => type),
    );
  }

  /** A particle without what cannot be given; undefined when nothing is left. */
  offered(part: Particle | undefined, report = false): Particle | undefined {
    if (part === undefined) return undefined;
    // One that can only be null is offered where it must be given.
    const fits =
      part.kind === "element" && part.min === 0
        ? this.usability.usable(part.type())
        : this.usability.fits(part);
    if (!fits) {
      if (report)
        for (const p of elementsOf(part)) {
          const why =
            p.kind === "refused"
              ? p.reason
              : p.kind === "element" && !this.usability.usable(p.type())
                ? this.usability.why(p.type())
                : undefined;
          if (why !== undefined && p.kind !== "group") this.#leave(p.name, why);
        }
      return undefined;
    }
    if (part.kind !== "group") return part;
    const items: Particle[] = [];
    // Where a branch that could be empty is left out, giving nothing is still
    // a way to meet the choice.
    let empty = false;
    for (const item of part.items) {
      const kept = this.offered(item, report);
      if (kept !== undefined) items.push(kept);
      else if (part.order === "choice" && mayBeEmpty(item)) empty = true;
    }
    return { ...part, items, ...(empty && { min: 0 }) };
  }

  /** The WSDL's own text, as long as there is room for. */
  doc(text: string | undefined): string | undefined {
    if (this.maxDocumentation === 0 || text === undefined) return undefined;
    if (!this.#docs.has(text))
      this.#docs.set(text, sanitizeText(text, this.maxDocumentation));
    return this.#docs.get(text);
  }

  /**
   * Count characters the finished schema has, never more than it has, and
   * stop at the limit. A part of the WSDL can be used many times, so a schema
   * must not be made whole before its size is known.
   */
  #count(length: number): void {
    this.#length += length;
    if (this.#length > MAX_SOAP_INPUT_SCHEMA_BYTES) throw new TooLarge();
  }

  /** Keywords as they are, counted. */
  #counted(schema: Schema): Schema {
    this.#count(JSON.stringify(schema).length);
    return schema;
  }

  #property(properties: Schema, field: string, schema: Schema): void {
    this.#count(field.length);
    define(properties, field, schema);
  }

  /**
   * Write the description. It is not cut here: the WSDL's own text was, and
   * the rest is what a value must be, which stands nowhere else. The limit on
   * the whole schema bounds it.
   */
  described(schema: Schema, lines: readonly (string | undefined)[]): Schema {
    const clean = sanitizeText(
      lines.filter((line) => line !== undefined).join("\n"),
      Infinity,
    );
    if (clean === undefined) return schema;
    // One that is written again takes the place of the one before.
    const before = schema["description"];
    this.#count(
      clean.length - (typeof before === "string" ? before.length : 0),
    );
    define(schema, "description", clean);
    return schema;
  }

  /** A field whose only allowed value is the fixed one. */
  #only(type: SimpleType, fixed: string): Schema {
    const value = jsonValue(type, fixed);
    const { type: json } = simpleSchema(type);
    return this.#counted({
      type: json,
      enum: value === undefined ? [] : [value],
    });
  }

  #leave(name: string, why: string): void {
    this.leftOut.push(`${[...this.#path, name].join(".")}: ${why}`);
  }

  /** The keywords of a type, or a reference to it in `$defs`. */
  type(type: TypeModel): Schema {
    if (!this.#shared.has(type)) return this.written(type);
    const reference: Schema = { $ref: "" };
    const known = this.refs.get(type);
    if (known !== undefined) {
      known.push(reference);
      return reference;
    }
    // Known before it is made, so that a recursive type refers to itself.
    this.refs.set(type, [reference]);
    this.defs.set(type, this.written(type));
    return reference;
  }

  /** The keywords of a plain value, with the type of a list's items shared. */
  keywords(type: SimpleType): Schema {
    const schema = simpleSchema(type);
    if (type.item === undefined || !this.#shared.has(type.item))
      return this.#counted(schema);
    delete schema["items"];
    this.#counted(schema)["items"] = this.type(type.item);
    return schema;
  }

  /** `textFixed`: the element fixes the text, so only attributes are given. */
  written(type: TypeModel, textFixed = false): Schema {
    if (type.kind === "simple")
      return this.described(this.keywords(type), [
        this.doc(type.doc),
        ...limitText(type),
      ]);
    if (type.kind === "refused") return {};
    if (this.#path.length > MAX_SOAP_INPUT_SCHEMA_DEPTH) throw new TooDeep();
    if (type.derived && type.name !== undefined)
      this.asThemselves.add(type.name);
    const fields = this.fields(type, textFixed);
    const { properties, required, rules } = fields;
    return this.described(
      withTogether(
        {
          type: "object",
          properties,
          ...(required.length > 0 && { required }),
          additionalProperties: false,
        },
        fields.together,
      ),
      [this.doc(type.doc), ...rules],
    );
  }

  fields(type: ComplexType, textFixed = false) {
    const properties: Schema = {};
    const required: string[] = [];
    const rules: string[] = [];
    const grouped: string[] = [];
    const content = this.offered(type.content, true);
    /** `beside`: other fields of a group that may be left out ask for it. */
    const visit = (part: Particle, needed: boolean, beside = false) => {
      if (part.kind === "refused") return;
      if (part.kind === "element") {
        if (part.field === undefined) return;
        this.#property(properties, part.field, this.element(part));
        if (needed && part.min > 0) required.push(part.field);
        else if (beside && part.min > 0) grouped.push(part.field);
        return;
      }
      const items = part.items.filter(hasFields);
      const inside = needed && part.min > 0;
      if (part.order === "choice" && part.items.length > 1) {
        const branches = items.map(branchInWords);
        rules.push(
          `Give ${inside && !mayBeEmpty(part) ? "exactly" : "at most"} one of: ${branches.join("; ")}.`,
        );
        for (const item of items) visit(item, false);
        return;
      }
      if (!inside) comeTogether(part);
      const asked = items.length > 1 || (beside && part.min > 0);
      for (const item of items) visit(item, inside, !inside && asked);
    };
    /** Fields that come together, where the group may be left out. */
    const comeTogether = (part: Particle) => {
      if (part.kind !== "group" || part.order === "choice") return;
      // With one part, what is said of that part is all there is to say.
      if (part.items.filter(hasFields).length < 2) return;
      const needed = inWords(part, isNeeded);
      if (needed.length > 0)
        rules.push(
          `When any of ${fieldNames(part).join(", ")} is given, ${needed.join(", ")} must be given.`,
        );
    };
    // An element with no field is not shown, but what it leaves out is said.
    for (const part of elementsOf(content)) {
      if (part.kind !== "element" || part.field !== undefined) continue;
      const inner = part.type();
      for (const a of inner.kind === "complex" ? inner.attributes : [])
        if (a.refused !== undefined)
          this.#leave(`${part.name}.${a.name}`, a.refused);
    }
    if (content !== undefined) visit(content, true);
    if (type.text !== undefined && !textFixed) {
      this.#property(properties, "value", this.type(type.text));
      required.push("value");
    }
    for (const attribute of type.attributes) {
      if (attribute.refused !== undefined)
        this.#leave(attribute.name, attribute.refused);
      else if (attribute.field !== undefined && attribute.type !== undefined) {
        this.#property(
          properties,
          attribute.field,
          this.attribute(attribute, attribute.type),
        );
        if (attribute.required) required.push(attribute.field);
      }
    }
    return { properties, required, rules, together: grouped };
  }

  attribute(attribute: AttributePart, type: SimpleType): Schema {
    if (attribute.fixed !== undefined)
      return this.described(this.#only(type, attribute.fixed), [
        this.doc(attribute.doc),
      ]);
    const byDefault =
      attribute.default === undefined
        ? undefined
        : jsonValue(type, attribute.default);
    // A reference is completed in place: its name is written into it last.
    const isShared = this.#shared.has(type);
    const schema = isShared ? this.type(type) : this.keywords(type);
    if (byDefault !== undefined) {
      this.#count(JSON.stringify(byDefault).length);
      define(schema, "default", byDefault);
    }
    return this.described(
      schema,
      isShared
        ? [this.doc(attribute.doc)]
        : [this.doc(attribute.doc ?? type.doc), ...limitText(type)],
    );
  }

  element(part: ElementPart): Schema {
    const type = part.type();
    const usable = this.usability.usable(type);
    if (!usable)
      this.#leave(
        part.name,
        `only null can be given, because ${this.usability.why(type)}`,
      );
    this.#path.push(part.name);
    let schema: Schema;
    if (!usable) schema = { type: "null" };
    else if (part.fixed !== undefined && type.kind !== "refused")
      schema =
        type.kind === "simple"
          ? this.#only(type, part.fixed)
          : this.written(type, type.text !== undefined);
    else {
      schema = this.type(type);
      if (acceptsNil(part)) schema = orNull(schema);
      else if (part.nillable) this.noNull.push(this.#path.join("."));
    }
    if (part.head) this.asThemselves.add(part.name);
    this.#path.pop();
    if (part.max > 1)
      schema = {
        type: "array",
        items: schema,
        ...(part.min > 0 && { minItems: part.min }),
        ...(part.max !== Infinity && { maxItems: part.max }),
      };
    // The words of the place, in front of those of the type.
    const own = schema["description"];
    const doc = this.doc(part.doc);
    return this.described(schema, [
      doc,
      ...part.rules,
      typeof own === "string" && own !== doc ? own : undefined,
    ]);
  }

  /** Name the types in `$defs`, and write each name where it is referred to. */
  definitions(): Schema {
    const types = [...this.defs.keys()].sort((a, b) => orderOf(a) - orderOf(b));
    const wanted = (type: TypeModel) =>
      (
        (type.kind === "refused" ? undefined : type.name) ??
        this.#names.get(type) ??
        "type"
      ).replace(/[^A-Za-z0-9_.-]/g, "_");
    const real = new Set(types.map(wanted));
    const taken = new Set<string>();
    const defs: Schema = {};
    for (const type of types) {
      const base = wanted(type);
      let name = base;
      for (let n = 2; taken.has(name); n++)
        if (!real.has(`${base}${n}`)) name = `${base}${n}`;
      taken.add(name);
      define(defs, name, this.defs.get(type));
      for (const reference of this.refs.get(type) ?? [])
        reference["$ref"] = `#/$defs/${name}`;
    }
    return defs;
  }
}

const orderOf = (type: TypeModel) =>
  type.kind === "refused" ? -1 : type.order;

function depthOf(value: unknown, depth = 0): number {
  if (typeof value !== "object" || value === null) return depth;
  let deepest = depth;
  for (const member of Object.values(value)) {
    deepest = Math.max(deepest, depthOf(member, depth + 1));
    if (deepest > MAX_SOAP_INPUT_SCHEMA_DEPTH) break;
  }
  return deepest;
}

/**
 * The input schema of an operation whose message has the element `body`, or
 * the rule that keeps it from being one. `usability` must have settled the
 * element's type.
 */
export function inputSchemaOf(body: ElementPart, usability: Usability): Input {
  const type = body.type();
  if (!usability.usable(type)) return { rule: usability.why(type) };
  const input = writeInput(body, type, usability, MAX_FIELD_DOCUMENTATION);
  // Long documentation is no reason to refuse an operation.
  return "tooLarge" in input ? writeInput(body, type, usability, 0) : input;
}

type Input =
  | { readonly schema: SoapInputSchema; readonly notes: InputNotes }
  | { readonly rule: string; readonly tooLarge?: true };

function writeInput(
  body: ElementPart,
  type: TypeModel,
  usability: Usability,
  maxDocumentation: number,
): Input {
  const writer = new Writer(usability, type, maxDocumentation);
  let properties: Schema = {};
  let required: string[] = [];
  let lines: (string | undefined)[] = [];
  let grouped: readonly string[] = [];
  let schema: SoapInputSchema;
  try {
    if (type.kind === "complex") {
      const fields = writer.fields(
        type,
        body.fixed !== undefined && type.text !== undefined,
      );
      ({ properties, required, together: grouped } = fields);
      lines = [writer.doc(type.doc), ...body.rules, ...fields.rules];
      if (type.derived && type.name !== undefined)
        writer.asThemselves.add(type.name);
      if (body.nillable && body.fixed === undefined)
        writer.noNull.push(body.name);
    } else if (type.kind === "simple" && body.fixed === undefined) {
      const value = writer.written(type);
      define(properties, "value", body.nillable ? orNull(value) : value);
      required = ["value"];
    }
    const defs = writer.definitions();
    schema = writer.described(
      {
        type: "object",
        properties,
        ...(required.length > 0 && { required }),
        additionalProperties: false,
        ...(Object.keys(defs).length > 0 && {
          $defs: defs as Record<string, JsonSchema>,
        }),
      },
      lines,
    ) as unknown as SoapInputSchema;
    withTogether(schema, grouped);
  } catch (error) {
    if (error instanceof TooDeep) return { rule: tooDeep };
    if (!(error instanceof TooLarge)) throw error;
    return {
      tooLarge: true,
      rule: `its input schema is more than ${MAX_SOAP_INPUT_SCHEMA_BYTES} bytes`,
    };
  }
  if (depthOf(schema) > MAX_SOAP_INPUT_SCHEMA_DEPTH) return { rule: tooDeep };
  const bytes = new TextEncoder().encode(
    canonicalJson(schema, MAX_SOAP_INPUT_SCHEMA_DEPTH),
  ).byteLength;
  if (bytes > MAX_SOAP_INPUT_SCHEMA_BYTES)
    return {
      tooLarge: true,
      rule: `its input schema is ${bytes} bytes, more than ${MAX_SOAP_INPUT_SCHEMA_BYTES}`,
    };
  return {
    schema,
    notes: {
      leftOut: [...new Set(writer.leftOut)],
      noNull: [...new Set(writer.noNull)],
      asThemselves: [...writer.asThemselves].sort(),
      withoutDocumentation: maxDocumentation === 0,
    },
  };
}

const tooDeep = `its input schema is nested more than ${MAX_SOAP_INPUT_SCHEMA_DEPTH} levels deep`;

/** What a type or an element says itself, and the types it refers to, in order. */
interface Shape {
  readonly text: string;
  readonly types: readonly TypeModel[];
}

/**
 * How often types are told apart by the types they refer to. Those of a real
 * service need a few rounds; a file made for it could need one for each type.
 */
const MAX_ROUNDS = 100;

/**
 * What an element is, as a hash that is equal for two elements that mean the
 * same: names, namespaces, order, occurrence and limits, without the words
 * and without the names of types. For `refresh`. One for a whole WSDL, so
 * that what its types share is read once.
 */
export class Shapes {
  readonly #texts = new Map<string, string>();
  readonly #lists = new Map<readonly string[], string>();
  readonly #patterns = new Map<SimpleType["patterns"], string>();
  /** Types that mean the same have the same number, whatever their names. */
  readonly #same: ReadonlyMap<TypeModel, number>;

  /** `bodies`: every element that will be asked for. */
  constructor(bodies: readonly ElementPart[]) {
    this.#same = this.#equalTypes(bodies.map((body) => body.type()));
  }

  /** Undefined for an element with too many parts to compare. */
  of(body: ElementPart): string | undefined {
    const hash = createHash("sha256");
    const numbers = new Map<TypeModel | number, number>();
    const pending: TypeModel[] = [];
    const numberOf = (type: TypeModel): number => {
      const key = this.#same.get(type) ?? type;
      const known = numbers.get(key);
      if (known !== undefined) return known;
      numbers.set(key, numbers.size);
      pending.push(type);
      return numbers.size - 1;
    };
    let length = 0;
    const add = ({ text, types }: Shape): boolean => {
      length += text.length;
      hash.update(text).update(`${types.map(numberOf).join()}\n`);
      return length <= MAX_SHAPE_LENGTH;
    };
    if (!add(this.#element(body))) return undefined;
    for (let i = 0; i < pending.length; i++) {
      const type = pending[i];
      if (type !== undefined && !add(this.#type(type))) return undefined;
    }
    return hash.digest("hex");
  }

  /**
   * Which types are equal. They start as equal when they say the same, and
   * are told apart by the types they refer to until nothing changes, so types
   * that hold one another are compared too. Empty when that would take too
   * long: then each type is only equal to itself.
   */
  #equalTypes(roots: readonly TypeModel[]): Map<TypeModel, number> {
    const numbered = <K>(keys: ReadonlyMap<TypeModel, K>) => {
      const numbers = new Map<K, number>();
      const out = new Map<TypeModel, number>();
      for (const [type, key] of keys) {
        const number = numbers.get(key) ?? numbers.size;
        numbers.set(key, number);
        out.set(type, number);
      }
      return { out, count: numbers.size };
    };
    const texts = new Map<TypeModel, string>();
    const inner = new Map<TypeModel, readonly TypeModel[]>();
    let length = 0;
    const found = new Set(roots);
    for (const type of found) {
      const { text, types } = this.#type(type);
      length += text.length;
      if (length > MAX_SHAPE_LENGTH) return new Map();
      texts.set(type, text);
      inner.set(type, types);
      for (const other of types) found.add(other);
    }
    let now = numbered(texts);
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const { out } = now;
      const next = numbered(
        new Map(
          [...inner].map(([type, types]) => [
            type,
            [type, ...types].map((t) => out.get(t)).join(),
          ]),
        ),
      );
      if (next.count === now.count) return out;
      now = next;
    }
    return new Map();
  }

  /** A text, or the hash of a long one: a file can use one many times. */
  #text(text: string | undefined): string | null {
    if (text === undefined) return null;
    if (text.length <= 64) return text;
    const known = this.#texts.get(text);
    if (known !== undefined) return known;
    const made = sha256(text);
    this.#texts.set(text, made);
    return made;
  }

  /**
   * The same for a list, which types made from one another share. The order
   * says nothing in any of them: values, patterns that all hold, and rules.
   */
  #list(list: readonly string[] | undefined): string | null {
    if (list === undefined) return null;
    const known = this.#lists.get(list);
    if (known !== undefined) return known;
    const hash = createHash("sha256");
    for (const text of [...new Set(list)].sort())
      hash.update(JSON.stringify(text)).update("\n");
    const made = list.length === 0 ? "" : `sha256:${hash.digest("hex")}`;
    this.#lists.set(list, made);
    return made;
  }

  /** The same for patterns, where each step has alternatives in any order. */
  #steps(patterns: SimpleType["patterns"]): string | null {
    const known = this.#patterns.get(patterns);
    if (known !== undefined) return known;
    const made =
      this.#list(
        patterns.map((step) => JSON.stringify([...new Set(step)].sort())),
      ) ?? "";
    this.#patterns.set(patterns, made);
    return made;
  }

  #element(part: ElementPart): Shape {
    const types: TypeModel[] = [];
    return { text: JSON.stringify(this.#particle(part, types)), types };
  }

  /** `types` gets the type of each element, in the order of the shape. */
  #particle(part: Particle, types: TypeModel[]): unknown {
    const occurs = [part.min, part.max === Infinity ? -1 : part.max];
    if (part.kind === "group")
      return [
        part.order,
        ...occurs,
        inOrder(part).map((item) => this.#particle(item, types)),
      ];
    if (part.kind === "refused")
      return [
        "refused",
        this.#text(part.name),
        this.#text(part.reason),
        ...occurs,
      ];
    types.push(part.type());
    return [
      this.#text(part.name),
      this.#text(part.ns),
      ...occurs,
      part.nillable,
      this.#text(part.fixed),
      this.#text(part.default),
      this.#list(part.rules),
      this.#list(part.constraints),
    ];
  }

  #simple(type: SimpleType): unknown {
    return [
      type.builtin,
      type.collapse,
      type.replace === true,
      Object.entries(type.facets)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, limit]: [string, string | number]) => [
          name,
          typeof limit === "string" ? this.#text(limit) : limit,
        ]),
      this.#steps(type.patterns),
      this.#list(type.values),
      type.item === undefined ? null : this.#simple(type.item),
    ];
  }

  #type(type: TypeModel): Shape {
    const types: TypeModel[] = [];
    return { text: JSON.stringify(this.#typeShape(type, types)), types };
  }

  #typeShape(type: TypeModel, types: TypeModel[]): unknown {
    if (type.kind === "refused") return ["refused", this.#text(type.reason)];
    if (type.kind === "simple") return this.#simple(type);
    return [
      type.abstract,
      type.content === undefined ? null : this.#particle(type.content, types),
      type.text === undefined ? null : this.#simple(type.text),
      [...type.attributes]
        .sort(byName)
        .map((a) => [
          this.#text(a.name),
          this.#text(a.ns),
          a.required,
          this.#text(a.fixed),
          this.#text(a.default),
          this.#text(a.refused),
          a.type === undefined ? null : this.#simple(a.type),
        ]),
    ];
  }
}

const byName = (
  a: { readonly name: string; readonly ns?: string },
  b: { readonly name: string; readonly ns?: string },
) => byText(a.name, b.name) || byText(a.ns ?? "", b.ns ?? "");

/** The parts of a group. An `xs:all` can be given in any order. */
const inOrder = ({ order, items }: GroupPart): readonly Particle[] =>
  order === "all"
    ? [...items].sort((a, b) =>
        a.kind === "group" || b.kind === "group" ? 0 : byName(a, b),
      )
    : items;

const sha256 = (text: string) =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

/**
 * The fields that must be given, by their path from the input; `[]` after a
 * list. A field under one that may be left out counts too: it must be given
 * when that one is. So does one that must be given with others of its group.
 */
export function requiredPaths(schema: SoapInputSchema): Set<string> {
  const paths = new Set<string>();
  const defs = (schema.$defs ?? {}) as Record<string, unknown>;
  // Types that hold one another in many ways have more paths than is of use.
  let steps = 100_000;
  const visit = (value: unknown, path: string, open: readonly string[]) => {
    if (typeof value !== "object" || value === null || --steps < 0) return;
    const node = value as Schema;
    if (typeof node["$ref"] === "string") {
      const name = node["$ref"].slice("#/$defs/".length);
      if (!open.includes(name)) visit(defs[name], path, [...open, name]);
    }
    for (const branch of Array.isArray(node["anyOf"]) ? node["anyOf"] : [])
      visit(branch, path, open);
    if (node["items"] !== undefined) visit(node["items"], `${path}[]`, open);
    const at = (name: string) => (path === "" ? name : `${path}.${name}`);
    for (const name of [
      ...((node["required"] as string[] | undefined) ?? []),
      ...(together.get(node) ?? []),
    ])
      paths.add(at(name));
    for (const [name, member] of Object.entries(
      (node["properties"] as Schema | undefined) ?? {},
    ))
      visit(member, at(name), open);
  };
  visit(schema, "", []);
  return paths;
}
