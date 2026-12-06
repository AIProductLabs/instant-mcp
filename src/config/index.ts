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
  CONFIG_VERSION,
  DEFAULT_MAX_DOCUMENT_BYTES,
  DEFAULT_MAX_RESPONSE_BYTES,
  MAX_DOCUMENT_BYTES_LIMIT,
  DEFAULT_TIMEOUT_MS,
  type CredentialsRef,
  type HttpSettings,
  type OperationPolicy,
  type RuntimeConfig,
} from "./schema.js";
