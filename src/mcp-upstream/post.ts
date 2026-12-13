import { unavailableMessage } from "../executor/executor.js";
import { emptyRecord, setOwn } from "../executor/own.js";
import {
  HttpClientError,
  type AppliedCredential,
  type CredentialProvider,
  type CredentialUnavailable,
  type HttpRequest,
  type HttpStreamResponse,
  type StreamingHttpClient,
} from "../executor/types.js";
import { EventStreamReader } from "./sse.js";
import {
  MAX_REDIRECTS,
  SESSION_END_TIMEOUT_MS,
  UpstreamError,
} from "./types.js";

/**
 * What one request to the upstream may use, and what it collects. One
 * context covers everything a call does: the credential, a repeat after a
 * 401, the request and the reading of the answer.
 */
export interface PostContext {
  /** When the time budget is spent, in milliseconds since the epoch. */
  readonly deadline: number;
  /** The configured budget, for the message of a timeout. */
  readonly timeoutMs: number;
  /** Aborted when the caller gave up. */
  readonly signal?: AbortSignal;
  /** A write is not sent a second time after a 401. */
  readonly isWrite: boolean;
  /** Bytes of answers that may be read, all exchanges together. */
  readonly maxBytes: number;
  /** Bytes of answers read so far. */
  bytes: number;
  /** Values to redact from whatever this request returns or throws. */
  readonly secrets: string[];
  /**
   * The credential of the request sent last, as the provider gave it: what
   * the provider is told was refused when the upstream answers 401.
   */
  applied?: AppliedCredential | undefined;
  /**
   * True once a request of this call was handed to the HTTP client: from
   * then on the upstream may have received it. Until then nothing of the
   * call has left, whatever it waited for (the handshake, the credential).
   */
  dispatched?: boolean | undefined;
  /**
   * Called before each request of this call is handed to the HTTP client,
   * after every wait that comes before it (the handshake, the credential).
   * What it throws ends the call, and that request is not sent.
   */
  readonly beforeDispatch?: (() => void) | undefined;
  /** Called before the call is sent again. What it throws ends the call. */
  readonly beforeRepeat?: (() => void) | undefined;
  /** Told the first time `dispatched` becomes true. */
  readonly onDispatch?: (() => void) | undefined;
  /**
   * Why the request failed, kept by the transport for the client: the
   * protocol library in between knows only its own errors.
   */
  failure?: UpstreamError | undefined;
}

export interface PostOptions {
  /** Sent as `MCP-Session-Id`. Absent before and during the handshake. */
  readonly sessionId?: string;
  /** Sent as `MCP-Protocol-Version`. Absent during the handshake. */
  readonly protocolVersion?: string;
  /**
   * True for a request. False for a notification or a response: any success
   * ends it, and the body is not read.
   */
  readonly expectAnswer: boolean;
  /** Given the session id of a successful answer that has one. */
  readonly onSession?: (sessionId: string) => void;
}

export interface UpstreamPosterOptions {
  /** The one address every request goes to. */
  readonly url: URL;
  readonly httpClient: StreamingHttpClient;
  readonly credentialProvider?: CredentialProvider;
  readonly userAgent: string;
}

const SESSION_ID = /^[\x21-\x7E]{1,1024}$/;

/**
 * Sends one JSON-RPC message as one bounded `POST` to the configured URL
 * and reads the answer, a JSON document or an event stream, as it arrives.
 * It is the only code that makes a request to an MCP upstream, so the rules
 * are here once: one destination, the credential from the provider on every
 * request, a redirect followed only to the same origin and only when it
 * keeps the request as it is, and the time and size limits of the call. It
 * never sends a `GET`.
 */
export class UpstreamPoster {
  private readonly url: URL;
  private readonly httpClient: StreamingHttpClient;
  private readonly credentialProvider: CredentialProvider | undefined;
  private readonly userAgent: string;

  constructor(options: UpstreamPosterOptions) {
    this.url = options.url;
    this.httpClient = options.httpClient;
    this.credentialProvider = options.credentialProvider;
    this.userAgent = options.userAgent;
  }

  /**
   * Sends `body` and gives each JSON value of the answer to `onMessage`, in
   * order, until it returns true: then the connection is dropped, whether
   * or not the upstream has ended the answer. Returns when the answer ended.
   */
  async post(
    body: Uint8Array,
    options: PostOptions,
    context: PostContext,
    onMessage: (value: unknown) => boolean,
  ): Promise<void> {
    for (let repeated = false; ; repeated = true) {
      const response = await this.exchange(body, options, context);
      const { status } = response;
      if (status >= 200 && status < 300) {
        const sessionId = response.headers["mcp-session-id"];
        if (sessionId !== undefined && options.onSession !== undefined) {
          if (!SESSION_ID.test(sessionId)) {
            response.close();
            throw new UpstreamError(
              "invalid-response",
              "the upstream MCP server assigned a session id that is not valid",
            );
          }
          // Redacted from this request on, the answer that carries it included.
          context.secrets.push(sessionId);
          options.onSession(sessionId);
        }
        if (!options.expectAnswer) {
          response.close();
          return;
        }
        return this.read(response, context, onMessage);
      }
      // The body of a refusal is never read: it is the upstream's text.
      response.close();
      if (status === 401) {
        const signIn = asksForSignIn(response.headers["www-authenticate"]);
        // The provider is told whatever the call is, so that it does not
        // hand out the refused credential again. Only a read is repeated.
        const renewed = await this.invalidate(context);
        if (renewed && !signIn && !context.isWrite && !repeated) {
          context.beforeRepeat?.();
          continue;
        }
        throw new UpstreamError(
          "upstream-refused",
          signIn
            ? "the upstream MCP server asks each person to sign in (OAuth); that is not supported yet"
            : "the upstream MCP server refused the credential (HTTP 401)",
          401,
        );
      }
      if (status === 403)
        throw new UpstreamError(
          "upstream-refused",
          "the upstream MCP server refused the request (HTTP 403)",
          403,
        );
      if ((status === 404 || status === 400) && options.sessionId !== undefined)
        throw new UpstreamError(
          "upstream-session-ended",
          "the upstream MCP server ended its session; the call did not run and, being a write, was not sent again",
          status,
        );
      throw new UpstreamError(
        "upstream-http",
        `the upstream MCP server answered HTTP ${status}`,
        status,
      );
    }
  }

  /**
   * Ends a session with `DELETE`, within one second. Whatever the upstream
   * answers, or does not, is accepted: a server may not let a client end a
   * session (405), and the process is on its way out.
   */
  async endSession(sessionId: string, protocolVersion?: string): Promise<void> {
    const context: PostContext = {
      deadline: Date.now() + SESSION_END_TIMEOUT_MS,
      timeoutMs: SESSION_END_TIMEOUT_MS,
      isWrite: true,
      maxBytes: 0,
      bytes: 0,
      secrets: [],
    };
    try {
      const headers = await this.headers(
        { sessionId, protocolVersion },
        context,
      );
      await this.httpClient.send({
        method: "DELETE",
        url: this.url,
        headers,
        timeoutMs: Math.max(1, context.deadline - Date.now()),
        maxResponseBytes: 0,
      });
    } catch {
      // Nothing to do, and nothing to say that could not hold a secret.
    }
  }

  /** The headers of a request: the credential, then the protocol's own. */
  private async headers(
    options: {
      readonly sessionId?: string | undefined;
      readonly protocolVersion?: string | undefined;
    },
    context: PostContext,
    body = false,
  ): Promise<Record<string, string>> {
    // No prototype, so no header name can shadow an Object.prototype member.
    const headers = emptyRecord<string>();
    const applied = await this.credential(context);
    for (const [name, value] of Object.entries(applied.headers))
      setOwn(headers, name.toLowerCase(), value);
    headers["user-agent"] = this.userAgent;
    if (body) {
      headers["content-type"] = "application/json";
      headers["accept"] = "application/json, text/event-stream";
    }
    if (options.protocolVersion !== undefined)
      headers["mcp-protocol-version"] = options.protocolVersion;
    if (options.sessionId !== undefined)
      headers["mcp-session-id"] = options.sessionId;
    return headers;
  }

  /** One `POST` with the current credential, after its redirects. */
  private async exchange(
    body: Uint8Array,
    options: PostOptions,
    context: PostContext,
  ): Promise<HttpStreamResponse> {
    const headers = await this.headers(options, context, true);
    let url = this.url;
    for (let redirects = 0; ; redirects++) {
      const response = await this.open(
        { method: "POST", url, headers, body },
        context,
      );
      const { status } = response;
      const location = response.headers["location"];
      if (status < 300 || status >= 400 || location === undefined)
        return response;
      response.close();
      // 301, 302 and 303 turn a POST into a GET. Only 307 and 308 keep it.
      if (status !== 307 && status !== 308)
        throw new UpstreamError(
          "redirect-refused",
          `the upstream MCP server answered with a redirect (HTTP ${status}) that does not keep the request`,
        );
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new UpstreamError(
          "redirect-refused",
          "the upstream MCP server redirected to an invalid URL",
        );
      }
      // The credential and the session id go to the configured origin only.
      // Userinfo would become an Authorization header in node:http.
      if (
        next.origin !== this.url.origin ||
        next.username !== "" ||
        next.password !== ""
      )
        throw new UpstreamError(
          "redirect-refused",
          "the upstream MCP server redirected to another origin",
        );
      if (redirects >= MAX_REDIRECTS)
        throw new UpstreamError(
          "too-many-redirects",
          `more than ${MAX_REDIRECTS} redirects`,
        );
      url = next;
    }
  }

  private async open(
    request: Pick<HttpRequest, "method" | "url" | "headers" | "body">,
    context: PostContext,
  ): Promise<HttpStreamResponse> {
    // Checked before every request, so a cancelled call sends nothing more.
    if (context.signal?.aborted) throw cancelled();
    const remaining = context.deadline - Date.now();
    if (remaining <= 0) throw timedOut(context);
    // The last word of the caller: nothing is awaited between this and the
    // request leaving.
    context.beforeDispatch?.();
    // Said before the request is handed over, not after it was answered: a
    // request that fails on its way may still have arrived.
    if (context.dispatched !== true) {
      context.dispatched = true;
      context.onDispatch?.();
    }
    try {
      return await this.httpClient.open({
        ...request,
        timeoutMs: remaining,
        maxResponseBytes: Math.max(0, context.maxBytes - context.bytes),
        ...(context.signal !== undefined && { signal: context.signal }),
      });
    } catch (error) {
      throw fromHttp(error, context);
    }
  }

  private async read(
    response: HttpStreamResponse,
    context: PostContext,
    onMessage: (value: unknown) => boolean,
  ): Promise<void> {
    const type = (response.headers["content-type"] ?? "")
      .split(";", 1)[0]
      ?.trim()
      .toLowerCase();
    try {
      if (type === "application/json") {
        const chunks: Uint8Array[] = [];
        for await (const chunk of response.body) {
          chunks.push(chunk);
          context.bytes += chunk.byteLength;
        }
        // Half of a JSON document cannot be shown, as half a page can.
        if (response.truncated) throw tooLarge();
        const value = parse(new TextDecoder().decode(Buffer.concat(chunks)));
        // A list of messages is how the revisions before 2025-06-18 batch.
        for (const message of Array.isArray(value) ? value : [value])
          if (onMessage(message)) return;
        return;
      }
      if (type === "text/event-stream") {
        const events = new EventStreamReader();
        for await (const chunk of response.body) {
          context.bytes += chunk.byteLength;
          for (const data of events.push(chunk))
            if (onMessage(parse(data))) return;
        }
        if (response.truncated) throw tooLarge();
        return;
      }
      throw new UpstreamError(
        "invalid-response",
        "the upstream MCP server's answer is neither JSON nor an event stream",
      );
    } catch (error) {
      throw fromHttp(error, context);
    } finally {
      response.close();
    }
  }

  /**
   * Waits for the credential provider, for no longer than the request may
   * last. The wait ends with the limit whether or not the provider honors
   * it. What a provider throws is not kept: it may quote a secret.
   */
  private async bounded<T>(
    context: PostContext,
    ask: (limit: AbortSignal) => Promise<T>,
  ): Promise<
    | { readonly value: T }
    | { readonly stopped: "cancelled" | "timeout" | "failed" }
  > {
    const { signal, deadline } = context;
    if (signal?.aborted) return { stopped: "cancelled" };
    if (Date.now() >= deadline) return { stopped: "timeout" };
    const budget = AbortSignal.timeout(Math.max(0, deadline - Date.now()));
    const limit =
      signal === undefined ? budget : AbortSignal.any([signal, budget]);
    const over = new Promise<never>((_resolve, reject) => {
      limit.addEventListener("abort", () => reject(new Error("over")), {
        once: true,
      });
    });
    try {
      // Started inside the promise chain, so a provider that throws instead
      // of rejecting is handled the same way.
      const asked = Promise.resolve().then(() => ask(limit));
      return { value: await Promise.race([asked, over]) };
    } catch {
      return {
        stopped: signal?.aborted
          ? "cancelled"
          : budget.aborted
            ? "timeout"
            : "failed",
      };
    }
  }

  /** What the provider adds to the next request. */
  private async credential(context: PostContext): Promise<AppliedCredential> {
    const provider = this.credentialProvider;
    if (provider === undefined) return { headers: {} };
    // No subject: the credential, like the session, is the deployment's.
    const answer = await this.bounded(context, async (limit) => {
      const resolved = await provider.resolve({ signal: limit });
      return { resolved, listed: provider.secrets({}) };
    });
    let resolved: AppliedCredential | CredentialUnavailable;
    if ("value" in answer) {
      resolved = answer.value.resolved;
      context.secrets.push(...answer.value.listed);
    } else if (answer.stopped === "cancelled") throw cancelled();
    else if (answer.stopped === "timeout") throw timedOut(context);
    else resolved = { unavailable: "not-obtained" };
    if ("unavailable" in resolved)
      throw new UpstreamError(
        "credential-unavailable",
        unavailableMessage(resolved),
      );
    // The values sent are redacted whatever the provider lists.
    for (const value of Object.values(resolved.headers)) {
      context.secrets.push(value);
      // A bearer token can be echoed without its scheme prefix.
      const scheme = /^bearer\s+/i.exec(value);
      if (scheme) context.secrets.push(value.slice(scheme[0].length));
    }
    context.applied = resolved;
    return resolved;
  }

  /** After a 401: whether the provider may now give a credential that works. */
  private async invalidate(context: PostContext): Promise<boolean> {
    const provider = this.credentialProvider;
    if (provider?.invalidate === undefined) return false;
    const invalidate = provider.invalidate.bind(provider);
    const refused = context.applied;
    const renewed = await this.bounded(context, (limit) =>
      invalidate({
        signal: limit,
        ...(refused !== undefined && { refused }),
      }),
    );
    return "value" in renewed && renewed.value;
  }
}

/**
 * Whether a 401 asks for an OAuth sign-in, as the MCP authorization
 * specification has a server say it: a `Bearer` challenge that names the
 * protected resource's metadata.
 */
function asksForSignIn(challenge: string | undefined): boolean {
  return (
    challenge !== undefined &&
    /^\s*bearer\b/i.test(challenge) &&
    /\bresource_metadata\s*=/i.test(challenge)
  );
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new UpstreamError(
      "invalid-response",
      "the upstream MCP server's answer is not JSON",
    );
  }
}

function cancelled(): UpstreamError {
  return new UpstreamError("cancelled", "the request was cancelled");
}

function tooLarge(): UpstreamError {
  return new UpstreamError(
    "response-too-large",
    "the upstream MCP server's answer is longer than the limit (http.maxResponseBytes)",
  );
}

/**
 * The error of a call whose time ran out. Of a write it says that the tool
 * may have run only when a request of the call was sent: a write that ran
 * out of time waiting for the handshake or the credential did not run, and
 * may be called again.
 */
export function timedOut(context: {
  readonly timeoutMs: number;
  readonly isWrite: boolean;
  readonly dispatched?: boolean | undefined;
}): UpstreamError {
  return new UpstreamError(
    "timeout",
    `no complete answer from the upstream MCP server within ${context.timeoutMs} ms` +
      (context.isWrite && context.dispatched === true
        ? "; the tool may have run"
        : ""),
  );
}

/**
 * An {@link UpstreamError} for whatever a request met. The text is ours:
 * nothing an HTTP client or the upstream wrote is carried over.
 */
export function fromHttp(
  error: unknown,
  context: {
    readonly timeoutMs: number;
    readonly isWrite: boolean;
    readonly dispatched?: boolean | undefined;
  },
): UpstreamError {
  if (error instanceof UpstreamError) return error;
  const code = error instanceof HttpClientError ? error.code : "network";
  switch (code) {
    case "timeout":
      return timedOut(context);
    case "cancelled":
      return cancelled();
    case "blocked-destination":
      return new UpstreamError(
        "blocked-destination",
        "the MCP server's address is private, loopback, link-local, or reserved; set http.allowPrivateNetwork to allow it",
      );
    case "invalid-response":
      return new UpstreamError(
        "invalid-response",
        "the upstream MCP server's answer is not valid HTTP",
      );
    case "network":
      return new UpstreamError(
        "network",
        "the request to the upstream MCP server failed",
      );
  }
}
