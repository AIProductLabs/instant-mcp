// What the tool list costs an agent: the size of each `tools/list` entry as
// it is sent, and an estimate of the tokens it takes in the agent's context.
import type { CatalogTool } from "../catalog/index.js";
import { toMcpTool } from "./server.js";

/**
 * Bytes counted as one token. A fixed ratio, not a tokenizer: the real count
 * depends on the model that reads the list.
 */
export const BYTES_PER_TOKEN = 4;

/** Above this estimate for the whole list, `validate` and `init` warn. */
export const DEFAULT_MAX_TOOL_TOKENS = 10_000;
/** Largest value `--max-tool-tokens` accepts. */
export const MAX_TOOL_TOKENS_LIMIT = 100_000_000;

export interface ToolSize {
  readonly name: string;
  /** UTF-8 bytes of the tool's `tools/list` entry, serialized as it is sent. */
  readonly bytes: number;
  /** `bytes / BYTES_PER_TOKEN`, rounded up. */
  readonly approxTokens: number;
}

export interface ToolListSize {
  /** In catalog order. */
  readonly tools: readonly ToolSize[];
  /** Sum of the entries' bytes. */
  readonly bytes: number;
  /** Sum of the entries' estimates. */
  readonly approxTokens: number;
}

/**
 * Size of each tool's entry in the `tools/list` result, and their sum. The
 * `tools` array the client receives is the entries joined by commas inside
 * brackets, so it is `bytes` plus one byte per tool plus one.
 */
export function toolListSize(tools: readonly CatalogTool[]): ToolListSize {
  const sizes = tools.map((tool) => {
    const bytes = Buffer.byteLength(JSON.stringify(toMcpTool(tool)), "utf8");
    return {
      name: tool.name,
      bytes,
      approxTokens: Math.ceil(bytes / BYTES_PER_TOKEN),
    };
  });
  return {
    tools: sizes,
    bytes: sizes.reduce((sum, size) => sum + size.bytes, 0),
    approxTokens: sizes.reduce((sum, size) => sum + size.approxTokens, 0),
  };
}

/** How many tools the warning names. */
const LARGEST_NAMED = 3;

/**
 * The warning for a list whose estimate is above `maxToolTokens`, naming the
 * largest tools; undefined when the list is within the limit.
 */
export function toolListWarning(
  size: ToolListSize,
  maxToolTokens: number,
  /** The option that sets the limit, where the command has one. */
  option?: string,
): string | undefined {
  if (size.approxTokens <= maxToolTokens) return undefined;
  // Largest first; equal sizes keep catalog order.
  const largest = [...size.tools]
    .sort((a, b) => b.approxTokens - a.approxTokens)
    .slice(0, LARGEST_NAMED)
    .map((tool) => `${tool.name} (${tool.approxTokens})`);
  return (
    `the tool list takes about ${size.approxTokens} tokens of the agent's context, ` +
    `more than ${maxToolTokens}${option === undefined ? "" : ` (${option})`}. ` +
    `Largest: ${largest.join(", ")}. ` +
    "Remove operations the agent does not need from the allowlist"
  );
}
