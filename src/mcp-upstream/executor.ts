// The executor for operations of the `mcp` kind (specs/137-mcp-upstream and
// specs/179-mcp-calls): one `tools/call` to the configured MCP server, sent
// only for a tool whose definition is still the pinned one.
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import type { HttpSettings, ResponseOptions } from "../config/index.js";
import { describeErrors } from "../executor/arguments.js";
import type { CallLimiter, CallSlot } from "../executor/call-limit.js";
import { noopLogger } from "../executor/defaults.js";
import {
  errorResult,
  type ExecutorErrorCode,
  type OperationResult,
} from "../executor/result.js";
import type {
  ExecuteOptions,
  ExecutionLogEntry,
  ExecutionLogger,
} from "../executor/types.js";
import { quote } from "../openapi/sanitize.js";
import type { McpOperation } from "../openapi/types.js";
import { ResponseShaper } from "../response/index.js";
import { renderToolResult } from "./result.js";
import { withoutDialect } from "./source.js";
import {
  UpstreamError,
  type UpstreamClient,
  type UpstreamToolResult,
} from "./types.js";
import { DefinitionCheck, type ChangedDefinition } from "./verify.js";

export interface McpExecutorOptions {
  /** The client of the configured MCP server. The executor ends it in `close`. */
  readonly client: UpstreamClient;
  /** `http.timeoutMs` covers one call from start to end. */
  readonly http: Pick<HttpSettings, "timeoutMs" | "maxResponseBytes">;
  /** `api.mcp.verifySeconds`. */
  readonly verifySeconds: number;
  /**
   * The operations that may be called: the catalog's. Each is compared with
   * what the MCP server lists, by the pin it carries.
   */
  readonly operations: readonly McpOperation[];
  /** The `response` section of each operation that has one, by operationId. */
  readonly responses?: ReadonlyMap<string, ResponseOptions>;
  /** The limit of `http.maxCallsPerMinute`. Default: none. */
  readonly callLimiter?: CallLimiter;
  /** Default: no logging. */
  readonly logger?: ExecutionLogger;
  /**
   * Told what is found outside a call's own answer, as one line: a tool
   * whose definition changed (once for each tool), and a comparison at the
   * start that could not be made. The lines hold names of tools and of
   * fields, and no text of the MCP server.
   */
  readonly notify?: (message: string) => void;
  /** The clock a comparison's age is read from. Default: `Date.now`. */
  readonly now?: () => number;
}

/** What a client is told when a tool's definition is not the pinned one. */
function changedMessage(name: string, change: ChangedDefinition): string {
  return (
    `the tool ${quote(name)} ${
      change.gone
        ? "is no longer listed by the MCP server"
        : "is not defined by the MCP server as it was when it was approved"
    }, so it was not called. ` +
    "The operator must run 'instant-mcp refresh' to see what changed, and restart the server with the new pin"
  );
}

/**
 * Runs one allowlisted tool of an MCP server. Policy is checked by the
 * caller before {@link McpExecutor.execute}. This class checks the
 * arguments against the pinned schema, makes sure the definition is still
 * the pinned one, and sends one `tools/call` within the configured limits.
 *
 * Nothing is sent for arguments that do not match, for a tool that changed,
 * or for an operation that carries no pin.
 */
/** How often a call is tried when its comparison expired before it left. */
const MAX_ATTEMPTS = 2;

const EXPIRED =
  "the comparison of the tool with its pin became older than api.mcp.verifySeconds allows before the call could be sent, so the tool was not called";

export class McpExecutor {
  readonly #client: UpstreamClient;
  readonly #http: Pick<HttpSettings, "timeoutMs" | "maxResponseBytes">;
  readonly #limiter: CallLimiter | undefined;
  readonly #logger: ExecutionLogger;
  readonly #notify: (message: string) => void;
  readonly #check: DefinitionCheck;
  readonly #shapers = new Map<string, ResponseShaper>();
  readonly #validators = new WeakMap<McpOperation, ValidateFunction | Error>();

  constructor(options: McpExecutorOptions) {
    this.#client = options.client;
    this.#http = options.http;
    this.#limiter = options.callLimiter;
    this.#logger = options.logger ?? noopLogger;
    this.#notify = options.notify ?? (() => undefined);
    this.#check = new DefinitionCheck({
      client: options.client,
      operations: options.operations,
      verifySeconds: options.verifySeconds,
      ...(options.now !== undefined && { now: options.now }),
      onChanged: (change) =>
        this.#notify(
          `the tool ${quote(change.name)} ${
            change.gone
              ? "is no longer listed by the MCP server"
              : `changed at the MCP server since it was pinned (${change.fields.join(", ")})`
          }. Calls to it are refused with definition-changed. Run 'instant-mcp refresh' to see the change, 'instant-mcp refresh --write' to pin it, and restart`,
        ),
    });
    for (const [operationId, response] of options.responses ?? []) {
      const shaper = new ResponseShaper(response);
      if (shaper.active) this.#shapers.set(operationId, shaper);
    }
  }

  /**
   * Compares the pinned definitions with what the MCP server lists now, as
   * `serve` does once when it starts. It never rejects: a comparison that
   * cannot be made is told to `notify`, and is made again before a call.
   */
  async check(): Promise<void> {
    try {
      await this.#check.compare();
    } catch (error) {
      this.#notify(
        `the tools of the MCP server could not be compared with the pin (${
          error instanceof UpstreamError ? error.message : "unexpected error"
        }). They are compared again before a call is sent`,
      );
    }
  }

  /** Ends the session with the MCP server, if there is one. */
  close(): Promise<void> {
    return this.#client.close();
  }

  async execute(
    operation: McpOperation,
    args: unknown,
    options: ExecuteOptions = {},
  ): Promise<OperationResult> {
    const { operationId } = operation;
    const started = Date.now();
    const log = (
      entry: Omit<ExecutionLogEntry, "operationId" | "durationMs">,
    ) =>
      this.#logger.log({
        operationId,
        durationMs: Date.now() - started,
        ...entry,
      });
    const fail = (code: ExecutorErrorCode, message: string) => {
      log({
        outcome:
          code === "invalid-arguments" || code === "call-limit"
            ? "rejected"
            : "failed",
        errorCode: code,
      });
      return errorResult(code, message);
    };

    // Only an operation of the catalog this executor was made for has a
    // pin here, and only a pinned definition is ever called.
    if (!this.#check.has(operationId))
      return fail(
        "request-rejected",
        `operation ${quote(operationId)} has no pinned definition, so it is not called`,
      );

    const validate = this.#validatorFor(operation);
    if (validate instanceof Error)
      return fail(
        "invalid-arguments",
        `the input schema for ${quote(operationId)} could not be compiled`,
      );
    const value =
      args === undefined || args === null
        ? {}
        : (args as Record<string, unknown>);
    if (!validate(value))
      return fail("invalid-arguments", describeErrors(validate.errors ?? []));

    // Known already: refused without a request, so it does not count.
    const known = this.#check.refusal(operationId);
    if (known !== undefined)
      return fail("definition-changed", changedMessage(operationId, known));

    // Taken before the comparison, which is a request too: a call above the
    // limit sends nothing at all. From here on the call counts, also when
    // it ends before its `tools/call`, because the comparison or a handshake
    // may have been sent for it. The one exception is a missing credential.
    const taken = this.#limiter?.take();
    if (taken !== undefined && "refused" in taken)
      return fail("call-limit", taken.refused);
    let slot: CallSlot | undefined = taken;

    // One time limit covers the comparison, if one is needed, and the call.
    const { timeoutMs } = this.#http;
    const budget = AbortSignal.timeout(timeoutMs);
    const signal =
      options.signal === undefined
        ? budget
        : AbortSignal.any([options.signal, budget]);
    // Anything but an explicit `false` counts as a write, as in policy.
    const isWrite = operation.isWrite !== false;
    // Whether the `tools/call` was handed to the HTTP client. Only then may
    // a write have run.
    let sent = false;
    try {
      let result: UpstreamToolResult;
      for (let attempt = 1; ; attempt++) {
        const changed = await this.#check.ensure(operationId, signal);
        if (changed !== undefined)
          return fail(
            "definition-changed",
            changedMessage(operationId, changed),
          );
        // Set when the comparison was too old, or the tool refused, by the
        // time the request was to leave.
        let expired = false;
        try {
          result = await this.#client.callTool(
            { name: operationId, arguments: value, isWrite },
            {
              signal,
              // Told by the client when the request leaves, and not before:
              // the call may still wait for the handshake and the credential.
              onDispatch: () => (sent = true),
              // Asked by the client where the request leaves: that wait may
              // have outlasted the comparison.
              beforeDispatch: () => {
                if (this.#check.allows(operationId)) {
                  slot?.use();
                  return;
                }
                expired = true;
                throw new UpstreamError("timeout", EXPIRED);
              },
              // Sent a second time, the call counts a second time.
              beforeRepeat: () => {
                const next = this.#limiter?.take();
                if (next !== undefined && "refused" in next)
                  throw new UpstreamError("call-limit", next.refused);
                slot?.use();
                slot = next;
              },
            },
          );
          break;
        } catch (error) {
          // Nothing of the call left: it is compared again, once, and then
          // sent or refused. A request that left is not sent a second time.
          if (!expired || sent || attempt >= MAX_ATTEMPTS) throw error;
        }
      }
      const rendered = renderToolResult(
        result,
        this.#http.maxResponseBytes,
        this.#shapers.get(operationId),
      );
      log({
        // The tool ran and said no: its own kind of outcome.
        outcome: result.isError ? "tool-error" : "ok",
        responseBytes: rendered.responseBytes,
        truncated: rendered.result.truncated,
        ...(rendered.returnedBytes !== undefined && {
          returnedBytes: rendered.returnedBytes,
        }),
      });
      return rendered.result;
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      if (error.code === "credential-unavailable") slot?.release();
      // The client was told to stop by the time limit of the call, which
      // it reports as a cancelled request.
      if (
        error.code === "cancelled" &&
        options.signal?.aborted !== true &&
        budget.aborted
      )
        return fail(
          "timeout",
          `no complete answer from the upstream MCP server within ${timeoutMs} ms` +
            (isWrite && sent ? "; the tool may have run" : ""),
        );
      return fail(error.code, error.message);
    } finally {
      slot?.use();
    }
  }

  #validatorFor(operation: McpOperation): ValidateFunction | Error {
    let entry = this.#validators.get(operation);
    if (entry === undefined) {
      try {
        // A validator of its own for each schema: an `$id` in one is not
        // known to another. Nothing can be loaded to resolve a reference.
        entry = new Ajv2020({
          strict: false,
          allErrors: true,
          validateFormats: false,
          addUsedSchema: false,
          logger: false,
        }).compile(withoutDialect(operation.inputSchema) as object);
      } catch (error) {
        entry = error instanceof Error ? error : new Error(String(error));
      }
      this.#validators.set(operation, entry);
    }
    return entry;
  }
}
