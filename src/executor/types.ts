/**
 * Internal boundaries of the API executor (see docs/architecture.md,
 * "Provider boundaries"): outbound HTTP, credentials, cache, and logging.
 */
import type { CredentialsRef } from "../config/index.js";
import type { HttpMethod } from "../openapi/index.js";

export interface HttpRequest {
  readonly method: HttpMethod;
  readonly url: URL;
  /** Lower-case header names. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: Uint8Array;
  /** Applies to the whole exchange: connect, send, and reading the body. */
  readonly timeoutMs: number;
  /** Bytes of body kept; anything beyond is dropped and `truncated` is set. */
  readonly maxResponseBytes: number;
  /** When aborted, the request is dropped and `send` rejects with `cancelled`. */
  readonly signal?: AbortSignal;
}

export interface HttpResponse {
  readonly status: number;
  readonly statusText: string;
  /** Lower-case header names; repeated headers joined with ", ". */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
  readonly truncated: boolean;
}

/**
 * Sends one request and returns the response as is: it never follows
 * redirects and never retries. Destination checks belong here so they run on
 * the address that is actually connected to.
 */
export interface HttpClient {
  send(request: HttpRequest): Promise<HttpResponse>;
}

export type HttpClientErrorCode =
  | "timeout"
  | "blocked-destination"
  | "network"
  | "invalid-response"
  | "cancelled";

/** A request that produced no HTTP response. Messages never contain secrets. */
export class HttpClientError extends Error {
  override readonly name = "HttpClientError";
  constructor(
    readonly code: HttpClientErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ResolvedCredential {
  /** Lower-case header name. */
  readonly header: string;
  readonly value: string;
}

/** Resolves the upstream credential at invocation time. */
export interface CredentialProvider {
  resolve(ref: CredentialsRef): Promise<ResolvedCredential | undefined>;
}

/**
 * Result cache boundary. The default does not cache. The executor does not
 * call it yet: caching needs a per-operation opt-in in the configuration and
 * a key that includes the credential identity (constitution, "Operational
 * Constraints"), both of which come later.
 */
export interface CacheProvider {
  get(key: string): Promise<CachedResult | undefined>;
  set(key: string, value: CachedResult, ttlMs: number): Promise<void>;
}

export interface CachedResult {
  readonly status: number;
  readonly contentType?: string;
  readonly body: Uint8Array;
}

/**
 * One line per invocation. Fields never include headers, bodies, query
 * strings, or credential values.
 */
export interface ExecutionLogEntry {
  /** Absent when the call ran no operation: an unknown tool, or a search or a description in search mode. */
  readonly operationId?: string;
  /** Absent when the call ran no operation. */
  readonly method?: HttpMethod;
  /**
   * Set when the call ran no operation: the requested name (sanitized) when
   * it is not a tool, or the search tool that answered or refused.
   */
  readonly tool?: string;
  /** Path only, without the query string. */
  readonly path?: string;
  readonly status?: number;
  readonly outcome: "ok" | "http-error" | "rejected" | "failed";
  readonly errorCode?: string;
  readonly durationMs: number;
  readonly responseBytes?: number;
  readonly truncated?: boolean;
  /**
   * Size of the body the agent was given, when the operation's `response`
   * section applied to this result. `responseBytes` is the size before it.
   */
  readonly returnedBytes?: number;
}

/** Per-call options for running an operation. */
export interface ExecuteOptions {
  /**
   * Aborted when the caller no longer wants the result: the client
   * cancelled or disconnected, or the server is shutting down.
   */
  readonly signal?: AbortSignal;
}

export interface ExecutionLogger {
  log(entry: ExecutionLogEntry): void;
}
