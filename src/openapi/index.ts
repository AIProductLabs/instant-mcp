// API-description boundary (see docs/architecture.md). The MVP reads a local
// OpenAPI 3.0/3.1 file; other formats would add another ApiDescriptionSource.
export { OpenApiFileSource, type OpenApiFileSourceOptions } from "./source.js";
export {
  normalizeOpenApiDocument,
  DEFAULT_MAX_OPERATIONS,
  type NormalizeOptions,
} from "./normalize.js";
export {
  parseDocumentText,
  DEFAULT_MAX_DOCUMENT_BYTES,
  type DocumentFormat,
} from "./parse.js";
export { DEFAULT_RESOLVE_LIMITS, type ResolveLimits } from "./refs.js";
export {
  OpenApiLoadError,
  READ_METHODS,
  type ApiDescription,
  type ApiDescriptionSource,
  type HttpMethod,
  type JsonSchema,
  type LoadWarning,
  type LoadWarningCode,
  type NormalizedOperation,
  type NormalizedParameter,
  type NormalizedRequestBody,
  type OpenApiLoadErrorCode,
  type ParameterLocation,
  type ParameterStyle,
} from "./types.js";
