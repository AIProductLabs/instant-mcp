// What `refresh` says when a GraphQL schema changed (specs/209-more-sources,
// "The snapshot"): for each listed operation, whether it still validates,
// which of its variables' types changed, and which fields it selects became
// deprecated or changed type. Other changes to the schema are counted.
import {
  findBreakingChanges,
  findDangerousChanges,
  parse,
  TypeInfo,
  visit,
  visitWithTypeInfo,
  type GraphQLSchema,
} from "graphql";
import { canonicalJson } from "../mcp-upstream/snapshot.js";
import type { GraphqlInputSchema } from "../openapi/types.js";
import { readDocument, type DocumentOperation } from "./documents.js";

/** A field an operation selects that is not what it was. */
export interface FieldChange {
  /** `Type.field`. */
  readonly field: string;
  readonly change: "deprecated" | "type";
  /** For `type`: the type before and now, as GraphQL writes it. */
  readonly from?: string;
  readonly to?: string;
}

/** What changed for one listed operation. Only an affected one is reported. */
export interface OperationChange {
  readonly operationId: string;
  /** False when the operation does not validate against the new schema. */
  readonly validates: boolean;
  /** Why it does not, when it does not. */
  readonly problem?: string;
  /** Variables whose type, or an input type under it, changed. */
  readonly variables: readonly string[];
  readonly fields: readonly FieldChange[];
}

interface FieldInfo {
  readonly type: string;
  readonly deprecated: boolean;
}

/** Every field an operation's text selects, by `Type.field`. */
function selectedFields(
  schema: GraphQLSchema,
  text: string,
): Map<string, FieldInfo> {
  const fields = new Map<string, FieldInfo>();
  const info = new TypeInfo(schema);
  visit(
    parse(text),
    visitWithTypeInfo(info, {
      Field() {
        const parent = info.getParentType();
        const definition = info.getFieldDef();
        if (parent == null || definition == null) return;
        fields.set(`${parent.name}.${definition.name}`, {
          type: String(definition.type),
          deprecated: definition.deprecationReason != null,
        });
      },
    }),
  );
  return fields;
}

/**
 * Without descriptions: a change of text is not a change of type. Only the
 * `description` annotation of a schema is left out; in a map of names to
 * schemas (`properties`, `$defs`) a key is a name, and an input field
 * called `description` is kept.
 */
function withoutText(value: unknown, names = false): unknown {
  if (Array.isArray(value)) return value.map((member) => withoutText(member));
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, member] of Object.entries(value))
    if (names || key !== "description")
      Object.defineProperty(out, key, {
        value: withoutText(
          member,
          !names && (key === "properties" || key === "$defs"),
        ),
        enumerable: true,
      });
  return out;
}

/** A variable's schema with every `$defs` entry it reaches, as one string. */
function variableShape(schema: GraphqlInputSchema, name: string): string {
  const property = schema.properties[name];
  const defs = schema.$defs ?? {};
  const reached = new Map<string, unknown>();
  const pending: unknown[] = [property];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next !== "object" || next === null) continue;
    for (const [key, member] of Object.entries(next)) {
      if (key === "$ref" && typeof member === "string") {
        const def = member.replace(/^#\/\$defs\//, "");
        if (!reached.has(def)) {
          reached.set(def, defs[def]);
          pending.push(defs[def]);
        }
      } else pending.push(member);
    }
  }
  return canonicalJson(
    withoutText({
      property: property ?? null,
      defs: Object.fromEntries(reached),
    }),
  );
}

function changedVariables(
  before: DocumentOperation,
  now: DocumentOperation,
): string[] {
  const names = new Set([
    ...Object.keys(before.inputSchema.properties),
    ...Object.keys(now.inputSchema.properties),
  ]);
  return [...names].filter(
    (name) =>
      variableShape(before.inputSchema, name) !==
      variableShape(now.inputSchema, name),
  );
}

function changedFields(
  before: GraphQLSchema,
  now: GraphQLSchema,
  text: string,
): FieldChange[] {
  const old = selectedFields(before, text);
  const changes: FieldChange[] = [];
  for (const [field, info] of selectedFields(now, text)) {
    const was = old.get(field);
    if (was === undefined) continue;
    if (info.deprecated && !was.deprecated)
      changes.push({ field, change: "deprecated" });
    if (info.type !== was.type)
      changes.push({ field, change: "type", from: was.type, to: info.type });
  }
  return changes;
}

/**
 * For each listed operation of a document, what the change from `before` to
 * `now` does to it. `before` is absent when the local snapshot cannot be
 * read: then only whether each operation validates is known. Throws
 * `GraphqlDocumentError` when the document cannot be read at all.
 */
export function compareOperations(
  before: GraphQLSchema | undefined,
  now: GraphQLSchema,
  documentText: string,
  listed: ReadonlySet<string>,
): OperationChange[] {
  const next = readDocument(documentText, now);
  let previous: ReadonlyMap<string, DocumentOperation> | undefined;
  if (before !== undefined) {
    try {
      previous = new Map(
        readDocument(documentText, before).operations.map((op) => [
          op.name,
          op,
        ]),
      );
    } catch {
      previous = undefined;
    }
  }
  const usable = new Map(next.operations.map((op) => [op.name, op]));
  const unusable = new Map(next.unusable.map((op) => [op.name, op.rule]));
  const changes: OperationChange[] = [];
  for (const name of [...listed].sort()) {
    const rule = unusable.get(name);
    const operation = usable.get(name);
    if (operation === undefined) {
      changes.push({
        operationId: name,
        validates: false,
        problem: rule ?? "it is not in the document",
        variables: [],
        fields: [],
      });
      continue;
    }
    const was = previous?.get(name);
    if (was === undefined || before === undefined) continue;
    const variables = changedVariables(was, operation);
    const fields = changedFields(before, now, operation.text);
    if (variables.length > 0 || fields.length > 0)
      changes.push({ operationId: name, validates: true, variables, fields });
  }
  return changes;
}

/** How many changes of the schema break a client, and how many may. */
export function countSchemaChanges(
  before: GraphQLSchema,
  now: GraphQLSchema,
): { readonly breaking: number; readonly dangerous: number } {
  return {
    breaking: findBreakingChanges(before, now).length,
    dangerous: findDangerousChanges(before, now).length,
  };
}
