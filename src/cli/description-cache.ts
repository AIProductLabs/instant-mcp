// What marks a file as a description in the `serve --api` cache (see
// specs/026-serve-from-api-url). The cache's documents are named by their
// hash and never rewritten, so the commands that write a description
// (`refresh --write`) check here first and leave them alone.
import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/** The record of a cache entry, next to its documents. */
export const META_FILE_NAME = "meta.json";

/** A cached document's name: the first 16 hex digits of its SHA-256. */
export const CACHED_DOCUMENT_NAME = /^openapi-[0-9a-f]{16}\.(json|yaml)$/;

/**
 * True when `path` is a document of a `serve --api` cache entry: it has a
 * cached document's name and sits next to a cache record. Decided by what
 * is on disk, so it holds wherever the cache directory was put.
 */
export async function isCachedDescription(path: string): Promise<boolean> {
  if (!CACHED_DOCUMENT_NAME.test(basename(path))) return false;
  try {
    const record = JSON.parse(
      await readFile(join(dirname(path), META_FILE_NAME), "utf8"),
    ) as unknown;
    return (
      typeof record === "object" &&
      record !== null &&
      (record as Record<string, unknown>)["version"] === 1 &&
      typeof (record as Record<string, unknown>)["document"] === "string"
    );
  } catch {
    return false;
  }
}
