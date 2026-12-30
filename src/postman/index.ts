// A Postman collection, converted once into an OpenAPI document that a
// person reviews (specs/270-import-postman). Only `instant-mcp import` reads
// this: no server and no other command does.
export {
  convertCollection,
  parseCollection,
  PostmanImportError,
  type ConvertedCollection,
  type HostRequests,
  type LeftOut,
  type Recorded,
} from "./convert.js";
