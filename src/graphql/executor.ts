// The executor for operations of the `graphql` kind (specs/209-more-sources,
// "The call" and "Results and errors"; specs/230-graphql-calls): one `POST`
// to `api.graphql.url` carrying the operation the operator wrote, printed
// at startup, and the agent's arguments as its variables.
//
// It does not import the GraphQL library: the text sent was printed when the
// document was loaded, and the answer is JSON.
import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import type { HttpSettings, ResponseOptions } from "../config/index.js";
import { readVersion } from "../cli/version.js";
import {
  describeErrors,
  escapeProtoObjectSchema,
  renameProto,
} from "../executor/arguments.js";
import type { CallLimiter } from "../executor/call-limit.js";
import { noopLogger } from "../executor/defaults.js";
import {
  DEFAULT_MAX_REDIRECTS,
  exchange,
  type RedirectStep,
} from "../executor/exchange.js";
import { NodeHttpClient } from "../executor/node-http-client.js";
import { emptyRecord } from "../executor/own.js";
import {
  encodedForms,
  errorResult,
  redact,
  redactPath,
  renderResponse,
  type ExecutorErrorCode,
  type OperationResult,
} from "../executor/result.js";
import type {
  CredentialContext,
  CredentialProvider,
  ExecuteOptions,
  ExecutionLogEntry,
  ExecutionLogger,
  HttpClient,
  HttpResponse,
} from "../executor/types.js";
import type { GraphqlOperation, HttpMethod } from "../openapi/index.js";
import { quote, sanitizeLine } from "../openapi/sanitize.js";
import {
  isRawJson,
  parseJsonExact,
  ResponseShaper,
  shapingNote,
} from "../response/index.js";
import { collectStoreReads } from "../store/index.js";

/** What a GraphQL request asks for (GraphQL over HTTP, "Accept"). */
export const GRAPHQL_ACCEPT =
  "application/graphql-response+json, application/json;q=0.9";

/** The line added to the errors of a mutation. */
export const MUTATION_MAY_HAVE_RUN =
  "This is a mutation: part of it may have taken effect. Check before calling it again.";

export interface GraphqlExecutorOptions {
  /** `api.graphql.url`: the one address requests go to. */
  readonly url: string;
  readonly http: HttpSettings;
  /** The `response` section of each operation that has one, by operationId. */
  readonly responses?: ReadonlyMap<string, ResponseOptions>;
  /** The limit of `http.maxCallsPerMinute`. Default: none. */
  readonly callLimiter?: CallLimiter;
  /** Default: {@link NodeHttpClient} honoring `http.allowPrivateNetwork`. */
  readonly httpClient?: HttpClient;
  /** Where the upstream credential comes from. Absent: none is sent. */
  readonly credentialProvider?: CredentialProvider;
  /** Default: no logging. */
  readonly logger?: ExecutionLogger;
  readonly maxRedirects?: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !isRawJson(value);

/** A GraphQL response, as far as this executor reads one. */
type GraphqlAnswer =
  | { readonly data: unknown; readonly errors?: undefined }
  | { readonly data?: unknown; readonly errors: readonly unknown[] };

/**
 * The response body read as a GraphQL response: an object with `data` (an
 * object) or a non-empty `errors` list, or both. Anything else is not one.
 */
export function readGraphqlAnswer(body: Uint8Array): GraphqlAnswer | undefined {
  let value: unknown;
  try {
    // Numbers are kept as the endpoint wrote them: a 64-bit id is not
    // rounded on its way back to JSON text.
    value = parseJsonExact(
      new TextDecoder("utf-8", { fatal: true }).decode(body),
    );
  } catch {
    return undefined;
  }
  if (!isObject(value)) return undefined;
  const data = Object.hasOwn(value, "data") ? value["data"] : undefined;
  const errors = Object.hasOwn(value, "errors") ? value["errors"] : undefined;
  if (data !== undefined && data !== null && !isObject(data)) return undefined;
  if (errors !== undefined && !Array.isArray(errors)) return undefined;
  if (Array.isArray(errors) && errors.length > 0)
    return data === undefined ? { errors } : { data, errors };
  // No errors: there must be data to give.
  if (!isObject(data)) return undefined;
  return { data };
}

/**
 * What a redirect of a GraphQL request may do: be followed when it keeps the
 * method and the body (307, 308) and stays on the endpoint's origin. A 301,
 * 302 or 303 would send it again as a `GET` without its body.
 */
export function graphqlRedirect(
  endpoint: URL,
  status: number,
  method: HttpMethod,
  to: URL,
): RedirectStep {
  if (status !== 307 && status !== 308)
    return {
      refuse: `the GraphQL endpoint redirected with ${status}, which would send the request again without its body; write the address it redirects to in api.graphql.url`,
    };
  // Userinfo would become an Authorization header in node:http.
  if (to.origin !== endpoint.origin || to.username !== "" || to.password !== "")
    return {
      refuse:
        "the GraphQL endpoint redirected to another origin; write the address it redirects to in api.graphql.url",
    };
  return { method, dropBody: false };
}

/**
 * Runs one allowlisted GraphQL operation as one `POST` to the configured
 * endpoint. Policy is checked by the caller before {@link
 * GraphqlExecutor.execute}. The arguments are checked against the
 * operation's input schema and sent only as `variables`; the `query` is the
 * text printed from the operator's document when it was loaded, whatever
 * the arguments say.
 */
export class GraphqlExecutor {
  readonly #endpoint: URL;
  readonly #options: GraphqlExecutorOptions;
  readonly #httpClient: HttpClient;
  readonly #logger: ExecutionLogger;
  readonly #maxRedirects: number;
  readonly #userAgent = `instant-mcp/${readVersion()}`;
  readonly #shapers = new Map<string, ResponseShaper>();
  readonly #validators = new WeakMap<
    GraphqlOperation,
    ValidateFunction | Error
  >();

  constructor(options: GraphqlExecutorOptions) {
    this.#endpoint = new URL(options.url);
    this.#options = options;
    this.#httpClient =
      options.httpClient ??
      new NodeHttpClient({
        allowPrivateNetwork: options.http.allowPrivateNetwork,
      });
    this.#logger = options.logger ?? noopLogger;
    this.#maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    for (const [operationId, response] of options.responses ?? []) {
      const shaper = new ResponseShaper(response);
      if (shaper.active) this.#shapers.set(operationId, shaper);
    }
  }

  execute(
    operation: GraphqlOperation,
    args: unknown,
    options: ExecuteOptions = {},
  ): Promise<OperationResult> {
    // Every credential value given or read from the store for this call is
    // redacted from the answer and the log, as for an API.
    const secrets: string[] = [];
    return collectStoreReads(
      (value) => secrets.push(value),
      () => this.#run(operation, args, options, secrets),
    );
  }

  async #run(
    operation: GraphqlOperation,
    args: unknown,
    options: ExecuteOptions,
    secrets: string[],
  ): Promise<OperationResult> {
    const { operationId } = operation;
    const started = Date.now();
    const log = (
      entry: Omit<ExecutionLogEntry, "operationId" | "durationMs" | "method">,
    ) =>
      this.#logger.log({
        operationId,
        method: "POST",
        durationMs: Date.now() - started,
        ...entry,
        ...(entry.path !== undefined && {
          path: redactPath(entry.path, secrets),
        }),
      });
    const reject = (
      code: ExecutorErrorCode,
      message: string,
      path?: string,
    ) => {
      log({
        ...(path !== undefined && { path }),
        outcome:
          code === "invalid-arguments" || code === "call-limit"
            ? "rejected"
            : "failed",
        errorCode: code,
      });
      return errorResult(code, message);
    };

    const validate = this.#validatorFor(operation);
    if (validate instanceof Error)
      return reject(
        "invalid-arguments",
        `the input schema for ${quote(operationId)} could not be compiled`,
      );
    const variables =
      args === undefined || args === null ? emptyRecord<unknown>() : args;
    // Validated with `__proto__` renamed, as the schema was; sent as given.
    const checked =
      typeof variables === "object" && !Array.isArray(variables)
        ? renameProto(variables as Record<string, unknown>)
        : variables;
    if (!validate(checked))
      return reject("invalid-arguments", describeErrors(validate.errors ?? []));

    // The query is the operation's printed text; the arguments are only
    // ever the variables.
    const body = new TextEncoder().encode(
      JSON.stringify({
        query: operation.document,
        operationName: operationId,
        variables,
      }),
    );
    const context: CredentialContext =
      options.subject === undefined ? {} : { subject: options.subject };
    const exchanged = await exchange({
      request: {
        // Never GET, also for a query.
        method: "POST",
        url: this.#endpoint,
        headers: {
          "user-agent": this.#userAgent,
          accept: GRAPHQL_ACCEPT,
          "content-type": "application/json",
        },
        body,
      },
      http: this.#options.http,
      httpClient: this.#httpClient,
      credentialProvider: this.#options.credentialProvider,
      callLimiter: this.#options.callLimiter,
      maxRedirects: this.#maxRedirects,
      context,
      signal: options.signal,
      secrets,
      // A mutation, or a query the operator said is a write, is never sent
      // twice.
      isWrite: operation.isWrite !== false,
      redirect: (status, method, _from, to) =>
        graphqlRedirect(this.#endpoint, status, method, to),
      reject,
    });
    if ("refused" in exchanged) return exchanged.refused;
    return this.#answer(
      operation,
      exchanged.response,
      exchanged.url,
      secrets,
      log,
    );
  }

  /** The result for the endpoint's answer, and its one log line. */
  #answer(
    operation: GraphqlOperation,
    response: HttpResponse,
    url: URL,
    secrets: readonly string[],
    log: (
      entry: Omit<ExecutionLogEntry, "operationId" | "durationMs" | "method">,
    ) => void,
  ): OperationResult {
    const { maxResponseBytes } = this.#options.http;
    const forms = encodedForms(secrets);
    const sizes = {
      path: url.pathname,
      status: response.status,
      responseBytes: response.body.byteLength,
      truncated: response.truncated,
    };
    const failed = (code: ExecutorErrorCode, message: string) => {
      log({ ...sizes, outcome: "failed", errorCode: code });
      return errorResult(code, message);
    };

    // Not cut: half of the JSON cannot show whether there were errors.
    if (response.truncated)
      return failed(
        "response-too-large",
        `the GraphQL endpoint's answer is larger than http.maxResponseBytes (${maxResponseBytes} bytes), so it is not shown: half of it could not show whether it held errors. Select fewer fields, or ask for fewer items, in the operation`,
      );

    const ok = response.status >= 200 && response.status < 300;
    if (!ok) {
      // As for an API: the status, and what the endpoint said, unshaped.
      const rendered = renderResponse(response, maxResponseBytes, forms);
      log({ ...sizes, outcome: "http-error" });
      return rendered.result;
    }

    const answer = readGraphqlAnswer(response.body);
    if (answer === undefined)
      return failed(
        "invalid-response",
        `the answer to ${quote(operation.operationId)} is not a GraphQL response: it must be a JSON object with data, errors, or both`,
      );

    if (answer.errors !== undefined) {
      // Partial data is an error: an agent told `ok` does not look for what
      // is missing. Shown whole, redacted, never shaped.
      const shown = redact(
        JSON.stringify(
          answer.data === undefined
            ? { errors: answer.errors }
            : { errors: answer.errors, data: answer.data },
          null,
          2,
        ),
        forms,
      );
      const lines = [
        answer.data === undefined || answer.data === null
          ? "the GraphQL endpoint answered with errors and no data"
          : "the GraphQL endpoint answered with errors; the data it gave is below them",
        ...(operation.operationType === "mutation"
          ? [MUTATION_MAY_HAVE_RUN]
          : []),
      ];
      log({ ...sizes, outcome: "failed", errorCode: "graphql-error" });
      return errorResult("graphql-error", `${lines.join("\n")}\n\n${shown}`);
    }

    // The value of `data`, shaped with paths from `data`.
    let text = redact(JSON.stringify(answer.data), forms);
    const shaper = this.#shapers.get(operation.operationId);
    let returnedBytes: number | undefined;
    if (shaper !== undefined) {
      const dataBytes = new TextEncoder().encode(text).byteLength;
      const shaped = shaper.shape(text, (out) => redact(out, forms));
      returnedBytes = shaped.bytes;
      const note = shapingNote(shaped, dataBytes, shaper.maxBytes);
      text = note === undefined ? shaped.text : `${shaped.text}\n\n${note}`;
    }
    log({
      ...sizes,
      outcome: "ok",
      ...(returnedBytes !== undefined && { returnedBytes }),
    });
    const statusText = response.statusText
      ? (sanitizeLine(response.statusText, 100) ?? "")
      : undefined;
    return {
      ok: true,
      status: response.status,
      ...(statusText !== undefined && {
        statusText: redact(statusText, forms),
      }),
      contentType: "application/json",
      body: text,
      truncated: false,
    };
  }

  #validatorFor(operation: GraphqlOperation): ValidateFunction | Error {
    let entry = this.#validators.get(operation);
    if (entry === undefined) {
      try {
        // One validator for each schema, which loads nothing to resolve a
        // reference: the schema's `$defs` are its own.
        entry = new Ajv2020({
          strict: false,
          allErrors: true,
          validateFormats: false,
          addUsedSchema: false,
          logger: false,
        }).compile(
          // Ajv drops a property named `__proto__`, a legal variable name.
          escapeProtoObjectSchema(
            operation.inputSchema as unknown as Record<string, unknown>,
          ) as object,
        );
      } catch (error) {
        entry = error instanceof Error ? error : new Error(String(error));
      }
      this.#validators.set(operation, entry);
    }
    return entry;
  }
}
