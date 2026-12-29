// Which operations `init` puts in the starter allowlist. Only read
// operations are ever selected, and a subset is never picked arbitrarily.
import type { ApiDescription, NormalizedOperation } from "../openapi/index.js";
import { quote } from "../openapi/sanitize.js";

export const DEFAULT_MAX_SELECTED_OPERATIONS = 20;

export interface SelectOptions {
  /** Exact operationIds (`--operations`). */
  readonly operations?: readonly string[];
  /** OpenAPI tags (`--tag`). */
  readonly tags?: readonly string[];
  /** Limit for the default selection (`--max-operations`). */
  readonly maxOperations: number;
  /**
   * What the messages call the two lists. Default: the command-line options.
   * A server configured from the environment names its variables.
   */
  readonly names?: SelectionNames;
}

export interface SelectionNames {
  readonly operations: string;
  readonly tag: string;
}

const OPTION_NAMES: SelectionNames = {
  operations: "--operations",
  tag: "--tag",
};

export type Selection =
  | {
      readonly ok: true;
      /** In document order. Empty when nothing could be selected. */
      readonly selected: readonly NormalizedOperation[];
      /** Why `selected` is what it is. */
      readonly how: "explicit" | "all-reads" | "over-limit" | "no-reads";
    }
  | {
      readonly ok: false;
      /** Stable across releases; `--json` reports it. */
      readonly code: "unknown-operation" | "write-operation" | "unknown-tag";
      readonly message: string;
    };

export function selectOperations(
  description: ApiDescription,
  options: SelectOptions,
): Selection {
  const reads = description.operations.filter((op) => !op.isWrite);
  const wantedIds = options.operations ?? [];
  const wantedTags = options.tags ?? [];
  const names = options.names ?? OPTION_NAMES;

  if (wantedIds.length === 0 && wantedTags.length === 0) {
    if (reads.length === 0) return { ok: true, selected: [], how: "no-reads" };
    if (reads.length > options.maxOperations)
      return { ok: true, selected: [], how: "over-limit" };
    return { ok: true, selected: reads, how: "all-reads" };
  }

  const byId = new Map(
    description.operations.map((op) => [op.operationId, op]),
  );
  const chosen = new Set<string>();
  const unknown: string[] = [];
  const writes: string[] = [];
  for (const id of wantedIds) {
    const op = byId.get(id);
    if (op === undefined) unknown.push(id);
    else if (op.isWrite) writes.push(id);
    else chosen.add(id);
  }
  if (unknown.length > 0) {
    return {
      ok: false,
      code: "unknown-operation",
      message: `${names.operations} names ${unknown.length === 1 ? "an operationId" : "operationIds"} the document does not have: ${unknown.map(quote).join(", ")}`,
    };
  }
  if (writes.length > 0) {
    return {
      ok: false,
      code: "write-operation",
      message:
        `${names.operations} names ${writes.length === 1 ? "a write operation" : "write operations"}: ${writes.map(quote).join(", ")}. ` +
        "Only read operations (GET, HEAD, OPTIONS, QUERY) are selected this way; add a write to a configuration file by hand with allowWrite: true",
    };
  }
  for (const tag of wantedTags) {
    const tagged = reads.filter((op) => op.tags?.includes(tag));
    if (tagged.length === 0) {
      const known = tagCounts(reads).map((t) => quote(t.tag));
      return {
        ok: false,
        code: "unknown-tag",
        message:
          `${names.tag} ${quote(tag)} matches no read operation. ` +
          (known.length > 0
            ? `Tags on read operations: ${known.join(", ")}`
            : `The document's read operations have no tags; use ${names.operations}`),
      };
    }
    for (const op of tagged) chosen.add(op.operationId);
  }
  return {
    ok: true,
    selected: reads.filter((op) => chosen.has(op.operationId)),
    how: "explicit",
  };
}

export interface TagCount {
  readonly tag: string;
  readonly count: number;
}

/** Tags in order of first use, with the number of given operations carrying each. */
export function tagCounts(
  operations: readonly NormalizedOperation[],
): TagCount[] {
  const counts = new Map<string, number>();
  for (const op of operations) {
    for (const tag of op.tags ?? [])
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts].map(([tag, count]) => ({ tag, count }));
}
