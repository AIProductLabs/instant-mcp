// What an answer can hold, from the schemas (specs/303-soap-calls): which of
// its elements may repeat, so that a list of one is still a list, and which
// paths of a `response` section can match. It looks further than the input
// does: also at types and elements the input has no form for, since a service
// can send what an agent cannot.
import type { PathStep } from "../response/index.js";
import {
  ANY_ATTRIBUTE,
  ANY_ELEMENT,
  type ElementPart,
  type Particle,
  type TypeModel,
} from "./schemas.js";

interface Child {
  /** It may repeat, in at least one of the types that can stand there. */
  repeats: boolean;
  readonly types: Set<TypeModel>;
}

/** What one type, or any type made from it, can hold. */
interface Contents {
  readonly children: Map<string, Child>;
  readonly attributes: Set<string>;
  /** Something in it is not described: `any`, or a type that is not known. */
  open: boolean;
  /** It has plain text. */
  text: boolean;
  /** One of the types has elements, or nothing at all. */
  fields: boolean;
}

const known = new WeakMap<TypeModel, Contents>();

/** The elements of one type. A name it has twice counts as one that repeats. */
class Collector {
  readonly children = new Map<string, Child>();
  open = false;
  // Groups are shared, and one can use another many times. Each is walked at
  // most twice: the second time everything in it repeats.
  readonly #seen = new Map<unknown, boolean>();

  #enter(key: unknown, many: boolean): boolean | undefined {
    const before = this.#seen.get(key);
    if (before === true) return undefined;
    const now = many || before === false;
    this.#seen.set(key, now);
    return now;
  }

  walk(part: Particle, within = false): void {
    const many = within || part.max > 1;
    if (part.kind === "group") {
      const inside = this.#enter(part.items, many);
      if (inside === undefined) return;
      for (const item of part.items) this.walk(item, inside);
      return;
    }
    if (part.kind === "refused" && part.name === ANY_ELEMENT) this.open = true;
    else {
      const child = this.children.get(part.name);
      const types = child?.types ?? new Set<TypeModel>();
      if (part.kind === "element") types.add(part.type());
      this.children.set(part.name, {
        repeats: many || child !== undefined,
        types,
      });
    }
    if (part.instead === undefined) return;
    const inside = this.#enter(part.instead, many);
    if (inside !== undefined)
      for (const other of part.instead()) this.walk(other, inside);
  }
}

function contentsOf(root: TypeModel): Contents {
  const made = known.get(root);
  if (made !== undefined) return made;
  const contents: Contents = {
    children: new Map(),
    attributes: new Set(),
    open: false,
    text: false,
    fields: false,
  };
  const seen = new Set([root]);
  for (const type of seen) {
    if (type.kind === "simple") {
      contents.text = true;
      continue;
    }
    for (const other of type.derivations?.() ?? []) seen.add(other);
    const collector = new Collector();
    if (type.kind === "complex") {
      const { content, attributes } = type.raw;
      if (type.text === undefined) contents.fields = true;
      else contents.text = true;
      if (content !== undefined) collector.walk(content);
      for (const { name } of attributes)
        if (name === ANY_ATTRIBUTE) contents.open = true;
        else contents.attributes.add(name);
    } else {
      contents.open = true;
      contents.fields = true;
      // What it extends is part of it, however far up.
      const bases = new Set<TypeModel>([type]);
      for (const at of bases) {
        const inside =
          at.kind === "refused"
            ? at.inside?.()
            : at.kind === "complex"
              ? { content: at.raw.content }
              : undefined;
        if (inside?.content !== undefined) collector.walk(inside.content);
        if (inside !== undefined && "base" in inside && inside.base)
          bases.add(inside.base);
      }
    }
    contents.open ||= collector.open;
    for (const [name, { repeats, types }] of collector.children) {
      const child = contents.children.get(name);
      if (child === undefined)
        contents.children.set(name, { repeats, types: new Set(types) });
      else {
        child.repeats ||= repeats;
        for (const t of types) child.types.add(t);
      }
    }
  }
  known.set(root, contents);
  return contents;
}

/** A place in an answer: every type an element there can have. */
export class AnswerPlace {
  readonly #types: ReadonlySet<TypeModel>;
  readonly #children = new Map<string, AnswerPlace>();

  constructor(types: ReadonlySet<TypeModel>) {
    this.#types = types;
  }

  static of(answer: ElementPart): AnswerPlace {
    return new AnswerPlace(new Set([answer.type()]));
  }

  /** Whether the child of this name is a list, also when there is one. */
  repeats(name: string): boolean {
    for (const type of this.#types)
      if (contentsOf(type).children.get(name)?.repeats === true) return true;
    return false;
  }

  /** The place of the child of this name. Of an unknown one nothing is known. */
  child(name: string): AnswerPlace {
    const made = this.#children.get(name);
    if (made !== undefined) return made;
    const types = new Set<TypeModel>();
    for (const type of this.#types)
      for (const t of contentsOf(type).children.get(name)?.types ?? [])
        types.add(t);
    const place = new AnswerPlace(types);
    // Names the schemas do not have are the service's, and without number.
    if (types.size > 0) this.#children.set(name, place);
    return place;
  }

  hasChild(name: string): boolean {
    return [...this.#types].some((t) => contentsOf(t).children.has(name));
  }

  hasAttribute(name: string): boolean {
    return [...this.#types].some((t) => contentsOf(t).attributes.has(name));
  }

  /** Something here is not described, so nothing can be said to be missing. */
  get open(): boolean {
    return (
      this.#types.size === 0 ||
      [...this.#types].some((type) => contentsOf(type).open)
    );
  }

  /** It can have elements, or is known to be empty. */
  get hasFields(): boolean {
    return [...this.#types].some((type) => contentsOf(type).fields);
  }

  get hasText(): boolean {
    return [...this.#types].some((type) => contentsOf(type).text);
  }
}

/** Attributes any element of an answer can have (XML Schema Part 1, 2.6). */
const ALWAYS = ["type", "nil", "schemaLocation", "noNamespaceSchemaLocation"];

/**
 * Whether a path of a `response` section can match something in the result.
 * False only when the schemas are known all along the path and have nothing
 * there.
 */
export function canMatch(
  answer: ElementPart,
  steps: readonly PathStep[],
): boolean {
  let place = AnswerPlace.of(answer);
  let isList = false;
  for (const [index, step] of steps.entries()) {
    if (step.kind === "elements") {
      if (!isList) return place.open;
      isList = false;
      continue;
    }
    if (isList) return false;
    const { key } = step;
    // The result is an object also when the element holds a plain value.
    if (index === 0 && key === "value" && (place.hasText || answer.nillable))
      return steps.length === 1;
    if (key.startsWith("@")) {
      const name = key.slice(1);
      return place.open || place.hasAttribute(name) || ALWAYS.includes(name);
    }
    if (key === "#text") return place.open || place.hasText;
    if (!place.hasChild(key)) return place.open;
    isList = place.repeats(key);
    place = place.child(key);
  }
  return true;
}
