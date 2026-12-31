/**
 * Internal boundaries of the API executor (see docs/architecture.md,
 * "Provider boundaries"): outbound HTTP, credentials, cache, and logging.
 */
import type { WssPasswordType } from "../config/index.js";
import type { HttpMethod } from "../openapi/index.js";
import type { StreamedItems } from "./stream.js";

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
  /**
   * Each `Set-Cookie` header by itself. Joined, as in `headers`, they cannot
   * be told apart: `Expires` has a comma of its own. Absent when there is
   * none, or when the client does not keep them.
   */
  readonly setCookies?: readonly string[];
  readonly body: Uint8Array;
  readonly truncated: boolean;
  /**
   * What was read of an answer that arrived as a stream, in place of `body`,
   * which is then empty. Set for an operation with `response.stream` only,
   * and never by an {@link HttpClient} itself.
   */
  readonly stream?: StreamedItems;
}

/**
 * Sends one request and returns the response as is: it never follows
 * redirects and never retries. Destination checks belong here so they run on
 * the address that is actually connected to.
 */
export interface HttpClient {
  send(request: HttpRequest): Promise<HttpResponse>;
}

/**
 * A response whose body is handed over as it arrives. The limits of the
 * request still hold: the time limit covers reading the body, and no more
 * than `maxResponseBytes` of it are handed over.
 */
export interface HttpStreamResponse {
  readonly status: number;
  readonly statusText: string;
  /** Lower-case header names; repeated headers joined with ", ". */
  readonly headers: Readonly<Record<string, string>>;
  /**
   * The body, in the pieces it arrived in. It ends at the end of the body,
   * or once `maxResponseBytes` were handed over, and then `truncated` is
   * set. It fails with an {@link HttpClientError} when the time limit
   * passes, the request is cancelled, or the connection fails. To be read
   * once.
   */
  readonly body: AsyncIterable<Uint8Array>;
  /** Whether the body was cut at `maxResponseBytes`. Known once `body` ended. */
  readonly truncated: boolean;
  /**
   * Drops the connection. A reader that has what it needs calls it without
   * waiting for the upstream to end the body. Safe to call more than once.
   */
  close(): void;
}

/**
 * An {@link HttpClient} that can also hand over a body as it arrives, under
 * the same rules as `send`: the same destination checks, no redirect
 * followed, no retry. It is for an answer whose end the upstream decides (an
 * event stream), where waiting for the whole body would mean waiting for the
 * time limit.
 */
export interface StreamingHttpClient extends HttpClient {
  /** Resolves once the status and the headers are in. */
  open(request: HttpRequest): Promise<HttpStreamResponse>;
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

/** Who an upstream request is made for. */
export interface CredentialContext {
  /**
   * The caller, when inbound OAuth identified one. Absent over stdio and
   * with a shared bearer token, which identifies the deployment.
   */
  readonly subject?: string;
}

/**
 * What a provider is given when the executor waits for it. The executor
 * stops waiting when `signal` aborts, whether or not the provider does.
 */
export interface CredentialRequest extends CredentialContext {
  /** Aborted when the call is cancelled or its time budget is spent. */
  readonly signal: AbortSignal;
}

/**
 * What a provider is given after the upstream answered `401`: who the
 * request was for, and which credential it carried.
 */
export interface RefusedCredentialRequest extends CredentialRequest {
  /**
   * The credential the refused request carried: the object `resolve`
   * returned for it. With it a provider can tell a credential it still
   * holds from one it has replaced since, because another call was refused
   * first or the credential was renewed while the request was on its way.
   * In the second case it answers true and obtains nothing: obtaining
   * again would, at an issuer that ends the old token with each new one,
   * end the token the other calls were just given. Absent when the caller
   * does not know which credential was refused.
   */
  readonly refused?: AppliedCredential;
}

/** What a credential adds to one upstream request. */
export interface AppliedCredential {
  /**
   * Headers to set, by name. A credential header wins over a header
   * parameter of the same name.
   */
  readonly headers: Readonly<Record<string, string>>;
  /**
   * Query parameters to add to the URL, by name and not encoded. They are
   * put on the URL as it is sent and on no other copy of it.
   */
  readonly query?: Readonly<Record<string, string>>;
  /** Cookies to add to the `Cookie` header, by name. Sent as they are. */
  readonly cookies?: Readonly<Record<string, string>>;
  /**
   * Set when what is sent depends on the request: an answer to a challenge of
   * the server (HTTP Digest), or a signature (AWS). Every request then goes
   * through it, and `headers` is empty.
   */
  readonly perRequest?: PerRequestCredential;
  /**
   * What a WS-Security username token is made of. The executor of SOAP
   * operations writes the token in the envelope of each request; no other
   * executor is given one.
   */
  readonly usernameToken?: UsernameToken;
  /**
   * Values for the SOAP headers of a service, by the path of the element.
   * Written in the envelope by the executor of SOAP operations, as
   * `usernameToken` is.
   */
  readonly soapHeaders?: Readonly<Record<string, string>>;
}

/** A credential that is made for each request anew. */
export interface PerRequestCredential {
  /**
   * Set when it is valid for a short time only, by the server's clock: a
   * refusal is then looked at for clocks that differ.
   */
  readonly usesClock?: true;
  /**
   * Sends `request` with `client`, with the requests a handshake needs
   * before it. Nothing changes the request after this. All of them go to the address of `request` and share its time
   * limit. Rejects with what `client` rejects with.
   */
  send(
    client: HttpClient,
    request: HttpRequest,
    options: PerRequestOptions,
  ): Promise<HttpResponse | CredentialUnavailable>;
}

export interface PerRequestOptions {
  /** A write's body is sent once at most, whatever the server answers. */
  readonly isWrite: boolean;
  /** Filled with what is sent and must not be shown. */
  readonly secrets: string[];
}

/** A username, a password, and how a username token carries the password. */
export interface UsernameToken {
  readonly username: string;
  readonly password: string;
  readonly passwordType: WssPasswordType;
}

/**
 * Why no credential can be added. A closed set of reasons, not free text:
 * the executor turns each into a fixed message, so nothing a provider met
 * while failing (a token, a token endpoint's answer) can reach the agent.
 */
export type CredentialUnavailable =
  | {
      /** The environment variable the credential is read from has no value. */
      readonly unavailable: "env-unset";
      /** The variable's name, from the configuration. */
      readonly env: string;
    }
  | {
      /** The operating system's keychain has no entry under the name. */
      readonly unavailable: "keychain-missing";
      /** The entry's name, from the configuration. */
      readonly keychain: string;
    }
  | {
      /** The variable's value is one HTTP Basic, HTTP Digest, a cookie, a header, an envelope or an AWS signature cannot carry. */
      readonly unavailable: "env-invalid";
      readonly env: string;
      /** Absent for HTTP Basic. */
      readonly place?:
        "aws-key" | "cookie" | "digest" | "envelope" | "header" | "soap-header";
    }
  | {
      /** The keychain entry's value is one HTTP Basic, HTTP Digest, a cookie, a header, an envelope or an AWS signature cannot carry. */
      readonly unavailable: "keychain-invalid";
      readonly keychain: string;
      /** Absent for HTTP Basic. */
      readonly place?:
        "aws-key" | "cookie" | "digest" | "envelope" | "header" | "soap-header";
    }
  | {
      /** The private key a token is signed with cannot be used. */
      readonly unavailable: "key-unusable";
      /** Where the key is, for a message. Not a path. */
      readonly where: string;
      /** Fixed text that completes a sentence about `where`. */
      readonly problem: string;
    }
  | {
      /** The credential could not be obtained for this request. */
      readonly unavailable: "not-obtained";
    }
  | {
      /** There is no sign-in of the account, and a person can make one. */
      readonly unavailable: "sign-in-ended";
      /** What the configuration calls the provider. */
      readonly provider: string;
      /** The variable a new refresh token goes in. Absent: `auth login`. */
      readonly env?: string;
    }
  | {
      /** A token endpoint did not give a token. */
      readonly unavailable: "token-endpoint";
      readonly problem: TokenEndpointProblem;
    }
  | {
      /** The API's own login call gave no token. */
      readonly unavailable: "login";
      readonly problem: LoginProblem;
    }
  | {
      /** The server's answer is not one HTTP Digest can go on from. */
      readonly unavailable: "digest";
      readonly problem: DigestProblem;
    };

/**
 * Why no HTTP Digest sign-in was made, without anything the server sent but
 * a status code and the names of schemes from a fixed list.
 */
export type DigestProblem =
  /** It asks for a sign-in, and not with Digest. */
  | { readonly kind: "not-offered"; readonly offered: readonly string[] }
  /** It offers MD5 only, which the configuration does not allow. */
  | { readonly kind: "md5" }
  /** Its Digest challenge has no form that is supported. */
  | { readonly kind: "unsupported" }
  /** It did not ask for a sign-in, and the request has a body still to send. */
  | { readonly kind: "not-asked"; readonly status: number };

/** The error codes of a token endpoint (RFC 6749, 5.2). */
export const TOKEN_ERROR_CODES = [
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "invalid_scope",
] as const;

export type TokenErrorCode = (typeof TOKEN_ERROR_CODES)[number];

/**
 * How a login failed (`credentials.type: login`), without anything the API
 * sent but its status code. `env` and `keychain` name where the values it was
 * given come from, and `what` is a name of the configuration.
 */
export type LoginProblem =
  /** The API refused it, or answered with a redirect. */
  | {
      readonly kind: "refused";
      readonly status: number;
      readonly env: readonly string[];
      readonly keychain: readonly string[];
    }
  /** It succeeded, and a token is not in the answer. */
  | {
      readonly kind: "no-token";
      readonly status: number;
      readonly what: string;
      readonly env: readonly string[];
      readonly keychain: readonly string[];
    }
  /** No login is made for some time. */
  | {
      readonly kind: "wait";
      readonly status: number;
      readonly seconds: number;
    }
  | { readonly kind: "unreachable"; readonly code: HttpClientErrorCode }
  /** It succeeded, and its answer was cut off or is broken. */
  | { readonly kind: "unreadable" }
  | { readonly kind: "expired" };

/**
 * How a token request failed, without anything the endpoint sent but its
 * status code and an error code from {@link TOKEN_ERROR_CODES}.
 */
export type TokenEndpointProblem =
  | {
      readonly kind: "status";
      readonly status: number;
      /** Set when the answer names one of the listed codes. */
      readonly error?: TokenErrorCode;
      /** Set when the request carried a token signed here. */
      readonly signed?: true;
    }
  | { readonly kind: "unreachable"; readonly code: HttpClientErrorCode }
  | { readonly kind: "invalid-response" }
  /** The answer took longer to arrive than the token it carried lives. */
  | { readonly kind: "expired" };

/**
 * The upstream credential, asked for once per upstream request. Everything
 * that knows where a credential comes from (the environment, the operating
 * system's keychain, a token endpoint) is behind this interface; the executor only applies the answer.
 */
export interface CredentialProvider {
  /**
   * What to add to the request, or a reason it cannot be provided.
   *
   * A provider whose credential expires replaces it here, before it
   * expires, and does not wait for the upstream to refuse it: a write is
   * never sent twice, so a write that met an expired credential would hand
   * its `401` to the agent. `tokenTimes` says when. `invalidate` remains
   * for a credential that states no expiry or ends early.
   */
  resolve(
    context: CredentialRequest,
  ): Promise<AppliedCredential | CredentialUnavailable>;
  /**
   * Called after a 401 from the upstream, or another of `refusedStatuses`, with the credential that was
   * refused. Returns true if `resolve` may now give a credential that
   * works, so that a retry may succeed: because this call replaced the
   * refused one, or because it had been replaced already. If it has not
   * answered when `signal` aborts, the call ends without a retry.
   */
  invalidate?(context: RefusedCredentialRequest): Promise<boolean>;
  /**
   * The statuses with which the upstream says that a credential is not, or no
   * longer, good: `invalidate` is called after one. Default: `401` only.
   */
  readonly refusedStatuses?: ReadonlySet<number>;
  /**
   * Called with the credential of a request the upstream answered with any
   * other status.
   */
  accepted?(applied: AppliedCredential): void;
  /**
   * Called when the server stops: ends what the provider holds at the API,
   * in a few seconds at most. It gives no credential after it. Never rejects.
   */
  close?(): Promise<void>;
  /**
   * Values to redact from the log line and the result of this request,
   * besides the values `resolve` returned.
   */
  secrets(context: CredentialContext): readonly string[];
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
  /** Absent when no operation was named: an unknown tool, a search or a description in search mode, or a caller `server.auth.allow` does not admit. */
  readonly operationId?: string;
  /** Absent when the call named no operation. */
  readonly method?: HttpMethod;
  /**
   * Set when the call ran no operation: the requested name (sanitized) when
   * it is not a tool, the search tool that answered or refused, or the write
   * tool a caller without the write scopes was refused (with `operationId`).
   */
  readonly tool?: string;
  /** Path only, without the query string. */
  readonly path?: string;
  readonly status?: number;
  /**
   * `tool-error`: a tool of an MCP server ran and reported a failure
   * (`isError`). An MCP server has no HTTP status to report.
   */
  readonly outcome: "ok" | "http-error" | "tool-error" | "rejected" | "failed";
  readonly errorCode?: string;
  readonly durationMs: number;
  readonly responseBytes?: number;
  readonly truncated?: boolean;
  /**
   * Size of the body the agent was given, when the operation's `response`
   * section applied to this result; for a file, its size as base64. `responseBytes` is the size before it.
   */
  readonly returnedBytes?: number;
  /**
   * For an operation with a `wait` section: how many requests the call made.
   * The other fields are those of the last answer, and `durationMs` is the
   * whole call.
   */
  readonly checks?: number;
}

/** Per-call options for running an operation. */
export interface ExecuteOptions {
  /**
   * Aborted when the caller no longer wants the result: the client
   * cancelled or disconnected, or the server is shutting down.
   */
  readonly signal?: AbortSignal;
  /**
   * The authenticated caller, when the transport identified one. It is
   * given to the credential provider and to nothing else.
   */
  readonly subject?: string;
  /**
   * When the transport gives this call up, in milliseconds since the epoch.
   * An operation with a `wait` section returns before it.
   * @internal Not in the package's declarations.
   */
  readonly deadline?: number;
  /**
   * The tool as the agent called it, for a text that says to call it again.
   * The runtime sets it.
   * @internal Not in the package's declarations.
   */
  readonly tool?: string;
}

export interface ExecutionLogger {
  log(entry: ExecutionLogEntry): void;
}
