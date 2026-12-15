// Response shaping (see docs/configuration.md, "Response shaping"): the path
// syntax of `operations.<id>.response` and the code that applies it to a
// JSON result.
export {
  ELEMENTS,
  MAX_PATH_LENGTH,
  parsePath,
  type ParsedPath,
  type PathStep,
} from "./path.js";
export {
  isRawJson,
  parseJsonExact,
  ResponseShaper,
  shapingNote,
  type ResponseOptions,
  type ShapedBody,
} from "./shape.js";
