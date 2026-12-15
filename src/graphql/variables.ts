// The input schema of a GraphQL operation, made from its variables
// (specs/209-more-sources, "Variables become the input schema"). The agent
// supplies variables and nothing else, so this schema is everything it can
// send. Descriptions come from the snapshot, which an upstream wrote, and
// are cleaned. An input type used more than once, or recursively, is placed
// in `$defs` once and referred to with a local `$ref`.
import {
  GraphQLBoolean,
  GraphQLFloat,
  GraphQLID,
  GraphQLInt,
  GraphQLString,
  isEnumType,
  isInputObjectType,
  isListType,
  isNonNullType,
  isScalarType,
  typeFromAST,
  valueFromASTUntyped,
  type GraphQLInputObjectType,
  type GraphQLInputType,
  type GraphQLNamedType,
  type GraphQLSchema,
  type OperationDefinitionNode,
} from "graphql";
import type { GraphqlInputSchema, JsonSchema } from "../openapi/types.js";
import { MAX_DESCRIPTION_LENGTH, sanitizeText } from "../openapi/sanitize.js";
import { canonicalJson } from "../mcp-upstream/snapshot.js";

/** Largest input schema, as canonical JSON: the limit of the `mcp` kind. */
export const MAX_GRAPHQL_INPUT_SCHEMA_BYTES = 256 * 1024;
/** Deepest input schema: the limit of the `mcp` kind. */
export const MAX_GRAPHQL_INPUT_SCHEMA_DEPTH = 64;

/** The bounds of GraphQL's `Int`: 32 bits, signed. */
const INT_MIN = -2147483648;
const INT_MAX = 2147483647;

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

function named(type: GraphQLInputType): GraphQLNamedType {
  let t: unknown = type;
  while (isListType(t) || isNonNullType(t))
    t = (t as { ofType: unknown }).ofType;
  return t as GraphQLNamedType;
}

function described(schema: Schema, text: string | null | undefined): Schema {
  const clean = sanitizeText(text ?? undefined, MAX_DESCRIPTION_LENGTH);
  if (clean !== undefined && !Object.hasOwn(schema, "description"))
    define(schema, "description", clean);
  return schema;
}

/** The same schema, which may also be `null`. */
function orNull(schema: Schema): Schema {
  if (typeof schema["type"] === "string" && schema["$ref"] === undefined) {
    const out: Schema = { ...schema, type: [schema["type"], "null"] };
    if (Array.isArray(schema["enum"])) out["enum"] = [...schema["enum"], null];
    return out;
  }
  const { description, ...rest } = schema;
  return {
    ...(description !== undefined && { description }),
    anyOf: [rest, { type: "null" }],
  };
}

/**
 * Which input object types go in `$defs`: those referred to more than once
 * from the variables, counting every field that refers to one. A recursive
 * type is referred to from itself, so it is one of them.
 */
function sharedInputTypes(roots: readonly GraphQLInputType[]): Set<string> {
  const refs = new Map<string, number>();
  const seen = new Set<string>();
  const visit = (type: GraphQLInputType) => {
    const base = named(type);
    if (!isInputObjectType(base)) return;
    refs.set(base.name, (refs.get(base.name) ?? 0) + 1);
    if (seen.has(base.name)) return;
    seen.add(base.name);
    for (const field of Object.values(base.getFields())) visit(field.type);
  };
  for (const root of roots) visit(root);
  return new Set(
    [...refs].filter(([, count]) => count > 1).map(([name]) => name),
  );
}

class Converter {
  readonly defs = new Map<string, Schema>();
  constructor(private readonly shared: ReadonlySet<string>) {}

  /** The schema of a type in a place: nullable unless the type is non-null. */
  type(type: GraphQLInputType): Schema {
    if (isNonNullType(type)) return this.base(type.ofType as GraphQLInputType);
    return orNull(this.base(type));
  }

  /** The schema of a type where null is not accepted, whatever the type says. */
  private nonNull(type: GraphQLInputType): Schema {
    const schema = this.base(
      isNonNullType(type) ? (type.ofType as GraphQLInputType) : type,
    );
    // A custom scalar's schema accepts any value; null is taken out of it.
    return Object.hasOwn(schema, "type") || Object.hasOwn(schema, "$ref")
      ? schema
      : { ...schema, not: { type: "null" } };
  }

  private base(type: GraphQLInputType): Schema {
    if (isListType(type))
      return { type: "array", items: this.type(type.ofType) };
    if (isScalarType(type)) {
      // By name: a schema built from SDL or introspection has its own
      // objects for the five built-in scalars.
      switch (type.name) {
        case GraphQLString.name:
        case GraphQLID.name:
          return { type: "string" };
        case GraphQLInt.name:
          return { type: "integer", minimum: INT_MIN, maximum: INT_MAX };
        case GraphQLFloat.name:
          return { type: "number" };
        case GraphQLBoolean.name:
          return { type: "boolean" };
        default:
          break;
      }
      // A custom scalar accepts what the server says it does: any value.
      return described(
        {},
        [`GraphQL scalar ${type.name}.`, type.description ?? ""]
          .join(" ")
          .trim(),
      );
    }
    if (isEnumType(type))
      return described(
        { type: "string", enum: type.getValues().map((value) => value.name) },
        type.description,
      );
    if (isInputObjectType(type)) {
      if (!this.shared.has(type.name)) return this.object(type);
      if (!this.defs.has(type.name)) {
        // Reserved before it is made, so that a recursive type refers to
        // itself instead of being made again.
        this.defs.set(type.name, {});
        this.defs.set(type.name, this.object(type));
      }
      return { $ref: `#/$defs/${type.name}` };
    }
    // Validation against the schema allows only input types here.
    return {};
  }

  private object(type: GraphQLInputObjectType): Schema {
    const properties: Schema = {};
    const required: string[] = [];
    for (const field of Object.values(type.getFields())) {
      // A field of a `@oneOf` input is written nullable, but the one that is
      // given must not be null: its schema is the type's own, without null.
      const schema = described(
        {
          ...(type.isOneOf ? this.nonNull(field.type) : this.type(field.type)),
        },
        field.description,
      );
      if (field.deprecationReason != null) define(schema, "deprecated", true);
      define(properties, field.name, schema);
      if (isNonNullType(field.type) && field.defaultValue === undefined)
        required.push(field.name);
    }
    const out: Schema = {
      type: "object",
      properties,
      ...(required.length > 0 && { required }),
      additionalProperties: false,
    };
    // `@oneOf`: exactly one field, and not null.
    if (type.isOneOf) {
      out["minProperties"] = 1;
      out["maxProperties"] = 1;
    }
    return described(out, type.description);
  }
}

function depthOf(value: unknown, depth = 0): number {
  if (typeof value !== "object" || value === null) return depth;
  let deepest = depth;
  for (const member of Object.values(value)) {
    const d = depthOf(member, depth + 1);
    if (d > deepest) deepest = d;
    if (deepest > MAX_GRAPHQL_INPUT_SCHEMA_DEPTH) break;
  }
  return deepest;
}

/**
 * The input schema of an operation that validated against `schema`, or the
 * rule that keeps it from being one: it is too large or too deep.
 */
export function variablesSchema(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
): { readonly schema: GraphqlInputSchema } | { readonly rule: string } {
  const variables = (operation.variableDefinitions ?? []).flatMap(
    (definition) => {
      const type = typeFromAST(schema, definition.type) as
        GraphQLInputType | undefined;
      return type === undefined ? [] : [{ definition, type }];
    },
  );
  const converter = new Converter(
    sharedInputTypes(variables.map((v) => v.type)),
  );
  const properties: Schema = {};
  const required: string[] = [];
  for (const { definition, type } of variables) {
    const name = definition.variable.name.value;
    const property = { ...converter.type(type) };
    if (definition.defaultValue !== undefined)
      define(property, "default", valueFromASTUntyped(definition.defaultValue));
    define(properties, name, property);
    if (isNonNullType(type) && definition.defaultValue === undefined)
      required.push(name);
  }
  const defs: Schema = {};
  for (const [name, def] of [...converter.defs].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  ))
    define(defs, name, def);
  const result = {
    type: "object" as const,
    properties: properties as Record<string, JsonSchema>,
    ...(required.length > 0 && { required }),
    additionalProperties: false as const,
    ...(converter.defs.size > 0 && {
      $defs: defs as Record<string, JsonSchema>,
    }),
  };
  if (depthOf(result) > MAX_GRAPHQL_INPUT_SCHEMA_DEPTH)
    return {
      rule: `its input schema is nested more than ${MAX_GRAPHQL_INPUT_SCHEMA_DEPTH} levels deep`,
    };
  const bytes = new TextEncoder().encode(canonicalJson(result)).byteLength;
  if (bytes > MAX_GRAPHQL_INPUT_SCHEMA_BYTES)
    return {
      rule: `its input schema is ${bytes} bytes, more than ${MAX_GRAPHQL_INPUT_SCHEMA_BYTES}; ask for narrower variables, such as an ID in place of a filter object`,
    };
  return { schema: result };
}
