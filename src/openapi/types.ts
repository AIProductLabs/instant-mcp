/**
 * Types for the API-description boundary (see docs/architecture.md,
 * "Provider boundaries" -> "API descriptions").
 */
import type { DocumentedResponse } from "./response-schema.js";
import type { SecurityAlternative } from "./security.js";

/** A JSON Schema value as it will appear in generated tool metadata. */
export type JsonSchema = boolean | { readonly [keyword: string]: unknown };

export type StandardMethod =
  | "GET"
  | "PUT"
  | "POST"
  | "DELETE"
  | "OPTIONS"
  | "HEAD"
  | "PATCH"
  | "TRACE"
  /** OpenAPI 3.2: a read that has a body. */
  | "QUERY";

/**
 * A method OpenAPI has a field for, or any other one in upper case, from
 * `additionalOperations` of OpenAPI 3.2.
 */
export type HttpMethod = StandardMethod | (string & Record<never, never>);

/** Methods that do not change upstream state. Everything else is a write. */
export const READ_METHODS: ReadonlySet<HttpMethod> = new Set<HttpMethod>([
  "GET",
  "HEAD",
  "OPTIONS",
  "QUERY",
]);

export type ParameterLocation = "path" | "query" | "header" | "cookie";

/**
 * Serialization styles the executor supports: `simple`, `label` and `matrix`
 * in a path, `simple` in a header, `form` in a cookie, and the others in a
 * query. `tabDelimited` is not an OpenAPI style: it is `collectionFormat: tsv`
 * of Swagger 2.0. A combination the specification gives no form to is dropped
 * during normalization with an `unsupported-parameter-style` warning.
 */
export type ParameterStyle =
  | "simple"
  | "label"
  | "matrix"
  | "form"
  | "spaceDelimited"
  | "pipeDelimited"
  | "tabDelimited"
  | "deepObject";

export interface NormalizedParameter {
  readonly name: string;
  readonly in: ParameterLocation;
  readonly required: boolean;
  readonly description?: string;
  readonly deprecated?: boolean;
  /** Defaults per OpenAPI: `form` for query and cookie, `simple` for path and header. */
  readonly style: ParameterStyle;
  /** Defaults per OpenAPI: true for `form`, false otherwise. Always true for `deepObject`. */
  readonly explode: boolean;
  /**
   * The JSON media type of a parameter described with `content`: the value is
   * sent as JSON text. When present, `style` and `explode` are not used.
   */
  readonly content?: string;
  /**
   * True for `in: querystring` of OpenAPI 3.2: an object whose keys are the
   * whole query. The name is only that of the argument; it is never sent.
   */
  readonly wholeQuery?: true;
  /** Self-contained JSON Schema: every local `$ref` is inlined. */
  readonly schema: JsonSchema;
}

/**
 * The kinds of value a field of a `multipart/form-data` body takes, and how
 * each is written. A list is one part for each item.
 */
export interface FormPart {
  /** Text, a number or a boolean. `contentType` is absent for plain text. */
  readonly text?: { readonly contentType?: string };
  /** An object, written as JSON. */
  readonly json?: { readonly contentType: string };
  /**
   * A file: an object with `filename`, `content`, `encoding` (`text` or
   * `base64`) and perhaps `contentType`. `contentTypes` are the media types
   * and ranges the description allows: none means any, and one is always sent.
   */
  readonly file?: { readonly contentTypes: readonly string[] };
}

/** How one field of a form body is written (OpenAPI's Encoding Object). */
export interface FormField {
  readonly name: string;
  readonly style: "form" | "deepObject";
  /** Always true for `deepObject`. */
  readonly explode: boolean;
  /**
   * For `multipart/form-data`, unless the description gives the field a
   * style. When present, `style` and `explode` are not used.
   */
  readonly part?: FormPart;
}

export interface NormalizedRequestBody {
  readonly required: boolean;
  /**
   * The media type sent: `application/json`, an `application/...+json` type
   * as the description names it, `application/x-www-form-urlencoded`, or
   * `multipart/form-data`, to which a request adds its boundary. With `raw`,
   * the first of its types.
   */
  readonly contentType: string;
  /**
   * The fields of an `application/x-www-form-urlencoded` or
   * `multipart/form-data` body. Without it and `raw` the body is sent as JSON.
   */
  readonly form?: readonly FormField[];
  /**
   * For a body that is one text or one file: the argument is an object with
   * `content`, `encoding` (`text` or `base64`) and perhaps `contentType`.
   * `contentTypes` are the media types and ranges the description allows, at
   * least one.
   */
  readonly raw?: { readonly contentTypes: readonly string[] };
  /**
   * For a form: names the description gives to fields that are not sent. No
   * value may set one of them. Absent when there are none.
   */
  readonly omittedFormFields?: readonly string[];
  readonly description?: string;
  /** Self-contained JSON Schema: every local `$ref` is inlined. */
  readonly schema: JsonSchema;
}

/** A value of a JSON document. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [member: string]: JsonValue };

/**
 * The body of a call described by hand, as a value with places for inputs.
 * An argument takes the place of an `input` node as a value; it is never put
 * into text.
 */
export type BodyTemplate =
  | { readonly kind: "fixed"; readonly value: JsonValue }
  | {
      readonly kind: "input";
      readonly name: string;
      /** Left out with its member or list entry when it is not given. */
      readonly optional: boolean;
    }
  | {
      readonly kind: "object";
      readonly members: readonly (readonly [string, BodyTemplate])[];
    }
  | { readonly kind: "list"; readonly items: readonly BodyTemplate[] };

/** Text in an XML body: the operator's, or the place of an input. */
export type XmlValue =
  | { readonly kind: "fixed"; readonly value: string }
  | {
      readonly kind: "input";
      readonly name: string;
      /** Left out when it is not given. */
      readonly optional: boolean;
    };

/**
 * An element of an XML body described by hand. Its names are the operator's
 * and were checked; an argument is only ever text or the value of an
 * attribute.
 */
export interface XmlElement {
  readonly name: string;
  readonly attributes: readonly (readonly [string, XmlValue])[];
  /** Never beside `children`. */
  readonly text?: XmlValue;
  readonly children: readonly XmlElement[];
  /**
   * The input in `text` stands for the element itself, which is left out with
   * it. With `elements`, a list of values repeats the element.
   */
  readonly stands?: "element" | "elements";
}

/**
 * What the operator's `request` section adds to an operation. It comes from
 * the configuration only: the OpenAPI loader never sets it, so an API
 * description cannot.
 */
export interface DescribedCall {
  /**
   * Every query parameter, in the order written. One with a `value` is
   * always sent as it is; the others are in `parameters`.
   */
  readonly query: readonly { readonly name: string; readonly value?: string }[];
  /** Headers that are always sent, by lower-case name. */
  readonly headers: readonly (readonly [string, string])[];
  /** Sent with every call, also when the operation has no body argument. */
  readonly body?:
    | {
        readonly format: "json" | "form";
        readonly contentType: string;
        readonly template: BodyTemplate;
      }
    | {
        readonly format: "xml";
        readonly contentType: string;
        readonly root: XmlElement;
      };
}

/**
 * What an operation is run as: `http` is one request to an API, `mcp` is one
 * `tools/call` to an MCP server, `graphql` is one operation the operator
 * wrote, sent to a GraphQL endpoint, and `soap` is one operation of a SOAP
 * service.
 */
export type OperationKind = "http" | "mcp" | "graphql" | "soap";

/** Every kind this code knows. An operation of any other kind is refused. */
export const OPERATION_KINDS: readonly OperationKind[] = Object.freeze([
  "http",
  "mcp",
  "graphql",
  "soap",
]);

/**
 * An operation of an API: one HTTP request. It is the `http` kind of
 * {@link Operation}.
 */
export interface NormalizedOperation {
  /** Absent means `http`: what the OpenAPI loader gives says nothing. */
  readonly kind?: "http";
  readonly operationId: string;
  /**
   * True when the description gives no `operationId` and the id was made from
   * the method and the path. Absent otherwise.
   */
  readonly madeId?: true;
  readonly method: HttpMethod;
  /**
   * True for an operation of `additionalOperations` (OpenAPI 3.2). Nothing
   * says what its method does, so it is a write unless the operator's entry
   * has `access: read`. Absent otherwise.
   */
  readonly additionalMethod?: true;
  /** Path template exactly as written in the description, e.g. `/pets/{petId}`. */
  readonly pathTemplate: string;
  /** OpenAPI tags, as single-line text. Only `init` reads them, to select by tag. */
  readonly tags?: readonly string[];
  readonly summary?: string;
  readonly description?: string;
  readonly deprecated?: boolean;
  readonly parameters: readonly NormalizedParameter[];
  readonly requestBody?: NormalizedRequestBody;
  /**
   * True for a method of a Google Discovery document that can answer with the
   * content of a file (`alt=media`). The argument for it is offered only
   * where the configuration returns files.
   */
  readonly mediaDownload?: true;
  /** True for any method other than GET, HEAD, OPTIONS, and QUERY. */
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
  /**
   * Present for a call described in the configuration (`request`), and for
   * nothing else.
   */
  readonly described?: DescribedCall;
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

/**
 * The input schema of a GraphQL operation, made from its variables: an
 * object schema with a property for each variable, and no other property.
 */
export interface GraphqlInputSchema {
  readonly type: "object";
  readonly properties: { readonly [variable: string]: JsonSchema };
  readonly required?: readonly string[];
  readonly additionalProperties: false;
  /** Input types used more than once, or recursively. */
  readonly $defs?: { readonly [type: string]: JsonSchema };
}

/** A GraphQL operation is a `query` or a `mutation`; nothing else is accepted. */
export type GraphqlOperationType = "query" | "mutation";

/**
 * A named operation from the operator's GraphQL document: one `POST` to the
 * configured endpoint. It is the `graphql` kind of {@link Operation}. Its
 * text is fixed when the document is read; a call supplies variables only.
 */
export interface GraphqlOperation {
  readonly kind: "graphql";
  /** The operation's name, as the document writes it. */
  readonly operationId: string;
  readonly operationType: GraphqlOperationType;
  /**
   * The text sent as `query`: the operation and the fragments it uses,
   * printed from the parsed document, without comments.
   */
  readonly document: string;
  /** The root fields it selects, in the document's order. */
  readonly rootFields: readonly string[];
  /**
   * The comment lines directly above the operation in the document, the
   * operator's own text. Not yet sanitized.
   */
  readonly description?: string;
  readonly inputSchema: GraphqlInputSchema;
  /**
   * What the answer's `data` can hold, made from what the operation
   * selects: an object schema with a property for each response key. Used
   * to check the paths of its `response` section; never to check an answer.
   */
  readonly dataSchema?: JsonSchema;
  /** A mutation, or a query whose entry says `access: write`. */
  readonly isWrite: boolean;
}

/** The versions of SOAP a service can be called with. */
export type SoapVersion = "1.1" | "1.2";

/**
 * The input schema of a SOAP operation, made from the element its request
 * has: an object schema with that element's fields, and no other property.
 */
export interface SoapInputSchema {
  readonly type: "object";
  readonly description?: string;
  readonly properties: { readonly [field: string]: JsonSchema };
  readonly required?: readonly string[];
  readonly additionalProperties: false;
  /** Types used more than once, or recursively. */
  readonly $defs?: { readonly [type: string]: JsonSchema };
}

/**
 * An operation of a SOAP service, from the snapshot of its WSDL. It is the
 * `soap` kind of {@link Operation}. A call is one `POST` of an envelope made
 * from the WSDL's schemas and the arguments. Only the object that was read
 * from the snapshot can be called: a copy of it does not say how its request
 * is written.
 */
export interface SoapOperation {
  readonly kind: "soap";
  /** The operation's name, as the WSDL writes it. */
  readonly operationId: string;
  /** The WSDL's own text. Not yet sanitized. */
  readonly description?: string;
  readonly soapVersion: SoapVersion;
  /** The SOAP action; empty when the WSDL gives none. */
  readonly action: string;
  /** The element the body of the request has. */
  readonly element: { readonly namespace: string; readonly name: string };
  readonly inputSchema: SoapInputSchema;
  /** True unless the operation's entry says `access: read`. */
  readonly isWrite: boolean;
}

/**
 * One thing the upstream can do: an API operation, a tool of an MCP server,
 * a GraphQL operation, or an operation of a SOAP service.
 */
export type Operation =
  NormalizedOperation | McpOperation | GraphqlOperation | SoapOperation;

/**
 * The kind of an operation; one without a `kind` is `http`. Undefined for a
 * kind this code does not know: such an operation is refused, never taken
 * for one that is sent as an HTTP request.
 */
export function operationKind(operation: Operation): OperationKind | undefined {
  const kind = (operation as { readonly kind?: unknown }).kind;
  if (kind === undefined) return "http";
  return (OPERATION_KINDS as readonly unknown[]).includes(kind)
    ? (kind as OperationKind)
    : undefined;
}

/**
 * True for the `http` kind only: the operation has a method and a path. An
 * operation of an unknown kind is not one.
 */
export function isHttpOperation(
  operation: Operation,
): operation is NormalizedOperation {
  return operationKind(operation) === "http";
}

/** True for the `mcp` kind only. */
export function isMcpOperation(
  operation: Operation,
): operation is McpOperation {
  return operationKind(operation) === "mcp";
}

/** True for the `graphql` kind only. */
export function isGraphqlOperation(
  operation: Operation,
): operation is GraphqlOperation {
  return operationKind(operation) === "graphql";
}

/** True for the `soap` kind only. */
export function isSoapOperation(
  operation: Operation,
): operation is SoapOperation {
  return operationKind(operation) === "soap";
}

export type LoadWarningCode =
  /** No longer given: an operation without an operationId gets a made one. */
  | "missing-operation-id"
  | "invalid-operation-id"
  | "duplicate-operation-id"
  | "unsupported-construct"
  | "invalid-operation"
  | "ignored-parameter"
  | "ignored-request-body"
  | "unsupported-parameter-style"
  /** Parts of a very large input schema accept any value. */
  | "schema-simplified"
  /** A tool of an MCP server that cannot be listed, and is not. */
  | "unusable-tool"
  /** `access: read` for a tool whose own definition says it may destroy. */
  | "read-marked-destructive"
  /** An operation of the GraphQL document that cannot be listed, and is not. */
  | "invalid-graphql-operation"
  /** An operation of the WSDL that cannot be listed, and is not. */
  | "unusable-soap-operation"
  /** A listed SOAP operation is offered without some optional parts. */
  | "soap-part-left-out"
  /** The schema allows nil where `null` is not accepted. */
  | "soap-null-not-offered"
  /** A type that others are made from is offered as itself. */
  | "soap-derived-types"
  /** The text about the fields made the input schema too large. */
  | "soap-documentation-left-out"
  /** The binding asks for a SOAP header, which is not sent. */
  | "soap-header-not-sent"
  /** A policy of the WSDL asks for what is not supported. */
  | "soap-policy"
  /** The WSDL's address is not `api.soap.url`. */
  | "soap-address-differs";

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
  | "OpenAPI 3.2"
  | "Swagger 2.0"
  /** A Google Discovery document, converted to OpenAPI 3.1 in memory. */
  | "Google Discovery"
  /** The snapshot of an MCP server's tool definitions (`api.mcp`). */
  | "MCP tool list"
  /** A GraphQL schema snapshot and the operator's documents (`api.graphql`). */
  | "GraphQL"
  /** The snapshot of a SOAP service's WSDL and its schemas (`api.soap`). */
  | "WSDL 1.1"
  /** Calls described by hand, in the `request` sections of the configuration. */
  | "Configuration";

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
