// The operator's GraphQL document (specs/209-more-sources, "The documents"):
// named queries and mutations, and the fragments they use. It is read once,
// and each operation's text is printed then, so that what is sent is fixed
// before the first call. A call supplies variables only.
import {
  GraphQLError,
  Kind,
  parse,
  print,
  validate,
  visit,
  type DefinitionNode,
  type DocumentNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from "graphql";
import { quote, sanitizeLine } from "../openapi/sanitize.js";
import type {
  GraphqlInputSchema,
  GraphqlOperationType,
  JsonSchema,
} from "../openapi/types.js";
import { dataSchema } from "./selection.js";
import { MAX_GRAPHQL_TOKENS, problemOf, where } from "./snapshot.js";
import { variablesSchema } from "./variables.js";

/** The whole document cannot be used. Says why, with the line and column. */
export class GraphqlDocumentError extends Error {
  override readonly name = "GraphqlDocumentError";
}

/** An operation of the document that can be listed. */
export interface DocumentOperation {
  readonly name: string;
  readonly type: GraphqlOperationType;
  /** What is sent as `query`: the operation and the fragments it uses. */
  readonly text: string;
  readonly rootFields: readonly string[];
  /** The comment lines directly above the operation, when there are any. */
  readonly comment?: string;
  readonly inputSchema: GraphqlInputSchema;
  /** What its `data` can hold: see {@link dataSchema}. Absent when too large to make. */
  readonly dataSchema?: JsonSchema;
  /** Where the operation starts in the document. */
  readonly line: number;
}

/** An operation of the document that cannot be listed, and the rule it breaks. */
export interface UnusableOperation {
  readonly name: string;
  readonly rule: string;
}

export interface DocumentOperations {
  /** Sorted by name. */
  readonly operations: readonly DocumentOperation[];
  readonly unusable: readonly UnusableOperation[];
}

/** Directives whose answers come in parts, which a tool's result cannot be. */
const INCREMENTAL = new Set(["defer", "stream"]);

/** The comment lines directly above line `line` (1-based), without the `#`. */
function commentAbove(
  lines: readonly string[],
  line: number,
): string | undefined {
  const found: string[] = [];
  for (let i = line - 2; i >= 0; i--) {
    const text = (lines[i] ?? "").trim();
    if (!text.startsWith("#")) break;
    found.unshift(text.replace(/^#\s?/, ""));
  }
  const joined = found.join("\n").trim();
  return joined === "" ? undefined : joined;
}

/** The fragments an operation uses, directly or through another fragment. */
function usedFragments(
  node: OperationDefinitionNode,
  fragments: ReadonlyMap<string, FragmentDefinitionNode>,
): FragmentDefinitionNode[] {
  const used = new Set<string>();
  const pending: (OperationDefinitionNode | FragmentDefinitionNode)[] = [node];
  while (pending.length > 0) {
    const next = pending.pop();
    if (next === undefined) break;
    visit(next, {
      FragmentSpread(spread) {
        const name = spread.name.value;
        if (used.has(name)) return;
        used.add(name);
        const fragment = fragments.get(name);
        if (fragment !== undefined) pending.push(fragment);
      },
    });
  }
  // In the document's order, so that the printed text is stable.
  return [...fragments.values()].filter((f) => used.has(f.name.value));
}

/** The names of the root fields, through fragments at the root. */
function rootFields(
  selections: SelectionSetNode,
  fragments: ReadonlyMap<string, FragmentDefinitionNode>,
  seen = new Set<string>(),
): string[] {
  const names: string[] = [];
  for (const selection of selections.selections) {
    if (selection.kind === Kind.FIELD) names.push(selection.name.value);
    else if (selection.kind === Kind.INLINE_FRAGMENT)
      names.push(...rootFields(selection.selectionSet, fragments, seen));
    else if (!seen.has(selection.name.value)) {
      seen.add(selection.name.value);
      const fragment = fragments.get(selection.name.value);
      if (fragment !== undefined)
        names.push(...rootFields(fragment.selectionSet, fragments, seen));
    }
  }
  return [...new Set(names)];
}

function incremental(
  nodes: readonly (OperationDefinitionNode | FragmentDefinitionNode)[],
): string | undefined {
  let found: string | undefined;
  for (const node of nodes)
    visit(node, {
      Directive(directive) {
        if (INCREMENTAL.has(directive.name.value)) {
          found ??= directive.name.value;
        }
      },
    });
  return found;
}

/** True for a document with nothing in it but comments, commas and space. */
export function isEmptyDocument(text: string): boolean {
  return (
    text
      .split(/\r\n|\r|\n/)
      .map((line) => line.replace(/^[\s,\uFEFF]*#.*$/, ""))
      .join("")
      .replace(/[\s,\uFEFF]/g, "") === ""
  );
}

function at(line: number, column: number): string {
  return ` at line ${line}, column ${column}`;
}

function definitionKind(definition: DefinitionNode): string {
  return definition.kind.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
}

/**
 * Read a document against a schema. Throws `GraphqlDocumentError` when the
 * document as a whole cannot be used: it does not parse, holds something
 * other than operations and fragments, or has an operation without a name
 * or two of one name. An operation that is a subscription, asks for an
 * answer in parts or does not validate is `unusable`, with the rule.
 */
export function readDocument(
  text: string,
  schema: GraphQLSchema,
): DocumentOperations {
  // A document of comments only, as init writes it, has no operation yet.
  if (isEmptyDocument(text)) return { operations: [], unusable: [] };
  let document: DocumentNode;
  try {
    document = parse(text, { maxTokens: MAX_GRAPHQL_TOKENS });
  } catch (error) {
    throw new GraphqlDocumentError(
      `it is not a GraphQL document: ${problemOf(error)}${
        error instanceof GraphQLError ? where(error) : ""
      }`,
    );
  }
  const lines = text.split(/\r\n|\r|\n/);
  const operations: OperationDefinitionNode[] = [];
  const fragments = new Map<string, FragmentDefinitionNode>();
  const names = new Set<string>();
  for (const definition of document.definitions) {
    const line = definition.loc?.startToken.line ?? 0;
    const column = definition.loc?.startToken.column ?? 0;
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      const name = definition.name.value;
      if (fragments.has(name))
        throw new GraphqlDocumentError(
          `the fragment ${quote(name)} is defined more than once${at(line, column)}`,
        );
      fragments.set(name, definition);
      continue;
    }
    if (definition.kind !== Kind.OPERATION_DEFINITION)
      throw new GraphqlDocumentError(
        `it holds a ${definitionKind(definition)}${at(line, column)}; a document holds only queries, mutations and fragments`,
      );
    const name = definition.name?.value;
    if (name === undefined)
      throw new GraphqlDocumentError(
        `an operation has no name${at(line, column)}; every operation needs one, which is its operationId`,
      );
    if (names.has(name))
      throw new GraphqlDocumentError(
        `the operation ${quote(name)} is defined more than once${at(line, column)}`,
      );
    names.add(name);
    operations.push(definition);
  }

  const usable: DocumentOperation[] = [];
  const unusable: UnusableOperation[] = [];
  for (const node of operations) {
    const name = node.name?.value ?? "";
    const line = node.loc?.startToken.line ?? 0;
    if (node.operation === "subscription") {
      unusable.push({
        name,
        rule: "it is a subscription, which is not supported: only queries and mutations are",
      });
      continue;
    }
    const used = usedFragments(node, fragments);
    const parts = incremental([node, ...used]);
    if (parts !== undefined) {
      unusable.push({
        name,
        rule: `it uses @${parts}, whose answer comes in parts, which is not supported`,
      });
      continue;
    }
    const own: DocumentNode = {
      kind: Kind.DOCUMENT,
      definitions: [node, ...used],
    };
    // Every fragment it spreads must be in the document: one that is not
    // is reported by validation as an unknown fragment.
    const errors = validate(schema, own);
    const first = errors[0];
    if (first !== undefined) {
      unusable.push({
        name,
        rule: `it does not validate against the schema snapshot: ${
          sanitizeLine(first.message, 300) ?? "invalid"
        }${where(first)}`,
      });
      continue;
    }
    const input = variablesSchema(schema, node);
    if ("rule" in input) {
      unusable.push({ name, rule: input.rule });
      continue;
    }
    const comment = commentAbove(lines, line);
    const data = dataSchema(schema, node, fragments);
    usable.push({
      name,
      type: node.operation,
      text: print(own),
      rootFields: rootFields(node.selectionSet, fragments),
      ...(comment !== undefined && { comment }),
      inputSchema: input.schema,
      ...(data !== undefined && { dataSchema: data }),
      line,
    });
  }
  const byName = (a: { name: string }, b: { name: string }) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  return {
    operations: usable.sort(byName),
    unusable: unusable.sort(byName),
  };
}

/** The problem of an unusable operation, as one message. */
export function unusableMessage(operation: UnusableOperation): string {
  return `the GraphQL operation ${quote(operation.name)} cannot be listed: ${operation.rule}`;
}
