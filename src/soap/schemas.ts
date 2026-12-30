// The XML schemas of a WSDL as a small model (specs/271-soap-wsdl, "From XSD
// to the tool's input"): what a type holds, in what order, how often and in
// which namespace. Whatever has no safe form is a refused part, with the name
// of the construct: nothing is guessed. A type is made once, when something
// first refers to it, and referred to from then on.
import { hasUnsafeNameChars, quote } from "../openapi/sanitize.js";
import {
  displayAddress,
  resolveLocation,
  schemaReference,
  WSDL2_NS,
  WSDL_NS,
  XSD_NS,
} from "./files.js";
import {
  builtinType,
  jsonValue,
  listOf,
  narrowed as narrowedLimits,
  restrict,
  type SimpleType,
} from "./simple.js";
import { WsdlError, type WsdlFiles } from "./snapshot.js";
import {
  childOf,
  childrenOf,
  keyOf,
  parseTree,
  resolveQName,
  sameTree,
  XmlTreeError,
  type QName,
  type XmlNode,
} from "./tree.js";

/** Most elements, and most attributes, one type may have with all it includes. */
const MAX_PARTS = 10_000;
/** Longest chain of types and groups made from one another. */
const MAX_CHAIN = 64;
const tooLong = `it is more than ${MAX_CHAIN} types and groups made from one another`;

export interface Occurs {
  readonly min: number;
  /** `Infinity` for `unbounded`. */
  readonly max: number;
}

export interface ElementPart extends Occurs {
  readonly kind: "element";
  readonly name: string;
  /** "" when the name is not qualified. */
  readonly ns: string;
  /** The field of the input. Absent when there is nothing to decide. */
  readonly field?: string;
  readonly nillable: boolean;
  readonly fixed?: string;
  /** What an empty element stands for. Not one that is left out. */
  readonly default?: string;
  readonly doc?: string;
  /** Rules of the schema that nothing checks. */
  readonly rules: readonly string[];
  /** What those rules say, with names in place of prefixes. For `refresh`. */
  readonly constraints: readonly string[];
  /** The head of a substitution group, which is offered as itself. */
  readonly head: boolean;
  /** What an answer can have in its place: the members of its group. */
  readonly instead?: () => readonly Particle[];
  readonly type: () => TypeModel;
}

export interface GroupPart extends Occurs {
  readonly kind: "group";
  readonly order: "sequence" | "all" | "choice";
  readonly items: readonly Particle[];
}

/** A part with no safe form in the input. */
export interface RefusedPart extends Occurs {
  readonly kind: "refused";
  /** What it is called in a message. */
  readonly name: string;
  readonly reason: string;
  /**
   * What an answer can have there, when that is known: the parts of a group
   * the input has no form for, or the members of an abstract element's group.
   */
  readonly instead?: () => readonly Particle[];
}

export type Particle = ElementPart | GroupPart | RefusedPart;

export interface AttributePart {
  readonly name: string;
  readonly ns: string;
  readonly field?: string;
  readonly required: boolean;
  readonly fixed?: string;
  readonly default?: string;
  readonly doc?: string;
  readonly type?: SimpleType;
  /** Set for an attribute that cannot be offered. */
  readonly refused?: string;
}

interface Content {
  readonly content?: Particle | undefined;
  readonly attributes: readonly AttributePart[];
}

export interface ComplexType extends Content {
  readonly kind: "complex";
  readonly order: number;
  readonly name?: string;
  readonly doc?: string;
  readonly abstract: boolean;
  /** Another type of the files is made from it. */
  readonly derived: boolean;
  /** The types made from it directly. An answer can have one in its place. */
  readonly derivations: () => readonly TypeModel[];
  /** The text beside the attributes: the field `value`. */
  readonly text?: SimpleType;
  /** As written, before fields are named: what a type made from it starts from. */
  readonly raw: Content;
}

export interface RefusedType {
  readonly kind: "refused";
  readonly reason: string;
  /** What the files say it holds all the same. Only an answer is read by it. */
  readonly inside?: () => {
    readonly content?: Particle | undefined;
    /** The type it extends. */
    readonly base?: TypeModel;
  };
  readonly derivations?: () => readonly TypeModel[];
}

export type TypeModel = SimpleType | ComplexType | RefusedType;

const refusedType = (reason: string): RefusedType => ({
  kind: "refused",
  reason,
});

/** The schema an element stands in. */
interface SchemaDoc {
  readonly root: XmlNode;
  readonly ns: string;
  readonly elementsQualified: boolean;
  readonly attributesQualified: boolean;
}

/**
 * What was made of a node in a schema. A file without a namespace takes that
 * of each schema that includes it, so one node can stand for several things.
 */
class Made<T> {
  readonly #schemas = new Map<SchemaDoc, Map<XmlNode, T>>();

  get(doc: SchemaDoc, node: XmlNode): T | undefined {
    return this.#schemas.get(doc)?.get(node);
  }

  set(doc: SchemaDoc, node: XmlNode, value: T): void {
    const nodes = this.#schemas.get(doc);
    if (nodes === undefined) this.#schemas.set(doc, new Map([[node, value]]));
    else nodes.set(node, value);
  }

  delete(doc: SchemaDoc, node: XmlNode): void {
    this.#schemas.get(doc)?.delete(node);
  }
}

/** Whether the same words mean the same in two schemas of one namespace. */
const sameContext = (a: SchemaDoc, b: SchemaDoc): boolean =>
  a.elementsQualified === b.elementsQualified &&
  a.attributesQualified === b.attributesQualified &&
  a.root.attributes.has("targetNamespace") ===
    b.root.attributes.has("targetNamespace");

interface Declared {
  readonly node: XmlNode;
  readonly doc: SchemaDoc;
  readonly order: number;
  /** Why the name cannot be used, whatever refers to it. */
  readonly refused?: string;
}

const TABLES = {
  element: "element",
  complexType: "type",
  simpleType: "type",
  group: "group",
  attribute: "attribute",
  attributeGroup: "attributeGroup",
} as const;
type Table = (typeof TABLES)[keyof typeof TABLES];

const NCNAME = /^[\p{L}_][\p{L}\p{N}\p{M}._\-\u00B7]*$/u;

/** A name XML can carry, with nothing in it that hides. */
export const isName = (name: string): boolean =>
  NCNAME.test(name) && !hasUnsafeNameChars(name);

const XML_NAMESPACE = "http://www.w3.org/XML/1998/namespace";
const ANY_TYPE = keyOf({ ns: XSD_NS, local: "anyType" });

function documentation(node: XmlNode): string | undefined {
  const text = childrenOf(node, XSD_NS, "annotation")
    .flatMap((a) => childrenOf(a, XSD_NS, "documentation"))
    .map((d) => d.text.trim())
    .filter((t) => t !== "")
    .join("\n");
  return text === "" ? undefined : text;
}

const isTrue = (value: string | undefined) =>
  value !== undefined && /^\s*(?:true|1)\s*$/.test(value);

function occursOf(node: XmlNode): Occurs | undefined {
  const read = (value: string | undefined) =>
    value === undefined
      ? 1
      : /^\s*\+?\d{1,15}\s*$/.test(value)
        ? Number(value)
        : NaN;
  const min = read(node.attributes.get("minOccurs"));
  const max =
    node.attributes.get("maxOccurs")?.trim() === "unbounded"
      ? Infinity
      : read(node.attributes.get("maxOccurs"));
  return min <= max ? { min, max } : undefined;
}

/** A name an attribute holds, with its namespace in place of the prefix. */
function nameIn(node: XmlNode, value: string): string {
  const name = resolveQName(node, value);
  return name === undefined ? value : keyOf(name);
}

/** An XPath of a rule, the same for every way to write its names. */
const pathIn = (node: XmlNode): string =>
  (node.attributes.get("xpath") ?? "")
    .split(/([\s/|@]+)/)
    .map((part) => {
      const step = part
        .replace(/\s+/g, "")
        .replace(/^child::/, "")
        .replace(/^attribute::/, "@");
      const at = step.startsWith("@") ? "@" : "";
      const name = step.slice(at.length);
      // Without a prefix a name in an XPath has no namespace.
      return name.includes(":") ? at + nameIn(node, name) : step;
    })
    .join("");

/** What an `xs:key`, `xs:keyref` or `xs:unique` says. */
function constraintOf(node: XmlNode): string {
  const refer = node.attributes.get("refer");
  const paths = (local: string) => childrenOf(node, XSD_NS, local).map(pathIn);
  return JSON.stringify([
    node.local,
    refer === undefined ? null : nameIn(node, refer),
    paths("selector"),
    paths("field"),
  ]);
}

/** How many elements and groups a particle has, each counted where it is used. */
const sizes = new WeakMap<Particle, number>();
function sizeOf(part: Particle): number {
  if (part.kind !== "group") return 1;
  let size = sizes.get(part);
  if (size === undefined) {
    size = part.items.reduce((sum, item) => sum + sizeOf(item), 1);
    sizes.set(part, size);
  }
  return size;
}

export const elementsOf = (part: Particle | undefined): Particle[] =>
  part === undefined
    ? []
    : part.kind === "group"
      ? part.items.flatMap(elementsOf)
      : [part];

export class Schemas {
  /** The `definitions` of the WSDL and of those it imports, the WSDL first. */
  readonly definitions: XmlNode[] = [];
  readonly #trees = new Map<string, { root: XmlNode; base: string }>();
  readonly #missing: ReadonlyMap<string, string>;
  /** Why the types of a namespace may be unknown: a file that was not read. */
  readonly #gaps = new Map<string, string>();
  readonly #visited = new Set<string>();
  readonly #tables: Readonly<Record<Table, Map<string, Declared>>> = {
    element: new Map(),
    type: new Map(),
    group: new Map(),
    attribute: new Map(),
    attributeGroup: new Map(),
  };
  /** By the name of a type, the types made from it. */
  readonly #bases = new Map<string, Map<string, QName>>();
  /** By the name of an element, those that can stand in its place. */
  readonly #heads = new Map<string, Map<string, QName>>();
  readonly #types = new Made<TypeModel | "open">();
  readonly #groups = new Made<Particle | "open">();
  readonly #attributeGroups = new Made<readonly AttributePart[] | "open">();
  readonly #elements = new Made<ElementPart | RefusedPart>();
  #order = 0;
  #chain = 0;

  /** Throws `WsdlError` when the first file is not a WSDL 1.1. */
  constructor(files: WsdlFiles) {
    this.#missing = new Map(files.missing.map((m) => [m.address, m.reason]));
    for (const { address, base, text } of files.files) {
      try {
        this.#trees.set(address, {
          root: parseTree(text),
          base: base ?? address,
        });
      } catch (error) {
        if (!(error instanceof XmlTreeError)) throw error;
        throw new WsdlError(`${displayAddress(address)}: ${error.message}`);
      }
    }
    const first = files.files[0];
    const wsdl = this.#trees.get(first?.address ?? "");
    if (first === undefined || wsdl === undefined)
      throw new WsdlError("it holds no file");
    const { root, base } = wsdl;
    if (root.ns === WSDL2_NS)
      throw new WsdlError(
        "it is a WSDL 2.0 file, which is not supported; a WSDL 1.1 file is needed",
      );
    if (root.ns !== WSDL_NS || root.local !== "definitions")
      throw new WsdlError(
        "it is not a WSDL 1.1 file: its root element is not wsdl:definitions",
      );
    this.#visited.add(first.address);
    this.#readDefinitions(root, base);
  }

  #file(
    base: string,
    location: string,
    bases: readonly string[],
  ): { address: string; root: XmlNode; base: string } | { why: string } {
    const resolved = resolveLocation(base, location, bases);
    const { address } = resolved;
    const found = this.#trees.get(address);
    if (found !== undefined) return { address, ...found };
    const reason =
      this.#missing.get(address) ??
      ("refused" in resolved ? resolved.refused : "it is not in the snapshot");
    return { why: `${displayAddress(address)} was not read: ${reason}` };
  }

  #readDefinitions(root: XmlNode, base: string): void {
    this.definitions.push(root);
    for (const child of root.children) {
      if (child.ns !== WSDL_NS) continue;
      if (child.local === "types")
        for (const schema of childrenOf(child, XSD_NS, "schema"))
          this.#readSchema(schema, base, undefined);
      if (child.local !== "import") continue;
      const location = child.attributes.get("location");
      if (location === undefined) continue;
      const file = this.#file(base, location, child.bases);
      if ("why" in file) {
        this.#gaps.set(child.attributes.get("namespace") ?? "", file.why);
        continue;
      }
      if (this.#visited.has(file.address)) continue;
      this.#visited.add(file.address);
      if (file.root.ns === WSDL_NS && file.root.local === "definitions")
        this.#readDefinitions(file.root, file.base);
      else if (file.root.ns === XSD_NS && file.root.local === "schema")
        this.#readSchema(file.root, file.base, undefined);
    }
  }

  /** `into` is the namespace of the schema that includes this one. */
  #readSchema(root: XmlNode, base: string, into: string | undefined): void {
    const ns = root.attributes.get("targetNamespace") ?? into ?? "";
    const qualified = (name: string) =>
      root.attributes.get(name)?.trim() === "qualified";
    const doc: SchemaDoc = {
      root,
      ns,
      elementsQualified: qualified("elementFormDefault"),
      attributesQualified: qualified("attributeFormDefault"),
    };
    for (const node of root.children) {
      const reference = schemaReference(node);
      if (reference !== undefined) {
        const within = reference.kind === "import" ? undefined : ns;
        const file = this.#file(base, reference.location, reference.bases);
        if ("why" in file) {
          this.#gaps.set(
            within ?? node.attributes.get("namespace") ?? "",
            file.why,
          );
        } else if (file.root.ns === XSD_NS && file.root.local === "schema") {
          const key = `${file.address} ${file.root.attributes.get("targetNamespace") ?? within ?? ""}`;
          if (!this.#visited.has(key)) {
            this.#visited.add(key);
            this.#readSchema(file.root, file.base, within);
          }
        }
        // What it redefines is not what the file says, so no use of it is safe.
        if (reference.kind === "redefine")
          for (const child of node.children)
            this.#declare(
              child,
              doc,
              `xs:${node.local}, which is not supported`,
            );
      } else this.#declare(node, doc);
    }
  }

  #declare(node: XmlNode, doc: SchemaDoc, refused?: string): void {
    if (node.ns !== XSD_NS || !Object.hasOwn(TABLES, node.local)) return;
    const local = node.attributes.get("name");
    if (local === undefined) return;
    const table = this.#tables[TABLES[node.local as keyof typeof TABLES]];
    const key = keyOf({ ns: doc.ns, local });
    const known = table.get(key);
    const order = known?.order ?? this.#order++;
    const twice =
      known !== undefined &&
      !(
        sameTree(known.node, node) &&
        // The forms say nothing of a simple type.
        (node.local === "simpleType"
          ? known.doc.root.attributes.has("targetNamespace") ===
            doc.root.attributes.has("targetNamespace")
          : sameContext(known.doc, doc))
      )
        ? "it is defined twice, and not in the same way"
        : undefined;
    const why = refused ?? known?.refused ?? twice;
    if (known === undefined || why !== undefined)
      table.set(key, {
        node,
        doc,
        order,
        ...(why !== undefined && { refused: why }),
      });
    if (node.local === "element") {
      const head = node.attributes.get("substitutionGroup");
      for (const name of head?.trim().split(/\s+/) ?? []) {
        const qname = this.#name(node, doc, name);
        if (qname !== undefined)
          relate(this.#heads, qname, { ns: doc.ns, local });
      }
    }
    if (node.local === "complexType")
      for (const content of node.children)
        for (const step of content.children) {
          const from = step.attributes.get("base");
          if (step.ns !== XSD_NS || from === undefined) continue;
          const qname = this.#name(step, doc, from);
          if (qname !== undefined)
            relate(this.#bases, qname, { ns: doc.ns, local });
        }
  }

  /** The name a reference stands for. A schema included without a namespace has its includer's. */
  #name(node: XmlNode, doc: SchemaDoc, value: string): QName | undefined {
    const name = resolveQName(node, value);
    return name?.ns === "" && !doc.root.attributes.has("targetNamespace")
      ? { ns: doc.ns, local: name.local }
      : name;
  }

  #find(
    table: Table,
    node: XmlNode,
    doc: SchemaDoc,
    value: string,
  ): (Declared & { key: string }) | { why: string } {
    const name = this.#name(node, doc, value);
    if (name === undefined)
      return { why: `${quote(value)} has a prefix that is not declared` };
    return this.find(table, name);
  }

  find(
    table: Table,
    name: QName,
  ): (Declared & { key: string }) | { why: string } {
    const key = keyOf(name);
    const found = this.#tables[table].get(key);
    if (found?.refused !== undefined)
      return { why: `${table} ${quote(name.local)}: ${found.refused}` };
    if (found !== undefined) return { ...found, key };
    const gap = this.#gaps.get(name.ns);
    return {
      why: `${table} ${quote(name.local)} of ${name.ns === "" ? "no namespace" : quote(name.ns)} is not in the files${gap === undefined ? "" : ` (${gap})`}`,
    };
  }

  /** A global element, as a part that occurs once. */
  element(name: QName): ElementPart | RefusedPart {
    const found = this.find("element", name);
    return "why" in found
      ? refused(name.local, found.why)
      : this.#globalElement(found);
  }

  #globalElement(found: Declared & { key: string }): ElementPart | RefusedPart {
    const { node, doc } = found;
    let part = this.#elements.get(doc, node);
    if (part === undefined) {
      const members = this.#heads.get(found.key);
      part = this.#readElement(node, doc, doc.ns, members !== undefined);
      if (members !== undefined)
        part = {
          ...part,
          instead: () =>
            [...members.values()].map((name) => this.element(name)),
        };
      this.#elements.set(doc, node, part);
    }
    return part;
  }

  #readElement(
    node: XmlNode,
    doc: SchemaDoc,
    ns: string,
    head: boolean,
  ): ElementPart | RefusedPart {
    const name = node.attributes.get("name") ?? "";
    if (!isName(name))
      return refused(name, "its name is not one that can be used");
    if (isTrue(node.attributes.get("abstract")))
      return refused(name, "it is an abstract element");
    const rules: string[] = [];
    const constraints: string[] = [];
    let inline: XmlNode | undefined;
    for (const child of node.children) {
      if (child.ns !== XSD_NS || child.local === "annotation") continue;
      if (child.local === "complexType" || child.local === "simpleType")
        inline = child;
      else if (["key", "keyref", "unique"].includes(child.local)) {
        rules.push(
          `The schema has the rule xs:${child.local} ${quote(child.attributes.get("name") ?? "")} for it, which is not checked before the call.`,
        );
        constraints.push(constraintOf(child));
      } else
        return refused(
          name,
          `it has xs:${child.local}, which is not supported`,
        );
    }
    const type = () => this.#elementType(node, doc, inline);
    const docText = documentation(node);
    const fixed = node.attributes.get("fixed");
    const byDefault = node.attributes.get("default");
    return {
      kind: "element",
      name,
      ns,
      min: 1,
      max: 1,
      nillable: isTrue(node.attributes.get("nillable")),
      ...(fixed !== undefined && { fixed }),
      ...(byDefault !== undefined && { default: byDefault }),
      ...(docText !== undefined && { doc: docText }),
      rules,
      constraints,
      head,
      type,
    };
  }

  #elementType(
    node: XmlNode,
    doc: SchemaDoc,
    inline: XmlNode | undefined,
    depth = 0,
  ): TypeModel {
    if (inline !== undefined) return this.#type(inline, doc);
    const written = node.attributes.get("type");
    if (written !== undefined) return this.#typeNamed(node, doc, written);
    const head = node.attributes.get("substitutionGroup")?.trim();
    if (head === undefined || head === "")
      return refusedType("it is xs:anyType, which has no known content");
    // Without a type, an element has that of the head it can stand for.
    const above = this.#find("element", node, doc, head.split(/\s+/)[0] ?? "");
    if ("why" in above) return refusedType(above.why);
    if (depth >= MAX_CHAIN) return refusedType("its type is that of itself");
    return this.#elementType(
      above.node,
      above.doc,
      above.node.children.find(
        (c) =>
          c.ns === XSD_NS &&
          (c.local === "complexType" || c.local === "simpleType"),
      ),
      depth + 1,
    );
  }

  #typeNamed(node: XmlNode, doc: SchemaDoc, value: string): TypeModel {
    const name = this.#name(node, doc, value);
    if (name === undefined)
      return refusedType(
        `type ${quote(value)} has a prefix that is not declared`,
      );
    if (name.ns === XSD_NS && !this.#tables.type.has(keyOf(name)))
      return (
        builtinType(name.local) ??
        refusedType(
          name.local === "anyType"
            ? "it is xs:anyType, which has no known content"
            : `it is xs:${name.local}, which has no form in the input`,
        )
      );
    const found = this.find("type", name);
    return "why" in found
      ? refusedType(found.why)
      : this.#type(found.node, found.doc, found);
  }

  #type(node: XmlNode, doc: SchemaDoc, named?: Declared): TypeModel {
    const known = this.#types.get(doc, node);
    if (known === "open") return refusedType("it is made from itself");
    if (known !== undefined) return known;
    this.#types.set(doc, node, "open");
    let type: TypeModel;
    if (++this.#chain > MAX_CHAIN) type = refusedType(tooLong);
    else {
      const order = named?.order ?? this.#order++;
      const name =
        named === undefined ? undefined : node.attributes.get("name");
      const docText = documentation(node);
      const own = {
        order,
        ...(name !== undefined && { name }),
        ...(docText !== undefined && { doc: docText }),
      };
      type =
        node.local === "simpleType"
          ? this.#simple(node, doc, own)
          : this.#complex(node, doc, own);
    }
    if (type.kind === "refused" && node.local === "complexType")
      type = {
        ...type,
        inside: () => this.#inside(node, doc),
        ...(named !== undefined && {
          derivations: () => this.#derivations(node, doc),
        }),
      };
    this.#chain--;
    this.#types.set(doc, node, type);
    return type;
  }

  #derivations(node: XmlNode, doc: SchemaDoc): readonly TypeModel[] {
    const local = node.attributes.get("name") ?? "";
    const names = this.#bases.get(keyOf({ ns: doc.ns, local }));
    return [...(names?.values() ?? [])].flatMap((name) => {
      const found = this.find("type", name);
      return "why" in found ? [] : [this.#type(found.node, found.doc, found)];
    });
  }

  /** What a refused complex type holds, for reading an answer. */
  #inside(
    node: XmlNode,
    doc: SchemaDoc,
  ): { readonly content?: Particle | undefined; readonly base?: TypeModel } {
    const step = node.children
      .find((c) => c.ns === XSD_NS && c.local === "complexContent")
      ?.children.find(
        (c) =>
          c.ns === XSD_NS &&
          (c.local === "extension" || c.local === "restriction"),
      );
    const group = (step ?? node).children.find(
      (c) => c.ns === XSD_NS && GROUPS.includes(c.local),
    );
    const base = step?.attributes.get("base");
    return {
      ...(group !== undefined && { content: this.#particle(group, doc) }),
      // A restriction states again what it keeps.
      ...(step?.local === "extension" &&
        base !== undefined && { base: this.#typeNamed(step, doc, base) }),
    };
  }

  #simple(
    node: XmlNode,
    doc: SchemaDoc,
    own: Pick<SimpleType, "order" | "name" | "doc">,
  ): SimpleType | RefusedType {
    const step = node.children.find(
      (c) => c.ns === XSD_NS && c.local !== "annotation",
    );
    /** The type an attribute names, or the one written in place. */
    const from = (attribute: string): TypeModel => {
      const value = step?.attributes.get(attribute);
      if (step === undefined) return refusedType("it is empty");
      if (value !== undefined) return this.#typeNamed(step, doc, value);
      const inline = childOf(step, XSD_NS, "simpleType");
      return inline === undefined
        ? refusedType("it does not say what it is made from")
        : this.#type(inline, doc);
    };
    if (step?.local === "list") {
      const item = from("itemType");
      if (item.kind === "refused") return item;
      if (item.kind !== "simple" || item.item !== undefined)
        return refusedType("it is a list of what is not a plain value");
      return { ...listOf(item, own.order), ...own };
    }
    if (step?.local !== "restriction")
      return refusedType(
        `it is made with xs:${step?.local ?? "nothing"}, which is not supported`,
      );
    const base = from("base");
    if (base.kind === "refused") return base;
    if (base.kind !== "simple")
      return refusedType("it is made from a type that is not a plain value");
    return this.#restricted(base, step, own);
  }

  #restricted(
    base: SimpleType,
    step: XmlNode,
    own: Pick<SimpleType, "order" | "name" | "doc">,
  ): SimpleType | RefusedType {
    const facets = step.children.filter(
      (c) =>
        c.ns === XSD_NS &&
        !["annotation", "simpleType", ...ATTRIBUTES].includes(c.local),
    );
    const type = restrict(base, facets, own);
    return "refused" in type ? refusedType(`it has ${type.refused}`) : type;
  }

  #complex(
    node: XmlNode,
    doc: SchemaDoc,
    own: Pick<ComplexType, "order" | "name" | "doc">,
  ): ComplexType | RefusedType {
    const made = this.#content(node, doc, own);
    if ("kind" in made) return made;
    const { text, ...raw } = made;
    if (
      (raw.content !== undefined && sizeOf(raw.content) > MAX_PARTS) ||
      raw.attributes.length > MAX_PARTS
    )
      return refusedType(`it has more than ${MAX_PARTS} parts`);
    // Named when first asked for: that looks at the types of its elements,
    // which may still be being made here.
    let named: Content | undefined;
    const withNames = () => (named ??= withFields(raw, text !== undefined));
    return {
      kind: "complex",
      ...own,
      abstract: isTrue(node.attributes.get("abstract")),
      derived:
        own.name !== undefined &&
        this.#bases.has(keyOf({ ns: doc.ns, local: own.name })),
      derivations: () =>
        own.name === undefined ? [] : this.#derivations(node, doc),
      ...(text !== undefined && { text }),
      get content() {
        return withNames().content;
      },
      get attributes() {
        return withNames().attributes;
      },
      raw,
    };
  }

  /** What a complex type holds, as written. */
  #content(
    node: XmlNode,
    doc: SchemaDoc,
    own: Pick<ComplexType, "order">,
  ): (Content & { readonly text?: SimpleType }) | RefusedType {
    if (isTrue(node.attributes.get("mixed")))
      return refusedType("it has mixed content");
    const outer = node.children.find(
      (c) =>
        c.ns === XSD_NS &&
        (c.local === "simpleContent" || c.local === "complexContent"),
    );
    if (outer === undefined) return this.#members(node, doc);
    if (isTrue(outer.attributes.get("mixed")))
      return refusedType("it has mixed content");
    const step = outer.children.find(
      (c) =>
        c.ns === XSD_NS &&
        (c.local === "extension" || c.local === "restriction"),
    );
    const value = step?.attributes.get("base");
    if (step === undefined || value === undefined)
      return refusedType("it does not say what it is made from");
    const name = this.#name(step, doc, value);
    const added = this.#members(step, doc);
    if ("kind" in added) return added;
    // Every type is a restriction of anyType: nothing is inherited.
    if (
      outer.local === "complexContent" &&
      step.local === "restriction" &&
      name !== undefined &&
      keyOf(name) === ANY_TYPE
    )
      return added;
    const base = this.#typeNamed(step, doc, value);
    if (base.kind === "refused")
      return refusedType(
        `it is made from ${quote(value)}, which cannot be used: ${base.reason}`,
      );
    const inherited = base.kind === "complex" ? base.raw.attributes : [];
    const attributes =
      step.local === "extension"
        ? [...new Set([...inherited, ...added.attributes])]
        : restrictedAttributes(inherited, added.attributes);
    if (outer.local === "simpleContent") {
      let text = base.kind === "simple" ? base : base.text;
      if (text === undefined)
        return refusedType("it is made from a type that has no plain text");
      if (step.local === "restriction") {
        const inline = childOf(step, XSD_NS, "simpleType");
        if (inline !== undefined) {
          const narrowed = this.#type(inline, doc);
          if (narrowed.kind === "refused") return narrowed;
          if (narrowed.kind !== "simple")
            return refusedType("its text is not a plain value");
          // The limits of both.
          text = {
            ...narrowed,
            facets: narrowedLimits(text, narrowed.facets),
            // Once each: its type can be made from this very text.
            patterns: [
              ...new Map(
                [...text.patterns, ...narrowed.patterns].map((step) => [
                  JSON.stringify(step),
                  step,
                ]),
              ).values(),
            ],
            ...(narrowed.values === undefined &&
              text.values !== undefined && { values: text.values }),
          };
        }
        const limited = this.#restricted(text, step, { order: own.order });
        if (limited.kind === "refused") return limited;
        text = limited;
      }
      return { text, attributes: attributes.filter(isUsed) };
    }
    if (base.kind === "simple" || base.text !== undefined)
      return refusedType("it adds elements to a type that has plain text");
    if (step.local === "restriction")
      return { ...added, attributes: attributes.filter(isUsed) };
    const parts = [base.raw.content, added.content].flatMap((p) => p ?? []);
    const content: Particle | undefined =
      parts.length > 1
        ? { kind: "group", order: "sequence", min: 1, max: 1, items: parts }
        : parts[0];
    return {
      ...(content !== undefined && { content }),
      attributes: attributes.filter(isUsed),
    };
  }

  /** The elements and attributes written in a type, an extension or a restriction. */
  #members(node: XmlNode, doc: SchemaDoc): Content | RefusedType {
    let content: Particle | undefined;
    for (const child of node.children) {
      if (child.ns !== XSD_NS) continue;
      if (GROUPS.includes(child.local)) content = this.#particle(child, doc);
      else if (
        child.local === "assert" ||
        child.local === "openContent" ||
        child.local === "defaultOpenContent"
      )
        return refusedType(`it has xs:${child.local}, which is not supported`);
    }
    return {
      ...(content !== undefined && { content }),
      attributes: this.#attributes(node, doc),
    };
  }

  #particle(node: XmlNode, doc: SchemaDoc): Particle | undefined {
    const occurs = occursOf(node);
    const called =
      node.attributes.get("name") ??
      node.attributes.get("ref")?.replace(/^.*:/, "") ??
      `xs:${node.local}`;
    if (occurs === undefined)
      return refused(called, "its minOccurs and maxOccurs cannot be read");
    if (occurs.max === 0) return undefined;
    if (node.local === "any")
      return {
        ...refused(ANY_ELEMENT, "it is xs:any, which has no known content"),
        ...occurs,
      };
    if (node.local === "element") {
      const ref = node.attributes.get("ref");
      let part: ElementPart | RefusedPart;
      if (ref === undefined) {
        const form = node.attributes.get("form")?.trim();
        const qualified =
          form === undefined ? doc.elementsQualified : form === "qualified";
        part = this.#readElement(node, doc, qualified ? doc.ns : "", false);
      } else {
        const found = this.#find("element", node, doc, ref);
        part =
          "why" in found
            ? refused(called, found.why)
            : this.#globalElement(found);
      }
      return { ...part, ...occurs };
    }
    let part: Particle | undefined;
    if (node.local === "group") {
      const found = this.#find(
        "group",
        node,
        doc,
        node.attributes.get("ref") ?? "",
      );
      part =
        "why" in found
          ? refused(called, found.why)
          : this.#group(found.node, found.doc, called);
      if (part === undefined) return undefined;
      // A group that is used once is what it holds.
      if (part.min === 1 && part.max === 1)
        return repeated({ ...part, ...occurs });
      if (occurs.min === 1 && occurs.max === 1) return part;
      part = {
        kind: "group",
        order: "sequence",
        min: 1,
        max: 1,
        items: [part],
      };
    } else if (
      node.local === "sequence" ||
      node.local === "choice" ||
      node.local === "all"
    )
      part = {
        kind: "group",
        order: node.local,
        min: 1,
        max: 1,
        items: node.children.flatMap((child) =>
          child.ns !== XSD_NS || child.local === "annotation"
            ? []
            : (this.#particle(child, doc) ?? []),
        ),
      };
    else
      return refused(called, `it is xs:${node.local}, which is not supported`);
    return repeated({ ...part, ...occurs });
  }

  #group(node: XmlNode, doc: SchemaDoc, called: string): Particle | undefined {
    const known = this.#groups.get(doc, node);
    if (known === "open") return refused(called, "it is made from itself");
    if (known !== undefined) return known;
    this.#groups.set(doc, node, "open");
    const inner = node.children.find(
      (c) => c.ns === XSD_NS && c.local !== "annotation",
    );
    let part: Particle | undefined;
    if (++this.#chain > MAX_CHAIN) part = refused(called, tooLong);
    else if (inner !== undefined) part = this.#particle(inner, doc);
    this.#chain--;
    if (part === undefined) this.#groups.delete(doc, node);
    else this.#groups.set(doc, node, part);
    return part;
  }

  /** With `use="prohibited"` kept, as an attribute with no type. */
  #attributes(node: XmlNode, doc: SchemaDoc): AttributePart[] {
    // Two groups can share a third, whose attributes are then the same ones and
    // not two of a name. A group is made once, so they are the same objects.
    const out = new Set<AttributePart>();
    const groups = new Set<readonly AttributePart[]>();
    for (const child of node.children) {
      if (child.ns !== XSD_NS || out.size > MAX_PARTS) continue;
      if (child.local === "anyAttribute")
        out.add({
          name: ANY_ATTRIBUTE,
          ns: "",
          required: false,
          refused: "it is xs:anyAttribute, which has no known content",
        });
      else if (child.local === "attribute")
        out.add(this.#attribute(child, doc));
      else if (child.local === "attributeGroup") {
        const ref = child.attributes.get("ref") ?? "";
        const found = this.#find("attributeGroup", child, doc, ref);
        const group =
          "why" in found
            ? found.why
            : this.#attributeGroup(found.node, found.doc);
        if (typeof group === "string")
          // Whether one of its attributes is required is not known.
          out.add({
            name: ref.replace(/^.*:/, ""),
            ns: "",
            required: true,
            refused: group,
          });
        else if (!groups.has(group)) {
          groups.add(group);
          for (const attribute of group) out.add(attribute);
        }
      }
    }
    return [...out];
  }

  /** The attributes of a group, made once; or why it cannot be used. */
  #attributeGroup(
    node: XmlNode,
    doc: SchemaDoc,
  ): readonly AttributePart[] | string {
    const known = this.#attributeGroups.get(doc, node);
    if (known === "open") return "it is made from itself";
    if (known !== undefined) return known;
    this.#attributeGroups.set(doc, node, "open");
    const attributes =
      ++this.#chain > MAX_CHAIN ? undefined : this.#attributes(node, doc);
    this.#chain--;
    if (attributes === undefined) {
      this.#attributeGroups.delete(doc, node);
      return tooLong;
    }
    this.#attributeGroups.set(doc, node, attributes);
    return attributes;
  }

  #attribute(node: XmlNode, doc: SchemaDoc): AttributePart {
    const ref = node.attributes.get("ref");
    const use = node.attributes.get("use")?.trim();
    const required = use === "required";
    let from: { node: XmlNode; doc: SchemaDoc } = { node, doc };
    let name = node.attributes.get("name") ?? "";
    const form = node.attributes.get("form")?.trim();
    let ns = (
      form === undefined ? doc.attributesQualified : form === "qualified"
    )
      ? doc.ns
      : "";
    let type: TypeModel | undefined;
    if (ref !== undefined) {
      const qname = this.#name(node, doc, ref);
      name = qname?.local ?? ref;
      ns = qname?.ns ?? "";
      const found = this.#find("attribute", node, doc, ref);
      if (!("why" in found)) from = found;
      else if (
        ns === XML_NAMESPACE &&
        ["lang", "space", "base", "id"].includes(name)
      )
        // The four XML itself has, whose schema is often not named.
        type = builtinType("string");
      else type = refusedType(found.why);
    }
    if (use === "prohibited") return { name, ns, required: false };
    if (type === undefined) {
      const written = from.node.attributes.get("type");
      const inline = childOf(from.node, XSD_NS, "simpleType");
      type =
        written !== undefined
          ? this.#typeNamed(from.node, from.doc, written)
          : inline !== undefined
            ? this.#type(inline, from.doc)
            : builtinType("anySimpleType");
    }
    const why = !isName(name)
      ? "its name is not one that can be used"
      : type?.kind === "refused"
        ? type.reason
        : type?.kind !== "simple"
          ? "its type is not a plain value"
          : undefined;
    const fixed =
      node.attributes.get("fixed") ?? from.node.attributes.get("fixed");
    const byDefault =
      node.attributes.get("default") ?? from.node.attributes.get("default");
    const docText = documentation(node) ?? documentation(from.node);
    return {
      name,
      ns,
      required,
      ...(fixed !== undefined && { fixed }),
      ...(byDefault !== undefined && { default: byDefault }),
      ...(docText !== undefined && { doc: docText }),
      ...(type?.kind === "simple" && { type }),
      ...(why !== undefined && { refused: why }),
    };
  }
}

const GROUPS = ["sequence", "all", "choice", "group"];
const ATTRIBUTES = ["attribute", "attributeGroup", "anyAttribute"];
export const ANY_ATTRIBUTE = "(any attribute)";
export const ANY_ELEMENT = "(any element)";

function relate(
  names: Map<string, Map<string, QName>>,
  to: QName,
  name: QName,
): void {
  const key = keyOf(to);
  const known = names.get(key);
  if (known === undefined) names.set(key, new Map([[keyOf(name), name]]));
  else known.set(keyOf(name), name);
}

/** Not one a restriction prohibits. */
const isUsed = ({ type, refused: why }: AttributePart) =>
  type !== undefined || why !== undefined;

function refused(name: string, reason: string): RefusedPart {
  return { kind: "refused", name, reason, min: 1, max: 1 };
}

/** Inherited attributes, with what a restriction states again or prohibits in their place. */
function restrictedAttributes(
  inherited: readonly AttributePart[],
  own: readonly AttributePart[],
): AttributePart[] {
  const stated = new Set(own.map(keyOfAttribute));
  return [
    // A wildcard is not inherited.
    ...inherited.filter(
      (a) => a.name !== ANY_ATTRIBUTE && !stated.has(keyOfAttribute(a)),
    ),
    ...own,
  ];
}

const keyOfAttribute = ({ ns, name }: AttributePart) =>
  keyOf({ ns, local: name });

/**
 * A group that may occur more than once. With one element in it, it is that
 * element more often; with several, the input has no form that keeps which of
 * them belong together.
 */
function repeated(part: Particle): Particle {
  if (part.kind !== "group" || part.max <= 1) return part;
  const [only, ...others] = part.items;
  if (only === undefined) return part;
  if (others.length === 0) {
    const inner = repeated(only);
    if (inner.kind !== "group" && inner.min <= 1)
      return {
        ...inner,
        min: inner.min * part.min,
        max: inner.max * part.max,
      };
    if (inner.kind === "group" && inner.min <= 1 && inner.max === 1)
      return repeated({
        ...inner,
        min: inner.min * part.min,
        max: part.max,
      });
  }
  const names =
    sizeOf(part) > MAX_PARTS
      ? [`xs:${part.order}`]
      : elementsOf(part)
          .slice(0, 5)
          .map((p) => (p.kind === "group" ? "" : p.name));
  return {
    ...refused(
      names.join(", "),
      `it is a repeated xs:${part.order} of several elements, which has no form in the input`,
    ),
    min: part.min,
    max: part.max,
    instead: () => [part],
  };
}

/**
 * Whether a fixed element leaves something to decide. Only its text is fixed:
 * an attribute that can be given or left out is still the agent's.
 */
function isSettled(part: ElementPart): boolean {
  const type = part.type();
  return (
    type.kind !== "complex" ||
    (type.text !== undefined &&
      type.raw.attributes.every(
        (a) => a.refused !== undefined || (a.required && a.fixed !== undefined),
      ))
  );
}

/** Whether a fixed value is one the agent cannot give: `INF`, or not of its type. */
const cannotGive = (type: TypeModel | undefined, fixed: string | undefined) =>
  type?.kind === "simple" &&
  fixed !== undefined &&
  jsonValue(type, fixed) === undefined;
const NOT_GIVEN = "its fixed value cannot be given";

/**
 * Give every element and attribute its field ("Names"): elements by their
 * local name, the text as `value`, then attributes, with `_attribute` when
 * the name is taken. Parts that still share a name become refused parts. What
 * is fixed and leaves nothing to decide has no field.
 */
function withFields(raw: Content, hasText: boolean): Content {
  const counts = new Map<string, number>();
  const hidden = new Set<Particle>();
  const visit = (part: Particle, free: boolean) => {
    if (part.kind === "group") {
      const inFree = free || part.order === "choice" || part.min === 0;
      for (const item of part.items) visit(item, inFree);
    } else if (
      part.kind === "element" &&
      part.fixed !== undefined &&
      !free &&
      part.min === 1 &&
      part.max === 1 &&
      isSettled(part)
    )
      hidden.add(part);
    else counts.set(part.name, (counts.get(part.name) ?? 0) + 1);
  };
  if (raw.content !== undefined) visit(raw.content, false);
  const name = (part: Particle): Particle => {
    if (part.kind === "group") return { ...part, items: part.items.map(name) };
    if (part.kind === "refused" || hidden.has(part)) return part;
    const why =
      (counts.get(part.name) ?? 0) > 1
        ? "the type has two elements of this name"
        : part.fixed !== undefined && cannotGive(part.type(), part.fixed)
          ? NOT_GIVEN
          : undefined;
    return why === undefined
      ? { ...part, field: part.name }
      : { ...refused(part.name, why), min: part.min, max: part.max };
  };
  const taken = new Set(counts.keys());
  if (hasText) taken.add("value");
  const isHidden = (a: AttributePart) => a.fixed !== undefined && a.required;
  const fieldOf = (a: AttributePart) =>
    taken.has(a.name) ? `${a.name}_attribute` : a.name;
  const fields = new Map<string, number>();
  for (const a of raw.attributes)
    if (!isHidden(a) && a.name !== ANY_ATTRIBUTE)
      fields.set(fieldOf(a), (fields.get(fieldOf(a)) ?? 0) + 1);
  return {
    ...(raw.content !== undefined && { content: name(raw.content) }),
    attributes: raw.attributes.map((a) => {
      if (a.refused !== undefined || isHidden(a)) return a;
      if (cannotGive(a.type, a.fixed)) return { ...a, refused: NOT_GIVEN };
      const field = fieldOf(a);
      return taken.has(field) || (fields.get(field) ?? 0) > 1
        ? { ...a, refused: "another field of the type has its name" }
        : { ...a, field };
    }),
  };
}
