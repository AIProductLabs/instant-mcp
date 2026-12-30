// The library entry of the package: `import { ... } from "instant-mcp"`.
// Everything exported here is covered by semantic versioning, and nothing
// else in the package can be imported (see docs/library.md and
// specs/129-library-entry-point). test/library-exports.json lists the names;
// a name added or removed here without that file fails the tests.
//
// Importing this module does nothing: it reads no file and no environment
// variable, and writes nothing.

// Configuration.
export {
  loadConfig,
  validateConfig,
  type ConfigOptions,
  type ConfigResult,
  type ConfigText,
  type Env,
  type LoadConfigOptions,
  type ValidateConfigOptions,
} from "./lib/config.js";
export type {
  ApiSourcePin,
  BearerAuthRef,
  ConfigIssue,
  CredentialsRef,
  DescribedApiSettings,
  GraphqlApiSettings,
  GraphqlUpstreamSettings,
  HttpSettings,
  McpApiSettings,
  McpUpstreamSettings,
  OAuthAuthRef,
  OpenApiSettings,
  OperationPolicy,
  RequestInput,
  RequestSettings,
  ResponseOptions,
  RuntimeConfig,
  ServerAuthRef,
  ServerCors,
  ServerSettings,
  ServerTransport,
  SoapApiSettings,
  SoapUpstreamSettings,
  ToolMode,
  ToolSettings,
  UpstreamAllow,
} from "./config/index.js";

// API descriptions.
export {
  loadApiDescription,
  loadDescribedOperations,
  loadGraphqlOperations,
  loadSoapOperations,
  loadToolSnapshot,
  type DescriptionSource,
  type DescriptionText,
  type LoadApiDescriptionOptions,
} from "./lib/description.js";
export type {
  ApiDescription,
  BodyTemplate,
  DescribedCall,
  XmlElement,
  XmlValue,
  DescriptionFormat,
  FormField,
  FormPart,
  GraphqlInputSchema,
  GraphqlOperation,
  GraphqlOperationType,
  HttpMethod,
  JsonSchema,
  JsonValue,
  LoadWarning,
  LoadWarningCode,
  McpInputSchema,
  McpOperation,
  NormalizedOperation,
  NormalizedParameter,
  NormalizedRequestBody,
  OpenApiLoadErrorCode,
  Operation,
  OperationKind,
  ParameterLocation,
  ParameterStyle,
  PinnedDefinition,
  SoapInputSchema,
  SoapOperation,
  SoapVersion,
} from "./openapi/index.js";

// The tool catalog.
export { buildCatalog, type Catalog, type ExposedTool } from "./lib/catalog.js";
export type {
  ExcludedOperation,
  ListedTool,
  ToolAnnotations,
  ToolInputSchema,
} from "./catalog/index.js";
export type { PolicyDenialReason } from "./policy/index.js";

// The runtime, the MCP server and the HTTP handler.
export {
  createRuntime,
  type CreateRuntimeOptions,
  type ToolCallLogger,
} from "./lib/runtime.js";
export {
  createHttpHandler,
  createMcpServer,
  type HttpHandler,
  type HttpHandlerOptions,
  type McpServerOptions,
} from "./lib/server.js";
export { systemKeychain } from "./lib/keychain.js";
export type {
  Keychain,
  KeychainErrorCode,
  KeychainReadOptions,
  SecretName,
} from "./keychain/index.js";
export type { Runtime } from "./runtime/index.js";
export type {
  ExecuteOptions,
  ExecutorErrorCode,
  OperationResult,
  ResultFile,
} from "./executor/index.js";
export type { ToolCallLogEntry } from "./transport/log.js";

// Errors. Each has a `code` that does not change between releases.
export { CatalogError } from "./catalog/index.js";
export {
  DescriptionFetchError,
  type DescriptionFetchErrorCode,
} from "./fetch/index.js";
export { KeychainError } from "./keychain/index.js";
export { OpenApiLoadError } from "./openapi/index.js";
export { UnknownToolError } from "./runtime/index.js";
export { InboundAuthError } from "./transport/auth.js";
