// How a downloaded Google Discovery document is saved (specs/209-more-sources,
// "Fetching and pinning"). Google serves the same content with its members in
// another order on each request, so a hash of the bytes as received would
// report a change every time. A Discovery document is therefore saved, and
// hashed, in canonical form. Every other document is saved as received, so no
// existing pin changes.
import { canonicalDocumentBytes } from "../openapi/canonical.js";
import type { Json } from "../openapi/refs.js";
import { isDiscovery } from "./convert.js";

/** Deepest nesting written in canonical form; a deeper document is saved as received. */
const MAX_CANONICAL_DEPTH = 256;

/** The document, when the bytes are JSON text of a Discovery document. */
function discoveryDocument(bytes: Uint8Array): Json | undefined {
  // JSON documents start with "{", after an optional BOM and white space.
  let i = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3;
  while (i < bytes.length && [0x20, 0x09, 0x0a, 0x0d].includes(bytes[i] ?? 0))
    i++;
  if (bytes[i] !== 0x7b) return undefined;
  let document: Json;
  try {
    document = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(i)),
    ) as Json;
  } catch {
    // The loader reports what is wrong with it.
    return undefined;
  }
  return isDiscovery(document) ? document : undefined;
}

/**
 * The bytes to save, and to hash, for a downloaded document: a Discovery
 * document in canonical form (members sorted by code unit, arrays in their
 * order, indented by two spaces, one final line feed); anything else exactly
 * as received.
 */
export function savedDescriptionBytes(bytes: Uint8Array): Uint8Array {
  const document = discoveryDocument(bytes);
  if (document === undefined) return bytes;
  try {
    return canonicalDocumentBytes(document, MAX_CANONICAL_DEPTH);
  } catch (error) {
    // Too deep to write: saved as received, and the loader decides.
    if (error instanceof RangeError) return bytes;
    throw error;
  }
}

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/**
 * The file name a downloaded Discovery document is saved under when the URL
 * does not give one, such as `calendar.discovery.json`. Undefined for any
 * other document.
 */
export function discoveryFileName(bytes: Uint8Array): string | undefined {
  const document = discoveryDocument(bytes);
  if (document === undefined || typeof document !== "object") return undefined;
  const name = (document as Record<string, unknown>)["name"];
  return typeof name === "string" && SAFE_NAME.test(name)
    ? `${name}.discovery.json`
    : "discovery.json";
}
