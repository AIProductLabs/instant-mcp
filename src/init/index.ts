// What `instant-mcp init` works out from an OpenAPI document (see
// specs/023-init-command): base URL, credentials, and a starter allowlist.
// Nothing here touches the network, the file system, or the environment.
export {
  firstAbsoluteServer,
  normalizeBaseUrl,
  chooseCredentialScheme,
  readSecuritySchemes,
  requiresCredential,
  type SchemeChoice,
  type UnmetNeed,
  type CredentialProposal,
  type SecurityScheme,
} from "./document.js";
export {
  renderGraphqlConfig,
  renderGraphqlDocument,
  type GraphqlRenderInput,
} from "./render-graphql.js";
export {
  renderMcpConfig,
  type McpRenderInput,
  type McpToolLine,
} from "./render-mcp.js";
export { renderSoapConfig, type SoapRenderInput } from "./render-soap.js";
export {
  describeProposal,
  headerPreferred,
  renderConfig,
  yamlString,
  type CredentialPlan,
  describeUnmet,
  schemeList,
  type RenderInput,
} from "./render.js";
export {
  DEFAULT_MAX_SELECTED_OPERATIONS,
  selectOperations,
  tagCounts,
  type SelectOptions,
  type Selection,
  type SelectionNames,
  type TagCount,
} from "./select.js";
