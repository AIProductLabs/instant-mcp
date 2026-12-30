import { JSON_RESPONSE_TYPE } from "../openapi/response-schema.js";
import { isTextAnswerType } from "../openapi/media-type.js";
import { sanitizeLine } from "../openapi/sanitize.js";
import {
  shapingNote,
  type ResponseShaper,
  type ShapedBody,
} from "../response/index.js";
import { decodeXml, type DecodedXml } from "../xml/decode.js";
// Types only: the module loads the XML parser.
import type { XmlProblem, xmlToJson } from "../xml/read.js";
import {
  base64Length,
  readFile,
  type FileRule,
  type ResultFile,
} from "./file.js";
import { listedHeaders } from "./headers.js";
import { renderStream } from "./stream.js";
import type { HttpResponse } from "./types.js";

/** `text/xml`, `application/xml` and every `+xml` type, `image/svg+xml` too. */
const XML_TYPE = /^((text|application)\/xml|[^;\s/]+\/[^;\s/]*\+xml)\s*(;|$)/i;

export type ExecutorErrorCode =
  | "invalid-arguments"
  | "credential-unavailable"
  /** `http.maxCallsPerMinute` is reached. Not the API's own limit (429). */
  | "call-limit"
  | "request-rejected"
  | "redirect-refused"
  | "too-many-redirects"
  | "blocked-destination"
  | "timeout"
  | "network"
  | "cancelled"
  | "invalid-response"
  // Calls to a tool of an MCP server (`api.mcp`) only.
  /** The tool's definition is not the pinned one, or the tool is gone. */
  | "definition-changed"
  /** The MCP server answered 401 or 403. */
  | "upstream-refused"
  /** The MCP server answered another HTTP status that is not a success. */
  | "upstream-http"
  /** The MCP server answered the call with a JSON-RPC error. */
  | "upstream-error"
  | "response-too-large"
  /** The MCP server forgot the session, and the call is a write. */
  | "upstream-session-ended"
  /** The MCP server speaks no protocol revision this server speaks. */
  | "upstream-protocol"
  /** The result asks for input or is a task, which is not proxied. */
  | "upstream-unsupported"
  // Calls to a GraphQL operation (`api.graphql`) only.
  /** The GraphQL endpoint answered with `errors`, with or without `data`. */
  | "graphql-error"
  // Calls to an operation of a SOAP service (`api.soap`) only.
  /** The service answered with a SOAP fault, whatever the HTTP status. */
  | "soap-fault";

/**
 * What a call gave, in no protocol's terms. A front end (the MCP transport
 * is the one there is) turns it into its own result. It is one of four:
 *
 * - an upstream response: `status` is set, `ok` says whether it is 2xx (and,
 *   for a stream, did not break), and `body` is the response body as text;
 * - a call that ended without a response: `errorCode` is set, `ok` is false,
 *   and `body` is the message;
 * - the result of a tool of an MCP server: neither is set, `body` is the
 *   result's text, and `ok` is false when the tool said it failed;
 * - an answer the runtime made itself (search mode's own tools): neither is
 *   set, `ok` is true, and `body` is the answer.
 *
 * No field holds a secret: the executor redacts every upstream-controlled
 * string before it is put here.
 */
export interface OperationResult {
  /**
   * False for a non-2xx response, for a call that ended without one, for a
   * stream whose connection failed before its end, and for a tool of an MCP
   * server that reported a failure.
   */
  readonly ok: boolean;
  /** The upstream response's HTTP status. */
  readonly status?: number;
  /** The response's status text, cut to one line. With `status` only. */
  readonly statusText?: string;
  /**
   * The response's `Content-Type`, cut to one line. `application/json` for
   * an XML answer that `response.xmlToJson` turned into JSON, and for the
   * items of a stream that `response.stream` read.
   */
  readonly contentType?: string;
  /**
   * The response's headers that `response.headers` lists, by the name as
   * listed, each cut to one line. Absent when the response has none of them.
   */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * The text for the agent: the response body (a binary body is summarized,
   * an empty one is said to be empty) with a note when it was truncated or
   * shaped, or the message of an error. With `file`, a line that says so.
   */
  readonly body: string;
  /**
   * The file the API answered with, when `response.files` allows its type
   * and it is within the limits. Its bytes hold no secret of the request, as
   * far as they are not compressed.
   */
  readonly file?: ResultFile;
  /**
   * Whether the upstream body was cut at `http.maxResponseBytes`. For a
   * stream: whether it was left, or broke, before its end.
   */
  readonly truncated: boolean;
  /** Why the call ended without a response. */
  readonly errorCode?: ExecutorErrorCode;
}

/** A call that ended without a response. `message` must never contain secrets. */
export function errorResult(
  code: ExecutorErrorCode,
  message: string,
): OperationResult {
  return { ok: false, body: message, truncated: false, errorCode: code };
}

export const REDACTED = "[REDACTED]";

/** Replace every occurrence of each non-empty secret in `text`. */
export function redact(text: string, secrets: readonly string[]): string {
  // Longest first, so a secret that contains another is replaced whole.
  const ordered = [...new Set(secrets)]
    .filter((s) => s !== "")
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const secret of ordered) out = out.split(secret).join(REDACTED);
  return out;
}

/** Percent-encodes each of `characters` that `text` still has as it is. */
function escaping(text: string, characters: RegExp): string {
  return text.replace(
    characters,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * A secret as the usual encoders write it in a URL. They agree on most
 * characters and differ on a few punctuation marks and the space.
 */
function percentEncoded(secret: string): string[] {
  const component = encodeURIComponent(secret);
  const strict = escaping(component, /[!'()*]/g);
  const once = [
    component,
    // The request builder also encodes "'"; see `encode` in request.ts.
    escaping(component, /'/g),
    // RFC 3986 to the letter, and the same with "/" left alone.
    strict,
    strict.replaceAll("%2F", "/"),
    // A form: "+" for a space, "*" left alone, "~" encoded or not.
    escaping(component, /[!'()~]/g).replaceAll("%20", "+"),
    strict.replaceAll("%20", "+"),
  ];
  return once.flatMap((form) => [
    form,
    form.replace(/%[0-9A-F]{2}/g, (escape) => escape.toLowerCase()),
    // A URL inside the query of another one, such as a sign-in page's.
    encodeURIComponent(form),
  ]);
}

/**
 * Each secret as written, plus the forms it takes once it has been encoded:
 * percent-encoded as a URL component (the way a path or query argument is
 * sent upstream) and escaped as a JSON string (the way a quoted value appears
 * in an error message or an echoed JSON body). Literal replacement of the
 * secret alone misses these when it contains characters such as `+`, `=`,
 * `"` or `\`.
 */
export function encodedForms(secrets: readonly string[]): string[] {
  const forms = new Set<string>();
  for (const secret of secrets) {
    if (secret === "") continue;
    const json = JSON.stringify(secret).slice(1, -1);
    for (const form of [
      secret,
      ...percentEncoded(secret),
      json,
      // Some JSON writers escape "/" too.
      json.replaceAll("/", "\\/"),
    ])
      forms.add(form);
  }
  return [...forms];
}

/**
 * Redact secrets from a URL path for logging. A path whose percent-decoded
 * form still reveals a secret is replaced whole, so an upstream redirect
 * cannot smuggle the credential into the log by encoding it.
 */
export function redactPath(path: string, secrets: readonly string[]): string {
  const out = redact(path, secrets);
  let decoded: string;
  try {
    decoded = decodeURIComponent(out);
  } catch {
    return out;
  }
  return redact(decoded, secrets) === decoded ? out : REDACTED;
}

const XML_REFERENCE =
  /&(?:#([0-9]+)|#[xX]([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g;
const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** A reference in an XML text, and the character it is in the plain one. */
interface XmlReference {
  readonly start: number;
  readonly end: number;
  readonly plainStart: number;
  readonly plainEnd: number;
}

/**
 * {@link redact} for a text that stays XML. An XML writer chooses for each
 * character whether to write it as it is, by name or by number, so there is
 * no list of the forms a secret can take. The references are read instead,
 * each secret is looked for in the plain text, and what it was written as is
 * replaced. {@link redact} comes after it: before, it would cut a reference
 * in two for a secret that ends in `&`.
 */
export function redactXml(source: string, secrets: readonly string[]): string {
  const references: XmlReference[] = [];
  let plain = "";
  let copied = 0;
  for (const match of source.matchAll(XML_REFERENCE)) {
    const [whole, decimal, hex, name] = match;
    const code =
      decimal !== undefined ? Number(decimal) : parseInt(hex ?? "", 16);
    if (name === undefined && code > 0x10ffff) continue;
    plain += source.slice(copied, match.index);
    const plainStart = plain.length;
    plain +=
      name === undefined ? String.fromCodePoint(code) : XML_ENTITIES[name];
    copied = match.index + whole.length;
    references.push({
      start: match.index,
      end: copied,
      plainStart,
      plainEnd: plain.length,
    });
  }
  if (references.length === 0) return redact(source, secrets);
  plain += source.slice(copied);

  const found: { start: number; end: number }[] = [];
  for (const secret of new Set(secrets)) {
    if (secret === "") continue;
    let at = plain.indexOf(secret);
    while (at !== -1) {
      found.push({ start: at, end: at + secret.length });
      at = plain.indexOf(secret, at + secret.length);
    }
  }
  found.sort((a, b) => a.start - b.start);

  let next = 0;
  /** Where the character at `index` of the plain text is in `source`. */
  const locate = (index: number): { start: number; end: number } => {
    while ((references[next]?.plainEnd ?? Infinity) <= index) next += 1;
    const reference = references[next];
    if (reference !== undefined && reference.plainStart <= index)
      return reference;
    const before = references[next - 1];
    const start =
      before === undefined ? index : before.end + index - before.plainEnd;
    return { start, end: start + 1 };
  };
  let out = "";
  let done = 0;
  for (let i = 0; i < found.length;) {
    const first = found[i];
    if (first === undefined) break;
    // Secrets that overlap are replaced as one.
    let end = first.end;
    for (i += 1; (found[i]?.start ?? Infinity) < end; i += 1)
      end = Math.max(end, found[i]?.end ?? 0);
    out += source.slice(done, locate(first.start).start) + REDACTED;
    done = locate(end - 1).end;
  }
  return redact(out + source.slice(done), secrets);
}

const NOT_CONVERTED: Readonly<
  Record<XmlProblem | NonNullable<DecodedXml["problem"]> | "cut-off", string>
> = {
  "cut-off": "it was cut at http.maxResponseBytes",
  "unknown-character-set": "its character set is not known",
  "invalid-bytes": "it has bytes that are not valid in its character set",
  doctype: "it has a DOCTYPE, which is refused",
  "too-deep": "its elements are nested too deeply",
  "not-well-formed": "it is not well-formed XML",
};

interface ConvertedXml {
  /** The body is JSON now. */
  readonly converted: boolean;
  readonly shaped: ShapedBody;
  readonly note: string | undefined;
}

/**
 * Turn an XML answer into JSON and shape it. An answer that cannot be
 * converted keeps its text, with a note that says why. Secrets are redacted
 * before the conversion, so an answer that stays text is clean, and after
 * it, because a character reference in XML becomes the character.
 */
function convertXml(
  response: HttpResponse,
  contentType: string,
  secrets: readonly string[],
  shaper: ResponseShaper,
  read: typeof xmlToJson,
): ConvertedXml {
  const decoded = decodeXml(response.body, contentType);
  const text = redactXml(decoded.text, secrets);
  const result = response.truncated
    ? ({ ok: false, problem: "cut-off" } as const)
    : decoded.problem !== undefined
      ? ({ ok: false, problem: decoded.problem } as const)
      : read(text, (path) => shaper.isList(path));
  if (!result.ok) {
    const shaped = shaper.cut(text);
    const cut = shaped.cut
      ? `; the result was cut to its first ${shaper.maxBytes} bytes`
      : "";
    return {
      converted: false,
      shaped,
      note: `[XML answer not converted to JSON: ${NOT_CONVERTED[result.problem]}${cut}]`,
    };
  }
  const json = redact(JSON.stringify(result.value), secrets);
  const shaped = shaper.shape(json, (out) => redact(out, secrets));
  // Compared with the JSON, not the XML: the note says what was left out.
  const size = new TextEncoder().encode(json).byteLength;
  return {
    converted: true,
    shaped,
    note: shapingNote(shaped, size, shaper.maxBytes),
  };
}

/**
 * Whether {@link renderResponse} needs the XML reader for `response`. The
 * caller loads it then, and only then.
 */
export function needsXmlReader(
  response: HttpResponse,
  shaper: ResponseShaper | undefined,
): boolean {
  return (
    shaper?.xmlToJson === true &&
    XML_TYPE.test(sanitizeLine(response.headers["content-type"], 200) ?? "")
  );
}

export interface RenderedResponse {
  readonly result: OperationResult;
  /**
   * Size of the body in `result` when `shaper` applied to it, or of its file
   * as base64.
   */
  readonly returnedBytes?: number;
}

/**
 * Map an upstream response to a neutral result: status, content type, and
 * the body as text (binary bodies are summarized, not returned, unless
 * `files` allows them). Non-2xx
 * responses are not `ok`. Of the response's headers, Content-Type and those
 * that `headerNames` lists are returned, whatever the status. Every
 * upstream-controlled string (status text, headers, body) has each of `secrets` redacted, so an upstream that echoes the
 * request's credential does not hand it to the agent.
 *
 * `shaper` is the operation's response shaping, if it has any. It applies to
 * a 2xx response with a JSON content type and a body, after the size limit
 * and after redaction. With `readXml` it applies to an XML answer as well,
 * once that is JSON: pass it when {@link needsXmlReader} says so. It applies
 * to the list of a stream's items too. Every other
 * response is left as it is.
 */
export function renderResponse(
  response: HttpResponse,
  maxResponseBytes: number,
  secrets: readonly string[] = [],
  shaper?: ResponseShaper,
  readXml?: typeof xmlToJson,
  files?: FileRule,
  headerNames: readonly string[] = [],
): RenderedResponse {
  // Kept apart from "no status text": a status text that sanitizes to
  // nothing is "", which a front end can still tell from none.
  const statusText = response.statusText
    ? (sanitizeLine(response.statusText, 100) ?? "")
    : undefined;
  let contentType = sanitizeLine(response.headers["content-type"], 200);

  const { stream } = response;
  const ok =
    response.status >= 200 && response.status < 300 && stream?.end !== "broken";
  let body: string;
  let note: string | undefined;
  let returnedBytes: number | undefined;
  let file: ResultFile | undefined;
  // A file that was cut is not returned, and its line says so.
  let cutNote = response.truncated;
  if (stream !== undefined) {
    const rendered = renderStream(stream, secrets, shaper);
    body = rendered.text;
    note = rendered.note;
    returnedBytes = rendered.returnedBytes;
    contentType = "application/json";
    cutNote = false;
  } else if (response.body.byteLength === 0) {
    body = "(empty body)";
  } else if (
    ok &&
    shaper !== undefined &&
    readXml !== undefined &&
    contentType !== undefined
  ) {
    const xml = convertXml(response, contentType, secrets, shaper, readXml);
    body = xml.shaped.text;
    returnedBytes = xml.shaped.bytes;
    note = xml.note;
    if (xml.converted) contentType = "application/json";
  } else if (contentType === undefined || isTextAnswerType(contentType)) {
    body = new TextDecoder("utf-8", { fatal: false }).decode(response.body);
    if (
      ok &&
      shaper !== undefined &&
      contentType !== undefined &&
      JSON_RESPONSE_TYPE.test(contentType)
    ) {
      // Redacted first, so a secret is gone before the body is rewritten,
      // and again on the rewritten text, before the byte limit and the size
      // are taken: both then describe the body the agent is given.
      const shaped = shaper.shape(redact(body, secrets), (text) =>
        redact(text, secrets),
      );
      body = shaped.text;
      returnedBytes = shaped.bytes;
      note = shapingNote(shaped, response.body.byteLength, shaper.maxBytes);
    }
  } else if (ok && files !== undefined) {
    const read = readFile(response, contentType, files, secrets);
    body = read.text;
    file = read.file;
    cutNote = false;
    if (file !== undefined) returnedBytes = base64Length(file.data.byteLength);
  } else {
    body = `(binary body of ${response.body.byteLength} bytes omitted)`;
  }
  if (cutNote) {
    body += `\n\n[response truncated: only the first ${maxResponseBytes} bytes are shown]`;
  }
  if (note !== undefined) body += `\n\n${note}`;
  const headers = listedHeaders(response, headerNames, secrets);
  return {
    result: {
      ok,
      status: response.status,
      ...(statusText !== undefined && {
        statusText: redact(statusText, secrets),
      }),
      ...(contentType !== undefined && {
        contentType: redact(contentType, secrets),
      }),
      ...(headers !== undefined && { headers }),
      body: redact(body, secrets),
      ...(file !== undefined && { file }),
      truncated: response.truncated,
    },
    ...(returnedBytes !== undefined && { returnedBytes }),
  };
}
