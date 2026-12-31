import { catalogLogin, loginAddresses } from "../described/login.js";
import {
  buildToolCatalog,
  isHttpTool,
  type ArgumentBinding,
  type ListedTool,
  type ToolCatalog,
} from "../catalog/index.js";
import {
  credentialCookies,
  credentialParameters,
  signerHeaders,
  type GraphqlUpstreamSettings,
  type McpUpstreamSettings,
  type ResponseOptions,
  type RuntimeConfig,
  type SoapUpstreamSettings,
  type ToolSettings,
  sentSoapHeaders,
} from "../config/index.js";
import {
  ApiExecutor,
  CallLimiter,
  credentialProviderFor,
  errorResult,
  noopLogger,
} from "../executor/index.js";
import type { NextCall } from "../executor/next-call.js";
import { emptyRecord, setOwn } from "../executor/own.js";
import type {
  ExecuteOptions,
  ExecutionLogEntry,
  ExecutionLogger,
  ExecutorErrorCode,
  HttpClient,
  CredentialProvider,
  OperationResult,
} from "../executor/index.js";
import {
  isHttpOperation,
  isMcpOperation,
  OpenApiFileSource,
  operationKind,
  type ApiDescription,
  type ApiDescriptionSource,
  type GraphqlOperation,
  type McpOperation,
  type NormalizedOperation,
  type Operation,
  type SoapOperation,
} from "../openapi/index.js";
import type { UpstreamClient } from "../mcp-upstream/types.js";
import { quote, sanitizeLine } from "../openapi/sanitize.js";
import {
  AllowlistPolicyProvider,
  PolicyDeniedError,
  authorizeInvocation,
  type PolicyProvider,
} from "../policy/index.js";
import {
  CALL_TOOL,
  DEFAULT_SEARCH_LIMIT,
  DESCRIBE_TOOL,
  exposeTools,
  MAX_QUERY_LENGTH,
  MAX_SEARCH_LIMIT,
  operationDescription,
  SEARCH_TOOL,
  type ToolExposure,
} from "../search/index.js";

/**
 * Runs one operation upstream. `O` is the kind of operation it runs:
 * {@link ApiExecutor} runs API operations, and an executor of the runtime as
 * a whole is given either kind (see {@link executorByKind}).
 *
 * The arguments are the grouped form for an API operation (see
 * {@link groupArguments}) and, for an `mcp` operation, the object the client
 * sent, unchanged.
 */
export interface OperationExecutor<O extends Operation = Operation> {
  execute(
    operation: O,
    args: unknown,
    options?: ExecuteOptions,
  ): Promise<OperationResult>;
  /**
   * Looks at the upstream once, before any call, where an executor has
   * something to look at (see {@link Runtime.checkUpstream}). Never rejects.
   */
  check?(): Promise<void>;
  /** Releases what the executor holds at the upstream. Never rejects. */
  close?(): Promise<void>;
}

/** One executor for each kind of operation. */
export interface KindExecutors {
  /** Absent: an API operation is refused and nothing is sent. */
  readonly http?: OperationExecutor<NormalizedOperation>;
  /** Absent: an `mcp` operation is refused and nothing is sent. */
  readonly mcp?: OperationExecutor<McpOperation>;
  /** Absent: a `graphql` operation is refused and nothing is sent. */
  readonly graphql?: OperationExecutor<GraphqlOperation>;
  /** Absent: a `soap` operation is refused and nothing is sent. */
  readonly soap?: OperationExecutor<SoapOperation>;
}

/** Why an operation of each kind cannot be called when its kind has no executor. */
const NO_EXECUTOR: Readonly<Record<string, string>> = {
  http: "is an operation of an API, which this server has none of",
  mcp: "is a tool of an MCP server, which this server cannot call",
  graphql: "is a GraphQL operation, which this server has no endpoint for",
  soap: "is a SOAP operation, which this server has no service for",
};

/**
 * An executor that hands each operation to the executor for its kind. The
 * kind is the operation's, so one catalog may hold several. An operation
 * whose kind has no executor, or whose kind this code does not know, is
 * refused with `request-rejected` and logged once, as an executor logs a
 * call it refuses: an unknown kind is never sent as an HTTP request.
 */
export function executorByKind(
  executors: KindExecutors,
  logger: ExecutionLogger = noopLogger,
): OperationExecutor {
  const each = [
    executors.http,
    executors.mcp,
    executors.graphql,
    executors.soap,
  ] as readonly (OperationExecutor<never> | undefined)[];
  return {
    async check() {
      await Promise.all(each.map((executor) => executor?.check?.()));
    },
    async close() {
      await Promise.all(each.map((executor) => executor?.close?.()));
    },
    execute(operation, args, options) {
      const kind = operationKind(operation);
      switch (kind) {
        case "http":
          if (executors.http !== undefined)
            return executors.http.execute(
              operation as NormalizedOperation,
              args,
              options,
            );
          break;
        case "mcp":
          if (executors.mcp !== undefined)
            return executors.mcp.execute(
              operation as McpOperation,
              args,
              options,
            );
          break;
        case "graphql":
          if (executors.graphql !== undefined)
            return executors.graphql.execute(
              operation as GraphqlOperation,
              args,
              options,
            );
          break;
        case "soap":
          if (executors.soap !== undefined)
            return executors.soap.execute(
              operation as SoapOperation,
              args,
              options,
            );
          break;
        default:
          break;
      }
      logger.log({
        operationId: operation.operationId,
        outcome: "failed",
        errorCode: "request-rejected",
        durationMs: 0,
      });
      return Promise.resolve(
        errorResult(
          "request-rejected",
          `operation ${quote(operation.operationId)} ${
            (kind === undefined ? undefined : NO_EXECUTOR[kind]) ??
            "is of a kind this server does not know"
          }`,
        ),
      );
    },
  };
}

export interface RuntimeOptions {
  readonly config: RuntimeConfig;
  /** Default: the source `config.api` names, see {@link defaultSource}. */
  readonly source?: ApiDescriptionSource;
  /** Default: {@link AllowlistPolicyProvider} on `config.operations`. */
  readonly policy?: PolicyProvider;
  /**
   * Default: an {@link ApiExecutor} built from `config` and the options
   * below, for API operations. One given here is handed every operation,
   * of either kind.
   */
  readonly executor?: OperationExecutor;
  /**
   * Receives one entry per call. The default executor logs the calls it runs;
   * the runtime logs the calls it rejects before reaching the executor.
   */
  readonly logger?: ExecutionLogger;
  /** Passed to the default executor. */
  readonly httpClient?: HttpClient;
  /**
   * Passed to the default executor. Default: the provider for
   * `config.credentials` on `process.env`, or none without that section. A
   * provider that makes requests of its own sends them with `httpClient`.
   */
  readonly credentialProvider?: CredentialProvider;
  /**
   * With `config.api.mcp`: the client of that MCP server, which the default
   * executor calls its tools with. The runtime ends it in
   * {@link Runtime.close}. Default: none, and every call of a tool is
   * refused with `request-rejected`. The client that speaks the protocol is
   * in src/transport/upstream, which this directory does not import.
   */
  readonly upstreamClient?: UpstreamClient;
  /**
   * With `config.api.mcp`: told, as one line, of a tool whose definition
   * changed at the MCP server since it was pinned, and of a comparison at
   * the start that could not be made.
   */
  readonly notify?: (message: string) => void;
}

/**
 * Raised by {@link Runtime.callTool} for a name that is not a listed tool,
 * and by `describe_operation` and `call_operation` for an operation that
 * cannot be reached through them.
 */
export class UnknownToolError extends Error {
  override readonly name = "UnknownToolError";
  /** The same for every such error; it does not change between releases. */
  readonly code = "unknown-tool";
  constructor(readonly toolName: string) {
    super(`unknown tool ${quote(toolName)}`);
  }
}

/**
 * The transport-independent core: the tool catalog plus the invocation path
 * (policy check, argument mapping, executor). It knows no agent protocol:
 * {@link Runtime.tools} lists the tools and {@link Runtime.callTool} runs
 * one and gives an {@link OperationResult}. A front end translates its
 * protocol's messages to those two and the result back.
 */
export class Runtime {
  readonly #catalog: ToolCatalog<Operation>;
  readonly #policy: PolicyProvider;
  readonly #executor: OperationExecutor;
  readonly #logger: ExecutionLogger;
  readonly #exposure: ToolExposure;

  /** Throws `CatalogError` when `tools` cannot be applied to the catalog. */
  constructor(
    readonly description: ApiDescription<Operation>,
    catalog: ToolCatalog<Operation>,
    policy: PolicyProvider,
    executor: OperationExecutor,
    logger: ExecutionLogger = noopLogger,
    /** Default: one tool per catalog tool. */
    tools?: ToolSettings,
  ) {
    this.#catalog = catalog;
    this.#policy = policy;
    this.#executor = executor;
    this.#logger = logger;
    this.#exposure = exposeTools(catalog, tools);
  }

  /**
   * Every allowlisted operation policy allows, however it is presented.
   * @internal Not in the package's declarations: `buildCatalog` is the public form.
   */
  get catalog(): ToolCatalog<Operation> {
    return this.#catalog;
  }

  /**
   * How the catalog is presented: which tools are listed and which are searched.
   * @internal Not in the package's declarations.
   */
  get exposure(): ToolExposure {
    return this.#exposure;
  }

  /** The tools a client is given: what `tools/list` returns. */
  get tools(): readonly ListedTool[] {
    return this.#exposure.listed;
  }

  /**
   * Refuse a call to `name` when it is a tool whose operation is a write,
   * for a caller the front end found may not write. Returns true, and logs
   * the one entry of the refused call, when it is; returns false and logs
   * nothing for any other name, which is then called as usual. Nothing runs.
   *
   * The name alone decides: in search mode a write is always a tool of its
   * own and is never reached through `call_operation`.
   * @internal Not in the package's declarations.
   */
  refuseWrite(name: string): boolean {
    const operation = this.#exposure.direct.get(name)?.operation;
    // Anything but an explicit `false` counts as a write, as in policy.
    if (operation === undefined || operation.isWrite === false) return false;
    this.#logger.log({
      tool: name,
      operationId: operation.operationId,
      ...methodOf(operation),
      outcome: "rejected",
      errorCode: "insufficient-scope",
      durationMs: 0,
    });
    return true;
  }

  /**
   * Log a request the front end refused because `server.auth.allow` does not
   * admit its caller. It was refused before its body was read, so the entry
   * names no tool, and it does not say who the caller is.
   * @internal Not in the package's declarations.
   */
  callerRefused(): void {
    this.#logger.log({
      outcome: "rejected",
      errorCode: "caller-not-allowed",
      durationMs: 0,
    });
  }

  /**
   * Invoke a tool. Throws {@link UnknownToolError} for a name that is not
   * listed. Policy is evaluated again on every call, so a tool that
   * policy no longer allows is refused even though it was listed. Aborting
   * `options.signal` cancels the upstream request.
   *
   * In search mode, `call_operation` runs an operation through the same
   * steps as a tool of its own: the policy check, the argument mapping and
   * the executor.
   */
  async callTool(
    name: string,
    args: unknown,
    options: ExecuteOptions = {},
  ): Promise<OperationResult> {
    const started = Date.now();
    // Calls rejected here never reach the executor, which logs the rest, so
    // each call still yields exactly one entry. Argument values are not logged.
    const log = (entry: Omit<ExecutionLogEntry, "durationMs">) =>
      this.#logger.log({ ...entry, durationMs: Date.now() - started });

    const unknown = (requested: string) => {
      log({
        tool: sanitizeLine(requested, 120) ?? "",
        outcome: "rejected",
        errorCode: "unknown-tool",
      });
      return new UnknownToolError(requested);
    };

    let tool = this.#exposure.direct.get(name);
    let toolArgs = args;
    if (tool === undefined && this.#exposure.mode === "search") {
      if (name !== SEARCH_TOOL && name !== DESCRIBE_TOOL && name !== CALL_TOOL)
        throw unknown(name);
      // The three tools read the catalog; only call_operation goes upstream.
      const invalid = (message: string) => {
        log({
          tool: name,
          outcome: "rejected",
          errorCode: "invalid-arguments",
        });
        return errorResult(
          "invalid-arguments",
          `invalid arguments: ${message}`,
        );
      };
      const answer = (value: unknown) => {
        log({ tool: name, outcome: "ok" });
        return {
          ok: true,
          contentType: "application/json",
          body: JSON.stringify(value),
          truncated: false,
        };
      };
      if (name === SEARCH_TOOL) {
        const request = searchRequest(args);
        if (!request.ok) return invalid(request.message);
        const found = this.#exposure.search(request.query, MAX_RESULTS);
        // Policy is asked again here, as it is on a call.
        const allowed = found.operations.filter((match) => {
          const target = this.#exposure.searchableTool(match.id);
          return (
            target !== undefined &&
            this.#policy.evaluate(target.operation).allowed
          );
        });
        return answer({
          total: allowed.length,
          operations: allowed.slice(0, request.limit),
        });
      }
      const request = operationRequest(args, name === CALL_TOOL);
      if (!request.ok) return invalid(request.message);
      const target = this.#exposure.searchableTool(request.operation);
      if (target === undefined) {
        if (this.#exposure.direct.has(request.operation))
          return invalid(
            `${quote(request.operation)} is a tool of its own; call that tool`,
          );
        // Not allowlisted, a write without allowWrite, or not in the API:
        // the same answer as for a tool that does not exist.
        throw unknown(request.operation);
      }
      if (name === DESCRIBE_TOOL) {
        if (!this.#policy.evaluate(target.operation).allowed)
          throw unknown(request.operation);
        return answer(operationDescription(target));
      }
      tool = target;
      toolArgs = request.arguments;
    }
    if (tool === undefined) throw unknown(name);

    const { operationId } = tool.operation;
    const reject = (code: ExecutorErrorCode, message: string) => {
      log({
        operationId,
        ...methodOf(tool.operation),
        // Same outcome mapping as the executor's own rejections.
        outcome: code === "invalid-arguments" ? "rejected" : "failed",
        errorCode: code,
      });
      return errorResult(code, message);
    };

    try {
      authorizeInvocation(this.#policy, tool.operation);
    } catch (error) {
      if (error instanceof PolicyDeniedError)
        return reject("request-rejected", error.message);
      throw error;
    }

    // An API operation's arguments are grouped by where they go in the
    // request. An `mcp` operation has no such places: its arguments are one
    // object, checked against its schema by its executor.
    const grouped = isHttpTool(tool)
      ? groupArguments(tool.bindings, toolArgs)
      : argumentsObject(toolArgs);
    if (!grouped.ok) return reject("invalid-arguments", grouped.message);
    return this.#executor.execute(tool.operation, grouped.args, {
      ...options,
      tool: name,
    });
  }

  /**
   * With an MCP server as the upstream: compare the pinned definitions with
   * what it lists now, without waiting for a call to need it. `serve` does
   * this once when it starts. It never rejects, and what it finds is told
   * to the runtime's `notify`. With an API there is nothing to compare.
   * @internal Not in the package's declarations.
   */
  async checkUpstream(): Promise<void> {
    await this.#executor.check?.();
  }

  /**
   * Release what the runtime holds at the upstream: with an MCP server, the
   * session it assigned, which is ended within a second. Calls that are
   * under way are dropped. With an API and `credentials.logout`, the logout
   * is sent, for five seconds at most, and no call is answered after it.
   * Otherwise there is nothing to release. Call it when the runtime is no
   * longer used; it never rejects.
   */
  async close(): Promise<void> {
    await this.#executor.close?.();
  }
}

/** The method of an API operation, for a log entry. An `mcp` operation has none. */
function methodOf(operation: Operation): Pick<ExecutionLogEntry, "method"> {
  return isHttpOperation(operation) ? { method: operation.method } : {};
}

/**
 * Load the API description, build the catalog, and wire the executor.
 * Throws `OpenApiLoadError` or `CatalogError` when that fails.
 */
export async function createRuntime(options: RuntimeOptions): Promise<Runtime> {
  const { config } = options;
  const source = options.source ?? (await defaultSource(config));
  const description = await source.load();
  const policy =
    options.policy ?? new AllowlistPolicyProvider(config.operations);
  const catalog = buildToolCatalog({
    description,
    operations: config.operations,
    policy,
    credentialParameters: credentialParameters(config.credentials),
    signerHeaders: signerHeaders(config.credentials),
    credentialCookies: credentialCookies(config.credentials),
    ...catalogLogin(config.credentials, config.api.baseUrl),
    ...(config.api.headers !== undefined && {
      fixedHeaders: config.api.headers,
    }),
    ...(config.tools?.names !== undefined && { names: config.tools.names }),
  });
  const responses = new Map(
    [...config.operations].flatMap(([id, policy]) =>
      policy.response === undefined ? [] : [[id, policy.response] as const],
    ),
  );
  const waits = new Map(
    [...config.operations].flatMap(([id, policy]) =>
      policy.wait === undefined ? [] : [[id, policy.wait] as const],
    ),
  );
  const nextCalls = nextCallsOf(config, catalog);
  const accepts = new Map(
    [...config.operations].flatMap(([id, { accept }]) =>
      accept === undefined ? [] : [[id, accept] as const],
    ),
  );
  const credentialProvider =
    options.credentialProvider ??
    (config.credentials === undefined
      ? undefined
      : credentialProviderFor(config.credentials, process.env, undefined, {
          http: config.http,
          api: config.api,
          ...(options.httpClient !== undefined && {
            httpClient: options.httpClient,
          }),
        }));
  const login = loginAddresses(config.credentials, config.api.baseUrl);
  // One for the runtime, and so for every caller of the process.
  const callLimiter =
    config.http.maxCallsPerMinute === undefined
      ? undefined
      : new CallLimiter(config.http.maxCallsPerMinute);
  const executor =
    options.executor ??
    executorByKind(
      // A configuration names one upstream.
      config.api.soap !== undefined
        ? await soapExecutors(
            config.api.soap,
            responses,
            options,
            credentialProvider,
            callLimiter,
          )
        : config.api.graphql !== undefined
          ? await graphqlExecutors(
              config.api.graphql,
              responses,
              options,
              credentialProvider,
              callLimiter,
            )
          : config.api.mcp !== undefined
            ? await mcpExecutors(
                config.api.mcp,
                catalog,
                responses,
                options,
                callLimiter,
              )
            : {
                http: new ApiExecutor({
                  baseUrl: config.api.baseUrl,
                  http: config.http,
                  ...(config.api.headers !== undefined && {
                    headers: config.api.headers,
                  }),
                  ...(config.api.accept !== undefined && {
                    accept: config.api.accept,
                  }),
                  ...(accepts.size > 0 && { accepts }),
                  credentialParameters: credentialParameters(
                    config.credentials,
                  ),
                  credentialCookies: credentialCookies(config.credentials),
                  ...(login !== undefined && { login }),
                  ...(responses.size > 0 && { responses }),
                  ...(waits.size > 0 && { waits }),
                  ...(nextCalls.size > 0 && { nextCalls }),
                  ...(callLimiter !== undefined && { callLimiter }),
                  ...(options.httpClient !== undefined && {
                    httpClient: options.httpClient,
                  }),
                  ...(credentialProvider !== undefined && {
                    credentialProvider,
                  }),
                  ...(options.logger !== undefined && {
                    logger: options.logger,
                  }),
                }),
              },
      options.logger,
    );
  return new Runtime(
    description,
    catalog,
    policy,
    executor,
    options.logger,
    config.tools,
  );
}

/**
 * What the note after each start names: the tools, as this configuration
 * gives them to the agent. A start whose status operation policy keeps out
 * of the catalog has none.
 */
function nextCallsOf(
  config: RuntimeConfig,
  catalog: ToolCatalog<Operation>,
): ReadonlyMap<string, NextCall> {
  const byId = new Map(
    catalog.tools.map((tool) => [tool.operation.operationId, tool]),
  );
  // As `exposeTools` does it: the status operation is a read.
  const { tools } = config;
  const searched = (id: string) =>
    tools?.mode === "search" && !tools.direct.includes(id);
  const out = new Map<string, NextCall>();
  for (const [id, { continuesIn: rule }] of config.operations) {
    if (rule === undefined) continue;
    const start = byId.get(id);
    const next = byId.get(rule.operation);
    if (
      start === undefined ||
      next === undefined ||
      !isHttpTool(start) ||
      !isHttpTool(next)
    )
      continue;
    const wait = config.operations.get(rule.operation)?.wait;
    out.set(id, {
      rule,
      start,
      next,
      ...(searched(rule.operation) && { through: CALL_TOOL }),
      ...(wait !== undefined && { waitsSeconds: wait.maxSeconds }),
    });
  }
  return out;
}

/**
 * The executor for the tools of a configuration's MCP server, when a client
 * of that server was given. Its code is loaded only for a configuration
 * that has `api.mcp`.
 */
async function mcpExecutors(
  mcp: McpUpstreamSettings,
  catalog: ToolCatalog<Operation>,
  responses: ReadonlyMap<string, ResponseOptions>,
  options: RuntimeOptions,
  callLimiter: CallLimiter | undefined,
): Promise<KindExecutors> {
  const client = options.upstreamClient;
  if (client === undefined) return {};
  const { McpExecutor } = await import("../mcp-upstream/executor.js");
  return {
    mcp: new McpExecutor({
      client,
      http: options.config.http,
      verifySeconds: mcp.verifySeconds,
      operations: catalog.tools.flatMap(({ operation }) =>
        isMcpOperation(operation) ? [operation] : [],
      ),
      ...(responses.size > 0 && { responses }),
      ...(callLimiter !== undefined && { callLimiter }),
      ...(options.logger !== undefined && { logger: options.logger }),
      ...(options.notify !== undefined && { notify: options.notify }),
    }),
  };
}

/**
 * The executor for the operations of a configuration's GraphQL endpoint.
 * Its code is loaded only for a configuration that has `api.graphql`.
 */
async function graphqlExecutors(
  graphql: GraphqlUpstreamSettings,
  responses: ReadonlyMap<string, ResponseOptions>,
  options: RuntimeOptions,
  credentialProvider: CredentialProvider | undefined,
  callLimiter: CallLimiter | undefined,
): Promise<KindExecutors> {
  const { GraphqlExecutor } = await import("../graphql/executor.js");
  return {
    graphql: new GraphqlExecutor({
      url: graphql.url,
      http: options.config.http,
      ...(responses.size > 0 && { responses }),
      ...(callLimiter !== undefined && { callLimiter }),
      ...(options.httpClient !== undefined && {
        httpClient: options.httpClient,
      }),
      ...(credentialProvider !== undefined && { credentialProvider }),
      ...(options.logger !== undefined && { logger: options.logger }),
    }),
  };
}

/**
 * The executor for the operations of a configuration's SOAP service. Its
 * code, with the XML parser, is loaded only for a configuration that has
 * `api.soap`.
 */
async function soapExecutors(
  soap: SoapUpstreamSettings,
  responses: ReadonlyMap<string, ResponseOptions>,
  options: RuntimeOptions,
  credentialProvider: CredentialProvider | undefined,
  callLimiter: CallLimiter | undefined,
): Promise<KindExecutors> {
  const { SoapExecutor } = await import("../soap/executor.js");
  return {
    soap: new SoapExecutor({
      url: soap.url,
      http: options.config.http,
      ...(responses.size > 0 && { responses }),
      ...(callLimiter !== undefined && { callLimiter }),
      ...(options.httpClient !== undefined && {
        httpClient: options.httpClient,
      }),
      ...(credentialProvider !== undefined && { credentialProvider }),
      ...(options.logger !== undefined && { logger: options.logger }),
    }),
  };
}

/**
 * Where the operations of a configuration come from: its OpenAPI document,
 * the snapshot of its MCP server, its GraphQL schema snapshot and
 * documents, the snapshot of its WSDL, or the `request` sections of its
 * entries. The code for each, with the GraphQL library and the XML parser,
 * is loaded only for a configuration that names one.
 */
async function defaultSource(
  config: RuntimeConfig,
): Promise<ApiDescriptionSource> {
  const { api } = config;
  if (api.soap !== undefined) {
    const { SoapSource } = await import("../soap/source.js");
    return new SoapSource(api.soap, {
      operations: config.operations,
      sent: sentSoapHeaders(config),
      ...(api.maxDocumentBytes !== undefined && {
        maxBytes: api.maxDocumentBytes,
      }),
    });
  }
  if (api.graphql !== undefined) {
    const { GraphqlSource } = await import("../graphql/source.js");
    return new GraphqlSource(api.graphql, {
      operations: config.operations,
      ...(api.maxDocumentBytes !== undefined && {
        maxBytes: api.maxDocumentBytes,
      }),
    });
  }
  if (api.mcp !== undefined) {
    const { McpSnapshotSource } = await import("../mcp-upstream/source.js");
    return new McpSnapshotSource(api.mcp.tools, {
      url: api.mcp.url,
      expectedSha256: api.mcp.sha256,
      operations: config.operations,
      ...(api.maxDocumentBytes !== undefined && {
        maxBytes: api.maxDocumentBytes,
      }),
    });
  }
  if (api.openapi === undefined) {
    const { DescribedSource } = await import("../described/source.js");
    return new DescribedSource({ ...config, api });
  }
  return new OpenApiFileSource(api.openapi, {
    ...(api.maxDocumentBytes !== undefined && {
      maxBytes: api.maxDocumentBytes,
    }),
    ...(api.source?.sha256 !== undefined && {
      expectedSha256: api.source.sha256,
    }),
  });
}

/** Enough to rank every searchable operation before policy filters the list. */
const MAX_RESULTS = Number.MAX_SAFE_INTEGER;

type Checked<T> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly message: string };

function argumentObject(
  args: unknown,
  allowed: readonly string[],
): Checked<{ readonly value: Record<string, unknown> }> {
  if (typeof args !== "object" || args === null || Array.isArray(args))
    return { ok: false, message: "arguments must be an object" };
  const extra = Object.keys(args).filter((key) => !allowed.includes(key));
  if (extra.length > 0)
    return {
      ok: false,
      message: `unknown argument${extra.length > 1 ? "s" : ""} ${extra
        .slice(0, 5)
        .map((key) => quote(key))
        .join(", ")}`,
    };
  return { ok: true, value: args as Record<string, unknown> };
}

/** The arguments of `search_operations`. */
function searchRequest(
  args: unknown,
): Checked<{ readonly query: string; readonly limit: number }> {
  const checked = argumentObject(args, ["query", "limit"]);
  if (!checked.ok) return checked;
  const query = Object.hasOwn(checked.value, "query")
    ? checked.value["query"]
    : undefined;
  const limit = Object.hasOwn(checked.value, "limit")
    ? checked.value["limit"]
    : undefined;
  if (typeof query !== "string" || !/[\p{L}\p{N}]/u.test(query))
    return { ok: false, message: "query must be a string with a word in it" };
  if (query.length > MAX_QUERY_LENGTH)
    return {
      ok: false,
      message: `query must be at most ${MAX_QUERY_LENGTH} characters`,
    };
  if (
    limit !== undefined &&
    (typeof limit !== "number" ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > MAX_SEARCH_LIMIT)
  )
    return {
      ok: false,
      message: `limit must be an integer from 1 to ${MAX_SEARCH_LIMIT}`,
    };
  return { ok: true, query, limit: limit ?? DEFAULT_SEARCH_LIMIT };
}

/** The arguments of `describe_operation`, and of `call_operation` when `callable`. */
function operationRequest(
  args: unknown,
  callable: boolean,
): Checked<{ readonly operation: string; readonly arguments: unknown }> {
  const checked = argumentObject(
    args,
    callable ? ["operation", "arguments"] : ["operation"],
  );
  if (!checked.ok) return checked;
  const operation = Object.hasOwn(checked.value, "operation")
    ? checked.value["operation"]
    : undefined;
  if (typeof operation !== "string" || operation === "")
    return { ok: false, message: "operation must be an operation's id" };
  return {
    ok: true,
    operation,
    arguments: Object.hasOwn(checked.value, "arguments")
      ? checked.value["arguments"]
      : undefined,
  };
}

type Grouped =
  | { readonly ok: true; readonly args: Record<string, unknown> }
  | { readonly ok: false; readonly message: string };

/**
 * The arguments of an `mcp` operation: the object the client sent, or an
 * empty one when it sent none. Its members are not looked at here.
 */
function argumentsObject(args: unknown): Grouped {
  if (args === undefined || args === null) return { ok: true, args: {} };
  if (typeof args !== "object" || Array.isArray(args))
    return {
      ok: false,
      message: "invalid arguments: arguments must be an object",
    };
  return { ok: true, args: args as Record<string, unknown> };
}

/**
 * Map the flat tool arguments the catalog advertises (`petId`,
 * `query.id`, `body`) onto the grouped form the executor validates
 * (`{ path: { petId }, query: { id }, body }`). Unknown argument names are
 * rejected here, because the grouping would otherwise drop them silently.
 * Values are not checked here; the executor validates them.
 */
export function groupArguments(
  bindings: readonly ArgumentBinding[],
  args: unknown,
): Grouped {
  if (args === undefined || args === null) return { ok: true, args: {} };
  if (typeof args !== "object" || Array.isArray(args))
    return {
      ok: false,
      message: "invalid arguments: arguments must be an object",
    };

  const byArgument = new Map(bindings.map((b) => [b.argument, b]));
  const unknown: string[] = [];
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    const binding = byArgument.get(key);
    if (binding === undefined) {
      unknown.push(key);
      continue;
    }
    if (binding.in === "body") {
      out["body"] = value;
      continue;
    }
    let group = out[binding.in] as Record<string, unknown> | undefined;
    if (group === undefined) {
      group = emptyRecord<unknown>();
      out[binding.in] = group;
    }
    setOwn(group, binding.name, value);
  }
  if (unknown.length > 0) {
    return {
      ok: false,
      message: `invalid arguments: unknown argument${unknown.length > 1 ? "s" : ""} ${unknown
        .slice(0, 5)
        .map((k) => quote(k))
        .join(", ")}`,
    };
  }
  return { ok: true, args: out };
}
