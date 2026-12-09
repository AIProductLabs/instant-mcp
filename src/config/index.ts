// Configuration boundary (see docs/architecture.md and docs/configuration.md).
export { ConfigError, type ConfigIssue } from "./errors.js";
export {
  ENV_OVERRIDES,
  LocalFileConfigProvider,
  loadConfigFile,
  parseConfig,
  type ConfigProvider,
  type LocalFileConfigProviderOptions,
  type ParseConfigOptions,
} from "./loader.js";
export {
  CONFIG_SCHEMA_FILE,
  configJsonSchema,
  configSchemaUrl,
  renderConfigJsonSchema,
  yamlSchemaComment,
} from "./json-schema.js";
export { setSourceSha256 } from "./pin.js";
export {
  CONFIG_VERSION,
  DEFAULT_MAX_DOCUMENT_BYTES,
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_STORE_UNUSED_DAYS,
  MAX_DOCUMENT_BYTES_LIMIT,
  DEFAULT_TIMEOUT_MS,
  isCredentialHeaderName,
  isEnvVarName,
  MAX_PORT,
  MAX_RESPONSE_PATHS,
  MIN_SERVER_TOKEN_LENGTH,
  SERVER_TRANSPORTS,
  TOOL_MODES,
  type ApiSourcePin,
  type BearerAuthRef,
  type CredentialsRef,
  type HttpSettings,
  type OAuthAuthRef,
  type OperationPolicy,
  type ResponseOptions,
  type RuntimeConfig,
  type ServerAuthRef,
  type ServerCors,
  type ServerSettings,
  type ServerTransport,
  type StoreSettings,
  type ToolMode,
  type ToolSettings,
} from "./schema.js";
