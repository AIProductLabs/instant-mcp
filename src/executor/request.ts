import {
  DEFAULT_MAX_UPLOAD_BYTES,
  type HttpSettings,
} from "../config/index.js";
import type {
  HttpMethod,
  NormalizedOperation,
  NormalizedParameter,
  NormalizedRequestBody,
} from "../openapi/index.js";
import {
  isInsideQueryName,
  overlappingQueryNames,
  queryPairName,
  sameCookieName,
  sameQueryName,
} from "../openapi/query-name.js";
import { quote } from "../openapi/sanitize.js";
import { ArgumentError } from "./argument-error.js";
import type { ToolArguments } from "./arguments.js";
import { encodeContent } from "./content.js";
import { encodeForm } from "./form.js";
import { encodeMultipart } from "./multipart.js";
import { emptyRecord, setOwn } from "./own.js";
import { describedBody } from "./template.js";

export { ArgumentError };

/** The built URL left the configured origin or base path. Never expected. */
export class OriginPinError extends Error {
  override readonly name = "OriginPinError";
}

export interface PreparedRequest {
  readonly method: HttpMethod;
  readonly url: URL;
  /** Lower-case header names from header parameters, and `cookie`. */
  readonly headers: Record<string, string>;
  readonly body?: Uint8Array;
  /** The media type of `body`; present when there is one. */
  readonly contentType?: string;
}

type Scalar = string | number | boolean;

function isScalar(value: unknown): value is Scalar {
  return (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function label(param: NormalizedParameter): string {
  return `${param.in} parameter ${quote(param.name)}`;
}

/** Splits a parameter value into the strings OpenAPI serializes. */
function parts(
  param: NormalizedParameter,
  value: unknown,
):
  | { kind: "scalar"; value: string }
  | { kind: "array"; items: string[] }
  | { kind: "object"; entries: [string, string][] } {
  const text = (v: unknown): string => {
    if (!isScalar(v)) {
      throw new ArgumentError(
        `${label(param)} has a nested or non-finite value that cannot be serialized`,
      );
    }
    return String(v);
  };
  if (Array.isArray(value)) return { kind: "array", items: value.map(text) };
  if (typeof value === "object" && value !== null) {
    return {
      kind: "object",
      entries: Object.entries(value).map(([k, v]) => [k, text(v)]),
    };
  }
  return { kind: "scalar", value: text(value) };
}

/**
 * Percent-encode a component. encodeURIComponent leaves "'" alone, but the
 * WHATWG URL parser encodes it in the query of http(s) URLs, which would fail
 * the exact-match origin-pinning check; encode it here so both agree.
 */
function encode(param: NormalizedParameter, raw: string): string {
  try {
    return encodeComponent(raw);
  } catch {
    throw new ArgumentError(`${label(param)} is not valid Unicode text`);
  }
}

/** Throws a `URIError` for text with half a surrogate pair. */
function encodeComponent(raw: string): string {
  return encodeURIComponent(raw).replaceAll("'", "%27");
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * An escape of ".", "/" or "\" whose "%" is itself escaped any number of
 * times ("%2f", "%252f", "%25252f", ...), or an escaped "%" that leads to
 * none of them.
 */
const NESTED_ESCAPE = /%(?:25)*(2e|2f|5c)|%(?:25)+/gi;

/**
 * A path value as a server that percent-decodes it once, twice or more
 * would read it: "%2f", "%252f" and so on all end as "/". Only the escapes
 * of ".", "/", "\" and of "%" itself are decoded, since those are the ones
 * that can change a path.
 *
 * One pass over the value, whatever the nesting: decoding round by round
 * would rescan it once per level, and the value is as long as a caller makes
 * it. The decoded characters are not hex digits, so an escape can only gain
 * its "%" from decoding, never its digits; that is the pattern above.
 */
function decodedPathForm(raw: string): string {
  return raw.replace(NESTED_ESCAPE, (_match, hex: string | undefined) =>
    hex === undefined ? "%" : String.fromCharCode(parseInt(hex, 16)),
  );
}

/**
 * Path values are percent-encoded, so "/", ":", "@", "?" and "#" cannot change
 * the path or origin. Values that a server might still decode into a path
 * change ("/", "\", dot segments) are rejected outright, as written and in
 * their percent-encoded forms.
 */
function checkPathPiece(param: NormalizedParameter, raw: string): string {
  checkPathText(param, raw);
  return encode(param, raw);
}

function checkPathText(param: NormalizedParameter, raw: string): void {
  const decoded = decodedPathForm(raw);
  if (
    decoded.includes("/") ||
    decoded.includes("\\") ||
    decoded.includes("..") ||
    decoded === "." ||
    CONTROL.test(raw)
  ) {
    throw new ArgumentError(
      `${label(param)} must not contain "/", "\\", "..", their percent-encoded forms, or control characters`,
    );
  }
}

type Parts = ReturnType<typeof parts>;

/** Refuses an empty list or object, for a style that has no form for one. */
function checkNotEmpty(param: NormalizedParameter, p: Parts): void {
  if (
    (p.kind === "array" && p.items.length === 0) ||
    (p.kind === "object" && p.entries.length === 0)
  )
    throw new ArgumentError(
      `${label(param)} must not be an empty list or object`,
    );
}

/** Refuses a separator inside a value, where the API would read two values. */
function checkSeparator(
  param: NormalizedParameter,
  pieces: readonly string[],
  separator: string,
): void {
  if (pieces.some((piece) => piece.includes(separator)))
    throw new ArgumentError(
      `${label(param)} is sent as values separated by ${JSON.stringify(separator)}, so none of them may contain it`,
    );
}

/** Refuses an object key that a server would not read as a name. */
function checkKeys(
  param: NormalizedParameter,
  keys: readonly string[],
  unsafe?: RegExp,
): void {
  const bad = keys.find((key) => key === "" || unsafe?.test(key) === true);
  if (bad !== undefined)
    throw new ArgumentError(
      `${label(param)} has the key ${quote(bad)}, which is empty or has a character that cannot be sent in a key`,
    );
}

/** The value of a parameter described with `content`: JSON text. */
function jsonText(param: NormalizedParameter, value: unknown): string {
  const text = JSON.stringify(value) as string | undefined;
  if (text === undefined)
    throw new ArgumentError(`${label(param)} has no JSON form`);
  return text;
}

/**
 * The `label` style (RFC 6570, `{.name}`): `.a,b`, or `.a.b` exploded. "." is
 * not percent-encoded, so an exploded value must not contain one.
 */
function serializeLabel(param: NormalizedParameter, p: Parts): string {
  checkNotEmpty(param, p);
  let pieces: string[];
  if (p.kind === "scalar") pieces = [p.value];
  else {
    pieces = p.kind === "array" ? p.items : p.entries.flat();
    if (param.explode) checkSeparator(param, pieces, ".");
  }
  if (p.kind === "object" && param.explode) {
    checkKeys(
      param,
      p.entries.map(([k]) => k),
    );
    pieces = p.entries.map(([k, v]) => `${k}=${v}`);
  }
  // The "." in front counts: with it, "." or "" makes a dot segment.
  checkPathText(
    param,
    `.${pieces.join(p.kind !== "scalar" && param.explode ? "." : ",")}`,
  );
  const enc = (raw: string) => checkPathPiece(param, raw);
  if (p.kind === "scalar") return `.${enc(p.value)}`;
  if (p.kind === "array")
    return `.${p.items.map(enc).join(param.explode ? "." : ",")}`;
  return param.explode
    ? `.${p.entries.map(([k, v]) => `${enc(k)}=${enc(v)}`).join(".")}`
    : `.${p.entries.map(([k, v]) => `${enc(k)},${enc(v)}`).join(",")}`;
}

/**
 * The `matrix` style (RFC 6570, `{;name}`): `;name=a,b`, or `;name=a;name=b`
 * exploded, or `;key=value` for each key of an exploded object. Those keys
 * are names, so none may be that of another parameter of the path.
 */
function serializeMatrix(
  param: NormalizedParameter,
  p: Parts,
  others: readonly string[],
): string {
  checkNotEmpty(param, p);
  const enc = (raw: string) => checkPathPiece(param, raw);
  // RFC 6570: a name without "=" when its value is empty.
  const pair = (name: string, value: string) =>
    value === "" ? `;${name}` : `;${name}=${value}`;
  const name = enc(param.name);
  if (p.kind === "scalar") return pair(name, enc(p.value));
  if (p.kind === "array")
    return param.explode
      ? p.items.map((item) => pair(name, enc(item))).join("")
      : pair(name, p.items.map(enc).join(","));
  if (!param.explode)
    return pair(
      name,
      p.entries.map(([k, v]) => `${enc(k)},${enc(v)}`).join(","),
    );
  const keys = p.entries.map(([k]) => k);
  checkKeys(param, keys);
  const taken = others.find((other) =>
    keys.some((key) => sameQueryName(key, other)),
  );
  if (taken !== undefined)
    throw new ArgumentError(
      `${label(param)} must not set ${quote(taken)}, which is another parameter`,
    );
  return p.entries.map(([k, v]) => pair(enc(k), enc(v))).join("");
}

function serializePath(
  param: NormalizedParameter,
  value: unknown,
  others: readonly string[],
): string {
  if (param.content !== undefined)
    return checkPathPiece(param, jsonText(param, value));
  const p = parts(param, value);
  if (param.style === "label") return serializeLabel(param, p);
  if (param.style === "matrix") return serializeMatrix(param, p, others);
  const enc = (raw: string) => checkPathPiece(param, raw);
  let out: string;
  if (p.kind === "scalar") out = enc(p.value);
  else if (p.kind === "array") out = p.items.map(enc).join(",");
  else
    out = p.entries
      .map(([k, v]) =>
        param.explode ? `${enc(k)}=${enc(v)}` : `${enc(k)},${enc(v)}`,
      )
      .join(",");
  if (out === "") throw new ArgumentError(`${label(param)} must not be empty`);
  return out;
}

/** What stands between two values in the styles that join them. */
const SEPARATORS: Partial<Record<NormalizedParameter["style"], string>> = {
  spaceDelimited: " ",
  pipeDelimited: "|",
  tabDelimited: "\t",
};

function serializeQuery(
  param: NormalizedParameter,
  value: unknown,
): [string, string][] {
  const name = encode(param, param.name);
  const enc = (raw: string) => encode(param, raw);
  if (param.content !== undefined) return [[name, enc(jsonText(param, value))]];
  const p = parts(param, value);
  const separator = SEPARATORS[param.style];
  if (separator !== undefined) {
    if (p.kind === "scalar")
      throw new ArgumentError(`${label(param)} must be a list or an object`);
    checkNotEmpty(param, p);
    // Sent encoded, the separator looks the same as one inside a value.
    const pieces = p.kind === "array" ? p.items : p.entries.flat();
    checkSeparator(param, pieces, separator);
    return [[name, enc(pieces.join(separator))]];
  }
  if (param.style === "deepObject") {
    if (p.kind !== "object")
      throw new ArgumentError(`${label(param)} must be an object`);
    checkNotEmpty(param, p);
    checkKeys(
      param,
      p.entries.map(([k]) => k),
      /[[\]]/,
    );
    return p.entries.map(([k, v]) => [enc(`${param.name}[${k}]`), enc(v)]);
  }
  if (p.kind === "scalar") return [[name, enc(p.value)]];
  if (p.kind === "array") {
    return param.explode
      ? p.items.map((item) => [name, enc(item)])
      : [[name, p.items.map(enc).join(",")]];
  }
  return param.explode
    ? p.entries.map(([k, v]) => [enc(k), enc(v)])
    : [[name, p.entries.map(([k, v]) => `${enc(k)},${enc(v)}`).join(",")]];
}

// Visible ASCII plus space and tab; no CR/LF or other control characters.
const HEADER_VALUE = /^[\t\x20-\x7e]*$/;

/** One `name=value` of the `Cookie` header, the value percent-encoded. */
function serializeCookie(param: NormalizedParameter, value: unknown): string {
  const enc = (raw: string) => encode(param, raw);
  const pair = (text: string) => `${param.name}=${text}`;
  if (param.content !== undefined) return pair(enc(jsonText(param, value)));
  const p = parts(param, value);
  if (p.kind === "scalar") return pair(enc(p.value));
  // Exploded, each value would be a cookie of its own.
  if (param.explode)
    throw new ArgumentError(
      `${label(param)} must not be a list or an object, which has no defined form in it`,
    );
  checkNotEmpty(param, p);
  const pieces = p.kind === "array" ? p.items : p.entries.flat();
  return pair(pieces.map(enc).join(","));
}

function serializeHeader(param: NormalizedParameter, value: unknown): string {
  // JSON can write every character outside ASCII as an escape.
  if (param.content !== undefined)
    return jsonText(param, value).replace(
      /[\u007f-\uffff]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
  const p = parts(param, value);
  const out =
    p.kind === "scalar"
      ? p.value
      : p.kind === "array"
        ? p.items.join(",")
        : p.entries
            .map(([k, v]) => (param.explode ? `${k}=${v}` : `${k},${v}`))
            .join(",");
  if (!HEADER_VALUE.test(out)) {
    throw new ArgumentError(
      `${label(param)} must be printable ASCII without line breaks`,
    );
  }
  return out;
}

const TEMPLATE_PARAM = /\{([^{}]*)\}/g;

/** Base path of a configured base URL: "" for the root, else "/v1" style. */
export function basePathOf(base: URL): string {
  // A scan rather than /\/+$/: that pattern backtracks quadratically on a
  // long run of slashes that is not at the end of the path.
  const path = base.pathname;
  let end = path.length;
  while (end > 0 && path.charCodeAt(end - 1) === 0x2f) end--;
  return path.slice(0, end);
}

/** True when `url` is on the configured origin and under its base path. */
export function isWithinBase(url: URL, base: URL): boolean {
  if (url.origin !== base.origin) return false;
  const basePath = basePathOf(base);
  return (
    basePath === "" ||
    url.pathname === basePath ||
    url.pathname.startsWith(`${basePath}/`)
  );
}

/** Whether the keys of the value are sent as names of their own. */
function sendsKeys(param: NormalizedParameter, value: unknown): boolean {
  return (
    param.explode &&
    param.content === undefined &&
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}

/** The error for a name that two object arguments would both send. */
function sentTwice(
  param: NormalizedParameter,
  name: string,
  earlier: NormalizedParameter,
): ArgumentError {
  return new ArgumentError(
    `${label(param)} must not set ${quote(name)}, which ${label(earlier)} sets too`,
  );
}

/** The names of the variables in each segment of a path template. */
function variablesBySegment(pathTemplate: string): Set<string>[] {
  const segments = [new Set<string>()];
  // A "/" inside braces is part of a name.
  for (const [token, name] of pathTemplate.matchAll(/\{([^{}]*)\}|\//g)) {
    if (token === "/") segments.push(new Set());
    else if (name !== undefined) segments.at(-1)?.add(name);
  }
  return segments;
}

/**
 * Build the upstream request from the configured base URL and the operation's
 * path template. Arguments only fill template variables, query pairs, header
 * and cookie values, and the body; the result is checked to still be on the
 * configured origin and base path.
 *
 * `credentialParameters` are the query parameters that carry credentials.
 * No argument may set one, also not through the keys of an object parameter.
 * `credentialCookies` are the cookies that do; no argument may set one either.
 */
export function buildRequest(
  baseUrl: string,
  operation: NormalizedOperation,
  args: ToolArguments,
  limits: Pick<HttpSettings, "maxUploadBytes"> = {},
  credentialParameters: readonly string[] = [],
  credentialCookies: readonly string[] = [],
): PreparedRequest {
  const base = new URL(baseUrl);
  const byLocation = (loc: NormalizedParameter["in"]) =>
    operation.parameters.filter((p) => p.in === loc);
  // Undefined when there is nothing to send. Null is a value only in JSON.
  const valueOf = (p: NormalizedParameter): unknown => {
    const value = args[p.in]?.[p.name];
    return value === null && p.content === undefined ? undefined : value;
  };

  const pathValues = new Map<string, string>();
  const inPath = byLocation("path");
  const segments = variablesBySegment(operation.pathTemplate);
  // The matrix objects before this one, whose keys are names in the path.
  const matrixKeys: [NormalizedParameter, string[]][] = [];
  for (const p of inPath) {
    const value = valueOf(p);
    if (value === undefined) throw new ArgumentError(`${label(p)} is required`);
    // Matrix parameters belong to their segment: the same name in another one
    // is another parameter.
    const beside = segments.filter((names) => names.has(p.name));
    const others = inPath.flatMap((o) =>
      o !== p &&
      o.style === "matrix" &&
      beside.some((names) => names.has(o.name))
        ? [o.name]
        : [],
    );
    pathValues.set(p.name, serializePath(p, value, others));
    if (p.style !== "matrix" || !sendsKeys(p, value)) continue;
    const keys = Object.keys(value as object);
    for (const [earlier, set] of matrixKeys) {
      if (!beside.some((names) => names.has(earlier.name))) continue;
      const twice = keys.find((k) => set.some((o) => sameQueryName(k, o)));
      if (twice !== undefined) throw sentTwice(p, twice, earlier);
    }
    matrixKeys.push([p, keys]);
  }
  const expanded = operation.pathTemplate.replace(
    TEMPLATE_PARAM,
    (_match, name: string) => {
      const value = pathValues.get(name);
      // The normalizer guarantees every template variable has a parameter.
      if (value === undefined)
        throw new OriginPinError("unbound path variable");
      return value;
    },
  );
  const path = `${basePathOf(base)}${expanded}`;

  const { described } = operation;
  const pairs: [string, string][] = [];
  const inQuery = byLocation("query");
  const names =
    described?.query.map(({ name }) => name) ?? inQuery.map((p) => p.name);
  // The names that the objects before this one sent.
  const queryKeys: [NormalizedParameter, string[]][] = [];
  const addArgument = (p: NormalizedParameter): void => {
    const value = valueOf(p);
    if (value === undefined) return;
    const added = serializeQuery(p, value);
    const secret = credentialParameters.find((name) =>
      added.some(([k]) => sameQueryName(queryPairName(k), name)),
    );
    if (secret !== undefined)
      throw new ArgumentError(
        `${label(p)} must not set ${quote(secret)}, which carries the credential`,
      );
    // The keys of an object are sent as names of their own. None of them may
    // set another parameter, or what the operator wrote in a call described
    // by hand. Those of deepObject share the parameter's own name, so they
    // are compared with their brackets: "filter[a]" is not "filter[b]". An
    // object that holds this one ("filter" beside "filter[a]") is not set by it.
    // The parameter's own name is the description's, except as a key.
    const keys = sendsKeys(p, value);
    const own = keys ? undefined : encode(p, p.name);
    const deep = p.style === "deepObject";
    const taken = names.find((name) => {
      if (name === p.name) return false;
      const holds =
        deep &&
        inQuery.some((o) => o.name === name && o.style === "deepObject") &&
        isInsideQueryName(p.name, name);
      if (holds) return false;
      const same = deep ? overlappingQueryNames : sameQueryName;
      return added.some(([k]) => k !== own && same(queryPairName(k), name));
    });
    if (taken !== undefined)
      throw new ArgumentError(
        `${label(p)} must not set ${quote(taken)}, which is another parameter`,
      );
    if (keys) {
      const sent = added.map(([k]) => queryPairName(k));
      for (const [earlier, set] of queryKeys) {
        const twice = sent.find((k) =>
          set.some((o) => overlappingQueryNames(k, o)),
        );
        if (twice !== undefined) throw sentTwice(p, twice, earlier);
      }
      queryKeys.push([p, sent]);
    }
    pairs.push(...added);
  };
  if (described === undefined) inQuery.forEach(addArgument);
  else {
    const byName = new Map(inQuery.map((p) => [p.name, p]));
    for (const { name, value } of described.query) {
      const p = byName.get(name);
      if (value !== undefined)
        pairs.push([encodeComponent(name), encodeComponent(value)]);
      else if (p !== undefined) addArgument(p);
    }
  }
  const search = pairs.map(([k, v]) => `${k}=${v}`).join("&");

  const headers = emptyRecord<string>();
  for (const p of byLocation("header")) {
    const value = valueOf(p);
    if (value === undefined) continue;
    setOwn(headers, p.name.toLowerCase(), serializeHeader(p, value));
  }
  const cookies: string[] = [];
  for (const p of byLocation("cookie")) {
    const value = valueOf(p);
    if (value === undefined) continue;
    if (credentialCookies.some((name) => sameCookieName(name, p.name)))
      throw new ArgumentError(
        `${label(p)} must not be set: it is the cookie that carries the credential`,
      );
    cookies.push(serializeCookie(p, value));
  }
  if (cookies.length > 0) setOwn(headers, "cookie", cookies.join("; "));
  for (const [name, value] of described?.headers ?? [])
    setOwn(headers, name, value);

  const url = new URL(`${base.origin}${path}${search ? `?${search}` : ""}`);
  // The URL parser must not have rewritten anything (dot segments, encoding).
  if (
    url.origin !== base.origin ||
    url.pathname !== path ||
    url.search !== (search ? `?${search}` : "") ||
    !isWithinBase(url, base)
  ) {
    throw new OriginPinError(
      "the request URL does not match the configured origin and base path",
    );
  }

  return {
    method: operation.method,
    url,
    headers,
    ...(described?.body !== undefined && {
      body: describedBody(described.body, args.body),
      contentType: described.body.contentType,
    }),
    // A call described by hand has a template, or a body the agent gives whole.
    ...(described?.body === undefined &&
      operation.requestBody !== undefined &&
      args.body !== undefined &&
      encodeBody(
        operation.requestBody,
        args.body,
        limits.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES,
      )),
  };
}

function encodeBody(
  { form, omittedFormFields = [], raw, contentType }: NormalizedRequestBody,
  value: unknown,
  maxUploadBytes: number,
): { body: Uint8Array; contentType: string } {
  if (raw !== undefined)
    return encodeContent(value, raw.contentTypes, maxUploadBytes);
  if (form !== undefined && contentType === "multipart/form-data")
    return encodeMultipart(value, form, omittedFormFields, maxUploadBytes);
  return {
    body: new TextEncoder().encode(
      form === undefined
        ? JSON.stringify(value)
        : encodeForm(value, form, omittedFormFields),
    ),
    contentType,
  };
}
