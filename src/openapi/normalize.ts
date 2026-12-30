import {
  DEFAULT_RESOLVE_LIMITS,
  UnsupportedConstructError,
  derefObject,
  resolvePathItem,
  inlineSchema,
  isObject,
  SchemaBudgetError,
  type Json,
  type JsonObject,
  type ResolveLimits,
  type SchemaBudget,
} from "./refs.js";
import {
  formBody,
  isEmptyForm,
  narrow,
  type FormBody,
  type Kind,
} from "./form-body.js";
import { DefinitionNames } from "./definitions.js";
import { madeOperationId } from "./made-id.js";
import {
  FORM_MEDIA_TYPE,
  isJsonSuffixType,
  isJsonType,
  isSingleBodyType,
  JSON_MEDIA_TYPE,
  MULTIPART_MEDIA_TYPE,
} from "./media-type.js";
import { rawBody } from "./raw-body.js";
import { documentedResponse } from "./response-schema.js";
import { documentedSecurity, securityWarnings } from "./security.js";
import {
  hasUnsafeNameChars,
  MAX_DESCRIPTION_LENGTH,
  MAX_SUMMARY_LENGTH,
  quote,
  sanitizeLine,
  sanitizeText,
} from "./sanitize.js";
import {
  convertBody,
  convertParameter,
  detectFormat,
  isSwagger2,
} from "./swagger2.js";
import { convertDiscovery, isDiscovery } from "../discovery/convert.js";
import {
  DEFAULT_MAX_OPERATIONS,
  OpenApiLoadError,
  READ_METHODS,
  type ApiDescription,
  type HttpMethod,
  type JsonSchema,
  type LoadWarning,
  type NormalizedOperation,
  type NormalizedParameter,
  type NormalizedRequestBody,
  type ParameterLocation,
  type ParameterStyle,
  type StandardMethod,
} from "./types.js";

const METHODS: readonly StandardMethod[] = [
  "GET",
  "PUT",
  "POST",
  "DELETE",
  "OPTIONS",
  "HEAD",
  "PATCH",
  "TRACE",
  "QUERY",
];

/**
 * Upper bound on an operationId, in characters. Any other non-empty string
 * is accepted; the catalog derives an MCP-safe tool name from it.
 */
export const MAX_OPERATION_ID_LENGTH = 512;
const HEADER_TOKEN_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;
const PATH_TEMPLATE_PARAM = /\{([^{}]*)\}/g;
/** RFC 3986 path characters plus template braces; no query, fragment, or whitespace. */
const PATH_TEMPLATE_CHARS = /^\/[A-Za-z0-9\-._~!$&'()*+,;=:@%/{}]*$/;

/**
 * Header parameters the runtime owns. OpenAPI already says Accept,
 * Content-Type, and Authorization header parameters are ignored; the rest
 * would let a tool argument affect routing, framing, or credentials.
 */
const RESERVED_HEADERS = new Set([
  "accept",
  "authorization",
  "connection",
  "content-length",
  "content-type",
  "cookie",
  "expect",
  "forwarded",
  "host",
  "keep-alive",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function isReservedHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    RESERVED_HEADERS.has(lower) ||
    lower.startsWith("proxy-") ||
    lower.startsWith("x-forwarded-")
  );
}

export interface NormalizeOptions {
  readonly limits?: Partial<ResolveLimits>;
  /** Upper bound on operations in one document. */
  readonly maxOperations?: number;
}

export { DEFAULT_MAX_OPERATIONS };

class OperationSkip extends Error {
  constructor(
    readonly code: LoadWarning["code"],
    message: string,
  ) {
    super(message);
  }
}

function requireObject(value: Json | undefined, where: string): JsonObject {
  if (!isObject(value))
    throw new OpenApiLoadError(
      "invalid-document",
      `${where} must be an object`,
    );
  return value;
}

/**
 * Validate an already-parsed OpenAPI 3.0, 3.1 or 3.2 or Swagger 2.0 document and normalize every
 * operation. Document-level problems throw {@link OpenApiLoadError};
 * operation-level problems skip that operation and add a warning.
 */
export function normalizeOpenApiDocument(
  document: Json,
  options: NormalizeOptions = {},
): ApiDescription {
  const limits: ResolveLimits = {
    ...DEFAULT_RESOLVE_LIMITS,
    ...options.limits,
  };
  const maxOperations = options.maxOperations ?? DEFAULT_MAX_OPERATIONS;

  const root = requireObject(document, "OpenAPI document");
  if (isDiscovery(root)) return normalizeDiscovery(root, options);
  const format = detectFormat(root);
  if (format === undefined) {
    const version = root["openapi"];
    if (typeof version === "string") {
      throw new OpenApiLoadError(
        "unsupported-version",
        `OpenAPI version ${quote(version)} is not supported; use 3.0.x, 3.1.x or 3.2.x, or Swagger 2.0`,
      );
    }
    const swagger = root["swagger"];
    throw new OpenApiLoadError(
      "unsupported-version",
      swagger === undefined
        ? 'missing "openapi" version field (or "swagger" for a Swagger 2.0 document)'
        : `Swagger version ${quote(swagger)} is not supported; use Swagger 2.0, or OpenAPI 3.0.x, 3.1.x or 3.2.x`,
    );
  }
  const swagger2 = isSwagger2(root);
  // Swagger 2.0 schemas follow the same rules as OpenAPI 3.0 ones: boolean
  // exclusive bounds, siblings of "$ref" ignored, no boolean schemas.
  const openapi32 = format === "OpenAPI 3.2";
  const openapi30 = format !== "OpenAPI 3.1" && !openapi32;

  const info = requireObject(root["info"], '"info"');
  const title = sanitizeLine(info["title"], MAX_SUMMARY_LENGTH);
  const apiVersion = sanitizeLine(info["version"], MAX_SUMMARY_LENGTH);
  if (title === undefined)
    throw new OpenApiLoadError(
      "invalid-document",
      '"info.title" must be a non-empty string',
    );
  if (apiVersion === undefined) {
    throw new OpenApiLoadError(
      "invalid-document",
      '"info.version" must be a non-empty string',
    );
  }

  const paths =
    root["paths"] === undefined ? {} : requireObject(root["paths"], '"paths"');

  const warnings: LoadWarning[] = securityWarnings(root);
  const operations: NormalizedOperation[] = [];
  // Every operationId written in the document, including operations that are
  // later skipped, so duplicate handling does not depend on other problems.
  const idCounts = new Map<string, number>();
  const budget: SchemaBudget = { used: 0 };
  let seen = 0;

  for (const [pathTemplate, rawPathItem] of Object.entries(paths)) {
    // Specification extensions are allowed in the Paths Object.
    if (pathTemplate.startsWith("x-")) continue;
    if (!pathTemplate.startsWith("/")) {
      throw new OpenApiLoadError(
        "invalid-document",
        `path ${quote(pathTemplate)} must start with "/"`,
      );
    }
    let pathItem: JsonObject;
    try {
      const resolved = resolvePathItem(root, rawPathItem);
      pathItem = resolved.pathItem;
      for (const field of resolved.overlaps) {
        warnings.push({
          code: "unsupported-construct",
          message: `path ${quote(pathTemplate)}: ${quote(field)} is defined both next to "$ref" and in the referenced path item; using the local definition`,
        });
      }
    } catch (error) {
      if (!(error instanceof UnsupportedConstructError)) throw error;
      warnings.push({
        code: "unsupported-construct",
        message: `path ${quote(pathTemplate)} skipped: ${error.message}`,
      });
      continue;
    }

    const found = pathOperations(pathItem, openapi32);
    for (const problem of found.problems) {
      warnings.push({
        code: "invalid-operation",
        message: `path ${quote(pathTemplate)}: ${problem}`,
      });
    }
    for (const { method, rawOperation, additional } of found.operations) {
      if (++seen > maxOperations) {
        throw new OpenApiLoadError(
          "limit-exceeded",
          `document has more than ${maxOperations} operations`,
        );
      }
      if (
        isObject(rawOperation) &&
        typeof rawOperation["operationId"] === "string"
      ) {
        const id = rawOperation["operationId"];
        idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
      }
      const label = `${method} ${sanitizeLine(pathTemplate, 200) ?? ""}`;
      try {
        operations.push(
          normalizeOperation({
            root,
            openapi30,
            openapi32,
            swagger2,
            limits,
            budget,
            names: new DefinitionNames(),
            method,
            additional,
            pathTemplate,
            pathItem,
            rawOperation,
            warnings,
            label,
            onSimplified: (parts) => {
              warnings.push({
                code: "schema-simplified",
                message: `${label}: the input schema is too large, so these parts accept any value and only the API checks them: ${partList(parts)}`,
                operation: label,
              });
            },
          }),
        );
      } catch (error) {
        if (error instanceof SchemaBudgetError) {
          throw new OpenApiLoadError("limit-exceeded", error.message);
        } else if (error instanceof OperationSkip) {
          warnings.push({
            code: error.code,
            message: `${label} skipped: ${error.message}`,
            operation: label,
          });
        } else if (error instanceof UnsupportedConstructError) {
          warnings.push({
            code: "unsupported-construct",
            message: `${label} skipped: ${error.message}`,
            operation: label,
          });
        } else {
          throw error;
        }
      }
    }
  }

  // operationIds must be unique. Drop every operation sharing one so the
  // result does not depend on document order. An id in the document wins over
  // the same id made for another operation: that one is dropped, not given
  // another id, because its id must not depend on the other operations.
  const madeCounts = new Map<string, number>();
  for (const { madeId, operationId } of operations) {
    if (madeId === true)
      madeCounts.set(operationId, (madeCounts.get(operationId) ?? 0) + 1);
  }
  const unique = operations.filter((op) => {
    const written = idCounts.get(op.operationId) ?? 0;
    if (
      op.madeId === true
        ? written === 0 && madeCounts.get(op.operationId) === 1
        : written === 1
    )
      return true;
    const label = `${op.method} ${sanitizeLine(op.pathTemplate, 200) ?? ""}`;
    warnings.push({
      code: "duplicate-operation-id",
      message:
        op.madeId === true
          ? `${label} skipped: it has no operationId, and the one made for it, ${quote(op.operationId)}, is used by another operation`
          : `${label} skipped: operationId ${quote(op.operationId)} is used by more than one operation`,
      operation: label,
    });
    return false;
  });

  // The methods of `additionalOperations` come last, by name.
  const rank = ({ method }: NormalizedOperation) => {
    const at = (METHODS as readonly string[]).indexOf(method);
    return at < 0 ? METHODS.length : at;
  };
  unique.sort((a, b) =>
    a.pathTemplate === b.pathTemplate
      ? rank(a) - rank(b) || (a.method < b.method ? -1 : 1)
      : a.pathTemplate < b.pathTemplate
        ? -1
        : 1,
  );

  return { format, title, version: apiVersion, operations: unique, warnings };
}

interface PathOperation {
  readonly method: HttpMethod;
  readonly rawOperation: Json;
  /** From `additionalOperations`. */
  readonly additional: boolean;
}

/**
 * A method of `additionalOperations` that can be sent. The HTTP client writes
 * every method in upper case, so one with a lower-case letter would be sent as
 * another method.
 */
const ADDITIONAL_METHOD = /^[!#$%&'*+.^_`|~0-9A-Z-]{1,32}$/;

/**
 * The operations of a resolved Path Item. `query` and `additionalOperations`
 * are fields of OpenAPI 3.2; before it they say nothing.
 */
function pathOperations(
  pathItem: JsonObject,
  openapi32: boolean,
): { operations: PathOperation[]; problems: string[] } {
  const operations: PathOperation[] = [];
  const problems: string[] = [];
  for (const method of METHODS) {
    if (method === "QUERY" && !openapi32) continue;
    const rawOperation = pathItem[method.toLowerCase()];
    if (rawOperation !== undefined)
      operations.push({ method, rawOperation, additional: false });
  }
  const more = openapi32 ? pathItem["additionalOperations"] : undefined;
  if (more === undefined) return { operations, problems };
  if (!isObject(more)) {
    problems.push('"additionalOperations" skipped: it must be an object');
    return { operations, problems };
  }
  for (const [method, rawOperation] of Object.entries(more)) {
    const upper = method.toUpperCase();
    const problem = (METHODS as readonly string[]).includes(upper)
      ? `it has a field of its own, ${quote(upper.toLowerCase())}`
      : upper === "CONNECT"
        ? "it opens a tunnel and is not a call"
        : !ADDITIONAL_METHOD.test(method)
          ? "only a method in upper case, of at most 32 characters, can be sent"
          : undefined;
    if (problem === undefined)
      operations.push({ method, rawOperation, additional: true });
    else
      problems.push(
        `method ${quote(method)} of "additionalOperations" skipped: ${problem}`,
      );
  }
  return { operations, problems };
}

/** The operation of a resolved Path Item with this method, as it is written. */
export function operationAt(
  pathItem: JsonObject,
  method: string,
): Json | undefined {
  return pathOperations(pathItem, true).operations.find(
    (operation) => operation.method === method,
  )?.rawOperation;
}

/**
 * A Google Discovery document: converted to OpenAPI 3.1, then read as one.
 * The normalizer's warnings name an operation as `METHOD /path`; the method
 * id is added so that the operator can find it in Google's document.
 */
function normalizeDiscovery(
  root: JsonObject,
  options: NormalizeOptions,
): ApiDescription {
  const converted = convertDiscovery(root, {
    maxOperations: options.maxOperations ?? DEFAULT_MAX_OPERATIONS,
  });
  const description = normalizeOpenApiDocument(converted.document, options);
  const warnings = description.warnings.map((warning) => {
    const id =
      warning.operation === undefined
        ? undefined
        : converted.methodIds.get(warning.operation);
    return id === undefined
      ? warning
      : { ...warning, message: `${id}: ${warning.message}` };
  });
  return {
    ...description,
    format: "Google Discovery",
    operations: description.operations.map((operation) =>
      converted.mediaDownloads.has(
        `${operation.method} ${operation.pathTemplate}`,
      )
        ? { ...operation, mediaDownload: true as const }
        : operation,
    ),
    warnings: [...converted.warnings, ...warnings],
  };
}

interface OperationContext {
  readonly root: JsonObject;
  readonly openapi30: boolean;
  readonly openapi32: boolean;
  /** The document is Swagger 2.0: parameters and the body are converted first. */
  readonly swagger2: boolean;
  readonly limits: ResolveLimits;
  readonly budget: SchemaBudget;
  readonly names: DefinitionNames;
  readonly method: HttpMethod;
  /** From `additionalOperations`. */
  readonly additional: boolean;
  readonly pathTemplate: string;
  readonly pathItem: JsonObject;
  readonly rawOperation: Json;
  readonly warnings: LoadWarning[];
  readonly label: string;
  readonly onSimplified: (parts: readonly string[]) => void;
}

/** How many simplified parts a warning names. */
const MAX_PARTS_NAMED = 10;

function partList(parts: readonly string[]): string {
  const named = parts.slice(0, MAX_PARTS_NAMED).map(quote).join(", ");
  const more = parts.length - MAX_PARTS_NAMED;
  return more > 0 ? `${named} and ${more} more` : named;
}

function normalizeOperation(ctx: OperationContext): NormalizedOperation {
  const { root, method, pathTemplate, pathItem } = ctx;
  const operation = ctx.rawOperation;
  if (!isObject(operation))
    throw new OperationSkip("invalid-operation", "operation must be an object");

  const madeId = operation["operationId"] === undefined;
  const operationId = madeId
    ? madeOperationId(method, pathTemplate)
    : operation["operationId"];
  if (
    typeof operationId !== "string" ||
    operationId.length === 0 ||
    operationId.length > MAX_OPERATION_ID_LENGTH ||
    operationId.trim() !== operationId ||
    hasUnsafeNameChars(operationId)
  ) {
    throw new OperationSkip(
      "invalid-operation-id",
      `operationId ${quote(operationId)} must be a non-empty string of at most ${MAX_OPERATION_ID_LENGTH} characters with no surrounding whitespace or control, bidi, zero-width, or tag characters`,
    );
  }

  // Path-level parameters apply unless the operation redefines the same name + location.
  const merged = new Map<string, JsonObject>();
  for (const list of [pathItem["parameters"], operation["parameters"]]) {
    if (list === undefined) continue;
    if (!Array.isArray(list))
      throw new OperationSkip(
        "invalid-operation",
        '"parameters" must be an array',
      );
    const local = new Set<string>();
    for (const raw of list) {
      const param = derefObject(root, raw);
      if (
        !isObject(param) ||
        typeof param["name"] !== "string" ||
        typeof param["in"] !== "string"
      ) {
        throw new OperationSkip(
          "invalid-operation",
          'each parameter needs string "name" and "in"',
        );
      }
      const key = `${param["in"]}:${param["in"] === "header" ? param["name"].toLowerCase() : param["name"]}`;
      if (local.has(key)) {
        throw new OperationSkip(
          "invalid-operation",
          `parameter ${quote(param["name"])} is defined twice`,
        );
      }
      local.add(key);
      merged.set(key, param);
    }
  }

  // The whole query is one value, so nothing else can be in it.
  const inQuery = [...merged.values()].filter(
    (param) => param["in"] === "query" || param["in"] === "querystring",
  );
  if (
    ctx.openapi32 &&
    inQuery.length > 1 &&
    inQuery.some((param) => param["in"] === "querystring")
  )
    throw new OperationSkip(
      "invalid-operation",
      'a parameter in "querystring" is the whole query, so there must be no other one in "querystring" or "query"',
    );

  // Swagger 2.0 carries the body as parameters; they become the request body.
  const bodyParams: JsonObject[] = [];
  const formParams: JsonObject[] = [];
  const parameters: NormalizedParameter[] = [];
  for (const param of merged.values()) {
    if (ctx.swagger2 && param["in"] === "body") bodyParams.push(param);
    else if (ctx.swagger2 && param["in"] === "formData") formParams.push(param);
    else {
      const normalized = normalizeParameter(ctx, param);
      if (normalized) parameters.push(normalized);
    }
  }

  // Every {name} in the template needs a path parameter, and vice versa.
  const templateNames = [...pathTemplate.matchAll(PATH_TEMPLATE_PARAM)].map(
    (m) => m[1] ?? "",
  );
  const pathParamNames = new Set(
    parameters.filter((p) => p.in === "path").map((p) => p.name),
  );
  for (const name of templateNames) {
    if (!pathParamNames.has(name)) {
      throw new OperationSkip(
        "invalid-operation",
        `path template variable ${quote(name)} has no path parameter`,
      );
    }
  }
  for (const name of pathParamNames) {
    if (!templateNames.includes(name)) {
      throw new OperationSkip(
        "invalid-operation",
        `path parameter ${quote(name)} is not in the path template`,
      );
    }
  }

  if (!PATH_TEMPLATE_CHARS.test(pathTemplate)) {
    throw new OperationSkip(
      "invalid-operation",
      "path template has characters outside an RFC 3986 path",
    );
  }
  // A brace outside a "{name}" variable would be sent as written, and a URL
  // parser percent-encodes it, so the request would never match its template.
  if (/[{}]/.test(pathTemplate.replace(PATH_TEMPLATE_PARAM, ""))) {
    throw new OperationSkip(
      "invalid-operation",
      'path template has a "{" or "}" that is not part of a "{name}" variable',
    );
  }
  // A URL parser reads "%2e" as "." when it removes dot segments.
  if (
    pathTemplate
      .split("/")
      .map((segment) => segment.replace(/%2e/gi, "."))
      .some((segment) => segment === "." || segment === "..")
  ) {
    throw new OperationSkip(
      "invalid-operation",
      'path template has a "." or ".." segment',
    );
  }

  const requestBody = normalizeRequestBody(
    ctx,
    ctx.swagger2
      ? swagger2RequestBody(ctx, operation, bodyParams, formParams)
      : operation["requestBody"],
  );

  const summary = sanitizeLine(
    operation["summary"] ?? pathItem["summary"],
    MAX_SUMMARY_LENGTH,
  );
  const description = sanitizeText(
    operation["description"] ?? pathItem["description"],
    MAX_DESCRIPTION_LENGTH,
  );

  const tags = normalizeTags(operation["tags"]);
  const response = documentedResponse(root, operation, ctx.swagger2);
  if (ctx.openapi32) warnOfSequences(ctx, operation["responses"]);
  const security = documentedSecurity(root, operation, ctx.swagger2);

  return {
    operationId,
    ...(madeId && { madeId }),
    method,
    ...(ctx.additional && { additionalMethod: true as const }),
    pathTemplate,
    ...(tags.length > 0 && { tags }),
    ...(summary !== undefined && { summary }),
    ...(description !== undefined && { description }),
    ...(operation["deprecated"] === true && { deprecated: true }),
    parameters,
    ...(requestBody !== undefined && { requestBody }),
    isWrite: ctx.additional || !READ_METHODS.has(method),
    ...(response !== undefined && { documentedResponse: response }),
    ...(security !== undefined && { documentedSecurity: security }),
  };
}

/** The fields of a media type that describe a sequence of items (OpenAPI 3.2). */
const SEQUENCE_FIELDS = ["itemSchema", "prefixEncoding", "itemEncoding"];

const sequenceFields = (media: JsonObject): string =>
  SEQUENCE_FIELDS.filter((field) => media[field] !== undefined)
    .map((field) => quote(field))
    .join(", ");

/** Names the successful answers that are described as a sequence of items. */
function warnOfSequences(ctx: OperationContext, responses: Json | undefined) {
  if (!isObject(responses)) return;
  const types = new Map<string, string>();
  for (const [status, raw] of Object.entries(responses)) {
    if (!/^2(\d\d|XX)$/i.test(status)) continue;
    try {
      const response = derefObject(ctx.root, raw);
      const content = isObject(response) ? response["content"] : undefined;
      if (!isObject(content)) continue;
      for (const [type, value] of Object.entries(content)) {
        const media = derefObject(ctx.root, value);
        const fields = isObject(media) ? sequenceFields(media) : "";
        if (fields !== "") types.set(type, fields);
      }
    } catch (error) {
      // A response that cannot be read says nothing.
      if (!(error instanceof UnsupportedConstructError)) throw error;
    }
  }
  for (const [type, fields] of types)
    ctx.warnings.push({
      code: "unsupported-construct",
      message: `${ctx.label}: ${fields} of the answer ${quote(type)} is not read: the items are not given one by one, and the call ends when the whole answer has arrived`,
      operation: ctx.label,
    });
}

/** The OpenAPI 3.0 Request Body Object for a Swagger 2.0 operation, if it has a body that can be sent. */
function swagger2RequestBody(
  ctx: OperationContext,
  operation: JsonObject,
  bodyParams: readonly JsonObject[],
  formParams: readonly JsonObject[],
): Json | undefined {
  if (!isObject(ctx.root)) return undefined;
  const body = convertBody(ctx.root, operation, bodyParams, formParams);
  switch (body.kind) {
    case "body":
      if (body.ignored !== undefined) {
        ctx.warnings.push({
          code: "ignored-request-body",
          message: `${ctx.label}: ${body.ignored}`,
          operation: ctx.label,
        });
      }
      return body.requestBody;
    case "invalid":
      throw new OperationSkip("invalid-operation", body.message);
    case "unsupported":
      throw new UnsupportedConstructError(body.message);
    case "none":
      if (body.ignored !== undefined) {
        ctx.warnings.push({
          code: "ignored-request-body",
          message: `${ctx.label}: ${body.ignored}`,
          operation: ctx.label,
        });
      }
      return undefined;
  }
}

const MAX_TAGS_PER_OPERATION = 32;
const MAX_TAG_LENGTH = 128;

/** The operation's tags as single-line text, without duplicates. Anything else is dropped. */
function normalizeTags(raw: Json | undefined): string[] {
  if (!Array.isArray(raw)) return [];
  const tags = new Set<string>();
  for (const value of raw) {
    if (tags.size >= MAX_TAGS_PER_OPERATION) break;
    const tag = sanitizeLine(value, MAX_TAG_LENGTH);
    if (tag !== undefined) tags.add(tag);
  }
  return [...tags];
}

function normalizeParameter(
  ctx: OperationContext,
  rawParam: JsonObject,
): NormalizedParameter | undefined {
  let param = rawParam;
  const name = param["name"] as string;
  const location = param["in"] as string;

  if (
    location !== "path" &&
    location !== "query" &&
    location !== "header" &&
    // Swagger 2.0 has no cookie parameters.
    (location !== "cookie" || ctx.swagger2) &&
    (location !== "querystring" || !ctx.openapi32)
  ) {
    throw new OperationSkip(
      "invalid-operation",
      `parameter ${quote(name)} has unknown location ${quote(location)}`,
    );
  }
  if (name.length === 0 || name.length > 128 || hasUnsafeNameChars(name)) {
    throw new OperationSkip(
      "invalid-operation",
      `parameter name ${quote(name)} is empty, too long, or has control characters`,
    );
  }
  // A cookie's name has the characters of a header's (RFC 6265, 4.1.1).
  if (location === "cookie" && !HEADER_TOKEN_PATTERN.test(name)) {
    throw new OperationSkip(
      "invalid-operation",
      `cookie parameter ${quote(name)} is not a valid cookie name`,
    );
  }
  if (location === "header") {
    if (!HEADER_TOKEN_PATTERN.test(name)) {
      throw new OperationSkip(
        "invalid-operation",
        `header parameter ${quote(name)} is not a valid header name`,
      );
    }
    if (isReservedHeader(name)) {
      ctx.warnings.push({
        code: "ignored-parameter",
        message: `${ctx.label}: header parameter ${quote(name)} is reserved and was ignored`,
        operation: ctx.label,
      });
      return undefined;
    }
  }
  if (ctx.swagger2) {
    const converted = convertParameter(param);
    if (converted.ok) {
      param = converted.value;
    } else if (
      converted.code === "unsupported-parameter-style" &&
      param["required"] !== true
    ) {
      ctx.warnings.push({
        code: converted.code,
        message: `${ctx.label}: ${converted.message}, so the optional parameter was ignored`,
        operation: ctx.label,
      });
      return undefined;
    } else {
      throw new OperationSkip(converted.code, converted.message);
    }
  }
  if (param["content"] === undefined && param["schema"] === undefined) {
    throw new OperationSkip(
      "invalid-operation",
      `parameter ${quote(name)} has no "schema" or "content"`,
    );
  }
  if (param["content"] !== undefined && param["schema"] !== undefined) {
    throw new OperationSkip(
      "invalid-operation",
      `parameter ${quote(name)} has both "schema" and "content"`,
    );
  }
  if (location === "path" && param["required"] !== true) {
    throw new OperationSkip(
      "invalid-operation",
      `path parameter ${quote(name)} must be required`,
    );
  }

  if (location === "querystring" && param["content"] === undefined) {
    throw new OperationSkip(
      "invalid-operation",
      `querystring parameter ${quote(name)} needs "content"`,
    );
  }

  const required = param["required"] === true;
  const how =
    location === "querystring"
      ? querystringParameter(ctx, param)
      : param["content"] === undefined
        ? styledParameter(ctx, param, location)
        : contentParameter(ctx, param, location);
  // What has no defined form is not guessed: an optional parameter is left
  // out, and an operation that requires one is skipped.
  if ("problem" in how) {
    const message = `${location} parameter ${quote(name)} ${how.problem}`;
    if (required)
      throw new OperationSkip("unsupported-parameter-style", message);
    ctx.warnings.push({
      code: "unsupported-parameter-style",
      message: `${ctx.label}: ${message}, so the optional parameter was ignored`,
      operation: ctx.label,
    });
    return undefined;
  }
  if (how.lossy === true)
    ctx.warnings.push({
      code: "unsupported-parameter-style",
      message: `${ctx.label}: ${location} parameter ${quote(name)} is offered without the kinds of value that style ${quote(how.style)} does not define`,
      operation: ctx.label,
    });

  const description = sanitizeText(
    param["description"],
    MAX_DESCRIPTION_LENGTH,
  );
  return {
    name,
    in: (location === "querystring"
      ? "query"
      : location) satisfies ParameterLocation,
    ...(location === "querystring" && { wholeQuery: true as const }),
    required,
    ...(description !== undefined && { description }),
    ...(param["deprecated"] === true && { deprecated: true }),
    style: how.style,
    explode: how.explode,
    ...(how.content !== undefined && { content: how.content }),
    schema: how.schema,
  };
}

/** The styles OpenAPI defines per location; the first is the default. */
const STYLES = {
  path: ["simple", "label", "matrix"],
  query: ["form", "spaceDelimited", "pipeDelimited", "deepObject"],
  header: ["simple"],
  cookie: ["form"],
} as const satisfies Record<ParameterLocation, readonly ParameterStyle[]>;

/** A name `matrix` can write into a path without changing the path. */
const MATRIX_NAME = /^(?!.*\.\.)[A-Za-z0-9_.~$-]+$/;

type Written =
  | {
      readonly style: ParameterStyle;
      readonly explode: boolean;
      readonly content?: string;
      readonly schema: JsonSchema;
      /** Some kinds of value the description allows are not in `schema`. */
      readonly lossy?: boolean;
    }
  | { readonly problem: string };

/**
 * A parameter described with `schema`: its `style` and `explode`, with the
 * OpenAPI defaults, and the part of its schema they define a form for.
 */
function styledParameter(
  ctx: OperationContext,
  param: JsonObject,
  location: ParameterLocation,
): Written {
  const name = param["name"] as string;
  const rawStyle = param["style"];
  const rawExplode = param["explode"];
  if (rawStyle !== undefined && typeof rawStyle !== "string") {
    throw new OperationSkip(
      "invalid-operation",
      `parameter ${quote(name)} has a non-string "style"`,
    );
  }
  if (rawExplode !== undefined && typeof rawExplode !== "boolean") {
    throw new OperationSkip(
      "invalid-operation",
      `parameter ${quote(name)} has a non-boolean "explode"`,
    );
  }
  const defined: readonly ParameterStyle[] = STYLES[location];
  const style =
    rawStyle === undefined
      ? STYLES[location][0]
      : // Only the conversion from Swagger 2.0 writes this one.
        ctx.swagger2 && rawStyle === "tabDelimited"
        ? rawStyle
        : defined.find((known) => known === rawStyle);
  if (style === undefined) {
    const shown = defined.map((known) => quote(known)).join(", ");
    return {
      problem: `uses style ${quote(rawStyle)}; only ${shown} ${defined.length === 1 ? "is" : "are"} supported`,
    };
  }
  const explode = rawExplode ?? (style === "form" || style === "deepObject");
  if (style === "matrix" && !MATRIX_NAME.test(name))
    return { problem: 'has a name that style "matrix" cannot carry' };

  let allowed: ReadonlySet<Kind> | undefined;
  switch (style) {
    case "deepObject":
      if (!explode)
        return {
          problem:
            'uses style "deepObject" with "explode: false", which is not defined',
        };
      allowed = new Set<Kind>(["object"]);
      break;
    case "spaceDelimited":
    case "pipeDelimited":
    case "tabDelimited":
      if (explode)
        return {
          problem: `uses style ${quote(style)} with "explode: true", which is not defined`,
        };
      allowed = new Set<Kind>(["array", "object"]);
      break;
    default:
      // Exploded, a list or an object would be several cookies, joined with
      // the "&" of a query: the specification has no form for it.
      if (location === "cookie")
        allowed = new Set<Kind>(
          explode ? ["scalar"] : ["scalar", "array", "object"],
        );
  }
  // `narrow` reads the types of the value and of what is directly inside it.
  const schema = inlineSchema(param["schema"] as Json, ctx, 1);
  if (allowed === undefined) return { style, explode, schema };
  const kept = narrow(schema, allowed);
  if (kept === undefined)
    return {
      problem:
        location === "cookie"
          ? explode
            ? 'is a list or an object with "explode: true" (the default), which has no defined form in a cookie'
            : "has a nested value, which has no defined form"
          : `uses style ${quote(style)}, which is defined only for ${style === "deepObject" ? "an object" : "a list or an object"} of plain values`,
    };
  return { style, explode, schema: kept.schema, lossy: kept.lossy };
}

/** The one media type of a parameter's `content`, or why it cannot be sent. */
function parameterMedia(
  ctx: OperationContext,
  param: JsonObject,
  isSupported: (type: string) => boolean,
  supported: string,
):
  | { readonly type: string; readonly media: JsonObject }
  | { readonly problem: string } {
  const name = param["name"] as string;
  const { content } = param;
  if (!isObject(content))
    throw new OperationSkip(
      "invalid-operation",
      `parameter ${quote(name)} has a "content" that is not an object`,
    );
  const types = Object.keys(content);
  const [type] = types;
  if (type === undefined || types.length > 1)
    return { problem: 'has a "content" without exactly one media type' };
  if (!isSupported(type))
    return {
      problem: `is sent as ${quote(type)}; only ${supported} is supported in "content"`,
    };
  const media = derefObject(ctx.root, content[type] as Json);
  if (!isObject(media))
    throw new OperationSkip(
      "invalid-operation",
      `parameter ${quote(name)} has a media type that is not an object`,
    );
  return { type, media };
}

/**
 * The whole query (`in: querystring`): a form of plain values, which is what
 * an exploded object of the `form` style is. The keys are then checked like
 * those of any other object: none may be the credential's.
 */
function querystringParameter(
  ctx: OperationContext,
  param: JsonObject,
): Written {
  const read = parameterMedia(
    ctx,
    param,
    (type) => FORM_MEDIA_TYPE.test(type),
    FORM,
  );
  if ("problem" in read) return read;
  const { schema, encoding } = read.media;
  if (
    encoding !== undefined &&
    !(isObject(encoding) && Object.keys(encoding).length === 0)
  )
    return { problem: 'has an "encoding", which is not supported in a query' };
  const kept = narrow(
    schema === undefined ? {} : inlineSchema(schema, ctx, 1),
    new Set<Kind>(["object"]),
  );
  if (kept === undefined)
    return {
      problem:
        "is not an object of plain values, the only form of a whole query that is supported",
    };
  return {
    style: "form",
    explode: true,
    schema: { ...(kept.schema as object), type: "object" },
    lossy: kept.lossy,
  };
}

/** A parameter described with `content`: JSON text, whatever the location. */
function contentParameter(
  ctx: OperationContext,
  param: JsonObject,
  location: ParameterLocation,
): Written {
  const read = parameterMedia(ctx, param, isJsonType, "JSON");
  if ("problem" in read) return read;
  const { type, media } = read;
  const style = STYLES[location][0];
  return {
    style,
    explode: style === "form",
    content: type.trim(),
    schema:
      media["schema"] === undefined ? {} : inlineSchema(media["schema"], ctx),
  };
}

const FORM = "application/x-www-form-urlencoded";
const MULTIPART = "multipart/form-data";

interface BodyType {
  readonly key: string;
  readonly contentType: string;
}

/**
 * The media types of a body that can be sent, in order of preference: JSON,
 * then the first `+json` type, then a URL-encoded form, then a multipart one.
 * A body that has none of them can still be one text or one file.
 */
function bodyMediaTypes(content: JsonObject): BodyType[] {
  const types = Object.keys(content);
  const suffixed = types.find(isJsonSuffixType);
  return [
    [types.find((type) => JSON_MEDIA_TYPE.test(type)), "application/json"],
    [suffixed, suffixed?.trim()],
    [types.find((type) => FORM_MEDIA_TYPE.test(type)), FORM],
    [types.find((type) => MULTIPART_MEDIA_TYPE.test(type)), MULTIPART],
  ].flatMap(([key, contentType]) =>
    key === undefined || contentType === undefined
      ? []
      : [{ key, contentType }],
  );
}

interface Media {
  readonly schema: JsonSchema;
  readonly encoding: Json | undefined;
}

function normalizeRequestBody(
  ctx: OperationContext,
  raw: Json | undefined,
): NormalizedRequestBody | undefined {
  if (raw === undefined) return undefined;
  const body = derefObject(ctx.root, raw);
  if (!isObject(body) || !isObject(body["content"])) {
    throw new OperationSkip(
      "invalid-operation",
      'requestBody needs a "content" object',
    );
  }
  const required = body["required"] === true;
  const warn = (message: string): void => {
    ctx.warnings.push({
      code: "ignored-request-body",
      message: `${ctx.label}: ${message}`,
      operation: ctx.label,
    });
  };
  const content = body["content"];
  const types = bodyMediaTypes(content);
  const [first, second] = types;
  const description = sanitizeText(body["description"], MAX_DESCRIPTION_LENGTH);
  const read = (type: BodyType, rewrite = true) => {
    const media = derefObject(ctx.root, content[type.key] as Json);
    if (!isObject(media))
      throw new OperationSkip(
        "invalid-operation",
        "requestBody media type must be an object",
      );
    const unread = ctx.openapi32 ? sequenceFields(media) : "";
    if (unread !== "")
      warn(
        `${unread} of the requestBody ${quote(type.key)} is not read, so the agent is not told what an item is, and the items are not checked before the call`,
      );
    const isForm = type.contentType === FORM || type.contentType === MULTIPART;
    // A JSON body with no schema accepts any JSON value. Of a form, the types
    // of the fields are read, and of what is directly inside a field.
    const schema =
      media["schema"] === undefined
        ? {}
        : inlineSchema(media["schema"], { ...ctx, rewrite }, isForm ? 2 : 0);
    return { schema, encoding: media["encoding"] };
  };
  if (first === undefined) {
    // Nothing with a structure: one text or one file, if it is that.
    const single = Object.keys(content).filter(isSingleBodyType);
    const raw =
      single.length === 0
        ? {
            reason: `it has no media type that can be sent: JSON, a form (${FORM} or ${MULTIPART}), or one text or binary type that is not XML`,
          }
        : rawBody(
            single.map((key) => ({
              type: key.trim(),
              schema: read({ key, contentType: key }).schema,
            })),
          );
    if ("reason" in raw) {
      if (required)
        throw new UnsupportedConstructError(
          `the required requestBody cannot be sent: ${raw.reason}`,
        );
      warn(`the optional requestBody was ignored: ${raw.reason}`);
      return undefined;
    }
    raw.notes.forEach(warn);
    return {
      required,
      contentType: raw.contentTypes[0] ?? "application/octet-stream",
      ...(description !== undefined && { description }),
      schema: raw.schema,
      raw: { contentTypes: raw.contentTypes },
    };
  }
  const readForm = (type: BodyType, { schema, encoding }: Media) =>
    type.contentType === MULTIPART
      ? formBody(schema, encoding, {
          // Swagger 2.0 has a `collectionFormat` here, written as a style.
          styles: ctx.swagger2 || !ctx.openapi30,
          untypedIsFile: !ctx.openapi30,
          resolve: (value) => derefObject(ctx.root, value),
        })
      : formBody(schema, encoding);
  const finish = (type: BodyType, form: FormBody): NormalizedRequestBody => {
    form.notes.forEach(warn);
    return {
      required,
      contentType: type.contentType,
      ...(description !== undefined && { description }),
      schema: form.schema,
      form: form.fields,
      ...(form.omitted.length > 0 && { omittedFormFields: form.omitted }),
    };
  };

  // A URL-encoded form cannot carry a file, so a multipart form that takes
  // one is used before it.
  if (first.contentType === FORM && second !== undefined) {
    try {
      // One that is too large leaves the first form, which can be sent.
      const form = readForm(second, read(second, false));
      if (form.fields.some((field) => field.part?.file !== undefined))
        return finish(second, form);
    } catch (error) {
      if (
        !(error instanceof UnsupportedConstructError) &&
        !(error instanceof OperationSkip)
      )
        throw error;
    }
  }

  const media = read(first);
  if (first.contentType !== FORM && first.contentType !== MULTIPART)
    return {
      required,
      contentType: first.contentType,
      ...(description !== undefined && { description }),
      schema: media.schema,
    };
  // Some descriptions give every operation a form without fields.
  if (!required && isEmptyForm(media.schema)) return undefined;
  let form: FormBody;
  try {
    form = readForm(first, media);
  } catch (error) {
    if (required || !(error instanceof UnsupportedConstructError)) throw error;
    warn(`the optional form body was ignored: ${error.message}`);
    return undefined;
  }
  return finish(first, form);
}
