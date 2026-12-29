// An answer that is a file (specs/307-files-in-answers): whether it may be
// given to the agent, and what is said when it may not. A file is returned
// whole or not at all.
import { isPartType, typeMatches } from "../openapi/media-type.js";
import type { ResponseOptions } from "../response/index.js";
import type { HttpResponse } from "./types.js";

/** `response.maxFileBytes` when it is absent. */
export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024;

/** A file an API answered with, checked against what the operator allows. */
export interface ResultFile {
  /** A concrete media type in lower case, without parameters. */
  readonly mimeType: string;
  /** The bytes as the API sent them. */
  readonly data: Uint8Array;
}

/** What the `response` section of an operation says of files. */
export interface FileRule {
  /** Media types and ranges such as `image/*`. */
  readonly types: readonly string[];
  /** The largest file, counted as the base64 text the agent is sent. */
  readonly maxBytes: number;
}

/** The rule for an operation's files, or undefined when it returns none. */
export function fileRule(
  options: ResponseOptions | undefined,
): FileRule | undefined {
  return options?.files === undefined || options.files.length === 0
    ? undefined
    : {
        types: options.files,
        maxBytes: options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES,
      };
}

/** The `Accept` of an operation whose files are returned: those come first. */
export function acceptFiles(rule: FileRule): string {
  return [...rule.types, "application/json;q=0.9", "*/*;q=0.5"].join(", ");
}

/** The length of `bytes` bytes as base64 text. */
export function base64Length(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}

/**
 * True when the bytes have one of `forms`, as UTF-8 or as UTF-16, which a PDF
 * or an Office file can use. What a file holds compressed is not seen.
 */
function bytesHoldSecret(data: Uint8Array, forms: readonly string[]): boolean {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return forms.some((form) => {
    if (form === "") return false;
    const utf16 = Buffer.from(form, "utf16le");
    return (
      bytes.includes(form, 0, "utf8") ||
      bytes.includes(utf16) ||
      bytes.includes(Buffer.from(utf16).swap16())
    );
  });
}

/**
 * True when a file has one of `forms` in its bytes or in its media type, the
 * two things of it that a client is given. The type is in lower case, so the
 * redaction of text would not find a secret there.
 */
export function fileHoldsSecret(
  { mimeType, data }: ResultFile,
  forms: readonly string[],
): boolean {
  return (
    forms.some(
      (form) => form !== "" && mimeType.includes(form.toLowerCase()),
    ) || bytesHoldSecret(data, forms)
  );
}

const startsWith = (data: Uint8Array, text: string, at = 0) =>
  Buffer.from(data.subarray(at, at + text.length)).toString("latin1") === text;

/**
 * How the images start that a client shows to its model. One that is labelled
 * as such and is something else makes some clients fail the conversation.
 */
const IMAGE_STARTS: Readonly<Record<string, (data: Uint8Array) => boolean>> = {
  "image/png": (data) => startsWith(data, "\x89PNG\r\n\x1a\n"),
  "image/jpeg": (data) => startsWith(data, "\xff\xd8\xff"),
  "image/gif": (data) =>
    startsWith(data, "GIF87a") || startsWith(data, "GIF89a"),
  "image/webp": (data) =>
    startsWith(data, "RIFF") && startsWith(data, "WEBP", 8),
};

/** True for an image type that MCP clients show: PNG, JPEG, GIF and WebP. */
export function isShownImage(mimeType: string): boolean {
  return Object.hasOwn(IMAGE_STARTS, mimeType);
}

/** The line that stands for a file that contains a credential. */
export function fileWithSecret(bytes: number): string {
  return `(file of ${bytes} bytes not returned: it contains a credential)`;
}

export interface ReadFile {
  /** The line for the agent: that the file is there, or why it is not. */
  readonly text: string;
  readonly file?: ResultFile;
}

/**
 * The file in a successful answer with a body that is not text. `forms` are
 * the encoded forms of the request's secrets.
 */
export function readFile(
  response: HttpResponse,
  contentType: string,
  rule: FileRule,
  forms: readonly string[],
): ReadFile {
  const { body: data } = response;
  const size = data.byteLength;
  const refuse = (why: string): ReadFile => ({
    text: `(file ${response.truncated ? "" : `of ${size} bytes `}not returned: ${why})`,
  });
  const mimeType = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (
    !isPartType(mimeType) ||
    !rule.types.some((allowed) => typeMatches(mimeType, allowed))
  )
    return refuse(
      "its type is not one that the operation's response.files allows",
    );
  if (response.truncated)
    return refuse(`it is larger than http.maxResponseBytes (${size} bytes)`);
  const encoded = base64Length(size);
  if (encoded > rule.maxBytes)
    return refuse(
      `it is ${encoded} bytes as base64, and the operation's response.maxFileBytes is ${rule.maxBytes}`,
    );
  if (IMAGE_STARTS[mimeType]?.(data) === false)
    return refuse(`it is not the ${mimeType} that its Content-Type says`);
  const file: ResultFile = { mimeType, data };
  if (fileHoldsSecret(file, forms)) return { text: fileWithSecret(size) };
  return {
    text: `(file of ${size} bytes, ${mimeType}, attached)`,
    file,
  };
}
