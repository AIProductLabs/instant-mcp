// Swagger 2.0 (OpenAPI 2.0) support. A 2.0 document is read through the same
// normalizer as a 3.x one: the pieces that differ (non-body parameters, the
// body, servers, security schemes) are rewritten here into their OpenAPI 3.0
// form, and everything after that is the 3.x code path. Nothing here reads a
// file or follows a reference; the document is untrusted.

import { convertDiscovery, isDiscovery } from "../discovery/convert.js";
import {
  FORM_MEDIA_TYPE,
  isJsonSuffixType,
  JSON_MEDIA_TYPE,
  isSingleBodyType,
  MULTIPART_MEDIA_TYPE,
} from "./media-type.js";
import { isObject, type Json, type JsonObject } from "./refs.js";
import { quote } from "./sanitize.js";
import {
  DEFAULT_MAX_OPERATIONS,
  type DescriptionFormat,
  type LoadWarningCode,
  type ParameterStyle,
} from "./types.js";

/** True for a document that declares `swagger: "2.0"` and no `openapi` version. */
export function isSwagger2(document: Json): document is JsonObject {
  if (!isObject(document) || typeof document["openapi"] === "string")
    return false;
  const swagger = document["swagger"];
  // Unquoted `swagger: 2.0` in YAML is the number 2.
  return swagger === "2.0" || swagger === 2;
}

/**
 * Which description format a parsed document declares. A Google Discovery
 * document is recognized by its `kind`. Undefined when it
 * declares none this loader reads.
 */
export function detectFormat(document: Json): DescriptionFormat | undefined {
  if (!isObject(document)) return undefined;
  if (isDiscovery(document)) return "Google Discovery";
  const version = document["openapi"];
  if (typeof version === "string") {
    const match = /^3\.([01])\.\d+$/.exec(version);
    if (!match) return undefined;
    return match[1] === "0" ? "OpenAPI 3.0" : "OpenAPI 3.1";
  }
  return isSwagger2(document) ? "Swagger 2.0" : undefined;
}

type Converted<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly code: LoadWarningCode;
      readonly message: string;
    };

/** Schema keywords a 2.0 non-body parameter (or its `items`) carries inline. */
const INLINE_SCHEMA_KEYWORDS = [
  "type",
  "format",
  "default",
  "maximum",
  "exclusiveMaximum",
  "minimum",
  "exclusiveMinimum",
  "maxLength",
  "minLength",
  "pattern",
  "maxItems",
  "minItems",
  "uniqueItems",
  "enum",
  "multipleOf",
] as const;

const MAX_ITEMS_DEPTH = 16;

/** The JSON Schema a 2.0 parameter or Items Object spells out inline. */
function inlineParameterSchema(source: JsonObject, depth = 0): JsonObject {
  const schema: JsonObject = {};
  for (const keyword of INLINE_SCHEMA_KEYWORDS) {
    if (Object.hasOwn(source, keyword))
      schema[keyword] = source[keyword] as Json;
  }
  const items = source["items"];
  if (isObject(items) && depth < MAX_ITEMS_DEPTH)
    schema["items"] = inlineParameterSchema(items, depth + 1);
  return schema;
}

/**
 * How a 2.0 `collectionFormat` is written in OpenAPI 3.0, per location. For
 * `tsv` there is no style in 3.0, so it has a name of its own. A path and a
 * header take `csv` only.
 */
function collectionStyle(
  location: string,
  collectionFormat: string,
): { style?: ParameterStyle; explode: boolean } | undefined {
  if (collectionFormat === "csv") return { explode: false };
  if (location !== "query") return undefined;
  switch (collectionFormat) {
    case "multi":
      return { explode: true };
    case "ssv":
      return { style: "spaceDelimited", explode: false };
    case "tsv":
      return { style: "tabDelimited", explode: false };
    case "pipes":
      return { style: "pipeDelimited", explode: false };
    default:
      return undefined;
  }
}

/**
 * A 2.0 path, query or header parameter as an OpenAPI 3.0 Parameter Object.
 * The caller has already checked `name` and `in`.
 */
export function convertParameter(param: JsonObject): Converted<JsonObject> {
  const name = param["name"];
  const location = param["in"] as string;
  const type = param["type"];
  if (typeof type !== "string") {
    return {
      ok: false,
      code: "invalid-operation",
      message: `parameter ${quote(name)} has no "type"`,
    };
  }
  if (type === "file") {
    return {
      ok: false,
      code: "invalid-operation",
      message: `parameter ${quote(name)} has type "file" outside formData`,
    };
  }
  const out: JsonObject = { name: name as Json, in: location };
  for (const key of ["required", "description"]) {
    if (Object.hasOwn(param, key)) out[key] = param[key] as Json;
  }
  if (type === "array") {
    const collectionFormat = param["collectionFormat"] ?? "csv";
    if (typeof collectionFormat !== "string") {
      return {
        ok: false,
        code: "invalid-operation",
        message: `parameter ${quote(name)} has a non-string "collectionFormat"`,
      };
    }
    const style = collectionStyle(location, collectionFormat);
    if (style === undefined) {
      return {
        ok: false,
        code: "unsupported-parameter-style",
        message: `${location} parameter ${quote(name)} uses collectionFormat ${quote(collectionFormat)}; only "csv"${location === "query" ? ', "multi", "ssv", "tsv" and "pipes" are' : " is"} supported`,
      };
    }
    out["explode"] = style.explode;
    if (style.style !== undefined) out["style"] = style.style;
  }
  out["schema"] = inlineParameterSchema(param);
  return { ok: true, value: out };
}

/** The media types an operation sends: its own `consumes`, else the document's. */
function consumes(root: JsonObject, operation: JsonObject): string[] {
  const own = operation["consumes"];
  const list = Array.isArray(own) ? own : root["consumes"];
  return Array.isArray(list)
    ? list.filter((type): type is string => typeof type === "string")
    : [];
}

/** What a 2.0 operation's `body` and `formData` parameters amount to. */
export type ConvertedBody =
  /** No body, or an optional one that cannot be sent. */
  | { readonly kind: "none"; readonly ignored?: string }
  /** An OpenAPI 3.0 Request Body Object with one media type. */
  | {
      readonly kind: "body";
      readonly requestBody: JsonObject;
      /** What was left out of it. */
      readonly ignored?: string;
    }
  /** A required body that cannot be sent; the operation is skipped. */
  | { readonly kind: "unsupported"; readonly message: string }
  | { readonly kind: "invalid"; readonly message: string };

function shownTypes(types: readonly string[]): string {
  return types
    .slice(0, 4)
    .map((type) => quote(type))
    .join(", ");
}

/**
 * Turn the `in: body` and `in: formData` parameters of a 2.0 operation into
 * a request body: JSON, a `+json` type, a URL-encoded form, a multipart form,
 * or one text or one file. A body the operation consumes only as something
 * else, such as XML, is not converted.
 */
export function convertBody(
  root: JsonObject,
  operation: JsonObject,
  bodyParams: readonly JsonObject[],
  formParams: readonly JsonObject[],
): ConvertedBody {
  if (bodyParams.length > 1)
    return { kind: "invalid", message: 'more than one "in: body" parameter' };
  const body = bodyParams[0];
  if (body !== undefined && formParams.length > 0) {
    return {
      kind: "invalid",
      message: 'both "in: body" and "in: formData" parameters',
    };
  }
  const types = consumes(root, operation);
  if (formParams.length > 0) return convertForm(types, formParams);

  if (body === undefined) return { kind: "none" };
  const required = body["required"] === true;
  // With no `consumes` at all, a body with a schema is JSON: that is what
  // 2.0 tooling sends, and the 3.x form of the document says the same.
  const type =
    types.length === 0 || types.some((t) => JSON_MEDIA_TYPE.test(t))
      ? "application/json"
      : types.find(isJsonSuffixType);
  const sent = type === undefined ? types.filter(isSingleBodyType) : [type];
  if (sent.length === 0) {
    const shown = shownTypes(types);
    if (required) {
      return {
        kind: "unsupported",
        message: `the required body is sent as ${shown}; only JSON, a form, and one text or binary body are supported`,
      };
    }
    return {
      kind: "none",
      ignored: `the optional body is sent as ${shown}, which is not supported, and was ignored`,
    };
  }
  const media: JsonObject = {};
  if (body["schema"] !== undefined) media["schema"] = body["schema"];
  const requestBody: JsonObject = {
    required,
    content: Object.fromEntries(sent.map((name) => [name, media])),
  };
  if (body["description"] !== undefined)
    requestBody["description"] = body["description"];
  return { kind: "body", requestBody };
}

/**
 * The `formData` parameters as a form with one property each: multipart when
 * there is a file and the operation accepts it, else URL-encoded when it
 * accepts that.
 */
function convertForm(
  types: readonly string[],
  params: readonly JsonObject[],
): ConvertedBody {
  const required = params.filter((param) => param["required"] === true);
  const cannot = (what: string): ConvertedBody =>
    required.length > 0
      ? { kind: "unsupported", message: `the operation needs ${what}` }
      : {
          kind: "none",
          ignored: `the optional body was ignored: it is ${what}`,
        };
  const files = params.filter((param) => param["type"] === "file");
  // With no `consumes`, a form is sent as 2.0 tooling sends it: multipart
  // with a file, URL-encoded without. When `consumes` names other types only,
  // it is sent as neither.
  const accepts = (pattern: RegExp) =>
    types.length === 0 || types.some((type) => pattern.test(type));
  const urlEncoded = accepts(FORM_MEDIA_TYPE);
  const multipart =
    accepts(MULTIPART_MEDIA_TYPE) && (files.length > 0 || !urlEncoded);
  if (!multipart && !urlEncoded)
    return cannot(
      `a form body sent as ${shownTypes(types)}; only application/x-www-form-urlencoded and multipart/form-data are supported`,
    );
  const left = multipart ? [] : files;
  if (
    left.length > 0 &&
    (left.length === params.length || left.some((f) => required.includes(f)))
  )
    return cannot(
      "a file upload (formData parameter of type file), which needs multipart/form-data in consumes",
    );

  const properties: [string, Json][] = [];
  const encoding: [string, Json][] = [];
  for (const param of params) {
    const name = param["name"] as string;
    if (left.includes(param)) {
      // Not a field that is sent, but its name stays reserved.
      encoding.push([name, {}]);
      continue;
    }
    if (typeof param["type"] !== "string")
      return {
        kind: "invalid",
        message: `form field ${quote(name)} has no "type"`,
      };
    const schema: JsonObject = files.includes(param)
      ? { type: "string", format: "binary" }
      : inlineParameterSchema(param);
    if (param["description"] !== undefined)
      schema["description"] = param["description"];
    properties.push([name, schema]);
    if (param["type"] === "array") {
      const format = param["collectionFormat"] ?? "csv";
      encoding.push([
        name,
        format === "csv" || format === "multi"
          ? { style: "form", explode: format === "multi" }
          : // Not a style: the form's reader refuses it, naming the field.
            {
              style: `collectionFormat ${typeof format === "string" ? format : "(not a string)"}`,
            },
      ]);
    }
  }
  // Object.fromEntries: a field named `__proto__` stays an ordinary member.
  const schema: JsonObject = {
    type: "object",
    properties: Object.fromEntries(properties),
  };
  if (required.length > 0)
    schema["required"] = required.map((param) => param["name"] as string);
  return {
    kind: "body",
    requestBody: {
      required: required.length > 0,
      content: {
        [multipart
          ? "multipart/form-data"
          : "application/x-www-form-urlencoded"]: {
          schema,
          encoding: Object.fromEntries(encoding),
        },
      },
    },
    ...(left.length > 0 && {
      ignored: `form field ${left.map((f) => quote(f["name"])).join(", ")} is an optional file upload, which needs multipart/form-data in consumes, and was left out`,
    }),
  };
}

/** The host and scheme of the URL a document was downloaded from. */
function sourceOrigin(
  sourceUrl: string | undefined,
): { host: string; scheme: string } | undefined {
  if (sourceUrl === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(sourceUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  return { host: url.host, scheme: url.protocol.slice(0, -1) };
}

/**
 * `host`, `basePath` and `schemes` as one server URL. The scheme is HTTPS
 * when the document offers it; with no `schemes`, the one the document was
 * downloaded with, and HTTPS for a document that was not downloaded.
 *
 * Swagger 2.0 says a document without `host` is served by the host it was
 * downloaded from, one without `schemes` over the scheme it was downloaded
 * with, and one without `basePath` directly under the host. So a document
 * with no `host` takes the host of `sourceUrl`, and with no `schemes` its
 * scheme too. `sourceUrl` is the URL that answered with the document, after
 * any redirect; only its scheme and host are read.
 *
 * Undefined when the only schemes are not HTTP ones, and when there is no
 * host and no source URL. The caller then decides from what it was given.
 */
export function serverUrl(
  root: JsonObject,
  sourceUrl?: string,
): string | undefined {
  const basePath = root["basePath"];
  const path =
    typeof basePath === "string" && basePath.startsWith("/") ? basePath : "";
  const schemes = Array.isArray(root["schemes"])
    ? root["schemes"].filter((s): s is string => typeof s === "string")
    : [];
  const declaredScheme =
    schemes.length === 0
      ? undefined
      : schemes.includes("https")
        ? "https"
        : schemes.includes("http")
          ? "http"
          : null;
  if (declaredScheme === null) return undefined;

  const source = sourceOrigin(sourceUrl);
  const host = root["host"];
  if (typeof host === "string" && host !== "")
    return `${declaredScheme ?? source?.scheme ?? "https"}://${host}${path}`;
  // A host that is present but unusable is not replaced.
  if (host !== undefined) return undefined;
  if (source === undefined) return undefined;
  return `${declaredScheme ?? source.scheme}://${source.host}${path}`;
}

const OAUTH_FLOWS: Readonly<Record<string, string>> = {
  implicit: "implicit",
  password: "password",
  application: "clientCredentials",
  accessCode: "authorizationCode",
};

/** A 2.0 Security Scheme Object as an OpenAPI 3.0 one. */
function convertSecurityScheme(raw: Json): Json {
  if (!isObject(raw)) return raw;
  const description =
    raw["description"] === undefined ? {} : { description: raw["description"] };
  if (raw["type"] === "basic")
    return { type: "http", scheme: "basic", ...description };
  if (raw["type"] === "oauth2") {
    const flowName =
      typeof raw["flow"] === "string" ? OAUTH_FLOWS[raw["flow"]] : undefined;
    const flow: JsonObject = {};
    for (const key of ["authorizationUrl", "tokenUrl", "scopes"]) {
      if (raw[key] !== undefined) flow[key] = raw[key] as Json;
    }
    return {
      type: "oauth2",
      ...description,
      flows: flowName === undefined ? {} : { [flowName]: flow },
    };
  }
  // `apiKey` has the same shape in both; anything else is left to be
  // reported as unsupported.
  return raw;
}

/**
 * The document as the code that reads OpenAPI 3 fields sees it: `servers`
 * and `components.securitySchemes` are filled in from a Swagger 2.0
 * document's `host`/`basePath`/`schemes` and `securityDefinitions`. Paths,
 * operations and `security` requirements are the same in both and are not
 * touched. A 3.x document, or anything else, is returned as it is.
 *
 * `sourceUrl` is where the document was downloaded from, when it was: a
 * Swagger 2.0 document with a `basePath` and no `host` is served there.
 */
export function openApi3View(document: Json, sourceUrl?: string): Json {
  // A Discovery document is seen as the OpenAPI 3.1 document it becomes.
  if (isDiscovery(document))
    return convertDiscovery(document as JsonObject, {
      maxOperations: DEFAULT_MAX_OPERATIONS,
    }).document;
  if (!isSwagger2(document)) return document;
  const view: JsonObject = { ...document };
  const url = serverUrl(document, sourceUrl);
  if (url === undefined) delete view["servers"];
  else view["servers"] = [{ url }];
  const definitions = document["securityDefinitions"];
  const schemes: JsonObject = {};
  if (isObject(definitions)) {
    for (const [key, raw] of Object.entries(definitions)) {
      Object.defineProperty(schemes, key, {
        value: convertSecurityScheme(raw),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  view["components"] = { securitySchemes: schemes };
  return view;
}
