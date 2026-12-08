import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  buildToolCatalog,
  type ArgumentBinding,
  type CatalogTool,
  type ToolCatalog,
} from "../catalog/index.js";
import type { RuntimeConfig } from "../config/index.js";
import { ApiExecutor, errorResult, noopLogger } from "../executor/index.js";
import { emptyRecord, setOwn } from "../executor/own.js";
import type {
  ExecuteOptions,
  ExecutionLogEntry,
  ExecutionLogger,
  ExecutorErrorCode,
  HttpClient,
  CredentialProvider,
} from "../executor/index.js";
import {
  OpenApiFileSource,
  type ApiDescription,
  type ApiDescriptionSource,
  type NormalizedOperation,
} from "../openapi/index.js";
import { quote, sanitizeLine } from "../openapi/sanitize.js";
import {
  AllowlistPolicyProvider,
  PolicyDeniedError,
  authorizeInvocation,
  type PolicyProvider,
} from "../policy/index.js";

/** Runs one operation upstream. {@link ApiExecutor} is the default. */
export interface OperationExecutor {
  execute(
    operation: NormalizedOperation,
    args: unknown,
    options?: ExecuteOptions,
  ): Promise<CallToolResult>;
}

export interface RuntimeOptions {
  readonly config: RuntimeConfig;
  /** Default: {@link OpenApiFileSource} on `config.api.openapi`. */
  readonly source?: ApiDescriptionSource;
  /** Default: {@link AllowlistPolicyProvider} on `config.operations`. */
  readonly policy?: PolicyProvider;
  /** Default: an {@link ApiExecutor} built from `config` and the options below. */
  readonly executor?: OperationExecutor;
  /**
   * Receives one entry per call. The default executor logs the calls it runs;
   * the runtime logs the calls it rejects before reaching the executor.
   */
  readonly logger?: ExecutionLogger;
  /** Passed to the default executor. */
  readonly httpClient?: HttpClient;
  /** Passed to the default executor. */
  readonly credentialProvider?: CredentialProvider;
}

/** Raised by {@link Runtime.callTool} for a name that is not in the catalog. */
export class UnknownToolError extends Error {
  override readonly name = "UnknownToolError";
  constructor(readonly toolName: string) {
    super(`unknown tool ${quote(toolName)}`);
  }
}

/**
 * The transport-independent core: the tool catalog plus the invocation path
 * (policy check, argument mapping, executor). Transports only translate
 * protocol messages to {@link Runtime.callTool} and {@link Runtime.tools}.
 */
export class Runtime {
  readonly #catalog: ToolCatalog;
  readonly #policy: PolicyProvider;
  readonly #executor: OperationExecutor;
  readonly #logger: ExecutionLogger;

  constructor(
    readonly description: ApiDescription,
    catalog: ToolCatalog,
    policy: PolicyProvider,
    executor: OperationExecutor,
    logger: ExecutionLogger = noopLogger,
  ) {
    this.#catalog = catalog;
    this.#policy = policy;
    this.#executor = executor;
    this.#logger = logger;
  }

  get catalog(): ToolCatalog {
    return this.#catalog;
  }

  get tools(): readonly CatalogTool[] {
    return this.#catalog.tools;
  }

  /**
   * Invoke a tool. Throws {@link UnknownToolError} for a name that is not
   * in the catalog. Policy is evaluated again on every call, so a tool that
   * policy no longer allows is refused even though it was listed. Aborting
   * `options.signal` cancels the upstream request.
   */
  async callTool(
    name: string,
    args: unknown,
    options: ExecuteOptions = {},
  ): Promise<CallToolResult> {
    const started = Date.now();
    // Calls rejected here never reach the executor, which logs the rest, so
    // each call still yields exactly one entry. Argument values are not logged.
    const log = (entry: Omit<ExecutionLogEntry, "durationMs">) =>
      this.#logger.log({ ...entry, durationMs: Date.now() - started });

    const tool = this.#catalog.get(name);
    if (tool === undefined) {
      log({
        tool: sanitizeLine(name, 120) ?? "",
        outcome: "rejected",
        errorCode: "unknown-tool",
      });
      throw new UnknownToolError(name);
    }

    const { operationId, method } = tool.operation;
    const reject = (code: ExecutorErrorCode, message: string) => {
      log({
        operationId,
        method,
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

    const grouped = groupArguments(tool.bindings, args);
    if (!grouped.ok) return reject("invalid-arguments", grouped.message);
    return this.#executor.execute(tool.operation, grouped.args, options);
  }
}

/**
 * Load the API description, build the catalog, and wire the executor.
 * Throws `OpenApiLoadError` or `CatalogError` when that fails.
 */
export async function createRuntime(options: RuntimeOptions): Promise<Runtime> {
  const { config } = options;
  const source =
    options.source ??
    new OpenApiFileSource(config.api.openapi, {
      ...(config.api.maxDocumentBytes !== undefined && {
        maxBytes: config.api.maxDocumentBytes,
      }),
      ...(config.api.source?.sha256 !== undefined && {
        expectedSha256: config.api.source.sha256,
      }),
    });
  const description = await source.load();
  const policy =
    options.policy ?? new AllowlistPolicyProvider(config.operations);
  const catalog = buildToolCatalog({
    description,
    operations: config.operations,
    policy,
  });
  const responses = new Map(
    [...config.operations].flatMap(([id, policy]) =>
      policy.response === undefined ? [] : [[id, policy.response] as const],
    ),
  );
  const executor =
    options.executor ??
    new ApiExecutor({
      baseUrl: config.api.baseUrl,
      http: config.http,
      ...(responses.size > 0 && { responses }),
      ...(config.credentials !== undefined && {
        credentials: config.credentials,
      }),
      ...(options.httpClient !== undefined && {
        httpClient: options.httpClient,
      }),
      ...(options.credentialProvider !== undefined && {
        credentialProvider: options.credentialProvider,
      }),
      ...(options.logger !== undefined && { logger: options.logger }),
    });
  return new Runtime(description, catalog, policy, executor, options.logger);
}

type Grouped =
  | { readonly ok: true; readonly args: Record<string, unknown> }
  | { readonly ok: false; readonly message: string };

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
