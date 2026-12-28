// The body of a `multipart/form-data` request (RFC 7578). Three rules keep an
// argument inside its own part: a name is written only when it needs no
// escaping, a content type only when it is one concrete media type, and the
// boundary is random and occurs nowhere in what is sent. A file is what the
// caller passed; nothing here reads a path.
import { randomBytes } from "node:crypto";
import type { FormField } from "../openapi/index.js";
import {
  isPartName,
  isPartType,
  isUtf8Type,
  typeMatches,
} from "../openapi/media-type.js";
import { quote } from "../openapi/sanitize.js";
import { ArgumentError } from "./argument-error.js";
import { scalarText, writeFields } from "./form.js";

export interface MultipartBody {
  readonly body: Uint8Array;
  /** `multipart/form-data` with the boundary. */
  readonly contentType: string;
}

const MAX_FILENAME_BYTES = 255;
/** What a part adds around its headers and data: "--", the boundary, line breaks. */
const FRAME_BYTES = 2 + 60 + 2 + 2;
/** The last boundary: "--" on both sides and a line break. */
const END_BYTES = 2 + 60 + 2 + 2;
const randomBoundary = (): string =>
  `instant-mcp-${randomBytes(24).toString("hex")}`;

interface File {
  readonly filename: string;
  readonly content: string;
  readonly encoding: "text" | "base64";
  readonly contentType?: string;
}

/** Collects the parts, and stops as soon as the body would be over the limit. */
class Parts {
  readonly list: (readonly [head: Buffer, data: Buffer])[] = [];
  private size = END_BYTES;

  constructor(private readonly limit: number) {}

  /** Refuses content of this size before it is decoded or copied. */
  check(bytes: number): void {
    if (this.size + bytes > this.limit)
      throw new ArgumentError(
        `the upload is larger than the limit of ${this.limit} bytes (http.maxUploadBytes), files, fields and part headers together; nothing was sent`,
      );
  }

  add(disposition: string, contentType: string | undefined, data: Buffer) {
    const head = Buffer.from(
      `Content-Disposition: form-data; ${disposition}\r\n${
        contentType === undefined ? "" : `Content-Type: ${contentType}\r\n`
      }\r\n`,
    );
    const bytes = FRAME_BYTES + head.length + data.length;
    this.check(bytes);
    this.size += bytes;
    this.list.push([head, data]);
  }

  text(name: string, value: string, contentType?: string): void {
    this.check(Buffer.byteLength(value));
    this.add(
      `name="${partName(name)}"`,
      contentType,
      utf8(value, `form field ${quote(name)}`),
    );
  }

  file(name: string, value: unknown, allowed: readonly string[]): void {
    const field = `form field ${quote(name)}`;
    const file = asFile(value, field);
    const type = fileType(file, allowed, field);
    let data: Buffer;
    if (file.encoding === "text") {
      if (!isUtf8Type(type))
        throw new ArgumentError(
          `${field}: text is sent as UTF-8, and the file's type is ${quote(type)}; give the content as base64, in that charset`,
        );
      this.check(Buffer.byteLength(file.content));
      data = utf8(file.content, `${field}: the file's content`);
    } else {
      this.check(Math.floor((file.content.length * 3) / 4) - 2);
      data = Buffer.from(file.content, "base64");
      // The decoder skips what is not base64; the file would not be the one
      // that was given.
      if (data.toString("base64") !== file.content)
        throw new ArgumentError(
          `${field}: content is not valid base64; use the standard alphabet with padding, without line breaks or a "data:" prefix`,
        );
    }
    this.add(
      `name="${partName(name)}"; filename="${fileName(file.filename, field)}"`,
      type,
      data,
    );
  }
}

function utf8(text: string, what: string): Buffer {
  // Encoding would replace a lone surrogate without saying so.
  if (/\p{Cs}/u.test(text))
    throw new ArgumentError(`${what} is not valid Unicode text`);
  return Buffer.from(text, "utf8");
}

function partName(name: string): string {
  if (!isPartName(name))
    throw new ArgumentError(
      `the form field name ${quote(name)} is empty, or has a quote, a backslash, a line break or a control character`,
    );
  return name;
}

function fileName(name: string, field: string): string {
  if (
    !isPartName(name) ||
    name.includes("/") ||
    name === "." ||
    name === ".." ||
    Buffer.byteLength(name) > MAX_FILENAME_BYTES
  )
    throw new ArgumentError(
      `${field}: filename must be a name of 1 to ${MAX_FILENAME_BYTES} bytes, without "/", "\\", a quote, a line break or a control character`,
    );
  return name;
}

function asFile(value: unknown, field: string): File {
  const file = (
    typeof value === "object" && value !== null ? value : {}
  ) as Record<string, unknown>;
  const { filename, content, encoding, contentType } = file;
  if (
    typeof filename !== "string" ||
    typeof content !== "string" ||
    (encoding !== "text" && encoding !== "base64") ||
    (contentType !== undefined && typeof contentType !== "string")
  )
    throw new ArgumentError(
      `${field} must be a file: an object with filename, content and encoding ("text" or "base64")`,
    );
  return {
    filename,
    content,
    encoding,
    ...(contentType !== undefined && { contentType }),
  };
}

function fileType(
  { contentType }: File,
  allowed: readonly string[],
  field: string,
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
    `${field}: contentType must be one media type, such as image/png${
      allowed.length === 0
        ? ""
        : `, that the API accepts: ${allowed.join(", ")}`
    }`,
  );
}

/**
 * Encode a validated body as `multipart/form-data`, with the rules of
 * `encodeForm`: declared fields only, and a value with no exact form is
 * refused. The whole body is at most `limit` bytes.
 */
export function encodeMultipart(
  body: unknown,
  fields: readonly FormField[],
  omitted: readonly string[],
  limit: number,
  makeBoundary: () => string = randomBoundary,
): MultipartBody {
  const parts = new Parts(limit);
  const one = (field: FormField, value: unknown): void => {
    const { name, part = {} } = field;
    if (typeof value !== "object" || value === null) {
      const text = scalarText(name, value);
      if (part.text === undefined)
        throw new ArgumentError(
          `form field ${quote(name)} must be ${part.file === undefined ? "an object" : "a file"}`,
        );
      parts.text(name, text, part.text.contentType);
    } else if (part.file !== undefined)
      parts.file(name, value, part.file.contentTypes);
    else if (part.json !== undefined && !Array.isArray(value))
      parts.text(name, JSON.stringify(value), part.json.contentType);
    // Nested in a way that has no form: this says so.
    else scalarText(name, value);
  };
  writeFields(body, fields, omitted, {
    pair: (name, text) => parts.text(name, text),
    part: (field, value) => {
      if (!Array.isArray(value)) return one(field, value);
      if (value.length === 0)
        throw new ArgumentError(
          `form field ${quote(field.name)} is empty, which a form cannot carry; leave it out`,
        );
      for (const item of value) one(field, item);
    },
  });

  let boundary = makeBoundary();
  const occurs = () =>
    parts.list.some((part) => part.some((bytes) => bytes.includes(boundary)));
  while (occurs()) boundary = makeBoundary();

  const chunks = parts.list.flatMap(([head, data]) => [
    Buffer.from(`--${boundary}\r\n`),
    head,
    data,
    Buffer.from("\r\n"),
  ]);
  return {
    body: Buffer.concat([...chunks, Buffer.from(`--${boundary}--\r\n`)]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}
