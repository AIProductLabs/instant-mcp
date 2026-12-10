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
export { EventStreamReader } from "./sse.js";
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
