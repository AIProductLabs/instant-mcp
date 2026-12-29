// Schemas that contain themselves (specs/310-recursive-schemas). Which
// references lead back to themselves is found before anything is inlined, so
// that such a schema is written once, in `$defs`, and referred to.

import { isDeepStrictEqual } from "node:util";
import {
  isObject,
  mapSchemaChildren,
  resolvePointer,
  schemaChildren,
  UnsupportedConstructError,
  type Json,
  type JsonObject,
} from "./refs.js";
import type { JsonSchema } from "./types.js";

type Next = (node: JsonObject) => Iterable<JsonObject>;

/**
 * Which nodes of a graph can be reached from themselves: Tarjan's strongly
 * connected components. It keeps its own stack, visits every node once
 * however often it is asked, and so always ends.
 */
class Cycles {
  private readonly order = new Map<JsonObject, number>();
  private readonly low = new Map<JsonObject, number>();
  private readonly open: JsonObject[] = [];
  private readonly isOpen = new Set<JsonObject>();
  private readonly found = new Set<JsonObject>();

  constructor(private readonly next: Next) {}

  has(node: JsonObject): boolean {
    if (!this.order.has(node)) this.search(node);
    return this.found.has(node);
  }

  private enter(node: JsonObject) {
    this.order.set(node, this.order.size);
    this.low.set(node, this.order.size - 1);
    this.open.push(node);
    this.isOpen.add(node);
    return { node, rest: this.next(node)[Symbol.iterator]() };
  }

  private lower(node: JsonObject, value: number | undefined): void {
    if (value !== undefined && value < (this.low.get(node) ?? 0))
      this.low.set(node, value);
  }

  private search(start: JsonObject): void {
    const path = [this.enter(start)];
    for (let top = path.at(-1); top !== undefined; top = path.at(-1)) {
      const { node } = top;
      const step = top.rest.next();
      if (step.done !== true) {
        const target = step.value;
        if (target === node) this.found.add(node);
        if (!this.order.has(target)) path.push(this.enter(target));
        else if (this.isOpen.has(target))
          this.lower(node, this.order.get(target));
        continue;
      }
      path.pop();
      const parent = path.at(-1);
      if (parent !== undefined) this.lower(parent.node, this.low.get(node));
      if (this.low.get(node) !== this.order.get(node)) continue;
      const group = this.open.splice(this.open.lastIndexOf(node));
      for (const member of group) {
        this.isOpen.delete(member);
        if (group.length > 1) this.found.add(member);
      }
    }
  }
}

interface Targets {
  readonly all: ReadonlySet<JsonObject>;
  /** Those that apply to the same value, not to one inside it. */
  readonly samePlace: ReadonlySet<JsonObject>;
}

/** What the references of one document lead to, read as they are needed. */
export class ReferenceGraph {
  private readonly targets = new Map<JsonObject, Targets>();
  private readonly cycles = new Cycles((node) => this.targetsOf(node).all);
  private readonly loops = new Cycles((node) => this.targetsOf(node).samePlace);

  constructor(
    private readonly root: Json,
    private readonly openapi30: boolean,
    private readonly maxDepth: number,
  ) {}

  /** True for a schema that contains itself. */
  isRecursive(target: JsonObject): boolean {
    return this.cycles.has(target);
  }

  /**
   * True for a schema that applies itself to the same value again, such as
   * `A: { allOf: [A] }`. It describes nothing, and checking a value against
   * it would never end.
   */
  isEndless(target: JsonObject): boolean {
    return this.loops.has(target);
  }

  private targetsOf(node: JsonObject): Targets {
    let found = this.targets.get(node);
    if (found === undefined) {
      found = this.read(node);
      this.targets.set(node, found);
    }
    return found;
  }

  private read(node: JsonObject): Targets {
    const all = new Set<JsonObject>();
    const samePlace = new Set<JsonObject>();
    const pending = [{ value: node as Json, same: true, depth: 0 }];
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      const { value, same, depth } = at;
      // Deeper than this, inlining refuses the schema.
      if (!isObject(value) || depth > this.maxDepth) continue;
      const ref = value["$ref"];
      if (typeof ref === "string") {
        const target = this.resolve(ref);
        if (target !== undefined) {
          all.add(target);
          if (same) samePlace.add(target);
        }
        // OpenAPI 3.0: siblings of $ref are ignored.
        if (this.openapi30) continue;
      }
      for (const child of schemaChildren(value))
        pending.push({
          value: child.schema,
          same: same && child.samePlace,
          depth: depth + 1,
        });
    }
    return { all, samePlace };
  }

  /** Inlining reports a reference that leads nowhere, if it gets there. */
  private resolve(ref: string): JsonObject | undefined {
    try {
      const target = resolvePointer(this.root, ref);
      return isObject(target) ? target : undefined;
    } catch (error) {
      if (error instanceof UnsupportedConstructError) return undefined;
      throw error;
    }
  }
}

const MAX_NAME_LENGTH = 64;

/**
 * The names in `$defs`, one for each schema of the document. They are shared
 * by all schemas of one operation, which end up in one input schema.
 */
export class DefinitionNames {
  private readonly names = new Map<JsonObject, string>();
  private readonly taken = new Set<string>();

  /**
   * The last part of the reference, in characters that every reader of a
   * `$ref` takes as they are.
   */
  nameOf(target: JsonObject, ref: string): string {
    let name = this.names.get(target);
    if (name === undefined) {
      const base =
        ref
          .slice(ref.lastIndexOf("/") + 1)
          .replace(/[^A-Za-z0-9_-]/g, "_")
          .replace(/^_+/, "")
          .slice(0, MAX_NAME_LENGTH) || "Schema";
      name = base;
      for (let n = 2; this.taken.has(name); n++) name = `${base}_${n}`;
      this.taken.add(name);
      this.names.set(target, name);
    }
    return name;
  }
}

const PREFIX = "#/$defs/";

export function definitionRef(name: string): string {
  return `${PREFIX}${name}`;
}

/** The definition an inlined schema refers to, if it is only a reference. */
export function definitionOf(
  schema: unknown,
  definitions: unknown,
): JsonSchema | undefined {
  if (!isObject(schema) || !isObject(definitions)) return undefined;
  const ref = schema["$ref"];
  if (typeof ref !== "string" || !ref.startsWith(PREFIX)) return undefined;
  const name = ref.slice(PREFIX.length);
  return Object.hasOwn(definitions, name)
    ? (definitions[name] as JsonSchema)
    : undefined;
}

/** The definitions a schema reaches, by name; `rest` is all but its `$defs`. */
function reachedFrom(rest: Json, $defs: Json): Map<string, JsonSchema> {
  const reached = new Map<string, JsonSchema>();
  const pending: Json[] = [rest];
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    if (!isObject(at)) continue;
    const definition = definitionOf(at, $defs);
    if (definition !== undefined) {
      const name = (at["$ref"] as string).slice(PREFIX.length);
      if (!reached.has(name)) {
        reached.set(name, definition);
        pending.push(definition as Json);
      }
    }
    for (const child of schemaChildren(at)) pending.push(child.schema);
  }
  return reached;
}

/** The same schema, whose references use the new names. */
function withNames(schema: Json, names: ReadonlyMap<string, string>): Json {
  if (!isObject(schema)) return schema;
  const out = mapSchemaChildren(schema, (child) => withNames(child, names));
  const ref = schema["$ref"];
  const name =
    typeof ref === "string" && ref.startsWith(PREFIX)
      ? names.get(ref.slice(PREFIX.length))
      : undefined;
  return name === undefined ? out : { ...out, $ref: definitionRef(name) };
}

/**
 * Moves the definitions of the arguments' schemas to where their references
 * look for them: the root of the input schema. A definition nothing refers
 * to is left out. An argument without a reference is returned as it is, also
 * when it has a `$defs` that the description wrote.
 *
 * Arguments share a definition only when it says the same for both. It does
 * not when it requires a `readOnly` property: a body need not have it (see
 * requestSchema), a parameter must. The later argument's definitions then get
 * names of their own, all of them, since they can refer to each other.
 */
export function hoistDefinitions(
  entries: readonly (readonly [string, JsonSchema])[],
): {
  readonly entries: readonly (readonly [string, JsonSchema])[];
  readonly $defs?: Readonly<Record<string, JsonSchema>>;
} {
  const found = new Map<string, JsonSchema>();
  const taken = new Set(
    entries.flatMap(([, schema]) =>
      isObject(schema) && isObject(schema["$defs"])
        ? Object.keys(schema["$defs"])
        : [],
    ),
  );
  const moved = entries.map(([argument, schema]) => {
    if (!isObject(schema) || !isObject(schema["$defs"]))
      return [argument, schema] as const;
    const { $defs, ...rest } = schema;
    const reached = reachedFrom(rest, $defs);
    if (reached.size === 0) return [argument, schema] as const;
    const names = new Map<string, string>();
    if (
      [...reached].some(
        ([name, definition]) =>
          found.has(name) && !isDeepStrictEqual(found.get(name), definition),
      )
    )
      for (const base of reached.keys()) {
        let name = base;
        for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
        taken.add(name);
        names.set(base, name);
      }
    for (const [name, definition] of reached)
      found.set(
        names.get(name) ?? name,
        names.size === 0
          ? definition
          : (withNames(definition as Json, names) as JsonSchema),
      );
    return [
      argument,
      (names.size === 0 ? rest : withNames(rest, names)) as JsonSchema,
    ] as const;
  });
  return {
    entries: moved,
    ...(found.size > 0 && { $defs: Object.fromEntries(found) }),
  };
}
