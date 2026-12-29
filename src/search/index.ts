// Search mode (`tools.mode: search`): the allowlist's read operations are
// reached through three fixed tools instead of one tool each, so the tool
// list stays small for a large allowlist. This module decides which catalog
// tools stay tools of their own, defines the three tools, and searches the
// rest by text. It exposes nothing by itself: every operation it knows comes
// from the catalog, which holds only allowlisted operations policy allows.
import {
  CatalogError,
  type CatalogTool as ToolOf,
  type ListedTool,
  type ToolCatalog,
} from "../catalog/index.js";
import type { ToolMode, ToolSettings } from "../config/index.js";
import {
  isGraphqlOperation,
  isHttpOperation,
  isMcpOperation,
  type Operation,
} from "../openapi/index.js";
import {
  MAX_SUMMARY_LENGTH,
  quote,
  sanitizeLine,
} from "../openapi/sanitize.js";

export const SEARCH_TOOL = "search_operations";
export const DESCRIBE_TOOL = "describe_operation";
export const CALL_TOOL = "call_operation";
/** Names no allowlisted operation may have in search mode. */
export const SEARCH_TOOL_NAMES: readonly string[] = [
  SEARCH_TOOL,
  DESCRIBE_TOOL,
  CALL_TOOL,
];

/** Results `search_operations` returns when the call does not say. */
export const DEFAULT_SEARCH_LIMIT = 10;
export const MAX_SEARCH_LIMIT = 50;
/** Longest query accepted, in characters. */
export const MAX_QUERY_LENGTH = 200;
/** Query words used; the rest are ignored. */
const MAX_QUERY_TERMS = 16;

export const DIRECT_TOOLS: ToolSettings = Object.freeze({
  mode: "direct",
  direct: Object.freeze([]),
});

/** A catalog tool of either kind: search mode treats both alike. */
type CatalogTool = ToolOf<Operation>;

/** How a catalog is presented to a client. */
export interface ToolExposure {
  readonly mode: ToolMode;
  /** The `tools/list` result, in order. */
  readonly listed: readonly ListedTool[];
  /** Catalog tools a client calls by their own name. */
  readonly direct: ReadonlyMap<string, CatalogTool>;
  /** Catalog tools reached through `call_operation`, sorted by name. Empty in direct mode. */
  readonly searchable: readonly CatalogTool[];
  /** Looks up a searchable tool by name. */
  searchableTool(name: string): CatalogTool | undefined;
  /** Text search over the searchable tools. */
  search(query: string, limit: number): SearchResult;
}

/**
 * Decide how the catalog's tools are presented. In direct mode every tool is
 * listed. In search mode a write operation and an operation named in
 * `settings.direct` stay tools of their own, so a client's per-tool approval
 * still applies to every write; the rest are searchable. Throws
 * `CatalogError` in search mode when an allowlisted operation has the name of
 * one of the three search tools.
 */
export function exposeTools(
  catalog: ToolCatalog<Operation>,
  settings: ToolSettings = DIRECT_TOOLS,
): ToolExposure {
  if (settings.mode !== "search") {
    return Object.freeze({
      mode: "direct" as const,
      listed: catalog.tools,
      direct: new Map(catalog.tools.map((tool) => [tool.name, tool])),
      searchable: Object.freeze([]),
      searchableTool: () => undefined,
      search: () => ({ total: 0, operations: [] }),
    });
  }

  const taken = catalog.tools.filter((tool) =>
    SEARCH_TOOL_NAMES.includes(
      settings.names === "strict" ? tool.name.toLowerCase() : tool.name,
    ),
  );
  if (taken.length > 0)
    throw new CatalogError(
      taken.map(
        (tool) =>
          `operationId ${quote(tool.operation.operationId)} maps to tool name ${quote(tool.name)}, which tools.mode: search uses itself; give it another name with operations.<id>.name, remove it from the allowlist, or use tools.mode: direct`,
      ),
    );

  const keep = new Set(settings.direct);
  const direct = new Map<string, CatalogTool>();
  const searchable: CatalogTool[] = [];
  for (const tool of catalog.tools) {
    // Anything but an explicit `false` counts as a write, as in policy.
    if (
      tool.operation.isWrite !== false ||
      keep.has(tool.operation.operationId)
    )
      direct.set(tool.name, tool);
    else searchable.push(tool);
  }
  const byName = new Map(searchable.map((tool) => [tool.name, tool]));
  const index = searchable.map(indexTool);

  return Object.freeze({
    mode: "search" as const,
    listed: Object.freeze([
      ...searchTools(searchable.length),
      ...direct.values(),
    ]),
    direct,
    searchable: Object.freeze(searchable),
    searchableTool: (name: string) => byName.get(name),
    search: (query: string, limit: number) => search(index, query, limit),
  });
}

function searchTools(count: number): ListedTool[] {
  const operations = `${count} read operation${count === 1 ? "" : "s"}`;
  const readOnly = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
  };
  return [
    {
      name: SEARCH_TOOL,
      title: "Search operations",
      description:
        `Find API operations this server can call. It searches the names, summaries, paths, tags and descriptions of ${operations} and returns the best matches with their ids. ` +
        `Then use ${DESCRIBE_TOOL} for an operation's arguments and ${CALL_TOOL} to call it.`,
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            minLength: 1,
            maxLength: MAX_QUERY_LENGTH,
            description:
              "Words to look for, for example 'list issues' or 'weather alerts'.",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: MAX_SEARCH_LIMIT,
            default: DEFAULT_SEARCH_LIMIT,
            description: "Most results to return.",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
      annotations: {
        title: "Search operations",
        ...readOnly,
        openWorldHint: false,
      },
    },
    {
      name: DESCRIBE_TOOL,
      title: "Describe an operation",
      description: `Get one operation's description and the JSON Schema of its arguments, by the id ${SEARCH_TOOL} returned.`,
      inputSchema: {
        type: "object",
        properties: {
          operation: {
            type: "string",
            description: `The operation's id, as ${SEARCH_TOOL} returned it.`,
          },
        },
        required: ["operation"],
        additionalProperties: false,
      },
      annotations: {
        title: "Describe an operation",
        ...readOnly,
        openWorldHint: false,
      },
    },
    {
      name: CALL_TOOL,
      title: "Call an operation",
      description: `Call one read operation by its id, with the arguments ${DESCRIBE_TOOL} lists for it. Only operations ${SEARCH_TOOL} can find are callable.`,
      inputSchema: {
        type: "object",
        properties: {
          operation: {
            type: "string",
            description: `The operation's id, as ${SEARCH_TOOL} returned it.`,
          },
          arguments: {
            type: "object",
            description: `The operation's arguments, matching the schema ${DESCRIBE_TOOL} returned.`,
          },
        },
        required: ["operation"],
        additionalProperties: false,
      },
      // Only read operations (GET, HEAD, OPTIONS, QUERY) are reached through it.
      annotations: {
        title: "Call an operation",
        ...readOnly,
        openWorldHint: true,
      },
    },
  ];
}

/**
 * One search result. `id` is what `describe_operation` and `call_operation`
 * take. `method`, `path` and `tags` are an API operation's: a result for an
 * operation of the `mcp` kind has none of them.
 */
export interface OperationMatch {
  readonly id: string;
  readonly summary?: string;
  readonly method?: string;
  readonly path?: string;
  readonly tags?: readonly string[];
}

export interface SearchResult {
  /** Operations that matched, which may be more than were returned. */
  readonly total: number;
  /** Best first. */
  readonly operations: readonly OperationMatch[];
}

/** What `search_operations` returns for a catalog tool. */
export function operationMatch(tool: CatalogTool): OperationMatch {
  const { operation } = tool;
  // An API that writes no summaries says what an operation does in its
  // description; its start stands in.
  const summary =
    tool.title ?? sanitizeLine(operation.description, MAX_SUMMARY_LENGTH);
  const base = { id: tool.name, ...(summary !== undefined && { summary }) };
  if (!isHttpOperation(operation)) return base;
  const { method, pathTemplate, tags } = operation;
  return {
    ...base,
    method,
    path: pathTemplate,
    ...(tags !== undefined && tags.length > 0 && { tags }),
  };
}

/** What `describe_operation` returns for a catalog tool. */
export function operationDescription(
  tool: CatalogTool,
): Record<string, unknown> {
  return {
    ...operationMatch(tool),
    description: tool.description,
    arguments: tool.inputSchema,
  };
}

interface IndexedTool {
  readonly tool: CatalogTool;
  readonly id: string;
  /** Each field's words, with the weight a match in it counts for. */
  readonly fields: readonly {
    readonly weight: number;
    readonly words: ReadonlySet<string>;
  }[];
}

const NAME_WEIGHT = 8;
const SUMMARY_WEIGHT = 4;
const TAG_WEIGHT = 4;
const PATH_WEIGHT = 3;
/** Low, so a long description does not outrank a name or a summary. */
const DESCRIPTION_WEIGHT = 1;
/** Added when the query is the operation's id. */
const EXACT_ID_SCORE = 1000;

function indexTool(tool: CatalogTool): IndexedTool {
  const { operation } = tool;
  // An `mcp` operation has a title where an API operation has a summary,
  // and no tags and no path: those two fields are then empty.
  const http = isHttpOperation(operation) ? operation : undefined;
  const summary = isHttpOperation(operation)
    ? operation.summary
    : isMcpOperation(operation)
      ? operation.title
      : undefined;
  return {
    tool,
    id: tool.name.toLowerCase(),
    fields: [
      {
        weight: NAME_WEIGHT,
        words: new Set([...words(operation.operationId), ...words(tool.name)]),
      },
      { weight: SUMMARY_WEIGHT, words: new Set(words(summary ?? "")) },
      { weight: TAG_WEIGHT, words: new Set((http?.tags ?? []).flatMap(words)) },
      {
        weight: PATH_WEIGHT,
        // A GraphQL operation has no path; the root fields it selects say
        // what it reaches.
        words: new Set(
          isGraphqlOperation(operation)
            ? operation.rootFields.flatMap(words)
            : words(http?.pathTemplate ?? ""),
        ),
      },
      {
        weight: DESCRIPTION_WEIGHT,
        words: new Set(words(operation.description ?? "")),
      },
    ],
  };
}

/**
 * The lower-case words of a text: runs of letters and digits, with a
 * camelCase name split at each capital (`listPetsById` gives list, pets, by,
 * id).
 */
export function words(text: string): string[] {
  return text
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

// Words that say nothing about an operation. Dropped from a query unless
// they are all it has.
const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "by",
  "for",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

/** Shortest word matched as the start or a part of another. */
const MIN_PARTIAL_LENGTH = 3;

/** How well a query word matches a field word: 1 exact, less for a partial match, 0 none. */
function wordMatch(term: string, word: string): number {
  if (term === word) return 1;
  if (term.length < MIN_PARTIAL_LENGTH || word.length < MIN_PARTIAL_LENGTH)
    return 0;
  // "issues" finds "issue" and "repo" finds "repository".
  if (word.startsWith(term) || term.startsWith(word)) return 0.6;
  if (word.includes(term)) return 0.3;
  return 0;
}

/**
 * Deterministic text search: no model and no index outside this process. An
 * operation matches when at least one query word matches a word of its name,
 * summary, tags, path or description. Operations that match more of the query's words
 * come first, then the higher score (a match in the name counts most), then
 * the id in order.
 */
function search(
  index: readonly IndexedTool[],
  query: string,
  limit: number,
): SearchResult {
  const all = [...new Set(words(query))];
  const meaningful = all.filter((word) => !STOP_WORDS.has(word));
  const terms = (meaningful.length > 0 ? meaningful : all).slice(
    0,
    MAX_QUERY_TERMS,
  );
  const wholeQuery = query.trim().toLowerCase();

  const scored: { entry: IndexedTool; matched: number; score: number }[] = [];
  for (const entry of index) {
    let matched = 0;
    let score = 0;
    for (const term of terms) {
      let termScore = 0;
      for (const field of entry.fields) {
        let best = 0;
        for (const word of field.words) {
          best = Math.max(best, wordMatch(term, word));
          if (best === 1) break;
        }
        termScore += best * field.weight;
      }
      if (termScore > 0) matched += 1;
      score += termScore;
    }
    if (entry.id === wholeQuery) {
      matched = Math.max(matched, terms.length, 1);
      score += EXACT_ID_SCORE;
    }
    if (matched > 0) scored.push({ entry, matched, score });
  }
  scored.sort(
    (a, b) =>
      b.matched - a.matched ||
      b.score - a.score ||
      (a.entry.tool.name < b.entry.tool.name ? -1 : 1),
  );
  return {
    total: scored.length,
    operations: scored.slice(0, limit).map((s) => operationMatch(s.entry.tool)),
  };
}
