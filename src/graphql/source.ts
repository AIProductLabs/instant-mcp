// The catalog source for a GraphQL endpoint (specs/228-graphql-kind): the
// schema snapshot, checked against its pin, and the operator's document of
// named operations, each validated against the snapshot. It reads two local
// files and makes no request.
import type { GraphQLSchema } from "graphql";
import { CatalogError } from "../catalog/index.js";
import type {
  GraphqlUpstreamSettings,
  OperationPolicy,
} from "../config/index.js";
import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  readBoundedBytes,
} from "../openapi/parse.js";
import { quote } from "../openapi/sanitize.js";
import { sha256Hex } from "../openapi/source.js";
import {
  OpenApiLoadError,
  type ApiDescription,
  type ApiDescriptionSource,
  type GraphqlOperation,
  type LoadWarning,
} from "../openapi/types.js";
import {
  GraphqlDocumentError,
  readDocument,
  unusableMessage,
  type DocumentOperation,
  type UnusableOperation,
} from "./documents.js";
import { GraphqlSchemaError, parseSchemaSnapshot } from "./snapshot.js";

/** The description format of a GraphQL configuration, as shown to an operator. */
export const GRAPHQL_DESCRIPTION_FORMAT = "GraphQL";

type Entries = ReadonlyMap<string, Pick<OperationPolicy, "access">>;

/**
 * The operation a document's operation is, for its entry. A mutation is a
 * write; a query is one when its entry says `access: write`.
 */
export function graphqlOperation(
  operation: DocumentOperation,
  access: OperationPolicy["access"],
): GraphqlOperation {
  return Object.freeze({
    kind: "graphql",
    operationId: operation.name,
    operationType: operation.type,
    document: operation.text,
    rootFields: Object.freeze([...operation.rootFields]),
    ...(operation.comment !== undefined && {
      description: operation.comment,
    }),
    inputSchema: operation.inputSchema,
    ...(operation.dataSchema !== undefined && {
      dataSchema: operation.dataSchema,
    }),
    isWrite: operation.type === "mutation" || access === "write",
  });
}

/** Read a file the source needs, with the name it has for the operator. */
async function readFile(
  path: string,
  maxBytes: number,
  what: string,
): Promise<Uint8Array> {
  try {
    return await readBoundedBytes(path, maxBytes);
  } catch (error) {
    if (!(error instanceof OpenApiLoadError)) throw error;
    // The reader's messages name the file it usually reads.
    throw new OpenApiLoadError(
      error.code,
      error.message.replace("OpenAPI document", what),
    );
  }
}

/** Read the snapshot, check it against its pin, and build the schema. */
export async function readPinnedSchema(
  path: string,
  expectedSha256: string,
  maxBytes: number = DEFAULT_MAX_DOCUMENT_BYTES,
): Promise<GraphQLSchema> {
  const bytes = await readFile(path, maxBytes, "GraphQL schema snapshot");
  const expected = expectedSha256.toLowerCase();
  const actual = sha256Hex(bytes);
  if (actual !== expected)
    throw new OpenApiLoadError(
      "hash-mismatch",
      `${path} does not match api.graphql.sha256: expected ${expected}, actual ${actual}. ` +
        "The file changed since it was pinned. Run 'instant-mcp refresh' to see what the endpoint's schema is now, and 'instant-mcp refresh --write' to pin it.",
    );
  try {
    return parseSchemaSnapshot(bytes);
  } catch (error) {
    if (!(error instanceof GraphqlSchemaError)) throw error;
    throw new OpenApiLoadError(
      "invalid-document",
      `${path} is not a GraphQL schema snapshot: ${error.message}`,
    );
  }
}

/** Read the operator's document as text. */
export async function readDocumentText(
  path: string,
  maxBytes: number = DEFAULT_MAX_DOCUMENT_BYTES,
): Promise<string> {
  const bytes = await readFile(path, maxBytes, "GraphQL document");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new OpenApiLoadError(
      "parse-error",
      `${path} is not a GraphQL document: it is not UTF-8 text`,
    );
  }
}

/** The operations of a document, read against a schema. */
export function documentOperations(
  path: string,
  text: string,
  schema: GraphQLSchema,
): {
  readonly operations: readonly DocumentOperation[];
  readonly unusable: readonly UnusableOperation[];
} {
  try {
    return readDocument(text, schema);
  } catch (error) {
    if (!(error instanceof GraphqlDocumentError)) throw error;
    throw new OpenApiLoadError(
      "parse-error",
      `${path} cannot be used: ${error.message}`,
    );
  }
}

/**
 * The description a document gives for a configuration's entries. A listed
 * operation that cannot be one, and a listed mutation with `access: read`,
 * are a `CatalogError` that names the operation and the rule; an operation
 * that is not listed and cannot be one is a warning.
 */
export function describeGraphql(
  url: string,
  read: {
    readonly operations: readonly DocumentOperation[];
    readonly unusable: readonly UnusableOperation[];
  },
  entries: Entries,
): ApiDescription<GraphqlOperation> {
  const issues: string[] = [];
  for (const operation of read.unusable)
    if (entries.has(operation.name)) issues.push(unusableMessage(operation));
  for (const operation of read.operations)
    if (
      operation.type === "mutation" &&
      entries.get(operation.name)?.access === "read"
    )
      issues.push(
        `the GraphQL operation ${quote(operation.name)} is a mutation and has access: read; a mutation is always a write, so remove access and give it allowWrite: true`,
      );
  if (issues.length > 0) throw new CatalogError(issues);
  const warnings: LoadWarning[] = read.unusable.map((operation) => ({
    code: "invalid-graphql-operation",
    message: unusableMessage(operation),
  }));
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    // The configuration checked it; kept as written otherwise.
  }
  return {
    format: GRAPHQL_DESCRIPTION_FORMAT,
    title: `GraphQL endpoint ${host}`,
    version: "",
    operations: read.operations.map((operation) =>
      graphqlOperation(operation, entries.get(operation.name)?.access),
    ),
    warnings,
  };
}

export interface GraphqlSourceOptions {
  /** The allowlist: whether a query is a write is read from its entry. */
  readonly operations: Entries;
  /** Reject a snapshot, or a document, larger than this. Defaults to 5 MiB. */
  readonly maxBytes?: number;
}

/**
 * Gives the operations of a GraphQL endpoint from its pinned snapshot and
 * the operator's document. No request is made: `validate`, and the start of
 * `serve`, stay offline.
 */
export class GraphqlSource implements ApiDescriptionSource {
  constructor(
    private readonly settings: GraphqlUpstreamSettings,
    private readonly options: GraphqlSourceOptions,
  ) {}

  async load(): Promise<ApiDescription<GraphqlOperation>> {
    const { settings, options } = this;
    const schema = await readPinnedSchema(
      settings.schema,
      settings.sha256,
      options.maxBytes,
    );
    const text = await readDocumentText(settings.documents, options.maxBytes);
    return describeGraphql(
      settings.url,
      documentOperations(settings.documents, text, schema),
      options.operations,
    );
  }
}
