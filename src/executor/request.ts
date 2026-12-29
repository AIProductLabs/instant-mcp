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
import { queryPairName, sameQueryName } from "../openapi/query-name.js";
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
  /** Lower-case header names from header parameters. */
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
  return encode(param, raw);
}

function serializePath(param: NormalizedParameter, value: unknown): string {
  const p = parts(param, value);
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

function serializeQuery(
  param: NormalizedParameter,
  value: unknown,
): [string, string][] {
  const p = parts(param, value);
  const name = encode(param, param.name);
  const enc = (raw: string) => encode(param, raw);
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

function serializeHeader(param: NormalizedParameter, value: unknown): string {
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

/**
 * Build the upstream request from the configured base URL and the operation's
 * path template. Arguments only fill template variables, query pairs, header
 * values, and the body; the result is checked to still be on the
 * configured origin and base path.
 *
 * `credentialParameters` are the query parameters that carry credentials.
 * No argument may set one, also not through the keys of an object parameter.
 */
export function buildRequest(
  baseUrl: string,
  operation: NormalizedOperation,
  args: ToolArguments,
  limits: Pick<HttpSettings, "maxUploadBytes"> = {},
  credentialParameters: readonly string[] = [],
): PreparedRequest {
  const base = new URL(baseUrl);
  const byLocation = (loc: NormalizedParameter["in"]) =>
    operation.parameters.filter((p) => p.in === loc);
  const valueOf = (p: NormalizedParameter): unknown => args[p.in]?.[p.name];

  const pathValues = new Map<string, string>();
  for (const p of byLocation("path")) {
    const value = valueOf(p);
    if (value === undefined || value === null) {
      throw new ArgumentError(`${label(p)} is required`);
    }
    pathValues.set(p.name, serializePath(p, value));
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
  const addArgument = (p: NormalizedParameter): void => {
    const value = valueOf(p);
    if (value === undefined || value === null) return;
    const added = serializeQuery(p, value);
    const secret = credentialParameters.find((name) =>
      added.some(([k]) => sameQueryName(queryPairName(k), name)),
    );
    if (secret !== undefined)
      throw new ArgumentError(
        `${label(p)} must not set ${quote(secret)}, which carries the credential`,
      );
    // The keys of an object are sent as names of their own. In a call
    // described by hand one of them must not set what the operator wrote.
    const own = encode(p, p.name);
    const taken = described?.query.find(({ name }) =>
      added.some(([k]) => k !== own && sameQueryName(queryPairName(k), name)),
    );
    if (taken !== undefined)
      throw new ArgumentError(
        `${label(p)} must not set ${quote(taken.name)}, which is another parameter`,
      );
    pairs.push(...added);
  };
  if (described === undefined) byLocation("query").forEach(addArgument);
  else {
    const byName = new Map(byLocation("query").map((p) => [p.name, p]));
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
    if (value === undefined || value === null) continue;
    setOwn(headers, p.name.toLowerCase(), serializeHeader(p, value));
  }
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
