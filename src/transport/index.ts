// Transport boundary (see docs/architecture.md, "Provider boundaries" ->
// "MCP transport"). The server is built from the runtime once; adapters
// connect it to clients.
export { createMcpServer, toMcpTool, type McpServerOptions } from "./server.js";
export { StdioTransportAdapter, type TransportAdapter } from "./stdio.js";
export {
  BindRefusedError,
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
