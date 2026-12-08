import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type {
  CredentialsRef,
  HttpSettings,
  ResponseOptions,
} from "../config/index.js";
import type { HttpMethod, NormalizedOperation } from "../openapi/index.js";
import { readVersion } from "../cli/version.js";
import { ResponseShaper } from "../response/index.js";
import { ArgumentValidator } from "./arguments.js";
import { EnvCredentialProvider, noopLogger } from "./defaults.js";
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
  renderResponse,
  type ExecutorErrorCode,
} from "./result.js";
import {
  HttpClientError,
  type CredentialProvider,
  type ExecuteOptions,
  type ExecutionLogEntry,
  type ExecutionLogger,
  type HttpClient,
  type HttpResponse,
} from "./types.js";
import { emptyRecord, setOwn } from "./own.js";

export const DEFAULT_MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface ApiExecutorOptions {
  /** Validated `api.baseUrl`: origin plus optional base path. */
  readonly baseUrl: string;
  readonly http: HttpSettings;
  readonly credentials?: CredentialsRef;
  /**
   * The `response` section of each operation that has one, by operationId.
   * It shapes that operation's successful JSON results.
   */
  readonly responses?: ReadonlyMap<string, ResponseOptions>;
  /** Default: {@link NodeHttpClient} honoring `http.allowPrivateNetwork`. */
  readonly httpClient?: HttpClient;
  /** Default: {@link EnvCredentialProvider} on `process.env`. */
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
  private readonly credentialProvider: CredentialProvider;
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
    this.credentialProvider =
      options.credentialProvider ?? new EnvCredentialProvider();
    this.logger = options.logger ?? noopLogger;
    this.maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    for (const [operationId, response] of options.responses ?? []) {
      const shaper = new ResponseShaper(response);
      if (shaper.active) this.shapers.set(operationId, shaper);
    }
  }

  async execute(
    operation: NormalizedOperation,
    args: unknown,
    options: ExecuteOptions = {},
  ): Promise<CallToolResult> {
    const { signal } = options;
    const started = Date.now();
    // Credential strings to redact from anything the upstream sends back,
    // including redirect paths that reach the log.
    const secrets: string[] = [];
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
        outcome: code === "invalid-arguments" ? "rejected" : "failed",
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

    // No prototype, so no header name can shadow an Object.prototype member.
    const headers = Object.assign(emptyRecord<string>(), prepared.headers, {
      "user-agent": this.userAgent,
      accept: "application/json, */*;q=0.5",
    });
    if (prepared.body !== undefined)
      headers["content-type"] = "application/json";

    if (this.options.credentials !== undefined) {
      const credential = await this.credentialProvider.resolve(
        this.options.credentials,
      );
      if (credential === undefined) {
        return reject(
          "credential-unavailable",
          `the upstream credential is not available (environment variable ${this.options.credentials.env} is unset or empty)`,
        );
      }
      // The configured credential wins over a header parameter of the same name.
      setOwn(headers, credential.header, credential.value);
      secrets.push(credential.value);
      // A bearer token can be echoed without its scheme prefix.
      const scheme = /^bearer\s+/i.exec(credential.value);
      if (scheme) secrets.push(credential.value.slice(scheme[0].length));
    }

    // One timeout budget covers the whole redirect chain.
    const deadline = Date.now() + this.options.http.timeoutMs;
    let method: HttpMethod = prepared.method;
    let url = prepared.url;
    let body = prepared.body;
    let response: HttpResponse;
    for (let redirects = 0; ; redirects++) {
      // Checked before every request, so a cancelled call sends nothing more.
      if (signal?.aborted) {
        return reject("cancelled", "the request was cancelled", url.pathname);
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        return reject(
          "timeout",
          `no complete response within ${this.options.http.timeoutMs} ms`,
          url.pathname,
        );
      }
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
          return reject(error.code, message, url.pathname);
        }
        throw error;
      }

      const location = response.headers["location"];
      if (!REDIRECT_STATUSES.has(response.status) || location === undefined)
        break;

      // Never follow a redirect off the configured origin and base path.
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        return reject(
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
        return reject(
          "redirect-refused",
          "the upstream redirected outside the configured origin and base path",
          url.pathname,
        );
      }
      if (redirects >= this.maxRedirects) {
        return reject(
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

    const ok = response.status >= 200 && response.status < 300;
    // An error response is never shaped: the agent sees what the API said.
    const rendered = renderResponse(
      response,
      this.options.http.maxResponseBytes,
      secrets,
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
