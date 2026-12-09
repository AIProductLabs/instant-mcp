// Library entry: the tool catalog (see docs/library.md). It answers "what
// would an agent be given?" for a configuration and a description, without
// starting anything.
import {
  buildToolCatalog,
  type ExcludedOperation,
  type ListedTool,
  type ToolAnnotations,
  type ToolInputSchema,
} from "../catalog/index.js";
import type { RuntimeConfig, ToolMode } from "../config/index.js";
import type { ApiDescription, HttpMethod } from "../openapi/index.js";
import { exposeTools } from "../search/index.js";
import { assertLoaded } from "./description.js";

/** One tool, as an agent is given it. */
export interface ExposedTool {
  readonly name: string;
  readonly title?: string;
  readonly description: string;
  /** The JSON Schema of the tool's arguments. */
  readonly inputSchema: ToolInputSchema;
  /** MCP annotations. Hints for a client; nothing is enforced with them. */
  readonly annotations: ToolAnnotations;
  /**
   * The API operation the tool runs. Absent for the three tools of search
   * mode, which run no operation of their own.
   */
  readonly operation?: {
    readonly operationId: string;
    readonly method: HttpMethod;
    /** The path template, as the description writes it. */
    readonly path: string;
    readonly isWrite: boolean;
  };
}

/** What a configuration exposes from a description. */
export interface Catalog {
  /** `direct`: one tool per operation. `search`: see `searchable`. */
  readonly mode: ToolMode;
  /** The tools a client is given, in the order `tools/list` returns them. */
  readonly tools: readonly ExposedTool[];
  /**
   * In search mode, the operations that are reached through
   * `call_operation` and are not tools of their own. Empty in direct mode.
   */
  readonly searchable: readonly ExposedTool[];
  /**
   * Operations the configuration lists that are not exposed, each with the
   * reason: a write without `allowWrite` is `write-not-allowed`.
   */
  readonly excluded: readonly ExcludedOperation[];
}

function exposed(tool: ListedTool): ExposedTool {
  const operation = "operation" in tool ? tool.operation : undefined;
  return {
    name: tool.name,
    ...(tool.title !== undefined && { title: tool.title }),
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: tool.annotations,
    ...(isOperation(operation) && {
      operation: {
        operationId: operation.operationId,
        method: operation.method,
        path: operation.pathTemplate,
        isWrite: operation.isWrite,
      },
    }),
  };
}

function isOperation(value: unknown): value is {
  operationId: string;
  method: HttpMethod;
  pathTemplate: string;
  isWrite: boolean;
} {
  return typeof value === "object" && value !== null;
}

/**
 * The tools `config` would expose from `description`, with their input
 * schemas, and the listed operations that are left out with the reason for
 * each. Nothing is started and no request is made.
 *
 * `description` must be the object `loadApiDescription` returned. Throws
 * `CatalogError` (code `invalid-catalog`, one line per problem in `issues`)
 * when the configuration cannot be applied to the description: an operationId
 * that is not in it, two operations with one tool name, or an operation no
 * tool can be made from.
 */
export function buildCatalog(
  config: RuntimeConfig,
  description: ApiDescription,
): Catalog {
  assertLoaded(description);
  const catalog = buildToolCatalog({
    description,
    operations: config.operations,
  });
  const exposure = exposeTools(catalog, config.tools);
  return {
    mode: exposure.mode,
    tools: exposure.listed.map(exposed),
    searchable: exposure.searchable.map(exposed),
    excluded: catalog.excluded,
  };
}
