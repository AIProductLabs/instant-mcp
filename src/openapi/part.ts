// How one field of a `multipart/form-data` body is written: as text, as JSON,
// or as a file. The description decides; what it does not define is left out.
// A file's schema is replaced by one for the object an agent gives in its
// place: a name and the content, never a path.

import {
  isJsonType,
  isPartType,
  isTypeRange,
  typeMatches,
} from "./media-type.js";
import { isObject, type Json } from "./refs.js";
import { quote } from "./sanitize.js";
import type { FormPart, JsonSchema } from "./types.js";

export const COMPOSITION = ["allOf", "anyOf", "oneOf"] as const;

type SchemaObject = Readonly<Record<string, unknown>>;

/** The part of a field's schema that can be sent. */
export interface Narrowed {
  readonly schema: JsonSchema;
  /** An alternative other than null was removed. */
  readonly lossy: boolean;
}

/** What differs between the versions of the specification for multipart. */
export interface MultipartRules {
  /** `style` and `explode` apply. OpenAPI 3.0 ignores them here. */
  readonly styles: boolean;
  /** A schema that says nothing is a binary file (OpenAPI 3.1). */
  readonly untypedIsFile: boolean;
}

const ANNOTATIONS: ReadonlySet<string> = new Set([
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

function fileSchema(
  source: SchemaObject,
  contentTypes: readonly string[],
): JsonSchema {
  const fixed = contentTypes.length === 1 && isPartType(contentTypes[0] ?? "");
  const contentType =
    contentTypes.length === 0
      ? {
          type: "string",
          description:
            "The file's media type. Default: application/octet-stream",
        }
      : contentTypes.every(isPartType)
        ? { type: "string", enum: contentTypes }
        : {
            type: "string",
            description: `The file's media type, one of: ${contentTypes.join(", ")}`,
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
      filename: {
        type: "string",
        minLength: 1,
        description: "The file's name, without a directory",
      },
      content: {
        type: "string",
        description: "The file's content itself, not a path or a URL",
      },
      encoding: {
        type: "string",
        enum: ["text", "base64"],
        description: "How content is written; base64 for a binary file",
      },
      ...(!fixed && { contentType }),
    },
    required: [
      "filename",
      "content",
      "encoding",
      ...(contentTypes.length > 0 && !fixed ? ["contentType"] : []),
    ],
    additionalProperties: false,
  };
}

/** The media types an Encoding Object lists, or why the field cannot be sent. */
export function partTypes(
  entry: Readonly<Record<string, Json>>,
): { types: readonly string[] | undefined } | { reason: string } {
  const { contentType, headers } = entry;
  if (isObject(headers)) {
    for (const [name, header] of Object.entries(headers))
      if (
        name.toLowerCase() !== "content-type" &&
        isObject(header) &&
        header["required"] === true
      )
        return {
          reason: `its encoding requires the part header ${quote(name)}, which is not supported`,
        };
  }
  if (contentType === undefined) return { types: undefined };
  const types =
    typeof contentType === "string"
      ? contentType.split(",").map((type) => type.trim())
      : [];
  return types.length > 0 &&
    types.every((type) => isPartType(type) || isTypeRange(type))
    ? { types }
    : {
        reason: `its encoding has contentType ${quote(contentType)}, which is not supported`,
      };
}

interface Kinds {
  readonly text: boolean;
  readonly object?: "file" | "json";
  readonly fileTypes: readonly string[];
}

const NONE: Kinds = { text: false, fileTypes: [] };

/** Reads the schemas of one field, and collects which kinds of part it takes. */
export class PartReader {
  private kinds = NONE;
  private lossy = false;

  constructor(
    private readonly types: readonly string[] | undefined,
    private readonly untypedIsFile: boolean,
  ) {}

  get takesFiles(): boolean {
    return this.kinds.object === "file";
  }

  /**
   * The part of a schema whose values can be sent. A file and an object
   * cannot be told apart in an argument, so a field takes one or the other:
   * the first that is declared.
   */
  narrow(schema: JsonSchema): Narrowed | undefined {
    this.lossy = false;
    const out = this.visit(schema, false, false);
    if (out === undefined) return undefined;
    // A schema that does not say what its values are is kept, for text.
    if (this.kinds === NONE && !this.takeText()) return undefined;
    return { schema: out, lossy: this.lossy };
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

  /** The one type every part has, when the description says so. */
  private single(test: (type: string) => boolean): boolean {
    const { types } = this;
    return (
      types === undefined ||
      (types.length === 1 && types.every((t) => isPartType(t) && test(t)))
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
    const fileTypes =
      this.types ??
      (typeof media === "string" &&
      isPartType(media) &&
      !typeMatches(media, "application/octet-stream")
        ? [media]
        : []);
    if (
      this.kinds.object === "json" ||
      (this.kinds.object === "file" &&
        this.kinds.fileTypes.join() !== fileTypes.join())
    )
      return undefined;
    this.kinds = { ...this.kinds, object: "file", fileTypes };
    return fileSchema(schema, fileTypes);
  }

  private visit(
    schema: JsonSchema,
    inList: boolean,
    composed: boolean,
  ): JsonSchema | undefined {
    const before = this.kinds;
    const out = this.read(schema, inList, composed);
    if (out === undefined) this.kinds = before;
    return out;
  }

  private read(
    schema: JsonSchema,
    inList: boolean,
    composed: boolean,
  ): JsonSchema | undefined {
    if (typeof schema === "boolean") return schema ? schema : undefined;
    if (isFile(schema))
      return Object.hasOwn(schema, "contentEncoding")
        ? undefined
        : this.takeFile(schema);
    if (
      this.untypedIsFile &&
      !composed &&
      Object.keys(schema).every((key) => ANNOTATIONS.has(key))
    )
      return this.takeFile(schema);
    // Text in an encoding needs a header that says so, which is deprecated.
    if (Object.hasOwn(schema, "contentEncoding")) return undefined;

    const out: Record<string, unknown> = { ...schema };
    const types = typesOf(schema);
    const fits = (type: unknown): boolean => {
      if (type === "object") return this.takeJson();
      if (type === "array") return !inList && this.list(schema, out);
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
    } else if (has(schema, ["items", "prefixItems"])) {
      if (!fits("array")) return undefined;
    }
    // An object is sent as JSON, which can carry whatever is inside it.
    if (isObjectSchema) return out;

    for (const key of COMPOSITION) {
      const list = schema[key];
      if (!Array.isArray(list)) continue;
      const kept: JsonSchema[] = [];
      for (const item of list as JsonSchema[]) {
        const child = this.visit(item, inList, true);
        if (child !== undefined) kept.push(child);
        else if (key === "allOf") return undefined;
        else if (!(typeof item === "object" && item["type"] === "null"))
          this.lossy = true;
      }
      if (kept.length === 0 && list.length > 0) return undefined;
      out[key] = kept;
    }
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
    return this.kinds !== NONE || this.takeText();
  }
}
