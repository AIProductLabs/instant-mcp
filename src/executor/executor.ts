import type { HttpSettings, ResponseOptions } from "../config/index.js";
import type { HttpMethod, NormalizedOperation } from "../openapi/index.js";
import { readVersion } from "../cli/version.js";
import { ResponseShaper } from "../response/index.js";
import { collectStoreReads } from "../store/index.js";
import { ArgumentValidator } from "./arguments.js";
import type { CallLimiter, CallSlot } from "./call-limit.js";
import { noopLogger } from "./defaults.js";
import { NodeHttpClient } from "./node-http-client.js";
import {
  ArgumentError,
  buildRequest,
  isWithinBase,
  OriginPinError,
} from "./request.js";
import {
  errorResult,
  redactPath,
  encodedForms,
  renderResponse,
  type ExecutorErrorCode,
  type OperationResult,
} from "./result.js";
import {
  HttpClientError,
  type AppliedCredential,
  type CredentialContext,
  type CredentialProvider,
  type CredentialUnavailable,
  type ExecuteOptions,
  type ExecutionLogEntry,
  type ExecutionLogger,
  type HttpClient,
  type HttpResponse,
} from "./types.js";
import { emptyRecord, setOwn } from "./own.js";

export const DEFAULT_MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * The message for each reason a credential is unavailable. Fixed text plus,
 * at most, a name from the configuration or a status code: never anything a
 * provider or a token endpoint said.
 */
export function unavailableMessage(reason: CredentialUnavailable): string {
  switch (reason.unavailable) {
    case "env-unset":
      return `the upstream credential is not available (environment variable ${reason.env} is unset or empty)`;
    case "keychain-missing":
      return `the upstream credential is not available (the keychain has no entry named ${reason.keychain}; store it with: instant-mcp secret set ${reason.keychain})`;
    case "not-obtained":
      return "the upstream credential could not be obtained";
    case "token-endpoint": {
      const { problem } = reason;
      const why =
        problem.kind === "status"
          ? `the token endpoint answered ${problem.status}`
          : problem.kind === "invalid-response"
            ? "the token endpoint's answer was not a bearer access token"
            : problem.kind === "expired"
              ? "the token endpoint's token had already expired when it arrived"
              : problem.code === "blocked-destination"
                ? "the token endpoint's address is private, loopback, link-local, or reserved; set http.allowPrivateNetwork to allow it"
                : problem.code === "timeout"
                  ? "the token endpoint did not answer in time"
                  : `the token endpoint could not be reached (${problem.code})`;
      return `the upstream credential could not be obtained: ${why}`;
    }
  }
}

/** A call that ends without a response: the error result to return. */
interface Refused {
  readonly refused: OperationResult;
}

/** One upstream exchange, after its redirects. */
interface Exchange {
  readonly response: HttpResponse;
  readonly method: HttpMethod;
  readonly url: URL;
  /** The credential the request carried, as the provider gave it. */
  readonly applied: AppliedCredential;
}

export interface ApiExecutorOptions {
  /** Validated `api.baseUrl`: origin plus optional base path. */
  readonly baseUrl: string;
  readonly http: HttpSettings;
  /**
   * Validated `api.headers`: sent with every request to `baseUrl`, in place
   * of a header parameter of the same name. Not secret, so not redacted.
   */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * The `response` section of each operation that has one, by operationId.
   * It shapes that operation's successful JSON results.
   */
  readonly responses?: ReadonlyMap<string, ResponseOptions>;
  /**
   * The limit of `http.maxCallsPerMinute`, shared by every executor of the
   * process. Default: none.
   */
  readonly callLimiter?: CallLimiter;
  /** Default: {@link NodeHttpClient} honoring `http.allowPrivateNetwork`. */
  readonly httpClient?: HttpClient;
  /**
   * Where the upstream credential comes from. Absent means requests carry
   * none. The executor reads no credential itself, from the environment or
   * anywhere else.
   */
  readonly credentialProvider?: CredentialProvider;
  /** Default: no logging. */
  readonly logger?: ExecutionLogger;
  readonly maxRedirects?: number;
}

/**
 * Runs one allowlisted operation as one bounded upstream request. Policy
 * (which operations may run, and whether writes are allowed) is checked by
 * the caller before {@link ApiExecutor.execute}; this class only ensures the
 * request stays on the configured origin and within the configured limits.
 */
export class ApiExecutor {
  private readonly base: URL;
  private readonly validator = new ArgumentValidator();
  private readonly httpClient: HttpClient;
  private readonly credentialProvider: CredentialProvider | undefined;
  private readonly logger: ExecutionLogger;
  private readonly maxRedirects: number;
  private readonly userAgent = `instant-mcp/${readVersion()}`;
  private readonly shapers = new Map<string, ResponseShaper>();

  constructor(private readonly options: ApiExecutorOptions) {
    this.base = new URL(options.baseUrl);
    this.httpClient =
      options.httpClient ??
      new NodeHttpClient({
        allowPrivateNetwork: options.http.allowPrivateNetwork,
      });
    this.credentialProvider = options.credentialProvider;
    this.logger = options.logger ?? noopLogger;
    this.maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    for (const [operationId, response] of options.responses ?? []) {
      const shaper = new ResponseShaper(response);
      if (shaper.active) this.shapers.set(operationId, shaper);
    }
  }

  execute(
    operation: NormalizedOperation,
    args: unknown,
    options: ExecuteOptions = {},
  ): Promise<OperationResult> {
    // Credential strings to redact from anything the upstream sends back,
    // including redirect paths that reach the log. They are this request's:
    // what the provider gave for this caller, on every attempt, and every
    // value read from the store while the call ran, whether or not the
    // provider lists it.
    const secrets: string[] = [];
    return collectStoreReads(
      (value) => secrets.push(value),
      () => this.run(operation, args, options, secrets),
    );
  }

  private async run(
    operation: NormalizedOperation,
    args: unknown,
    options: ExecuteOptions,
    secrets: string[],
  ): Promise<OperationResult> {
    const { signal } = options;
    const started = Date.now();
    const provider = this.credentialProvider;
    const context: CredentialContext =
      options.subject === undefined ? {} : { subject: options.subject };
    const log = (
      entry: Omit<ExecutionLogEntry, "operationId" | "durationMs">,
    ) =>
      this.logger.log({
        operationId: operation.operationId,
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
        method: operation.method,
        ...(path !== undefined && { path }),
        outcome:
          code === "invalid-arguments" || code === "call-limit"
            ? "rejected"
            : "failed",
        errorCode: code,
      });
      return errorResult(code, message);
    };

    const checked = this.validator.check(operation, args);
    if (!checked.ok) return reject("invalid-arguments", checked.message);

    let prepared;
    try {
      prepared = buildRequest(this.options.baseUrl, operation, checked.args);
    } catch (error) {
      if (error instanceof ArgumentError)
        return reject("invalid-arguments", error.message);
      if (error instanceof OriginPinError)
        return reject("request-rejected", error.message);
      throw error;
    }

    // One timeout budget covers obtaining the credential, the whole redirect
    // chain, and a retry.
    const deadline = Date.now() + this.options.http.timeoutMs;
    const timedOut = (path?: string) =>
      reject(
        "timeout",
        `no complete response within ${this.options.http.timeoutMs} ms`,
        path,
      );

    const refuse = (...args: Parameters<typeof reject>): Refused => ({
      refused: reject(...args),
    });

    /**
     * Waits for the credential provider, for no longer than the call may
     * last: until it is cancelled or its time budget is spent. A provider is
     * given the signal to stop its own work, and the wait ends with the
     * signal whether or not the provider honors it. What a provider throws
     * is not kept: it may quote a secret.
     */
    const bounded = async <T>(
      ask: (limit: AbortSignal) => Promise<T>,
    ): Promise<
      | { readonly value: T }
      | { readonly stopped: "cancelled" | "timeout" | "failed" }
    > => {
      const budget = AbortSignal.timeout(Math.max(0, deadline - Date.now()));
      const limit =
        signal === undefined ? budget : AbortSignal.any([signal, budget]);
      const why = () =>
        signal?.aborted ? "cancelled" : budget.aborted ? "timeout" : "failed";
      if (limit.aborted || Date.now() >= deadline)
        return { stopped: signal?.aborted ? "cancelled" : "timeout" };
      const over = new Promise<never>((_resolve, reject) => {
        limit.addEventListener("abort", () => reject(new Error("over")), {
          once: true,
        });
      });
      try {
        // Started inside the promise chain, so a provider that throws
        // instead of rejecting is handled the same way.
        const asked = Promise.resolve().then(() => ask(limit));
        return { value: await Promise.race([asked, over]) };
      } catch {
        return { stopped: why() };
      }
    };

    /** What the provider adds to the next request, or the refusal to return. */
    const credential = async (): Promise<AppliedCredential | Refused> => {
      if (provider === undefined) return { headers: {} };
      const path = prepared.url.pathname;
      const answer = await bounded(async (limit) => {
        const resolved = await provider.resolve({ ...context, signal: limit });
        return { resolved, listed: provider.secrets(context) };
      });
      let resolved: AppliedCredential | CredentialUnavailable;
      if ("value" in answer) {
        resolved = answer.value.resolved;
        secrets.push(...answer.value.listed);
      } else if (answer.stopped === "cancelled") {
        return refuse("cancelled", "the request was cancelled", path);
      } else if (answer.stopped === "timeout") {
        return { refused: timedOut(path) };
      } else {
        resolved = { unavailable: "not-obtained" };
      }
      if ("unavailable" in resolved) {
        return refuse("credential-unavailable", unavailableMessage(resolved));
      }
      // The values sent are redacted whatever the provider lists.
      for (const value of Object.values(resolved.headers)) {
        secrets.push(value);
        // A bearer token can be echoed without its scheme prefix.
        const scheme = /^bearer\s+/i.exec(value);
        if (scheme) secrets.push(value.slice(scheme[0].length));
      }
      return resolved;
    };

    /** One request with the current credential, following its redirects. */
    const attempt = async (
      slot: CallSlot | undefined,
    ): Promise<Exchange | Refused> => {
      // No prototype, so no header name can shadow an Object.prototype member.
      const headers = Object.assign(emptyRecord<string>(), prepared.headers, {
        "user-agent": this.userAgent,
        accept: "application/json, */*;q=0.5",
      });
      if (prepared.body !== undefined)
        headers["content-type"] = "application/json";

      for (const [name, value] of Object.entries(this.options.headers ?? {}))
        setOwn(headers, name.toLowerCase(), value);

      const applied = await credential();
      if ("refused" in applied) return applied;
      // The credential wins over any other header of the same name.
      for (const [name, value] of Object.entries(applied.headers))
        setOwn(headers, name.toLowerCase(), value);

      let method: HttpMethod = prepared.method;
      let url = prepared.url;
      let body = prepared.body;
      for (let redirects = 0; ; redirects++) {
        // Checked before every request, so a cancelled call sends nothing more.
        if (signal?.aborted) {
          return refuse("cancelled", "the request was cancelled", url.pathname);
        }
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) return { refused: timedOut(url.pathname) };
        let response: HttpResponse;
        slot?.use();
        try {
          response = await this.httpClient.send({
            method,
            url,
            headers,
            ...(body !== undefined && { body }),
            timeoutMs: remainingMs,
            maxResponseBytes: this.options.http.maxResponseBytes,
            ...(signal !== undefined && { signal }),
          });
        } catch (error) {
          if (error instanceof HttpClientError) {
            // The client only saw the remaining budget; report the configured one.
            const message =
              error.code === "timeout"
                ? `no complete response within ${this.options.http.timeoutMs} ms`
                : error.message;
            return refuse(error.code, message, url.pathname);
          }
          throw error;
        }

        const location = response.headers["location"];
        if (!REDIRECT_STATUSES.has(response.status) || location === undefined)
          return { response, method, url, applied };

        // Never follow a redirect off the configured origin and base path.
        let next: URL;
        try {
          next = new URL(location, url);
        } catch {
          return refuse(
            "redirect-refused",
            "the upstream redirected to an invalid URL",
            url.pathname,
          );
        }
        // Userinfo would become an Authorization header in node:http.
        if (
          !isWithinBase(next, this.base) ||
          next.username !== "" ||
          next.password !== ""
        ) {
          return refuse(
            "redirect-refused",
            "the upstream redirected outside the configured origin and base path",
            url.pathname,
          );
        }
        if (redirects >= this.maxRedirects) {
          return refuse(
            "too-many-redirects",
            `more than ${this.maxRedirects} redirects`,
            url.pathname,
          );
        }
        // Fetch semantics: 303 (and 301/302 after POST) become a GET without a body.
        if (
          (response.status === 303 && method !== "GET" && method !== "HEAD") ||
          ((response.status === 301 || response.status === 302) &&
            method === "POST")
        ) {
          method = "GET";
          body = undefined;
          delete headers["content-type"];
        }
        url = next;
      }
    };

    /**
     * One attempt, if `http.maxCallsPerMinute` has room for it. The room is
     * taken before the credential is asked for, so that a call above the
     * limit sends nothing to the token endpoint either, and is given back
     * when the attempt ends before its request.
     */
    const limited = async (path?: string): Promise<Exchange | Refused> => {
      const slot = this.options.callLimiter?.take();
      if (slot !== undefined && "refused" in slot)
        return refuse("call-limit", slot.refused, path);
      try {
        return await attempt(slot);
      } finally {
        slot?.release();
      }
    };

    let exchange = await limited();
    // The one place a request is sent twice. A 401 tells the provider its
    // credential was refused, and which one, whatever the operation, so that
    // it does not hand out the same one again, and does not replace one that
    // another call has replaced already. The request is repeated only when the
    // provider says a new credential may work, only once, and only for a
    // read: a write is never sent twice.
    if (
      !("refused" in exchange) &&
      exchange.response.status === 401 &&
      provider?.invalidate !== undefined
    ) {
      // Bounded like every other wait of the call, also for a write, which
      // waits here though it is not repeated. If the provider does not
      // answer in time, the agent is given the 401 the upstream sent.
      const invalidate = provider.invalidate.bind(provider);
      const refused = exchange.applied;
      const renewed = await bounded((limit) =>
        invalidate({ ...context, signal: limit, refused }),
      );
      if ("value" in renewed && renewed.value && !operation.isWrite)
        exchange = await limited(exchange.url.pathname);
    }
    if ("refused" in exchange) return exchange.refused;
    const { response, method, url } = exchange;

    const ok = response.status >= 200 && response.status < 300;
    // An error response is never shaped: the agent sees what the API said.
    // An API that repeats the credential repeats it inside JSON or a URL,
    // where a quote, a backslash or a space is written another way.
    const rendered = renderResponse(
      response,
      this.options.http.maxResponseBytes,
      encodedForms(secrets),
      ok ? this.shapers.get(operation.operationId) : undefined,
    );
    log({
      method,
      path: url.pathname,
      status: response.status,
      outcome: ok ? "ok" : "http-error",
      responseBytes: response.body.byteLength,
      truncated: response.truncated,
      ...(rendered.returnedBytes !== undefined && {
        returnedBytes: rendered.returnedBytes,
      }),
    });
    return rendered.result;
  }
}
