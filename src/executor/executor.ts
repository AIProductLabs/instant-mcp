import { ownCall, type LoginAddresses } from "../described/login.js";
import type {
  HttpSettings,
  ResponseOptions,
  WaitSettings,
} from "../config/index.js";
import type { NormalizedOperation } from "../openapi/index.js";
import { readVersion } from "../cli/version.js";
import { parseJsonExact, ResponseShaper } from "../response/index.js";
import { collectStoreReads } from "../store/index.js";
import { ArgumentValidator } from "./arguments.js";
import type { CallLimiter } from "./call-limit.js";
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
  needsXmlReader,
  redact,
  renderResponse,
  type ExecutorErrorCode,
  type OperationResult,
} from "./result.js";
import type {
  CredentialContext,
  CredentialProvider,
  ExecuteOptions,
  ExecutionLogEntry,
  ExecutionLogger,
  HttpClient,
  HttpResponse,
} from "./types.js";
import { decodeXml } from "../xml/decode.js";
import { DEFAULT_ACCEPT } from "./accept.js";
import { emptyRecord, setOwn } from "./own.js";
import { acceptFiles, fileRule, type FileRule } from "./file.js";
import {
  DEFAULT_MAX_REDIRECTS,
  exchange,
  withClock,
  type Exchange,
} from "./exchange.js";
import { ACCEPT_STREAM, streamReading, type StreamRule } from "./stream.js";
import {
  readState,
  waitForEnd,
  type Checked,
  type StateRead,
  type WaitClock,
} from "./wait.js";
import { NextCallReader, startedNote, type NextCall } from "./next-call.js";

export { DEFAULT_MAX_REDIRECTS, unavailableMessage } from "./exchange.js";

export interface ApiExecutorOptions {
  /** Validated `api.baseUrl`: origin plus optional base path. */
  readonly baseUrl: string;
  readonly http: HttpSettings;
  /**
   * Validated `api.headers`: sent with every request to `baseUrl`, in place
   * of a header parameter of the same name. Not secret, so not redacted.
   */
  readonly headers?: Readonly<Record<string, string>>;
  /** Validated `api.accept`: the `Accept` header in place of the default. */
  readonly accept?: string;
  /**
   * The `accept` of each operation that has one, by operationId. It wins
   * over `accept` and over what `responses` would ask for.
   */
  readonly accepts?: ReadonlyMap<string, string>;
  /**
   * The query parameters credentials are sent in. A call whose arguments
   * would set one is refused.
   */
  readonly credentialParameters?: readonly string[];
  /** The cookies credentials are sent as, under the same rule. */
  readonly credentialCookies?: readonly string[];
  /** The login and logout of `credentials.type: login`: never sent as a call. */
  readonly login?: LoginAddresses;
  /**
   * The `response` section of each operation that has one, by operationId.
   * It shapes that operation's successful JSON results, and its XML ones
   * with `xmlToJson`, and says which files and headers are returned and
   * how far a stream is read.
   */
  readonly responses?: ReadonlyMap<string, ResponseOptions>;
  /**
   * The `wait` section of each operation that has one, by operationId. A
   * call of it checks until the work is done. Only for reads.
   */
  readonly waits?: ReadonlyMap<string, WaitSettings>;
  /**
   * What each operation with a `continuesIn` section says of the next call,
   * by operationId. Its answer is returned at once, with a note.
   */
  readonly nextCalls?: ReadonlyMap<string, NextCall>;
  /** The clock of the waits. Default: the system's. */
  readonly waitClock?: WaitClock;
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

/** Why a request got no answer, to log and to return. */
interface Refusal {
  readonly code: ExecutorErrorCode;
  readonly message: string;
  readonly path?: string;
}

/**
 * A JSON answer that is not shaped, for redaction. Its text is kept, unless
 * a secret shows only once it is written again: an API may escape any
 * character of a string (`\u0026` for `&`).
 */
function withPlainSecrets(
  response: HttpResponse,
  forms: readonly string[],
): HttpResponse {
  let written: string;
  try {
    written = JSON.stringify(
      parseJsonExact(new TextDecoder().decode(response.body)),
    );
  } catch {
    return response;
  }
  return redact(written, forms) === written
    ? response
    : { ...response, body: new TextEncoder().encode(written) };
}

/** What one request of the operation gave. */
type Sent = Exchange | { readonly refusal: Refusal };

/**
 * Runs one allowlisted operation as one bounded upstream request, or, with a
 * `wait` section, as several of the same one. Policy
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
  private readonly files = new Map<string, FileRule>();
  private readonly headers = new Map<string, readonly string[]>();
  private readonly streams = new Map<string, StreamRule>();
  private readonly nextCalls = new Map<string, NextCallReader>();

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
      const files = fileRule(response);
      if (files !== undefined) this.files.set(operationId, files);
      if (response.headers !== undefined)
        this.headers.set(operationId, response.headers);
      if (response.stream !== undefined)
        this.streams.set(operationId, response.stream);
    }
    for (const [operationId, next] of options.nextCalls ?? [])
      this.nextCalls.set(
        operationId,
        new NextCallReader(next, this.base, this.validator),
      );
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

  /** Ends what the credential provider holds at the API. Never rejects. */
  async close(): Promise<void> {
    await this.credentialProvider?.close?.();
  }

  /**
   * The operator's value for this operation, else what its files or stream
   * need, else the operator's value for the API, else the default. A file or
   * a stream is asked for by name, so `api.accept` does not undo it.
   */
  private acceptFor(
    operationId: string,
    files: FileRule | undefined,
    stream: StreamRule | undefined,
  ): string {
    const own = this.options.accepts?.get(operationId);
    if (own !== undefined) return own;
    if (files === undefined && stream === undefined)
      return this.options.accept ?? DEFAULT_ACCEPT;
    const accept = files === undefined ? DEFAULT_ACCEPT : acceptFiles(files);
    return stream === undefined ? accept : `${ACCEPT_STREAM}, ${accept}`;
  }

  private async run(
    operation: NormalizedOperation,
    args: unknown,
    options: ExecuteOptions,
    secrets: string[],
  ): Promise<OperationResult> {
    const { signal } = options;
    const started = Date.now();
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
      checks?: number,
    ) => {
      log({
        method: operation.method,
        ...(checks !== undefined && { checks }),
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
      prepared = buildRequest(
        this.options.baseUrl,
        operation,
        checked.args,
        this.options.http,
        this.options.credentialParameters,
        this.options.credentialCookies,
      );
    } catch (error) {
      if (error instanceof ArgumentError)
        return reject("invalid-arguments", error.message);
      if (error instanceof OriginPinError)
        return reject("request-rejected", error.message);
      throw error;
    }

    // An operation with a variable in its path can become the login, whose
    // answer has a token, or the logout.
    const { login } = this.options;
    const own =
      login && ownCall(login, operation.method, new URL(prepared.url));
    if (own !== undefined)
      return reject(
        "request-rejected",
        `this is the ${own} that the server makes itself, which is not a tool`,
      );

    const files = this.files.get(operation.operationId);
    const stream = this.streams.get(operation.operationId);
    // No prototype, so no header name can shadow an Object.prototype member.
    const headers = Object.assign(emptyRecord<string>(), prepared.headers, {
      "user-agent": this.userAgent,
      accept: this.acceptFor(operation.operationId, files, stream),
    });
    if (prepared.contentType !== undefined)
      headers["content-type"] = prepared.contentType;
    for (const [name, value] of Object.entries(this.options.headers ?? {})) {
      const lower = name.toLowerCase();
      // What the operator wrote for this one call wins over what they wrote
      // for every call. Nothing of an API description does.
      if (
        operation.described !== undefined &&
        Object.hasOwn(prepared.headers, lower)
      )
        continue;
      setOwn(headers, lower, value);
    }

    /** One request, with its redirects. A refusal is not logged here. */
    const send = async (stop: AbortSignal | undefined): Promise<Sent> => {
      let refusal: Refusal | undefined;
      const exchanged = await exchange({
        request: {
          method: prepared.method,
          url: prepared.url,
          headers,
          ...(prepared.body !== undefined && { body: prepared.body }),
        },
        http: this.options.http,
        httpClient:
          stream === undefined
            ? this.httpClient
            : streamReading(this.httpClient, stream),
        credentialProvider: this.credentialProvider,
        callLimiter: this.options.callLimiter,
        maxRedirects: this.maxRedirects,
        context,
        signal: stop,
        secrets,
        isWrite: operation.isWrite,
        redirect: (status, method, _from, next) => {
          // Never follow a redirect off the configured origin and base path.
          // Userinfo would become an Authorization header in node:http.
          if (
            !isWithinBase(next, this.base) ||
            next.username !== "" ||
            next.password !== ""
          )
            return {
              refuse:
                "the upstream redirected outside the configured origin and base path",
            };
          // Fetch semantics: 303 (and 301/302 after POST) become a GET without a body.
          const toGet =
            (status === 303 && method !== "GET" && method !== "HEAD") ||
            ((status === 301 || status === 302) && method === "POST");
          // The method it is sent with decides whether it is the login.
          const own = login && ownCall(login, toGet ? "GET" : method, next);
          if (own !== undefined)
            return {
              refuse: `the upstream redirected to the ${own} that the server makes itself, which is not a tool`,
            };
          return toGet
            ? { method: "GET", dropBody: true }
            : { method, dropBody: false };
        },
        reject: (code, message, path) => {
          refusal = { code, message, ...(path !== undefined && { path }) };
          return errorResult(code, message);
        },
      });
      return "refused" in exchanged
        ? {
            refusal: refusal ?? {
              code: "network",
              message: exchanged.refused.body,
            },
          }
        : exchanged;
    };

    const rule = this.options.waits?.get(operation.operationId);
    let sent: Sent;
    let checks: number | undefined;
    let note: string | undefined;
    let failed = false;
    if (rule === undefined || operation.isWrite !== false) {
      sent = await send(signal);
    } else {
      const wait = await waitForEnd<Sent>({
        rule,
        check: async (drop) =>
          this.checked(
            await send(
              drop === undefined || signal === undefined
                ? (drop ?? signal)
                : AbortSignal.any([signal, drop]),
            ),
            prepared.url,
            rule,
            operation.operationId,
          ),
        signal,
        tool: options.tool,
        redact: (text) => redact(text, encodedForms(secrets)),
        ...(options.deadline !== undefined && {
          remainingMs: options.deadline - started,
        }),
        ...(this.options.waitClock !== undefined && {
          clock: this.options.waitClock,
        }),
      });
      ({ checks, note } = wait);
      failed = wait.end === "failed";
      sent =
        wait.end === "cancelled"
          ? {
              refusal: {
                code: "cancelled",
                message: "the request was cancelled",
                path: prepared.url.pathname,
              },
            }
          : wait.last.value;
    }
    if ("refusal" in sent) {
      const { code, message, path } = sent.refusal;
      const start = this.options.nextCalls?.get(operation.operationId);
      return reject(
        code,
        start !== undefined && code === "timeout"
          ? `${message}. ${startedNote(start)}`
          : message,
        path,
        checks,
      );
    }
    const { response, method, url } = sent;

    const ok = response.status >= 200 && response.status < 300;
    // An error response is never shaped: the agent sees what the API said.
    // Nor is the answer that says the work failed, which is one: it is whole,
    // but XML still becomes JSON, and what shaping redacts is redacted.
    // An API that repeats the credential repeats it inside JSON or a URL,
    // where a quote, a backslash or a space is written another way.
    const configured = ok ? this.shapers.get(operation.operationId) : undefined;
    const shaper = !failed
      ? configured
      : configured?.xmlToJson === true
        ? new ResponseShaper({ xmlToJson: true })
        : undefined;
    const readXml = needsXmlReader(response, shaper)
      ? (await import("../xml/read.js")).xmlToJson
      : undefined;
    const rendered = renderResponse(
      failed && readXml === undefined
        ? withPlainSecrets(response, encodedForms(secrets))
        : response,
      this.options.http.maxResponseBytes,
      encodedForms(secrets),
      shaper,
      readXml,
      files,
      this.headers.get(operation.operationId),
    );
    log({
      method,
      path: url.pathname,
      status: response.status,
      ...(response.stream?.end === "broken"
        ? { outcome: "failed", errorCode: "network" }
        : failed
          ? { outcome: "failed", errorCode: "work-failed" }
          : { outcome: ok ? "ok" : "http-error" }),
      responseBytes: response.stream?.bytes ?? response.body.byteLength,
      truncated: response.truncated,
      ...(rendered.returnedBytes !== undefined && {
        returnedBytes: rendered.returnedBytes,
      }),
      ...(checks !== undefined && { checks }),
    });
    const next = this.nextCalls.get(operation.operationId);
    if (next !== undefined && ok)
      note = next.note({
        // Read before `select` and `omit`.
        json: next.readsJson
          ? await this.parsed(response, operation.operationId, parseJsonExact)
          : undefined,
        headers: response.headers,
        url,
        given: checked.args,
        redact: (text) => redact(text, encodedForms(secrets)),
      });
    const result = withClock(rendered.result, sent);
    if (note === undefined) return result;
    return {
      ...result,
      ok: result.ok && !failed,
      body: `${result.body}\n\n${note}`,
    };
  }

  /** What the wait needs to know of one request. */
  private async checked(
    sent: Sent,
    asked: URL,
    rule: WaitSettings,
    operationId: string,
  ): Promise<Checked<Sent>> {
    if ("refusal" in sent) {
      const { code, message } = sent.refusal;
      return { kind: "refused", value: sent, code, message };
    }
    const { response } = sent;
    return {
      kind: "answer",
      value: sent,
      status: response.status,
      // The exchange makes a new URL for every redirect it follows.
      redirected: sent.url !== asked,
      retryAfter: response.headers["retry-after"],
      state:
        rule.state === undefined
          ? { found: false }
          : await this.stateOf(response, rule.state, operationId),
    };
  }

  /**
   * The state in an answer, before `select` and `omit`. An answer that is not
   * whole, or not JSON (or XML with `xmlToJson`), has none.
   */
  private async stateOf(
    response: HttpResponse,
    path: string,
    operationId: string,
  ): Promise<StateRead> {
    const answer = await this.parsed(
      response,
      operationId,
      (text) => JSON.parse(text) as unknown,
    );
    return readState(answer, path);
  }

  /** An answer as a value, or undefined when it is not whole or has none. */
  private async parsed(
    response: HttpResponse,
    operationId: string,
    parse: (text: string) => unknown,
  ): Promise<unknown> {
    if (response.truncated) return undefined;
    if (needsXmlReader(response, this.shapers.get(operationId))) {
      const { xmlToJson } = await import("../xml/read.js");
      const type = response.headers["content-type"] ?? "";
      const read = xmlToJson(decodeXml(response.body, type).text);
      return read.ok ? read.value : undefined;
    }
    try {
      return parse(new TextDecoder().decode(response.body));
    } catch {
      return undefined;
    }
  }
}
