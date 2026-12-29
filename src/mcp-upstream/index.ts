// The MCP upstream boundary (specs/137-mcp-upstream): what the runtime knows
// of an MCP server it calls, and the one place a request to it is made. The
// client that speaks the protocol is in src/transport/upstream.
export {
  fromHttp,
  timedOut,
  UpstreamPoster,
  type PostContext,
  type PostOptions,
  type UpstreamPosterOptions,
} from "./post.js";
export { redactJson, redactText } from "./redact.js";
export { EventStreamReader } from "../executor/event-stream.js";
export {
  ANSWER_ALLOWANCE_BYTES,
  DEFAULT_MAX_LIST_BYTES,
  DEFINITION_FIELDS,
  HANDSHAKE_MAX_BYTES,
  MAX_LIST_PAGES,
  MAX_LIST_TOOLS,
  MAX_REDIRECTS,
  NOTIFICATION_TIMEOUT_MS,
  SESSION_END_TIMEOUT_MS,
  UpstreamError,
  type UpstreamClient,
  type UpstreamContentBlock,
  type UpstreamErrorCode,
  type UpstreamRequestOptions,
  type UpstreamToolCall,
  type UpstreamToolDefinition,
  type UpstreamToolList,
  type UpstreamToolResult,
} from "./types.js";
export { parseUpstreamUrl, UpstreamUrlError } from "./url.js";
export { diffToolLists, type ChangedTool, type ToolListDiff } from "./diff.js";
export {
  canonicalJson,
  definitionFields,
  definitionFingerprint,
  fieldFingerprint,
  MAX_SNAPSHOT_DEPTH,
  parseSnapshot,
  renderSnapshot,
  SNAPSHOT_FORMAT,
  snapshotOf,
  type DefinitionField,
  type Snapshot,
} from "./snapshot.js";
export {
  describeSnapshot,
  MAX_INPUT_SCHEMA_BYTES,
  MAX_INPUT_SCHEMA_DEPTH,
  MAX_TOOL_NAME_LENGTH,
  MCP_DESCRIPTION_FORMAT,
  McpSnapshotSource,
  operationOf,
  readPinnedSnapshot,
  sameUrl,
  saysDestructive,
  saysReadOnly,
  snapshotOperations,
  withoutDialect,
  type McpSnapshotSourceOptions,
  type SnapshotOperations,
  type UnusableTool,
} from "./source.js";
export {
  DefinitionCheck,
  type ChangedDefinition,
  type DefinitionCheckOptions,
} from "./verify.js";
export { renderToolResult, type RenderedToolResult } from "./result.js";
export { McpExecutor, type McpExecutorOptions } from "./executor.js";
