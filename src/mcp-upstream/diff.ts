// Two lists of tool definitions compared, for `refresh`
// (specs/137-mcp-upstream, "refresh"): what was added, what was removed, and
// for each tool that changed, which of its seven fields did. Definitions are
// compared as they were received, by fingerprint.
import {
  definitionFingerprint,
  fieldFingerprint,
  type DefinitionField,
} from "./snapshot.js";
import { DEFINITION_FIELDS, type UpstreamToolDefinition } from "./types.js";

/** A tool whose definition is not what it was. */
export interface ChangedTool {
  readonly name: string;
  /** The fields that differ, in the order of the specification. */
  readonly fields: readonly DefinitionField[];
  readonly before: UpstreamToolDefinition;
  readonly after: UpstreamToolDefinition;
}

export interface ToolListDiff {
  /** Names, sorted. */
  readonly added: readonly string[];
  readonly removed: readonly string[];
  /** Sorted by name. */
  readonly changed: readonly ChangedTool[];
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Compare two tool lists. Throws a `RangeError` for a definition nested too
 * deeply to fingerprint.
 */
export function diffToolLists(
  before: readonly UpstreamToolDefinition[],
  after: readonly UpstreamToolDefinition[],
): ToolListDiff {
  const old = new Map(before.map((tool) => [tool.name, tool]));
  const now = new Map(after.map((tool) => [tool.name, tool]));
  const changed: ChangedTool[] = [];
  for (const [name, was] of old) {
    const is = now.get(name);
    if (is === undefined) continue;
    if (definitionFingerprint(was) === definitionFingerprint(is)) continue;
    changed.push({
      name,
      fields: DEFINITION_FIELDS.filter(
        (field) => fieldFingerprint(was, field) !== fieldFingerprint(is, field),
      ),
      before: was,
      after: is,
    });
  }
  return {
    added: [...now.keys()].filter((name) => !old.has(name)).sort(byText),
    removed: [...old.keys()].filter((name) => !now.has(name)).sort(byText),
    changed: changed.sort((a, b) => byText(a.name, b.name)),
  };
}
