import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { extname } from "node:path";
import { parseDocument } from "yaml";
import { OpenApiLoadError } from "./types.js";
import type { Json } from "./refs.js";

export const DEFAULT_MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
/** Hard ceiling for a configured document size limit. */
export const MAX_DOCUMENT_BYTES_LIMIT = 64 * 1024 * 1024;
const MAX_YAML_ALIASES = 100;
/** `O_NONBLOCK` is not defined on Windows, where opening never blocks this way. */
const OPEN_FLAGS =
  constants.O_RDONLY | ((constants as { O_NONBLOCK?: number }).O_NONBLOCK ?? 0);

/** Read a local file, refusing anything that is not a regular file or is over `maxBytes`. */
export async function readBoundedFile(
  path: string,
  maxBytes: number,
): Promise<string> {
  return decodeDocument(await readBoundedBytes(path, maxBytes));
}

/** Decode document bytes as UTF-8, refusing invalid sequences. */
export function decodeDocument(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new OpenApiLoadError(
      "parse-error",
      "OpenAPI document is not valid UTF-8",
    );
  }
}

/** Like {@link readBoundedFile}, but returns the bytes exactly as stored. */
export async function readBoundedBytes(
  path: string,
  maxBytes: number,
): Promise<Uint8Array> {
  let handle;
  try {
    // Non-blocking, so that opening a FIFO with no writer returns at once.
    // What was opened is checked on the handle below, never by path: a check
    // before the open could be about a different file than the one opened.
    handle = await open(path, OPEN_FLAGS);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Where a directory cannot be opened for reading at all (Windows).
    if (code === "EISDIR")
      throw new OpenApiLoadError(
        "not-a-file",
        `OpenAPI document is not a regular file: ${path}`,
      );
    if (code === "ENOENT")
      throw new OpenApiLoadError(
        "file-not-found",
        `OpenAPI document not found: ${path}`,
      );
    throw new OpenApiLoadError(
      "file-not-found",
      `cannot open OpenAPI document ${path}: ${code ?? "error"}`,
    );
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile())
      throw new OpenApiLoadError(
        "not-a-file",
        `OpenAPI document is not a regular file: ${path}`,
      );
    if (stats.size > maxBytes) {
      throw new OpenApiLoadError(
        "too-large",
        `OpenAPI document is ${stats.size} bytes; the limit is ${maxBytes}`,
      );
    }
    // Size the buffer from stat rather than the limit, so a raised limit does
    // not allocate memory a small document never uses. One spare byte, and
    // growing up to maxBytes + 1, catches a file that grows after stat.
    let buffer = Buffer.alloc(stats.size + 1);
    let total = 0;
    for (;;) {
      if (total === buffer.length) {
        const grown = Buffer.alloc(Math.min(buffer.length * 2, maxBytes + 1));
        buffer.copy(grown, 0, 0, total);
        buffer = grown;
      }
      const { bytesRead } = await handle.read(
        buffer,
        total,
        buffer.length - total,
        total,
      );
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) {
        throw new OpenApiLoadError(
          "too-large",
          `OpenAPI document exceeds the ${maxBytes}-byte limit`,
        );
      }
    }
    return buffer.subarray(0, total);
  } finally {
    await handle.close();
  }
}

export type DocumentFormat = "json" | "yaml";

/** `.json` files parse as JSON; everything else as YAML (a superset of JSON). */
export function formatForPath(path: string): DocumentFormat {
  return extname(path).toLowerCase() === ".json" ? "json" : "yaml";
}

export function parseDocumentText(text: string, format: DocumentFormat): Json {
  if (format === "json") {
    try {
      return JSON.parse(text) as Json;
    } catch (error) {
      throw new OpenApiLoadError(
        "parse-error",
        `invalid JSON: ${(error as Error).message}`,
      );
    }
  }
  const doc = parseDocument(text, {
    uniqueKeys: true,
    merge: false,
    strict: true,
    prettyErrors: false,
    stringKeys: true,
  });
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem)
    throw new OpenApiLoadError(
      "parse-error",
      `invalid YAML: ${problem.message.split("\n")[0]}`,
    );
  try {
    return doc.toJS({ maxAliasCount: MAX_YAML_ALIASES }) as Json;
  } catch (error) {
    throw new OpenApiLoadError(
      "parse-error",
      `invalid YAML: ${(error as Error).message.split("\n")[0]}`,
    );
  }
}
