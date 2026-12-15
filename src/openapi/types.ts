/**
 * Types for the API-description boundary (see docs/architecture.md,
 * "Provider boundaries" -> "API descriptions").
 */
import type { DocumentedResponse } from "./response-schema.js";
import type { SecurityAlternative } from "./security.js";

/** A JSON Schema value as it will appear in generated tool metadata. */
export type JsonSchema = boolean | { readonly [keyword: string]: unknown };

export type HttpMethod =
  "GET" | "PUT" | "POST" | "DELETE" | "OPTIONS" | "HEAD" | "PATCH" | "TRACE";

/** Methods that do not change upstream state. Everything else is a write. */
export const READ_METHODS: ReadonlySet<HttpMethod> = new Set<HttpMethod>([
  "GET",
  "HEAD",
  "OPTIONS",
]);

export type ParameterLocation = "path" | "query" | "header";

/**
 * Serialization styles the executor supports. Path and header parameters use
 * `simple`; query parameters use `form`. Other OpenAPI styles are dropped
 * during normalization with an `unsupported-parameter-style` warning.
 */
export type ParameterStyle = "simple" | "form";

export interface NormalizedParameter {
  readonly name: string;
  readonly in: ParameterLocation;
  readonly required: boolean;
  readonly description?: string;
  readonly deprecated?: boolean;
  /** Defaults per OpenAPI: `form` for query, `simple` for path and header. */
  readonly style: ParameterStyle;
  /** Defaults per OpenAPI: true for `form`, false otherwise. */
  readonly explode: boolean;
  /** Self-contained JSON Schema: every local `$ref` is inlined. */
  readonly schema: JsonSchema;
}

export interface NormalizedRequestBody {
  readonly required: boolean;
  /** Only `application/json` is supported in the MVP. */
  readonly contentType: "application/json";
  readonly description?: string;
  /** Self-contained JSON Schema: every local `$ref` is inlined. */
  readonly schema: JsonSchema;
}

/**
 * What an operation is run as: `http` is one request to an API, `mcp` is one
 * `tools/call` to an MCP server.
 */
export type OperationKind = "http" | "mcp";

/**
 * An operation of an API: one HTTP request. It is the `http` kind of
 * {@link Operation}.
 */
export interface NormalizedOperation {
  /** Absent means `http`: what the OpenAPI loader gives says nothing. */
  readonly kind?: "http";
  readonly operationId: string;
  readonly method: HttpMethod;
  /** Path template exactly as written in the description, e.g. `/pets/{petId}`. */
  readonly pathTemplate: string;
  /** OpenAPI tags, as single-line text. Only `init` reads them, to select by tag. */
  readonly tags?: readonly string[];
  readonly summary?: string;
  readonly description?: string;
  readonly deprecated?: boolean;
  readonly parameters: readonly NormalizedParameter[];
  readonly requestBody?: NormalizedRequestBody;
  /** True for any method other than GET, HEAD, and OPTIONS. */
  readonly isWrite: boolean;
  /**
   * The schemas the description gives for a successful JSON response, when
   * it gives any. Only `validate` reads them, to check response paths.
   */
  readonly documentedResponse?: DocumentedResponse;
  /**
   * The headers the description's `security` asks for, one entry for each
   * alternative. Absent when a call needs none. Only `validate` reads it, to
   * say which header the configuration does not send.
   */
  readonly documentedSecurity?: readonly SecurityAlternative[];
}

/**
 * The input schema of a tool of an MCP server: an object schema, kept as the
 * server wrote it. Unlike the schema made for an API operation, nothing says
 * which keywords it has.
 */
export interface McpInputSchema {
  readonly type: "object";
  readonly [keyword: string]: unknown;
}

/**
 * What was pinned of the definition an {@link McpOperation} was made from:
 * SHA-256 hashes, never the definition's text. A call compares them with
 * what the MCP server lists now.
 */
export interface PinnedDefinition {
  /** The fingerprint of the definition: the hash of its seven fields. */
  readonly fingerprint: string;
  /** The hash of each of the seven fields, by the field's name. */
  readonly fields: Readonly<Record<string, string>>;
}

/**
 * A tool of an MCP server: one `tools/call`. It is the `mcp` kind of
 * {@link Operation}. It has no method, no path, no parameters and no request
 * body, and none is invented for it: the arguments are one JSON object, as
 * the input schema describes it.
 */
export interface McpOperation {
  readonly kind: "mcp";
  /** The tool's name, exactly as the MCP server writes it. */
  readonly operationId: string;
  /** One line. Not yet sanitized. */
  readonly title?: string;
  /** Not yet sanitized. */
  readonly description?: string;
  readonly inputSchema: McpInputSchema;
  /** The schema of a result's structured content, when the server gives one. */
  readonly outputSchema?: JsonSchema;
  /** Whether policy treats a call as a write. Decided by whatever made the operation. */
  readonly isWrite: boolean;
  /**
   * What the server's own definition says of a write. Hints, passed on as
   * hints: an absent `destructive` is read as true and an absent
   * `idempotent` as false.
   */
  readonly destructive?: boolean;
  readonly idempotent?: boolean;
  /**
   * The pin of the definition, from the snapshot. Absent for an operation
   * that was not made from a snapshot: nothing then says what was approved,
   * and the operation is not called.
   */
  readonly pinned?: PinnedDefinition;
}

/** One thing the upstream can do: an API operation, or a tool of an MCP server. */
export type Operation = NormalizedOperation | McpOperation;

/** The kind of an operation; one without a `kind` is `http`. */
export function operationKind(operation: Operation): OperationKind {
  return operation.kind === "mcp" ? "mcp" : "http";
}

/** True for the `http` kind: the operation has a method and a path. */
export function isHttpOperation(
  operation: Operation,
): operation is NormalizedOperation {
  return operation.kind !== "mcp";
}

export type LoadWarningCode =
  | "missing-operation-id"
  | "invalid-operation-id"
  | "duplicate-operation-id"
  | "unsupported-construct"
  | "invalid-operation"
  | "ignored-parameter"
  | "ignored-request-body"
  | "unsupported-parameter-style"
  /** A tool of an MCP server that cannot be listed, and is not. */
  | "unusable-tool"
  /** `access: read` for a tool whose own definition says it may destroy. */
  | "read-marked-destructive";

export interface LoadWarning {
  readonly code: LoadWarningCode;
  readonly message: string;
  /** `METHOD /path` of the affected operation, when there is one. */
  readonly operation?: string;
}

/** Upper bound on operations in one document, unless configured otherwise. */
export const DEFAULT_MAX_OPERATIONS = 5_000;

/** The description format a document declares, as shown to an operator. */
export type DescriptionFormat =
  | "OpenAPI 3.0"
  | "OpenAPI 3.1"
  | "Swagger 2.0"
  /** A Google Discovery document, converted to OpenAPI 3.1 in memory. */
  | "Google Discovery"
  /** The snapshot of an MCP server's tool definitions (`api.mcp`). */
  | "MCP tool list";

/**
 * What a source gives. `O` is the kind of its operations: an OpenAPI
 * document gives `http` operations only, which is the default.
 */
export interface ApiDescription<O extends Operation = NormalizedOperation> {
  /** Detected from the document's `openapi` or `swagger` field. */
  readonly format: DescriptionFormat;
  readonly title: string;
  readonly version: string;
  /** Sorted by path template, then method. */
  readonly operations: readonly O[];
  readonly warnings: readonly LoadWarning[];
}

/**
 * Small internal boundary: where operations come from. A source may give
 * either kind; the catalog and the runtime handle both.
 */
export interface ApiDescriptionSource {
  load(): Promise<ApiDescription<Operation>>;
}

export type OpenApiLoadErrorCode =
  | "file-not-found"
  | "not-a-file"
  | "too-large"
  | "hash-mismatch"
  | "parse-error"
  | "invalid-document"
  | "unsupported-version"
  | "limit-exceeded";

/** The whole document was rejected. Operation-level problems are warnings instead. */
export class OpenApiLoadError extends Error {
  override readonly name = "OpenApiLoadError";
  constructor(
    readonly code: OpenApiLoadErrorCode,
    message: string,
  ) {
    super(message);
  }
}
