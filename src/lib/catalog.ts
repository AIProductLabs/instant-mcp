// Library entry: the tool catalog (see docs/library.md). It answers "what
// would an agent be given?" for a configuration and a description, without
// starting anything.
import { catalogLogin } from "../described/login.js";
import {
  buildToolCatalog,
  type ExcludedOperation,
  type ListedTool,
  type ToolAnnotations,
  type ToolInputSchema,
} from "../catalog/index.js";
import {
  credentialCookies,
  credentialParameters,
  signerHeaders,
  type RuntimeConfig,
  type ToolMode,
} from "../config/index.js";
import {
  isHttpOperation,
  operationKind,
  type ApiDescription,
  type GraphqlInputSchema,
  type HttpMethod,
  type McpInputSchema,
  type Operation,
  type OperationKind,
  type SoapInputSchema,
} from "../openapi/index.js";
import { exposeTools } from "../search/index.js";
import { assertLoaded } from "./description.js";

/** One tool, as an agent is given it. */
export interface ExposedTool {
  readonly name: string;
  readonly title?: string;
  readonly description: string;
  /**
   * The JSON Schema of the tool's arguments. For an operation of the `mcp`
   * kind it is that operation's own object schema, with whatever keywords
   * it has. For the `graphql` kind it is made from the operation's
   * variables, and for the `soap` kind from the WSDL.
   */
  readonly inputSchema:
    ToolInputSchema | McpInputSchema | GraphqlInputSchema | SoapInputSchema;
  /** MCP annotations. Hints for a client; nothing is enforced with them. */
  readonly annotations: ToolAnnotations;
  /**
   * The operation the tool runs. Absent for the three tools of search
   * mode, which run no operation of their own.
   */
  readonly operation?: {
    readonly operationId: string;
    /**
     * `http`: a request to an API. `mcp`: a call to a tool of an MCP server.
     * `graphql`: an operation of the configuration's GraphQL document.
     * `soap`: an operation of a SOAP service.
     */
    readonly kind: OperationKind;
    /** Present for the `http` kind only. */
    readonly method?: HttpMethod;
    /**
     * The path template, as the description writes it. Present for the
     * `http` kind only.
     */
    readonly path?: string;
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

/** @internal Not part of the public entry. */
export function exposed(tool: ListedTool): ExposedTool {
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
        // The catalog makes no tool of a kind it does not know.
        kind: operationKind(operation) as OperationKind,
        ...(isHttpOperation(operation) && {
          method: operation.method,
          path: operation.pathTemplate,
        }),
        isWrite: operation.isWrite,
      },
    }),
  };
}

function isOperation(value: unknown): value is Operation {
  return typeof value === "object" && value !== null;
}

/**
 * The tools `config` would expose from `description`, with their input
 * schemas, and the listed operations that are left out with the reason for
 * each. Nothing is started and no request is made.
 *
 * `description` must be the object `loadApiDescription` returned or, for a
 * configuration with `api.mcp`, the one `loadToolSnapshot` returned (with
 * `api.graphql`, `loadGraphqlOperations`; with `api.soap`,
 * `loadSoapOperations`; with operations that have a
 * `request`, `loadDescribedOperations`). Throws
 * `CatalogError` (code `invalid-catalog`, one line per problem in `issues`)
 * when the configuration cannot be applied to the description: an operationId
 * that is not in it, two operations with one tool name, or an operation no
 * tool can be made from.
 */
export function buildCatalog(
  config: RuntimeConfig,
  description: ApiDescription<Operation>,
): Catalog {
  assertLoaded(description);
  const catalog = buildToolCatalog({
    description,
    operations: config.operations,
    credentialParameters: credentialParameters(config.credentials),
    signerHeaders: signerHeaders(config.credentials),
    credentialCookies: credentialCookies(config.credentials),
    ...catalogLogin(config.credentials, config.api.baseUrl),
    ...(config.api.headers !== undefined && {
      fixedHeaders: config.api.headers,
    }),
    ...(config.tools?.names !== undefined && { names: config.tools.names }),
  });
  const exposure = exposeTools(catalog, config.tools);
  return {
    mode: exposure.mode,
    tools: exposure.listed.map(exposed),
    searchable: exposure.searchable.map(exposed),
    excluded: catalog.excluded,
  };
}
