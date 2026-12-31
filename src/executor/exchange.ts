// One upstream exchange, shared by the executors that send HTTP requests
// (`http`, `graphql` and `soap` operations): the credential, the call limit, the
// time budget, the redirects, and the one retry after a 401. The request
// itself, what a redirect may do, and what the answer means are the
// executor's.
import type { HttpSettings } from "../config/index.js";
import type { HttpMethod } from "../openapi/index.js";
import type { CallLimiter, CallSlot } from "./call-limit.js";
import type { ExecutorErrorCode, OperationResult } from "./result.js";
import {
  echoedCookieForms,
  echoedForms,
  sendWith,
  withCredentialCookies,
  withCredentialQuery,
} from "./credential.js";
import { loginMessage } from "./login.js";
import { emptyRecord, setOwn } from "./own.js";
import {
  HttpClientError,
  type AppliedCredential,
  type CredentialContext,
  type CredentialProvider,
  type CredentialUnavailable,
  type DigestProblem,
  type HttpClient,
  type HttpResponse,
} from "./types.js";

export const DEFAULT_MAX_REDIRECTS = 5;

export const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const notCarried = (
  place:
    | "aws-key"
    | "cookie"
    | "digest"
    | "envelope"
    | "header"
    | "soap-header"
    | undefined,
): string =>
  place === "header"
    ? "a header cannot carry"
    : place === "cookie"
      ? "a cookie cannot carry"
      : place === "envelope"
        ? "a username token cannot carry"
        : place === "soap-header"
          ? "a SOAP header cannot carry"
          : place === "aws-key"
            ? "an AWS key does not have"
            : `HTTP ${place === "digest" ? "Digest" : "Basic"} does not allow there`;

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
    case "env-invalid":
      return `the upstream credential cannot be sent (the value of environment variable ${reason.env} has a character ${notCarried(reason.place)})`;
    case "keychain-invalid":
      return `the upstream credential cannot be sent (the value of the keychain entry ${reason.keychain} has a character ${notCarried(reason.place)})`;
    case "digest":
      return digestMessage(reason.problem);
    case "key-unusable":
      return `the upstream credential is not available (${reason.where} ${reason.problem})`;
    case "not-obtained":
      return "the upstream credential could not be obtained";
    case "sign-in-ended":
      if (reason.env === undefined)
        return `there is no sign-in at ${reason.provider}, or it has ended. Run "instant-mcp auth login" for this configuration`;
      return `the sign-in at ${reason.provider} has ended. Put a new refresh token in the environment variable ${reason.env} and restart the server`;
    case "login":
      return `the upstream credential could not be obtained: ${loginMessage(reason.problem)}`;
    case "token-endpoint": {
      const { problem } = reason;
      const why =
        problem.kind === "status"
          ? `the token endpoint answered ${problem.status}${problem.error === undefined ? "" : ` (${problem.error})`}${
              problem.signed === true &&
              (problem.error === "invalid_grant" ||
                problem.error === "invalid_client")
                ? "; check the audience, the issuer, the key and this machine's clock"
                : ""
            }`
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

function digestMessage(problem: DigestProblem): string {
  switch (problem.kind) {
    case "not-offered":
      return `the upstream did not offer HTTP Digest${problem.offered.length === 0 ? "" : ` (it asks for ${problem.offered.join(" or ")})`}, so nothing made from the password was sent in answer`;
    case "md5":
      return "the upstream offers HTTP Digest with MD5 only, which is weak; set credentials.allowMd5: true to accept it";
    case "unsupported":
      return "the upstream's HTTP Digest challenge is not one that is supported (SHA-256 or MD5, with qop=auth)";
    case "not-asked":
      return `the upstream answered ${problem.status} to the first request of HTTP Digest, which has no body, instead of asking for a sign-in; the request with its body was not sent`;
  }
}

/** A call that ends without a response: the error result to return. */
export interface Refused {
  readonly refused: OperationResult;
}

/** One upstream exchange, after its redirects. */
export interface Exchange {
  readonly response: HttpResponse;
  readonly method: HttpMethod;
  /** Without a credential that is sent in the query. */
  readonly url: URL;
  /** The credential the request carried, as the provider gave it. */
  readonly applied: AppliedCredential;
  /** What to add to the answer when the clocks differ: {@link clockNote}. */
  readonly clock?: string;
}

/** Clocks closer than this are not mentioned. */
const CLOCK_TOLERANCE_MS = 30_000;
const CLOCK_STATUSES = new Set([400, 401, 403]);

/**
 * The line that says that this machine's clock is wrong, for a refused
 * request whose credential is valid for a short time. It compares the
 * answer's `Date` with the time the request took, `sentAt` to `receivedAt`,
 * so a slow answer is no difference. The clock is reported and not corrected:
 * one that is wrong breaks tokens and TLS as well.
 */
export function clockNote(
  applied: AppliedCredential,
  response: Pick<HttpResponse, "status" | "headers">,
  sentAt: number,
  receivedAt: number,
): string | undefined {
  if (
    applied.perRequest?.usesClock !== true ||
    !CLOCK_STATUSES.has(response.status)
  )
    return undefined;
  const theirs = Date.parse(response.headers["date"] ?? "");
  if (Number.isNaN(theirs)) return undefined;
  const behind = theirs - receivedAt;
  const off = behind > 0 ? behind : sentAt - theirs;
  if (off <= CLOCK_TOLERANCE_MS) return undefined;
  return `[this machine's clock is ${duration(off)} ${behind > 0 ? "behind" : "ahead of"} the API's, and a signature is only valid for a short time]`;
}

const clocked = (clock: string | undefined): Pick<Exchange, "clock"> =>
  clock === undefined ? {} : { clock };

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  for (const [unit, size] of [
    ["day", 86_400],
    ["hour", 3600],
    ["minute", 60],
  ] as const)
    if (seconds >= 2 * size) return `${Math.round(seconds / size)} ${unit}s`;
  return `${seconds} seconds`;
}

/** `result`, the answer of `exchanged`, with its line about the clocks. */
export function withClock(
  result: OperationResult,
  { clock }: Pick<Exchange, "clock">,
): OperationResult {
  return clock === undefined
    ? result
    : { ...result, body: `${result.body}\n\n${clock}` };
}

/** The request as it leaves first, before the credential is added. */
export interface FirstRequest {
  readonly method: HttpMethod;
  readonly url: URL;
  /**
   * Lower-case names. The credential's headers are set over these on every
   * attempt.
   */
  readonly headers: Readonly<Record<string, string>>;
  /**
   * A function is called for every request that is sent, a redirected one
   * included, with the credential: for a body that carries it. What it adds
   * that is secret goes in {@link ExchangeOptions.secrets}.
   */
  readonly body?: Uint8Array | ((applied: AppliedCredential) => Uint8Array);
}

/**
 * What a redirect does: the method to send to the next address, with or
 * without the body; or the message of a `redirect-refused`.
 */
export type RedirectStep =
  | { readonly method: HttpMethod; readonly dropBody: boolean }
  | { readonly refuse: string };

/**
 * What a redirect of a `POST` to one configured endpoint may do: be followed
 * when it keeps the method and the body (307, 308) and stays on the
 * endpoint's origin. A 301, 302 or 303 would send it again as a `GET` without
 * its body. `what` names the endpoint and `setting` its key in a message.
 */
export function postRedirect(
  endpoint: URL,
  status: number,
  method: HttpMethod,
  to: URL,
  what: string,
  setting: string,
): RedirectStep {
  if (status !== 307 && status !== 308)
    return {
      refuse: `${what} redirected with ${status}, which would send the request again without its body; write the address it redirects to in ${setting}`,
    };
  // Userinfo would become an Authorization header in node:http.
  if (to.origin !== endpoint.origin || to.username !== "" || to.password !== "")
    return {
      refuse: `${what} redirected to another origin; write the address it redirects to in ${setting}`,
    };
  return { method, dropBody: false };
}

export interface ExchangeOptions {
  readonly request: FirstRequest;
  readonly http: Pick<HttpSettings, "timeoutMs" | "maxResponseBytes">;
  readonly httpClient: HttpClient;
  readonly credentialProvider: CredentialProvider | undefined;
  readonly callLimiter: CallLimiter | undefined;
  readonly maxRedirects: number;
  readonly context: CredentialContext;
  readonly signal: AbortSignal | undefined;
  /**
   * Filled with what is to be redacted from the answer and the log: every
   * value the provider gave or listed for this call.
   */
  readonly secrets: string[];
  /** A write is never sent twice: after a 401 it is not repeated. */
  readonly isWrite: boolean;
  /**
   * Whether to follow a redirect with `status` from `from` to `to`, and
   * how. Called before the redirect limit is checked.
   */
  readonly redirect: (
    status: number,
    method: HttpMethod,
    from: URL,
    to: URL,
  ) => RedirectStep;
  /** Logs a call that ends without a response, and gives its result. */
  readonly reject: (
    code: ExecutorErrorCode,
    message: string,
    path?: string,
  ) => OperationResult;
}

/**
 * Sends one request within the call's limits, following the redirects the
 * executor allows, and repeats it once after a 401, only for a read and
 * only when the provider says a new credential may work. Gives the last
 * response, or the refusal, already logged, to return.
 */
export async function exchange(
  options: ExchangeOptions,
): Promise<Exchange | Refused> {
  const {
    request: prepared,
    http,
    httpClient,
    credentialProvider: provider,
    callLimiter,
    maxRedirects,
    context,
    signal,
    secrets,
    reject,
  } = options;

  // One timeout budget covers obtaining the credential, the whole redirect
  // chain, and a retry.
  const deadline = Date.now() + http.timeoutMs;
  const timedOut = (path?: string) =>
    reject("timeout", `no complete response within ${http.timeoutMs} ms`, path);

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
    for (const value of Object.values(resolved.headers))
      secrets.push(...echoedForms(value));
    secrets.push(...Object.values(resolved.query ?? {}));
    for (const value of Object.values(resolved.cookies ?? {}))
      secrets.push(...echoedCookieForms(value));
    if (resolved.usernameToken !== undefined)
      secrets.push(resolved.usernameToken.password);
    secrets.push(...Object.values(resolved.soapHeaders ?? {}));
    return resolved;
  };

  /** One request with the current credential, following its redirects. */
  const attempt = async (
    slot: CallSlot | undefined,
  ): Promise<Exchange | Refused> => {
    // No prototype, so no header name can shadow an Object.prototype member.
    const headers = Object.assign(emptyRecord<string>(), prepared.headers);

    const applied = await credential();
    if ("refused" in applied) return applied;
    // The credential wins over any other header of the same name.
    for (const [name, value] of Object.entries(applied.headers))
      setOwn(headers, name.toLowerCase(), value);
    const cookie = withCredentialCookies(headers["cookie"], applied);
    if (cookie !== undefined) setOwn(headers, "cookie", cookie);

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
      const sent = typeof body === "function" ? body(applied) : body;
      let response: HttpResponse | CredentialUnavailable;
      slot?.use();
      const sentAt = Date.now();
      try {
        response = await sendWith(
          applied,
          httpClient,
          {
            method,
            // On this copy only: `url` is what is logged and reported.
            url: withCredentialQuery(url, applied),
            headers,
            ...(sent !== undefined && { body: sent }),
            timeoutMs: remainingMs,
            maxResponseBytes: http.maxResponseBytes,
            ...(signal !== undefined && { signal }),
          },
          { isWrite: options.isWrite, secrets },
        );
      } catch (error) {
        if (error instanceof HttpClientError) {
          // The client only saw the remaining budget; report the configured one.
          const message =
            error.code === "timeout"
              ? `no complete response within ${http.timeoutMs} ms`
              : error.message;
          return refuse(error.code, message, url.pathname);
        }
        throw error;
      }
      if ("unavailable" in response)
        return refuse(
          "credential-unavailable",
          unavailableMessage(response),
          url.pathname,
        );

      const location = response.headers["location"];
      if (!REDIRECT_STATUSES.has(response.status) || location === undefined)
        return {
          response,
          method,
          url,
          applied,
          ...clocked(clockNote(applied, response, sentAt, Date.now())),
        };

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
      const step = options.redirect(response.status, method, url, next);
      if ("refuse" in step)
        return refuse("redirect-refused", step.refuse, url.pathname);
      if (redirects >= maxRedirects) {
        return refuse(
          "too-many-redirects",
          `more than ${maxRedirects} redirects`,
          url.pathname,
        );
      }
      method = step.method;
      if (step.dropBody) {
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
    const slot = callLimiter?.take();
    if (slot !== undefined && "refused" in slot)
      return refuse("call-limit", slot.refused, path);
    try {
      return await attempt(slot);
    } finally {
      slot?.release();
    }
  };

  /**
   * Whether the upstream refused the credential of a request. One that it did
   * not refuse is told to the provider.
   */
  const isRefused = ({ response, applied }: Exchange): boolean => {
    const { status } = response;
    if (provider?.refusedStatuses?.has(status) ?? status === 401) return true;
    provider?.accepted?.(applied);
    return false;
  };

  let result = await limited();
  // The one place a request is sent twice. A 401, or what the provider lists
  // in its place, tells the provider its
  // credential was refused, and which one, whatever the operation, so that
  // it does not hand out the same one again, and does not replace one that
  // another call has replaced already. The request is repeated only when the
  // provider says a new credential may work, only once, and only for a
  // read: a write is never sent twice.
  if (
    !("refused" in result) &&
    isRefused(result) &&
    provider?.invalidate !== undefined
  ) {
    // Bounded like every other wait of the call, also for a write, which
    // waits here though it is not repeated. If the provider does not
    // answer in time, the agent is given what the upstream sent.
    const invalidate = provider.invalidate.bind(provider);
    const refused = result.applied;
    const renewed = await bounded((limit) =>
      invalidate({ ...context, signal: limit, refused }),
    );
    if ("value" in renewed && renewed.value && !options.isWrite) {
      result = await limited(result.url.pathname);
      if (!("refused" in result)) isRefused(result);
    }
  }
  return result;
}
