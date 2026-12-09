// The AWS Lambda adapter (see specs/038-lambda-adapter and
// deploy/lambda/README.md). A function is `serve` configured from the
// environment (src/cli/serve-env.ts), with three differences that a function
// makes necessary:
//
// - There is no listener. Each invocation is one HTTP request, converted to a
//   web-standard `Request` and answered by the same code as the HTTP
//   transport.
// - The API description is a file in the function's package, and its hash is
//   required. Nothing is downloaded when a function starts.
// - Inbound authentication is required. A function URL is a public address,
//   so the rule that keeps `serve` on a loopback address applies to every
//   function.
//
// The runtime is built once for an execution environment and serves every
// invocation it receives.
import { CatalogError } from "../catalog/index.js";
import { ConfigError, type RuntimeConfig } from "../config/index.js";
import { DEFAULT_SERVER_TOKEN_ENV } from "../cli/connect.js";
import { URL_SCHEME, type Outcome } from "../cli/init.js";
import { API_ENV, API_SHA256_ENV, prepareApi } from "../cli/serve-api.js";
import {
  envValue,
  HOST_ENV,
  OAUTH_AUDIENCE_ENV,
  OAUTH_ISSUER_ENV,
  readServeEnv,
  TRANSPORT_ENV,
} from "../cli/serve-env.js";
import { DEFAULT_MAX_SELECTED_OPERATIONS } from "../init/index.js";
import type { Env } from "../lib/config.js";
import { createRuntime } from "../lib/runtime.js";
import { createWebHandler, type WebHandler } from "../lib/server.js";
import { OpenApiLoadError } from "../openapi/index.js";
import { InboundAuthError } from "../transport/auth.js";
import {
  errorResult,
  toRequest,
  toResult,
  type LambdaContext,
  type LambdaHttpEvent,
  type LambdaHttpResult,
} from "./event.js";

/** The function Lambda calls for each invocation. It never rejects. */
export type LambdaHandler = (
  event: LambdaHttpEvent,
  context?: LambdaContext,
) => Promise<LambdaHttpResult>;

export interface LambdaFunctionOptions {
  /** The function's environment variables: the configuration and the secrets. */
  readonly env: Env;
  /** A relative `INSTANT_MCP_API` is resolved from here. Default: the working directory. */
  readonly cwd?: string;
  /** Receives each log line, with its line break. Default: nothing is logged. */
  readonly log?: (line: string) => void;
  /** The time in milliseconds, for the wait before a failed start is tried again. */
  readonly now?: () => number;
}

export interface LambdaFunction {
  readonly handler: LambdaHandler;
  /**
   * Resolves when the first attempt to start is over, whether it worked or
   * not. It never rejects: a start that failed is logged, and answered on
   * every invocation.
   */
  readonly started: Promise<void>;
}

/** Kept back from the time Lambda leaves an invocation, to send the answer. */
export const DEADLINE_MARGIN_MS = 1_000;
/** How long a failed start stands before an invocation tries again. */
export const RETRY_AFTER_MS = 10_000;

/** What a caller is told while the function cannot start. Never the reason. */
export const NOT_STARTED_MESSAGE =
  "the server did not start: the reason is in the function's log";

const fail = (message: string) => ({ ok: false as const, message });

/** Build the runtime and the request handler from the environment. */
async function start(
  options: LambdaFunctionOptions,
  log: (message: string) => void,
): Promise<Outcome<WebHandler>> {
  const { env } = options;
  const read = readServeEnv(env);
  if (!read.ok) return fail(read.message);
  const settings = read.value;

  if (URL_SCHEME.test(settings.source))
    return fail(
      `${API_ENV} must be the path of a file in the function's package, not a URL: a function downloads nothing when it starts. ` +
        `Download the description when you build the package (instant-mcp fetch <url>) and set ${API_ENV} to the file`,
    );
  if (settings.sha256 === undefined)
    return fail(
      `${API_SHA256_ENV} is not set: a function serves the description in its package only when it is the one whose SHA-256 you set. ` +
        "instant-mcp fetch prints the hash of a description it downloads",
    );
  // The rule that keeps `serve` on a loopback address, for an address that
  // is never loopback.
  if (settings.server.auth === undefined)
    return fail(
      "refusing to serve: without inbound authentication, anyone who has the function's URL could use the upstream credential. " +
        `Set ${DEFAULT_SERVER_TOKEN_ENV}, or ${OAUTH_ISSUER_ENV} and ${OAUTH_AUDIENCE_ENV}`,
    );

  const cwd = options.cwd ?? process.cwd();
  const prepared = await prepareApi(
    {
      source: settings.source,
      allowPrivateNetwork: settings.allowPrivateNetwork,
      ...(settings.maxDocumentBytes !== undefined && {
        maxDocumentBytes: settings.maxDocumentBytes,
      }),
      ...(settings.baseUrl !== undefined && { baseUrl: settings.baseUrl }),
      operations: settings.operations,
      tags: settings.tags,
      maxOperations: DEFAULT_MAX_SELECTED_OPERATIONS,
      refresh: false,
      printConfig: false,
      expectedSha256: settings.sha256,
      fromEnv: true,
      // A function's package cannot be written to.
      writeNothing: true,
    },
    { env, cwd },
  );
  if (!prepared.ok) return fail(prepared.message);
  for (const note of prepared.value.notes) log(note);

  const config: RuntimeConfig = {
    ...prepared.value.config,
    ...(settings.maxDocumentBytes !== undefined && {
      api: {
        ...prepared.value.config.api,
        maxDocumentBytes: settings.maxDocumentBytes,
      },
    }),
    server: { ...settings.server, transport: "http" },
  };
  try {
    const runtime = await createRuntime(config, {
      env,
      logger: {
        log: (entry) =>
          options.log?.(
            `${JSON.stringify({ event: "tool-call", ...entry })}\n`,
          ),
      },
    });
    const { handle, auth } = await createWebHandler(runtime, { env });
    for (const name of [TRANSPORT_ENV, HOST_ENV, "PORT"])
      if (envValue(env, name) !== undefined)
        log(`${name} is set and not read: a function has no listener`);
    log(`serving ${runtime.tools.length} tool(s) to each invocation`);
    if (auth !== undefined) {
      log(auth.notice);
      if (auth.warning !== undefined) log(`warning: ${auth.warning}`);
    }
    return { ok: true, value: handle };
  } catch (error) {
    if (error instanceof OpenApiLoadError)
      return fail(`cannot load the OpenAPI document: ${error.message}`);
    if (
      error instanceof ConfigError ||
      error instanceof CatalogError ||
      error instanceof InboundAuthError
    )
      return fail(error.message);
    throw error;
  }
}

/**
 * The handler of a Lambda function behind a function URL or an API Gateway
 * HTTP API. Starting begins at once, so that it happens while Lambda
 * initializes the execution environment; await `started` at the top level of
 * the module that exports the handler.
 */
export function createLambdaFunction(
  options: LambdaFunctionOptions,
): LambdaFunction {
  const now = options.now ?? Date.now;
  const log = (message: string) =>
    options.log?.(`instant-mcp lambda: ${message}\n`);

  let attempt!: Promise<Outcome<WebHandler>>;
  let failedAt: number | undefined;
  const begin = () => {
    failedAt = undefined;
    attempt = start(options, log)
      .catch((error: unknown) =>
        // No message: an unexpected error may quote what it was given.
        fail(
          `could not start: an unexpected ${error instanceof Error ? error.name : "error"}`,
        ),
      )
      .then((outcome) => {
        if (!outcome.ok) {
          failedAt = now();
          log(outcome.message);
        }
        return outcome;
      });
  };
  begin();

  const handler: LambdaHandler = async (event, context) => {
    // A start can fail for a reason that passes, such as an identity
    // provider that did not answer. It is tried again, but not for every
    // request: a caller needs no token to get here.
    if (failedAt !== undefined && now() - failedAt >= RETRY_AFTER_MS) begin();
    const outcome = await attempt;
    if (!outcome.ok) return errorResult(503, NOT_STARTED_MESSAGE);

    const request = toRequest(event);
    if (request === undefined) {
      log(
        "an invocation was not an HTTP request in payload format version 2.0, which a function URL and an API Gateway HTTP API send",
      );
      return errorResult(
        400,
        "not an HTTP request in payload format version 2.0",
      );
    }
    const remaining = context?.getRemainingTimeInMillis?.();
    const response = await outcome.value(
      request,
      typeof remaining === "number" && Number.isFinite(remaining)
        ? { timeoutMs: remaining - DEADLINE_MARGIN_MS }
        : {},
    );
    const { result, tooLarge } = await toResult(response);
    if (tooLarge !== undefined)
      log(
        `a response of ${tooLarge} bytes was not sent: it is more than a function can return`,
      );
    return result;
  };
  return { handler, started: attempt.then(() => undefined) };
}
