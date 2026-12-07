// Transport boundary (see docs/architecture.md, "Provider boundaries" ->
// "MCP transport"). The server is built from the runtime once; adapters
// connect it to clients.
export { createMcpServer, toMcpTool, type McpServerOptions } from "./server.js";
export {
  BYTES_PER_TOKEN,
  DEFAULT_MAX_TOOL_TOKENS,
  MAX_TOOL_TOKENS_LIMIT,
  toolListSize,
  toolListWarning,
  type ToolListSize,
  type ToolSize,
} from "./tool-list-size.js";
export { StdioTransportAdapter, type TransportAdapter } from "./stdio.js";
export {
  BindRefusedError,
  CORS_ALLOWED_HEADERS,
  CORS_EXPOSED_HEADERS,
  CORS_MAX_AGE_SECONDS,
  DEFAULT_HTTP_HOST,
  DEFAULT_HTTP_PORT,
  DEFAULT_REQUEST_TIMEOUT_MS,
  HEALTH_PATH,
  HttpListenError,
  HttpTransportAdapter,
  isLoopbackAddress,
  MCP_PATH,
  type HttpTransportOptions,
} from "./http.js";
export {
  BearerTokenAuth,
  generateToken,
  InboundAuthError,
  resolveBearerTokens,
  type AuthDecision,
  type AuthResult,
  type InboundAuthenticator,
  type PublicDocument,
} from "./auth.js";
export {
  ACCEPTED_ALGORITHMS,
  OAuthTokenAuth,
  PROTECTED_RESOURCE_PATH,
  type OAuthTokenAuthOptions,
} from "./oauth.js";
export {
  currentRequestId,
  currentRequestToken,
  currentSubject,
} from "./request-context.js";
