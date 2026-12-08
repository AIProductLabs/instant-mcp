/**
 * Types for the API-description boundary (see docs/architecture.md,
 * "Provider boundaries" -> "API descriptions").
 */
import type { DocumentedResponse } from "./response-schema.js";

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

export interface NormalizedOperation {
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
}

export type LoadWarningCode =
  | "missing-operation-id"
  | "invalid-operation-id"
  | "duplicate-operation-id"
  | "unsupported-construct"
  | "invalid-operation"
  | "ignored-parameter"
  | "ignored-request-body"
  | "unsupported-parameter-style";

export interface LoadWarning {
  readonly code: LoadWarningCode;
  readonly message: string;
  /** `METHOD /path` of the affected operation, when there is one. */
  readonly operation?: string;
}

/** The description format a document declares, as shown to an operator. */
export type DescriptionFormat = "OpenAPI 3.0" | "OpenAPI 3.1" | "Swagger 2.0";

export interface ApiDescription {
  /** Detected from the document's `openapi` or `swagger` field. */
  readonly format: DescriptionFormat;
  readonly title: string;
  readonly version: string;
  /** Sorted by path template, then method. */
  readonly operations: readonly NormalizedOperation[];
  readonly warnings: readonly LoadWarning[];
}

/** Small internal boundary: where normalized operations come from. */
export interface ApiDescriptionSource {
  load(): Promise<ApiDescription>;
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
