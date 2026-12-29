// The content of a file or of a whole body, as an agent gives it: text or
// base64, and perhaps a media type. Nothing here reads a path or a URL.
import { isPartType, isUtf8Type, typeMatches } from "../openapi/media-type.js";
import { quote } from "../openapi/sanitize.js";
import { ArgumentError } from "./argument-error.js";

export interface Content {
  readonly content: string;
  readonly encoding: "text" | "base64";
  readonly contentType?: string;
}

/** Where the content goes, for a message. */
export interface ContentPlace {
  /** What the message starts with, such as `form field "photo"`. */
  readonly label: string;
  readonly noun: "file" | "body";
}

/** The content in an argument, or undefined when it has another shape. */
export function asContent(value: unknown): Content | undefined {
  const { content, encoding, contentType } = (
    typeof value === "object" && value !== null ? value : {}
  ) as Record<string, unknown>;
  if (
    typeof content !== "string" ||
    (encoding !== "text" && encoding !== "base64") ||
    (contentType !== undefined && typeof contentType !== "string")
  )
    return undefined;
  return {
    content,
    encoding,
    ...(contentType !== undefined && { contentType }),
  };
}

/** The media type to send: the given one, or the only one there is. */
export function chosenType(
  { contentType }: Content,
  allowed: readonly string[],
  { label }: ContentPlace,
): string {
  const only = allowed.length === 1 ? allowed[0] : undefined;
  if (contentType === undefined) {
    if (allowed.length === 0) return "application/octet-stream";
    if (only !== undefined && isPartType(only)) return only;
  } else if (
    isPartType(contentType) &&
    (allowed.length === 0 ||
      allowed.some((range) => typeMatches(contentType, range)))
  )
    return contentType;
  throw new ArgumentError(
    `${label}: contentType must be one media type, such as image/png${
      allowed.length === 0
        ? ""
        : `, that the API accepts: ${allowed.join(", ")}`
    }`,
  );
}

export function utf8(text: string, what: string): Buffer {
  // Encoding would replace a lone surrogate without saying so.
  if (/\p{Cs}/u.test(text))
    throw new ArgumentError(`${what} is not valid Unicode text`);
  return Buffer.from(text, "utf8");
}

/**
 * The bytes of the content. `check` is given their number, or for base64 a
 * lower bound of it, before anything is decoded or copied.
 */
export function contentBytes(
  { content, encoding }: Content,
  type: string,
  { label, noun }: ContentPlace,
  check: (bytes: number) => void,
): Buffer {
  if (encoding === "text") {
    if (!isUtf8Type(type))
      throw new ArgumentError(
        `${label}: text is sent as UTF-8, and the ${noun}'s type is ${quote(type)}; give the content as base64, in that charset`,
      );
    check(Buffer.byteLength(content));
    return utf8(content, `${label}: the ${noun}'s content`);
  }
  check(Math.floor((content.length * 3) / 4) - 2);
  const data = Buffer.from(content, "base64");
  // The decoder skips what is not base64; the content would not be what was
  // given.
  if (data.toString("base64") !== content)
    throw new ArgumentError(
      `${label}: content is not valid base64; use the standard alphabet with padding, without line breaks or a "data:" prefix`,
    );
  return data;
}

/** The whole body of a request that is one text or one file. */
export function encodeContent(
  value: unknown,
  contentTypes: readonly string[],
  limit: number,
): { body: Uint8Array; contentType: string } {
  const place: ContentPlace = { label: "body", noun: "body" };
  const given = asContent(value);
  if (given === undefined)
    throw new ArgumentError(
      'body must be an object with content and encoding ("text" or "base64")',
    );
  const contentType = chosenType(given, contentTypes, place);
  const check = (bytes: number): void => {
    if (bytes > limit)
      throw new ArgumentError(
        `the body is larger than the limit of ${limit} bytes (http.maxUploadBytes); nothing was sent`,
      );
  };
  const body = contentBytes(given, contentType, place, check);
  check(body.length);
  return { body, contentType };
}
