// Google Discovery documents as an API description (specs/227-google-discovery).
// Read under `api.openapi`, converted in memory to OpenAPI 3.1, and served as
// operations of kind `http`.
export {
  convertDiscovery,
  DISCOVERY_KIND,
  DISCOVERY_SECURITY_SCHEME,
  isDiscovery,
  type ConvertedDiscovery,
} from "./convert.js";
export { discoveryFileName, savedDescriptionBytes } from "./saved.js";
