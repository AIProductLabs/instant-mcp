// How one field of a `multipart/form-data` body is written: as text, as JSON,
// or as a file. The description decides; what it does not define is left out.
// A file's schema is replaced by one for the object an agent gives in its
// place: a name and the content, never a path.

import {
  isJsonType,
  isPartType,
  isTypeRange,
  isUtf8Type,
  splitTypes,
  typeMatches,
} from "./media-type.js";
import { isObject, UnsupportedConstructError, type Json } from "./refs.js";
import { quote } from "./sanitize.js";
import type { FormPart, JsonSchema } from "./types.js";

export const COMPOSITION = ["allOf", "anyOf", "oneOf"] as const;

type SchemaObject = Readonly<Record<string, unknown>>;

/** The part of a field's schema that can be sent. */
export interface Narrowed {
  readonly schema: JsonSchema;
  /** An alternative other than null was removed. */
  readonly lossy: boolean;
  /** A rule about a value that can be a file was removed for files. */
  readonly unchecked?: boolean;
}

/** What differs between the versions of the specification for multipart. */
export interface MultipartRules {
  /** `style` and `explode` apply. OpenAPI 3.0 ignores them here. */
  readonly styles: boolean;
  /** A schema that says nothing is a binary file (OpenAPI 3.1). */
  readonly untypedIsFile: boolean;
  /** Follows a reference in the description. */
  readonly resolve: (value: Json) => Json;
}

export const ANNOTATIONS: ReadonlySet<string> = new Set([
  "title",
  "description",
  "deprecated",
  "example",
  "examples",
  "readOnly",
  "writeOnly",
  "$comment",
  "contentMediaType",
]);

const STRUCTURE = [
  "properties",
  "patternProperties",
  "additionalProperties",
  "items",
  "prefixItems",
];

const has = (schema: SchemaObject, keys: readonly string[]): boolean =>
  keys.some((key) => Object.hasOwn(schema, key));

function typesOf(schema: SchemaObject): readonly unknown[] | undefined {
  const type = schema["type"];
  return type === undefined
    ? undefined
    : [type].flat().filter((name) => name !== "null");
}

function isFile(schema: SchemaObject): boolean {
  const types = typesOf(schema);
  if (types !== undefined && !(types.length === 1 && types[0] === "string"))
    return false;
  if (schema["format"] === "binary") return true;
  // OpenAPI 3.1: bytes that are not encoded. JSON in a string is text.
  const media = schema["contentMediaType"];
  return typeof media === "string" && !isJsonType(media);
}

/** A schema and what `allOf` adds to it: all of it always applies. */
export function conjuncts(schema: JsonSchema): SchemaObject[] {
  if (typeof schema === "boolean") return [];
  const all = schema["allOf"];
  return [
    schema,
    ...(Array.isArray(all) ? (all as JsonSchema[]).flatMap(conjuncts) : []),
  ];
}

const ALTERNATIVES = ["anyOf", "oneOf"] as const;
const SCALARS = ["string", "number", "boolean"];

/** What `anyOf` and `oneOf` list. */
export function alternatives(schema: SchemaObject): JsonSchema[] {
  return ALTERNATIVES.flatMap((key) =>
    Array.isArray(schema[key]) ? (schema[key] as JsonSchema[]) : [],
  );
}

/** True when the schema is a file, or one of its alternatives is. */
function mayBeFile(schema: JsonSchema): boolean {
  return conjuncts(schema).some(
    (part) => isFile(part) || alternatives(part).some(mayBeFile),
  );
}

/** The types all of a schema's conjuncts allow; undefined when none says. */
function commonTypes(schema: JsonSchema): readonly unknown[] | undefined {
  return conjuncts(schema)
    .map(typesOf)
    .reduce(
      (common, types) =>
        common === undefined || types === undefined
          ? (common ?? types)
          : common.filter((type) => types.includes(type)),
      undefined,
    );
}

/**
 * Moves the type that is written next to alternatives into them. A file
 * becomes an object, so `type: string` around it would refuse every file; and
 * an alternative that names no type would accept the file's object too.
 */
function typeAlternatives(
  schema: JsonSchema,
  types: readonly unknown[] | undefined,
): JsonSchema {
  if (typeof schema === "boolean") return schema;
  const out: Record<string, unknown> = { ...schema };
  if (types !== undefined) delete out["type"];
  if (Array.isArray(schema["allOf"]))
    out["allOf"] = (schema["allOf"] as JsonSchema[]).map((part) =>
      typeAlternatives(part, types),
    );
  for (const key of ALTERNATIVES) {
    const list = schema[key];
    if (!Array.isArray(list) || !(list as JsonSchema[]).some(mayBeFile))
      continue;
    out[key] = (list as JsonSchema[]).map((item): JsonSchema => {
      if (item === false) return item;
      // A file is a string, whether or not it says so.
      if (conjuncts(item).some(isFile) && commonTypes(item) === undefined)
        return types?.includes("string") === false ? false : item;
      const own = commonTypes(item);
      if (own !== undefined)
        // A type the schema around it excludes can never be given.
        return types === undefined ||
          own.length === 0 ||
          own.some((type) => types.includes(type))
          ? item
          : false;
      const structured = conjuncts(item).some(
        (part) =>
          has(part, STRUCTURE) ||
          (types === undefined && alternatives(part).length > 0),
      );
      return structured
        ? item
        : { ...(item === true ? {} : item), type: types ?? SCALARS };
    });
  }
  return out;
}

/** A schema that says nothing of its value. In OpenAPI 3.1 it is a file. */
function isBare(schema: JsonSchema): boolean {
  return (
    typeof schema === "object" &&
    conjuncts(schema).every((part) =>
      Object.keys(part).every((key) => key === "allOf" || ANNOTATIONS.has(key)),
    )
  );
}

/**
 * Lists that all apply: each gets what the others say of its items. In a list
 * of files `contains` gets it too: every item satisfies it anyway, and so
 * `contains` is read as the same file.
 */
function mergeItems(schema: JsonSchema, untypedIsFile: boolean): JsonSchema {
  const parts = conjuncts(schema);
  const items = parts.flatMap((part) =>
    isObject(part["items"]) ? [part["items"] as JsonSchema] : [],
  );
  const bare = untypedIsFile && items.length > 0 && items.every(isBare);
  const files = bare || items.some(mayBeFile);
  const tuples = parts.flatMap((part) =>
    Array.isArray(part["prefixItems"])
      ? (part["prefixItems"] as JsonSchema[])
      : [],
  );
  // `items` says nothing of the first items of a tuple, so what `contains`
  // means there cannot be said of files.
  const unreadable =
    tuples.length > 0 &&
    (files ||
      tuples.some(
        (item) => mayBeFile(item) || (untypedIsFile && isBare(item)),
      ));
  const visit = (part: JsonSchema): JsonSchema =>
    typeof part === "boolean"
      ? part
      : {
          ...part,
          ...(items.length > 1 &&
            isObject(part["items"]) && { items: { allOf: items } }),
          ...(Object.hasOwn(part, "contains") &&
            (unreadable
              ? { contains: false }
              : files && {
                  contains: {
                    allOf: [
                      ...(bare ? [{ format: "binary" }] : []),
                      part["contains"] as JsonSchema,
                      ...items,
                    ],
                  },
                })),
          ...(Array.isArray(part["allOf"]) && {
            allOf: (part["allOf"] as JsonSchema[]).map(visit),
          }),
        };
  return visit(schema);
}

const CONDITIONS = ["not", "if", "then", "else"] as const;

/**
 * The keywords that can refuse an object, besides `type` and what is composed.
 * Around a file they are about the string that it no longer is.
 */
const VALUE_RULES = [
  ...CONDITIONS,
  "enum",
  "const",
  "properties",
  "patternProperties",
  "additionalProperties",
  "unevaluatedProperties",
  "propertyNames",
  "required",
  "minProperties",
  "maxProperties",
  "dependentRequired",
  "dependentSchemas",
];

/**
 * The fields a condition may describe by the string they no longer are.
 * Whether a pattern matches a name is not tried here: the description is
 * untrusted, and a pattern can take forever. It counts as one that does.
 */
function described(schema: unknown, files: ReadonlySet<string>): string[] {
  if (Array.isArray(schema))
    return schema.flatMap((item) => described(item, files));
  if (!isObject(schema)) return [];
  if (has(schema, ["patternProperties", "const", "enum"])) return [...files];
  const own = isObject(schema["properties"]) ? schema["properties"] : {};
  const rest = ["additionalProperties", "unevaluatedProperties"].some((key) =>
    isObject(schema[key]),
  );
  return [
    ...[...files].filter((name) =>
      Object.hasOwn(own, name) ? describesValue(own[name] as JsonSchema) : rest,
    ),
    ...[...COMPOSITION, ...CONDITIONS].flatMap((key) =>
      described(schema[key], files),
    ),
    ...(isObject(schema["dependentSchemas"])
      ? described(Object.values(schema["dependentSchemas"]), files)
      : []),
  ];
}

/** False for a schema that means the same for a string and for a file. */
function describesValue(schema: JsonSchema): boolean {
  return typeof schema !== "boolean" && !isBare(schema);
}

/**
 * The body schema without what it says of the fields that take files outside
 * of their own declarations, and the fields that this was said of. It
 * describes a string, and would refuse the object that a file is.
 *
 * What is left accepts whatever the whole did. So a rule is only taken out
 * where it is a requirement; a condition that depends on a file goes as a
 * whole, since one with less in it would hold more often.
 */
export function withoutFileRules(
  schema: JsonSchema,
  files: ReadonlySet<string>,
): { readonly schema: JsonSchema; readonly unchecked: ReadonlySet<string> } {
  const unchecked = new Set<string>();
  let losses = 0;
  const lose = (names: Iterable<string>): boolean => {
    const before = losses;
    for (const name of names) {
      unchecked.add(name);
      losses++;
    }
    return losses > before;
  };
  const names = [...files]
    .map((name) => name.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"))
    .join("|");
  const visit = (part: JsonSchema, condition: boolean): JsonSchema => {
    if (typeof part === "boolean") return part;
    const out: Record<string, unknown> = { ...part };
    const own = isObject(part["properties"]) ? part["properties"] : {};
    const patterns = isObject(part["patternProperties"]);
    if (patterns) {
      lose(files);
      out["patternProperties"] = Object.fromEntries(
        Object.entries(part["patternProperties"] as SchemaObject).map(
          ([pattern, value]) => [
            `^(?!(?:${names})$)(?=[\\s\\S]*?(?:${pattern}))`,
            value,
          ],
        ),
      );
    }
    // A name in `properties` is not one of the others.
    const exempt = ["additionalProperties", "unevaluatedProperties"].some(
      (key) => isObject(part[key]) || (patterns && part[key] === false),
    )
      ? [...files].filter((name) => !Object.hasOwn(own, name))
      : [];
    lose(exempt);
    const replaced = condition
      ? [...files].filter(
          (name) =>
            Object.hasOwn(own, name) && describesValue(own[name] as JsonSchema),
        )
      : [];
    lose(replaced);
    if (exempt.length + replaced.length > 0)
      out["properties"] = {
        ...own,
        ...Object.fromEntries(
          [...exempt, ...replaced].map((name) => [name, true]),
        ),
      };

    const start = losses;
    const allOf = Array.isArray(part["allOf"])
      ? (part["allOf"] as JsonSchema[]).map((item) => visit(item, condition))
      : [];
    for (const key of ALTERNATIVES) {
      const list = part[key];
      if (!Array.isArray(list)) continue;
      if (condition) {
        if (lose(described(list, files))) Reflect.deleteProperty(out, key);
        continue;
      }
      const before = losses;
      const read = (list as JsonSchema[]).map((item) => visit(item, false));
      if (key === "oneOf" && losses > before) {
        // With less in them, more than one of them can hold.
        delete out["oneOf"];
        allOf.push({ anyOf: read });
      } else out[key] = read;
    }
    if (allOf.length > 0) out["allOf"] = allOf;
    if (lose(described(part["not"], files))) delete out["not"];
    if (lose(described(part["if"], files)))
      for (const key of ["if", "then", "else"])
        Reflect.deleteProperty(out, key);
    else
      for (const key of ["then", "else"])
        if (isObject(part[key]))
          out[key] = visit(part[key] as JsonSchema, true);
    if (isObject(part["dependentSchemas"]))
      out["dependentSchemas"] = Object.fromEntries(
        Object.entries(part["dependentSchemas"]).map(([name, item]) => [
          name,
          visit(item as JsonSchema, true),
        ]),
      );
    // What was taken out may have been what evaluated another field.
    if (losses > start) delete out["unevaluatedProperties"];
    return out;
  };
  return {
    schema: files.size === 0 ? schema : visit(schema, false),
    unchecked,
  };
}

/**
 * The body schema with every field that several parts of an `allOf` declare
 * described the same way in each: by all of them.
 */
export function mergeDeclarations(schema: JsonSchema): JsonSchema {
  if (typeof schema === "boolean") return schema;
  const found = new Map<string, JsonSchema[]>();
  for (const part of conjuncts(schema))
    if (isObject(part["properties"]))
      for (const [name, value] of Object.entries(part["properties"]))
        found.set(name, [...(found.get(name) ?? []), value as JsonSchema]);
  const visit = (part: JsonSchema): JsonSchema => {
    if (typeof part === "boolean") return part;
    const out: Record<string, unknown> = { ...part };
    if (isObject(part["properties"]))
      out["properties"] = Object.fromEntries(
        Object.entries(part["properties"]).map(([name, value]) => {
          const all = found.get(name) ?? [];
          return [name, all.length > 1 ? { allOf: all } : value];
        }),
      );
    if (Array.isArray(part["allOf"]))
      out["allOf"] = (part["allOf"] as JsonSchema[]).map(visit);
    for (const key of ALTERNATIVES)
      if (Array.isArray(part[key]))
        out[key] = (part[key] as JsonSchema[]).map(mergeDeclarations);
    return out;
  };
  return visit(schema);
}

/**
 * The schema of the object an agent gives in place of a file, or of a body
 * that is one text or one file, which has no name.
 */
export function contentSchema(
  source: SchemaObject,
  contentTypes: readonly string[],
  noun: "file" | "body",
): JsonSchema {
  const fixed = contentTypes.length === 1 && isPartType(contentTypes[0] ?? "");
  const contentType =
    contentTypes.length === 0
      ? {
          type: "string",
          description: `The ${noun}'s media type. Default: application/octet-stream`,
        }
      : contentTypes.every(isPartType)
        ? { type: "string", enum: contentTypes }
        : {
            type: "string",
            description: `The ${noun}'s media type, one of: ${contentTypes.join(", ")}`,
          };
  return {
    type: "object",
    ...(["title", "description", "deprecated"] as const).reduce<
      Record<string, unknown>
    >((kept, key) => {
      if (Object.hasOwn(source, key)) kept[key] = source[key];
      return kept;
    }, {}),
    properties: {
      ...(noun === "file" && {
        filename: {
          type: "string",
          minLength: 1,
          description: "The file's name, without a directory",
        },
      }),
      content: {
        type: "string",
        description: `The ${noun}'s content itself, not a path or a URL`,
      },
      encoding: {
        type: "string",
        enum: ["text", "base64"],
        description: `How content is written; base64 for a binary ${noun}`,
      },
      ...(!fixed && { contentType }),
    },
    required: [
      ...(noun === "file" ? ["filename"] : []),
      "content",
      "encoding",
      ...(contentTypes.length > 0 && !fixed ? ["contentType"] : []),
    ],
    additionalProperties: false,
  };
}

/** A media type a file can be described with: one that can be sent, or a range. */
function isFileType(type: string): boolean {
  return isPartType(type) || isTypeRange(type);
}

/** The media types an Encoding Object lists, or why the field cannot be sent. */
export function partTypes(
  entry: Readonly<Record<string, Json>>,
  resolve: (value: Json) => Json,
): { types: readonly string[] | undefined } | { reason: string } {
  const { contentType, headers } = entry;
  if (isObject(headers)) {
    for (const [name, raw] of Object.entries(headers)) {
      if (name.toLowerCase() === "content-type") continue;
      let header: Json;
      try {
        header = resolve(raw);
      } catch (error) {
        if (!(error instanceof UnsupportedConstructError)) throw error;
        return {
          reason: `the part header ${quote(name)} of its encoding cannot be read: ${error.message}`,
        };
      }
      if (isObject(header) && header["required"] === true)
        return {
          reason: `its encoding requires the part header ${quote(name)}, which is not supported`,
        };
    }
  }
  if (contentType === undefined) return { types: undefined };
  const types = typeof contentType === "string" ? splitTypes(contentType) : [];
  return types.length > 0 && types.every(isFileType)
    ? { types }
    : {
        reason: `its encoding has contentType ${quote(contentType)}, which is not supported`,
      };
}

/** Which kinds of part a field takes, as far as its schemas were read. */
export interface Kinds {
  readonly text: boolean;
  readonly object?: "file" | "json";
  readonly fileTypes: readonly string[];
}

const NONE: Kinds = { text: false, fileTypes: [] };

/** Reads the schemas of one field, and collects which kinds of part it takes. */
export class PartReader {
  private kinds = NONE;
  private lossy = false;
  private unchecked = false;
  /** How many schemas were read as files. */
  private files = 0;
  /** A `contentMediaType` that cannot be sent. */
  private refused: unknown;

  constructor(
    private readonly types: readonly string[] | undefined,
    private readonly untypedIsFile: boolean,
  ) {}

  get takesFiles(): boolean {
    return this.kinds.object === "file";
  }

  /** What was taken so far, for {@link restore}. */
  save(): Kinds {
    return this.kinds;
  }

  /** Forgets what was taken since `kinds` was saved; without it, everything. */
  restore(kinds: Kinds = NONE): void {
    this.kinds = kinds;
  }

  /**
   * The part of a schema whose values can be sent. A file and an object
   * cannot be told apart in an argument, so a field takes one or the other:
   * the first that is declared.
   */
  narrow(schema: JsonSchema): Narrowed | undefined {
    this.lossy = false;
    this.unchecked = false;
    const out = this.visit(schema, false, false);
    if (out === undefined) return undefined;
    // A schema that does not say what its values are is kept, for text.
    if (this.kinds === NONE && !this.takeText()) return undefined;
    return { schema: out, lossy: this.lossy, unchecked: this.unchecked };
  }

  part(): FormPart {
    const type = this.types?.[0];
    return {
      ...(this.kinds.text && {
        text: { ...(type !== undefined && { contentType: type }) },
      }),
      ...(this.kinds.object === "json" && {
        json: { contentType: type ?? "application/json" },
      }),
      ...(this.kinds.object === "file" && {
        file: { contentTypes: this.kinds.fileTypes },
      }),
    };
  }

  /** Why a schema of this field was not taken. */
  get reason(): string {
    if (this.refused !== undefined)
      return `its schema has contentMediaType ${quote(this.refused)}, which is not supported`;
    const other = this.types?.find((type) => !isUtf8Type(type));
    return other === undefined
      ? "the description defines no encoding for its value in a multipart body"
      : `its encoding has contentType ${quote(other)}, and text is sent as UTF-8 only`;
  }

  /**
   * True when the description gives no type, or one that passes the test and
   * whose text is UTF-8.
   */
  private single(test: (type: string) => boolean): boolean {
    const { types } = this;
    return (
      types === undefined ||
      (types.length === 1 &&
        types.every((t) => isPartType(t) && isUtf8Type(t) && test(t)))
    );
  }

  private takeText(): boolean {
    if (!this.single((type) => typeMatches(type, "text/*"))) return false;
    this.kinds = { ...this.kinds, text: true };
    return true;
  }

  private takeJson(): boolean {
    if (this.kinds.object === "file" || !this.single(isJsonType)) return false;
    this.kinds = { ...this.kinds, object: "json" };
    return true;
  }

  private takeFile(schema: SchemaObject): JsonSchema | undefined {
    const media = schema["contentMediaType"];
    let fileTypes = this.types;
    if (fileTypes === undefined) {
      // Sent as another type, the file would not be what the API describes.
      if (
        media !== undefined &&
        !(typeof media === "string" && isFileType(media))
      ) {
        this.refused = media;
        return undefined;
      }
      fileTypes =
        // Generators write the general type for a file of any type, so it
        // does not limit the type the agent can give.
        media === undefined ||
        media.toLowerCase() === "application/octet-stream"
          ? []
          : [media];
    }
    if (
      this.kinds.object === "json" ||
      (this.kinds.object === "file" &&
        JSON.stringify(this.kinds.fileTypes) !== JSON.stringify(fileTypes))
    )
      return undefined;
    this.kinds = { ...this.kinds, object: "file", fileTypes };
    this.files++;
    return contentSchema(schema, fileTypes, "file");
  }

  private visit(
    schema: JsonSchema,
    inList: boolean,
    composed: boolean,
  ): JsonSchema | undefined {
    const { kinds, files, unchecked } = this;
    const out = this.read(schema, inList, composed);
    if (out === undefined) Object.assign(this, { kinds, files, unchecked });
    return out;
  }

  private read(
    source: JsonSchema,
    inList: boolean,
    composed: boolean,
  ): JsonSchema | undefined {
    if (typeof source === "boolean") return source ? source : undefined;
    // What is a file is decided by everything that applies, and the file's
    // schema replaces all of it: it describes a string, not the object.
    const all = conjuncts(source);
    const common = commonTypes(source);
    // The outermost annotation wins.
    const merged = (): SchemaObject =>
      Object.assign({}, ...[...all].reverse()) as SchemaObject;
    if (all.some(isFile)) {
      if (
        (common !== undefined && !common.includes("string")) ||
        all.some((part) => has(part, ["contentEncoding", ...STRUCTURE]))
      )
        return undefined;
      if (all.some((part) => has(part, [...VALUE_RULES, ...ALTERNATIVES])))
        this.unchecked = true;
      return this.takeFile(merged());
    }
    if (this.untypedIsFile && !composed && isBare(source))
      return this.takeFile(merged());
    const schema = mergeItems(
      mayBeFile(source) && (common?.includes("string") ?? true)
        ? typeAlternatives(source, common)
        : source,
      this.untypedIsFile,
    ) as SchemaObject;
    const files = this.files;
    // Text in an encoding needs a header that says so, which is deprecated.
    if (Object.hasOwn(schema, "contentEncoding")) return undefined;

    const out: Record<string, unknown> = { ...schema };
    const types = typesOf(schema);
    const fits = (type: unknown): boolean => {
      if (type === "object") return this.takeJson();
      if (type === "array") {
        const { kinds, files, unchecked } = this;
        if (!inList && this.list(schema, out)) return true;
        Object.assign(this, { kinds, files, unchecked });
        return false;
      }
      return (
        ["string", "number", "integer", "boolean"].includes(type as string) &&
        this.takeText()
      );
    };
    let isObjectSchema = false;
    if (types !== undefined) {
      const kept = types.filter(fits);
      if (kept.length === 0) return undefined;
      if (kept.length < types.length) this.lossy = true;
      out["type"] = kept.length === 1 ? kept[0] : kept;
      isObjectSchema = kept.includes("object");
    } else if (
      has(schema, ["properties", "patternProperties", "additionalProperties"])
    ) {
      if (!fits("object")) return undefined;
      isObjectSchema = true;
    } else if (
      has(schema, ["items", "prefixItems", "contains", "unevaluatedItems"])
    ) {
      if (!fits("array")) return undefined;
    }
    // An object is sent as JSON, which can carry whatever is inside it.
    if (isObjectSchema) return out;

    /** The composed schemas that were read as a file, or have one in them. */
    const withFile = new Set<unknown>();
    for (const key of COMPOSITION) {
      const list = schema[key];
      if (!Array.isArray(list)) continue;
      const kept: JsonSchema[] = [];
      for (const item of list as JsonSchema[]) {
        const before = this.files;
        const child = this.visit(item, inList, true);
        if (child !== undefined) {
          kept.push(child);
          if (this.files > before) withFile.add(child);
        } else if (key === "allOf") return undefined;
        else if (!(typeof item === "object" && item["type"] === "null"))
          this.lossy = true;
      }
      if (kept.length === 0 && list.length > 0) return undefined;
      out[key] = kept;
    }
    return this.files > files ? this.aroundFile(out, withFile) : out;
  }

  /**
   * A schema that applies to a file as well, without its rules about the
   * value: those stay for text only. Alternatives with no file among them are
   * such a rule too.
   */
  private aroundFile(
    schema: SchemaObject,
    withFile: ReadonlySet<unknown>,
  ): JsonSchema {
    const out: Record<string, unknown> = { ...schema };
    const rules: Record<string, unknown> = {};
    const all = Array.isArray(schema["allOf"])
      ? (schema["allOf"] as JsonSchema[]).map((item) =>
          typeof item === "boolean" || withFile.has(item)
            ? item
            : this.aroundFile(item, withFile),
        )
      : [];
    for (const key of [...VALUE_RULES, ...ALTERNATIVES]) {
      if (!Object.hasOwn(out, key)) continue;
      const list = (ALTERNATIVES as readonly string[]).includes(key)
        ? (out[key] as JsonSchema[])
        : [];
      const files = list.filter((item) => withFile.has(item)).length;
      if (files === 1 || (files > 1 && key === "anyOf")) continue;
      // Files are not told apart, so one would be every such alternative.
      if (files > 1) all.push({ anyOf: list });
      else rules[key] = out[key];
      Reflect.deleteProperty(out, key);
    }
    if (Object.keys(rules).length > 0) {
      this.unchecked = true;
      if (this.kinds.text)
        all.push({ anyOf: [{ type: ["object", "array"] }, rules] });
    }
    if (all.length > 0) out["allOf"] = all;
    return out;
  }

  /** A list is one part for each item; a list inside a list has no form. */
  private list(schema: SchemaObject, out: Record<string, unknown>): boolean {
    const { items, prefixItems } = schema;
    if (Array.isArray(prefixItems)) {
      const read = (prefixItems as JsonSchema[]).map((item) =>
        this.visit(item, true, false),
      );
      if (read.includes(undefined)) return false;
      out["prefixItems"] = read;
    }
    if (items !== undefined && items !== false) {
      const read = this.visit(items as JsonSchema, true, false);
      if (read === undefined) return false;
      out["items"] = read;
    }
    // Beside `items` it never applies; without, it says what they are.
    const rest = schema["unevaluatedItems"];
    if (isObject(rest) && items === undefined) {
      const read = this.visit(rest as JsonSchema, true, false);
      if (read === undefined) return false;
      out["unevaluatedItems"] = read;
    }
    const { contains } = schema;
    if (contains === false) return false;
    if (isObject(contains) && mayBeFile(contains as JsonSchema)) {
      const read = this.visit(contains as JsonSchema, true, false);
      if (read === undefined) return false;
      out["contains"] = read;
    }
    return this.kinds !== NONE || this.takeText();
  }
}
