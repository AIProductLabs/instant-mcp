// Canonical JSON: the same value always gives the same text, whatever the
// order its members arrived in. Used where a document is pinned by hash but
// its publisher does not send stable bytes: the MCP snapshot
// (specs/178-mcp-snapshot-config) and a Google Discovery document
// (specs/209-more-sources, "Fetching and pinning").

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** By code unit, so that the order does not depend on a locale. */
export const byText = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

/**
 * A JSON value with the members of every object in the order of their
 * names. Two values that differ only in the order of members give the same
 * result. Nested deeper than `maxDepth` (counted from `depth`) it throws a
 * `RangeError`.
 */
export function sortedJson(
  value: unknown,
  maxDepth: number,
  depth = 0,
): unknown {
  if (depth > maxDepth) throw new RangeError("the value is nested too deeply");
  if (Array.isArray(value))
    return value.map((item) => sortedJson(item, maxDepth, depth + 1));
  if (!isObject(value)) return value;
  // A null prototype: a member named "__proto__" is a member like any other.
  const out = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(value).sort(byText)) {
    const member = value[key];
    // What JSON does not write is not there.
    if (member !== undefined)
      out[key] = sortedJson(member, maxDepth, depth + 1);
  }
  return out;
}

/**
 * The canonical JSON of a value: members sorted by name at every level, no
 * white space.
 */
export function canonicalJson(value: unknown, maxDepth: number): string {
  return JSON.stringify(sortedJson(value, maxDepth));
}

/**
 * The bytes of a canonical document file: members sorted by name, arrays in
 * their order, indented by two spaces, one final line feed.
 */
export function canonicalDocumentBytes(
  value: unknown,
  maxDepth: number,
): Uint8Array {
  return new TextEncoder().encode(
    `${JSON.stringify(sortedJson(value, maxDepth), null, 2)}\n`,
  );
}
