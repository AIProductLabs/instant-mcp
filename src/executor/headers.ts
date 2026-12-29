// The headers of an answer that an operation returns
// (specs/306-response-headers). They are text for the agent: nothing here or
// after it follows an address in one.
import { sanitizeLine } from "../openapi/sanitize.js";
import { emptyRecord, setOwn } from "./own.js";
import { redact } from "./result.js";
import type { HttpResponse } from "./types.js";

/** Most characters of one header's value. A longer one ends in an ellipsis. */
export const MAX_HEADER_VALUE_LENGTH = 4096;

/**
 * The headers of `response` that `names` lists, under the names as listed, or
 * undefined when it has none of them. A value is one line without hidden
 * characters. It is redacted before it is cut, so that no part of a secret is
 * left at the end, and again once hidden characters are gone from it.
 */
export function listedHeaders(
  response: HttpResponse,
  names: readonly string[],
  secrets: readonly string[],
): Readonly<Record<string, string>> | undefined {
  const out = emptyRecord<string>();
  for (const name of names) {
    const lower = name.toLowerCase();
    if (!Object.hasOwn(response.headers, lower)) continue;
    const line = sanitizeLine(
      redact(response.headers[lower] ?? "", secrets),
      Infinity,
    );
    if (line === undefined) continue;
    const value = sanitizeLine(redact(line, secrets), MAX_HEADER_VALUE_LENGTH);
    if (value !== undefined) setOwn(out, name, value);
  }
  return Object.keys(out).length === 0 ? undefined : out;
}
