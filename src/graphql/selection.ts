// What an operation's `data` looks like, made from what it selects
// (specs/230-graphql-calls). It is a JSON Schema for one use: `validate`
// checks the paths of an operation's `response` section against it, as it
// does against the response an OpenAPI document describes. It says which
// keys an answer can have; it is not used to check an answer.
import {
  getNamedType,
  getNullableType,
  isCompositeType,
  isEnumType,
  isInterfaceType,
  isListType,
  isObjectType,
  isScalarType,
  Kind,
  type FragmentDefinitionNode,
  type GraphQLCompositeType,
  type GraphQLOutputType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from "graphql";
import type { JsonSchema } from "../openapi/types.js";

/** A JSON Schema object under construction: properties by response key. */
interface ObjectShape {
  readonly properties: Map<string, Shape>;
  /**
   * The fragments already spread into this object. A fragment spread twice
   * in one object adds nothing the second time, and is not expanded again:
   * fragments that each spread the one before twice would otherwise take
   * time exponential in their number.
   */
  readonly spread: Set<string>;
}

/** Selections visited for one operation before {@link dataSchema} gives up. */
export const MAX_SELECTIONS = 20_000;

/** What one call of {@link dataSchema} reads, and the work it has left. */
interface Context {
  readonly schema: GraphQLSchema;
  readonly fragments: ReadonlyMap<string, FragmentDefinitionNode>;
  left: number;
}

class GaveUp extends Error {}

const newObject = (): ObjectShape => ({
  properties: new Map(),
  spread: new Set(),
});

type Shape =
  | { readonly kind: "object"; readonly object: ObjectShape }
  | { readonly kind: "array"; readonly items: Shape }
  | { readonly kind: "leaf"; readonly schema: JsonSchema };

const SCALARS: Readonly<Record<string, JsonSchema>> = {
  ID: { type: "string" },
  String: { type: "string" },
  Int: { type: "integer" },
  Float: { type: "number" },
  Boolean: { type: "boolean" },
};

/**
 * The schema of an operation's `data`: an object with a property for each
 * key the answer can have, made from its selection set, its fragments and
 * the schema's types. A custom scalar is any value. Undefined when the
 * operation selects more than {@link MAX_SELECTIONS} times, counting each
 * place a fragment is spread: its paths are then not checked.
 */
export function dataSchema(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: ReadonlyMap<string, FragmentDefinitionNode>,
): JsonSchema | undefined {
  const root =
    operation.operation === "mutation"
      ? schema.getMutationType()
      : schema.getQueryType();
  const object = newObject();
  const context: Context = { schema, fragments, left: MAX_SELECTIONS };
  try {
    if (root !== null && root !== undefined)
      collect(context, root, operation.selectionSet, object);
  } catch (error) {
    if (error instanceof GaveUp) return undefined;
    throw error;
  }
  return toJson({ kind: "object", object });
}

function collect(
  context: Context,
  parent: GraphQLCompositeType,
  selections: SelectionSetNode,
  into: ObjectShape,
): void {
  const { schema, fragments } = context;
  for (const selection of selections.selections) {
    if (--context.left < 0) throw new GaveUp();
    if (selection.kind === Kind.FIELD) {
      const key = selection.alias?.value ?? selection.name.value;
      const name = selection.name.value;
      let shape: Shape;
      if (name === "__typename")
        shape = { kind: "leaf", schema: SCALARS["String"] ?? {} };
      else {
        const field =
          isObjectType(parent) || isInterfaceType(parent)
            ? parent.getFields()[name]
            : undefined;
        // Validated already: a field the type does not have is not reached.
        if (field === undefined) continue;
        shape = shapeOf(context, field.type, selection.selectionSet);
      }
      merge(into, key, shape);
      continue;
    }
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      const condition = selection.typeCondition?.name.value;
      const type = condition === undefined ? parent : schema.getType(condition);
      if (type !== undefined && type !== null && isCompositeType(type))
        collect(context, type, selection.selectionSet, into);
      continue;
    }
    const name = selection.name.value;
    if (into.spread.has(name)) continue;
    into.spread.add(name);
    const fragment = fragments.get(name);
    if (fragment === undefined) continue;
    const type = schema.getType(fragment.typeCondition.name.value);
    if (type !== undefined && type !== null && isCompositeType(type))
      collect(context, type, fragment.selectionSet, into);
  }
}

function shapeOf(
  context: Context,
  type: GraphQLOutputType,
  selections: SelectionSetNode | undefined,
): Shape {
  const nullable = getNullableType(type);
  if (isListType(nullable))
    return {
      kind: "array",
      items: shapeOf(context, nullable.ofType, selections),
    };
  const named = getNamedType(nullable);
  if (selections !== undefined && isCompositeType(named)) {
    const object = newObject();
    collect(context, named, selections, object);
    return { kind: "object", object };
  }
  if (isEnumType(named)) return { kind: "leaf", schema: { type: "string" } };
  if (isScalarType(named))
    return { kind: "leaf", schema: SCALARS[named.name] ?? {} };
  return { kind: "leaf", schema: {} };
}

/** One key selected twice (in the operation and a fragment) is one property. */
function merge(into: ObjectShape, key: string, shape: Shape): void {
  const existing = into.properties.get(key);
  if (existing === undefined) {
    into.properties.set(key, shape);
    return;
  }
  const merged = mergeShapes(existing, shape);
  if (merged !== existing) into.properties.set(key, merged);
}

function mergeShapes(a: Shape, b: Shape): Shape {
  if (a.kind === "object" && b.kind === "object") {
    for (const [key, shape] of b.object.properties) merge(a.object, key, shape);
    for (const name of b.object.spread) a.object.spread.add(name);
    return a;
  }
  if (a.kind === "array" && b.kind === "array")
    return { kind: "array", items: mergeShapes(a.items, b.items) };
  return a;
}

function toJson(shape: Shape): JsonSchema {
  switch (shape.kind) {
    case "leaf":
      return shape.schema;
    case "array":
      return { type: "array", items: toJson(shape.items) };
    case "object":
      return {
        type: "object",
        properties: Object.fromEntries(
          [...shape.object.properties].map(([key, value]) => [
            key,
            toJson(value),
          ]),
        ),
        additionalProperties: false,
      };
  }
}
