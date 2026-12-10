// Runtime wiring (see docs/architecture.md, "Request path"): configuration ->
// API description -> tool catalog -> policy check -> executor.
export {
  createRuntime,
  executorByKind,
  groupArguments,
  Runtime,
  UnknownToolError,
  type KindExecutors,
  type OperationExecutor,
  type RuntimeOptions,
} from "./runtime.js";
export type { OperationResult } from "../executor/index.js";
