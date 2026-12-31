// Executor boundary (see docs/architecture.md): validates tool arguments and
// runs one operation as one bounded request to the configured upstream origin.
export {
  ApiExecutor,
  DEFAULT_MAX_REDIRECTS,
  unavailableMessage,
  type ApiExecutorOptions,
} from "./executor.js";
export {
  OAuthClientCredentialsProvider,
  type OAuthClientCredentialsOptions,
} from "./client-credentials.js";
export { LoginProvider, type LoginOptions } from "./login.js";
export { signingKeyLineOf, type SigningKey } from "./private-key.js";
export {
  readKeyFile,
  readKeyFrom,
  SignedJwtProvider,
  signToken,
} from "./signed-token.js";
export {
  ArgumentValidator,
  buildInputSchema,
  type ArgumentCheck,
  type ToolArguments,
} from "./arguments.js";
export { CallLimiter, type CallSlot } from "./call-limit.js";
export {
  fileHoldsSecret,
  fileWithSecret,
  isShownImage,
  type ResultFile,
} from "./file.js";
export { isBlockedAddress } from "./address.js";
export {
  echoedForms,
  sameCredential,
  sendWith,
  statedLifetimeMs,
  tokenTimes,
  type TokenTimes,
} from "./credential.js";
export {
  createStreamLogger,
  credentialProviderFor,
  EnvCredentialProvider,
  KEYCHAIN_CACHE_MS,
  KEYCHAIN_REREAD_MS,
  KeychainCredentialProvider,
  NoopCacheProvider,
  noopLogger,
  type CredentialProviderOptions,
  type KeychainCredentialOptions,
} from "./defaults.js";
export {
  NodeHttpClient,
  type NodeHttpClientOptions,
} from "./node-http-client.js";
export {
  ArgumentError,
  buildRequest,
  OriginPinError,
  type PreparedRequest,
} from "./request.js";
export {
  encodedForms,
  errorResult,
  needsXmlReader,
  redact,
  redactPath,
  renderResponse,
  type ExecutorErrorCode,
  type OperationResult,
  type RenderedResponse,
} from "./result.js";
export {
  HttpClientError,
  type AppliedCredential,
  type CachedResult,
  type CacheProvider,
  type CredentialContext,
  type CredentialProvider,
  type CredentialRequest,
  type CredentialUnavailable,
  type DigestProblem,
  type RefusedCredentialRequest,
  type ExecuteOptions,
  type ExecutionLogEntry,
  type ExecutionLogger,
  type HttpClient,
  type HttpClientErrorCode,
  type HttpRequest,
  type HttpResponse,
  type HttpStreamResponse,
  type PerRequestCredential,
  type PerRequestOptions,
  type StreamingHttpClient,
  type TokenEndpointProblem,
} from "./types.js";
