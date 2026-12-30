// `credentials.type: login`: a token or a cookie from the API's own login
// call (specs/315-login-call).
import {
  cookieValueProblem,
  LOGIN_CREDENTIALS,
  loginValueProblem,
  type CredentialSource,
  type HttpSettings,
  type LoginCredentialsRef,
  type LoginDestination,
  type LoginSource,
} from "../config/index.js";
import { readVersion } from "../cli/version.js";
import {
  describeLogin,
  type DescribedLogin,
  type LoginText,
} from "../described/login.js";
import { isJsonType } from "../openapi/media-type.js";
import { parsePath } from "../response/path.js";
import { DEFAULT_ACCEPT } from "./accept.js";
import { readSetCookie, type SetCookie } from "./set-cookie.js";
import {
  statedLifetimeMs,
  tokenTimes,
  withCredentialCookies,
  withCredentialQuery,
} from "./credential.js";
import { TokenKeeper, type HeldToken, type NotObtained } from "./held-token.js";
import { NodeHttpClient } from "./node-http-client.js";
import { emptyRecord, setOwn } from "./own.js";
import { describedBody } from "./template.js";
import {
  HttpClientError,
  type AppliedCredential,
  type CredentialProvider,
  type CredentialRequest,
  type CredentialUnavailable,
  type HttpClient,
  type HttpResponse,
  type LoginProblem,
  type RefusedCredentialRequest,
} from "./types.js";
import { PAIR_PART } from "./username-password.js";

/** Enough for a page of HTML, whose cookie may be all that is wanted. */
const MAX_LOGIN_RESPONSE_BYTES = 256 * 1024;
const MAX_TOKEN_LENGTH = 16 * 1024;
/** Refusals of the API cause at most one login in this time. */
const MIN_RENEWAL_INTERVAL_MS = 60_000;
/** The first pause after a login that got no answer, or a 5xx. It doubles. */
const FIRST_PAUSE_MS = 5_000;
const MAX_PAUSE_MS = 5 * 60_000;
/** The pause an API asks for (`Retry-After`), within limits. */
const MIN_WAIT_MS = 60_000;
const MAX_WAIT_MS = 15 * 60_000;
/** The time all logouts have when the server stops. */
const CLOSE_MS = 5_000;
/** Nothing of a logout's answer is read. */
const MAX_LOGOUT_RESPONSE_BYTES = 64 * 1024;
/** A 4xx that says "not now" and nothing of the password. */
const NOT_NOW: ReadonlySet<number> = new Set([408, 425, 429]);

/** What a header carries: visible ASCII, with spaces inside. */
const HEADER_TOKEN = /^[\x21-\x7e]([\t\x20-\x7e]*[\x21-\x7e])?$/;
const TOKEN = /^[\x21-\x7e]+$/;

type Values = Readonly<Record<string, string>>;

interface Token extends HeldToken<Values> {
  /** Each token as the login gave it. */
  readonly values: readonly string[];
}

export interface LoginOptions {
  /** The limits and the address rule of upstream requests: the login has the same. */
  readonly http: Pick<HttpSettings, "timeoutMs" | "allowPrivateNetwork">;
  readonly baseUrl: string;
  /** `api.headers`, sent with a login at the API's own origin. */
  readonly headers?: Readonly<Record<string, string>>;
  /** `api.accept`, sent to the same place. */
  readonly accept?: string;
  /** Default: {@link NodeHttpClient} honoring `http.allowPrivateNetwork`. */
  readonly httpClient?: HttpClient;
  /** Default: the clock. */
  readonly now?: () => number;
}

/**
 * Signs in with the login of the configuration, and gives its tokens to
 * every call. They are kept in memory only and are the same for every
 * caller.
 *
 * A refused login is not made again with the same values: that locks
 * accounts. And what the API refuses causes few logins: one a minute, and
 * none for a token with which no call was ever accepted, since some
 * applications set a cookie on a failed login too.
 */
export class LoginProvider implements CredentialProvider {
  readonly refusedStatuses: ReadonlySet<number>;
  readonly #ref: LoginCredentialsRef;
  readonly #login: DescribedLogin;
  /** `api.headers`, for what goes to the API's own origin. */
  readonly #originHeaders: Readonly<Record<string, string>>;
  readonly #apiHeaders: Readonly<Record<string, string>>;
  /** `api.accept` or the default, in the same way. */
  readonly #originAccept: string;
  readonly #apiAccept: string;
  readonly #sources: ReadonlyMap<string, CredentialProvider>;
  readonly #timeoutMs: number;
  readonly #httpClient: HttpClient;
  readonly #now: () => number;
  readonly #keeper: TokenKeeper<Values, Token>;
  /** The credentials a call was accepted with. */
  readonly #accepted = new WeakSet<AppliedCredential>();
  #renewedAt = -Infinity;
  /** Logins in a row that got no answer. */
  #unanswered = 0;
  /** The tokens before the held one, while a call may still carry them. */
  #replaced: { readonly token: Token; readonly until: number }[] = [];
  /** The replaced tokens that are still to be logged out. */
  readonly #waiting = new Map<Token, NodeJS.Timeout>();
  /** The logouts on their way, and every token that had one. */
  readonly #logouts = new Set<Promise<unknown>>();
  readonly #loggedOut = new WeakSet<Token>();
  /** Ends what is on its way when the time to stop is over. */
  readonly #over = new AbortController();
  #closing: Promise<void> | undefined;
  #logoutStatus: number | undefined;

  constructor(
    ref: LoginCredentialsRef,
    providerFor: (source: CredentialSource) => CredentialProvider,
    options: LoginOptions,
  ) {
    const described = describeLogin(ref, options.baseUrl);
    // The loader has read it, with the same rules.
    if (!described.ok)
      throw new Error(`credentials.type: ${LOGIN_CREDENTIALS} is not valid`);
    this.#ref = ref;
    this.#login = described.login;
    this.#originHeaders = options.headers ?? {};
    this.#originAccept = options.accept ?? DEFAULT_ACCEPT;
    const atApi =
      described.login.url.origin === new URL(options.baseUrl).origin;
    this.#apiHeaders = atApi ? this.#originHeaders : {};
    this.#apiAccept = atApi ? this.#originAccept : DEFAULT_ACCEPT;
    this.#sources = new Map(
      [...ref.secrets].map(([name, source]) => [name, providerFor(source)]),
    );
    this.refusedStatuses = new Set(ref.refusedStatus);
    this.#timeoutMs = options.http.timeoutMs;
    this.#httpClient =
      options.httpClient ??
      new NodeHttpClient({
        allowPrivateNetwork: options.http.allowPrivateNetwork,
      });
    this.#now = options.now ?? Date.now;
    this.#keeper = new TokenKeeper({
      now: this.#now,
      sameKey: sameValues,
      request: (values) => this.#request(values),
    });
  }

  async resolve(
    context: CredentialRequest,
  ): Promise<AppliedCredential | CredentialUnavailable> {
    // Asked again after each wait: the server may have stopped meanwhile, and
    // a token that was logged out, or is about to be, is given to no call.
    if (this.#closing !== undefined) return { unavailable: "not-obtained" };
    const values = await this.#read(context);
    if (this.#closing !== undefined) return { unavailable: "not-obtained" };
    if ("unavailable" in values) return values.unavailable;
    const answer = await this.#keeper.resolve(values.read);
    return this.#closing === undefined
      ? answer
      : { unavailable: "not-obtained" };
  }

  async invalidate(context: RefusedCredentialRequest): Promise<boolean> {
    if (this.#closing !== undefined) return false;
    const { refused, ...request } = context;
    const outcome = this.#keeper.refused(refused, (held) => {
      const now = this.#now();
      if (
        !this.#accepted.has(held.applied) ||
        now - this.#renewedAt < MIN_RENEWAL_INTERVAL_MS
      )
        return false;
      this.#renewedAt = now;
      this.#replacing(held);
      return true;
    });
    if (outcome !== "dropped") return outcome === "replaced";
    return "headers" in (await this.resolve(request));
  }

  accepted(applied: AppliedCredential): void {
    this.#accepted.add(applied);
  }

  /**
   * Sends the logout for every token there is, for five seconds at most.
   * What fails is ignored. Without `logout` it does nothing.
   */
  close(): Promise<void> {
    if (this.#login.logout === undefined) return Promise.resolve();
    return (this.#closing ??= this.#close());
  }

  /**
   * What the logout of the held token answered in {@link close}. Undefined
   * when there was no token or no answer.
   */
  get logoutStatus(): number | undefined {
    return this.#logoutStatus;
  }

  async #close(): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const over = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        this.#over.abort();
        resolve();
      }, CLOSE_MS);
    });
    await Promise.race([over, this.#logOutAll()]);
    clearTimeout(timer);
  }

  async #logOutAll(): Promise<void> {
    for (const [token, timer] of this.#waiting) {
      clearTimeout(timer);
      this.#endReplaced(token);
    }
    const end = async () => {
      const { token } = this.#keeper;
      if (token !== undefined && !this.#loggedOut.has(token))
        this.#logoutStatus = await this.#logOut(token);
    };
    // A login that is on its way gives a session too.
    await Promise.all([end(), this.#keeper.pending?.then(end)]);
    await Promise.all(this.#logouts);
  }

  /** Logs a replaced token out, unless the API gave the same one again. */
  #endReplaced(token: Token): void {
    this.#waiting.delete(token);
    const held = this.#keeper.token;
    if (token.values.some((value) => held?.values.includes(value) === true))
      return;
    void this.#logOut(token);
  }

  /** Sends one logout. Never rejects, and gives the status of its answer. */
  #logOut(token: Token): Promise<number | undefined> {
    this.#loggedOut.add(token);
    const sent = this.#sendLogout(token.applied).catch(() => undefined);
    this.#logouts.add(sent);
    return sent.finally(() => this.#logouts.delete(sent));
  }

  async #sendLogout(applied: AppliedCredential): Promise<number | undefined> {
    const { logout } = this.#login;
    if (logout === undefined) return undefined;
    const { method, url, headers, body } = logout;
    const sent = emptyRecord<string>();
    for (const [name, value] of [
      ...Object.entries(this.#originHeaders),
      ...headers,
      ...Object.entries(applied.headers),
    ])
      setOwn(sent, name.toLowerCase(), value);
    const cookie = withCredentialCookies(undefined, applied);
    if (cookie !== undefined) sent["cookie"] = cookie;
    if (body !== undefined) sent["content-type"] = body.contentType;
    sent["user-agent"] = `instant-mcp/${readVersion()}`;
    sent["accept"] = this.#originAccept;
    const { status } = await this.#httpClient.send({
      method,
      url: withCredentialQuery(url, applied),
      headers: sent,
      ...(body !== undefined && { body: describedBody(body, {}) }),
      timeoutMs: this.#timeoutMs,
      maxResponseBytes: MAX_LOGOUT_RESPONSE_BYTES,
      signal: this.#over.signal,
    });
    return status;
  }

  /** What the login is given, as it is now and as it was, and every token. */
  secrets(): readonly string[] {
    const { token, pendingKey } = this.#keeper;
    this.#forgetReplaced();
    const tokens = [
      ...(token === undefined ? [] : [token]),
      ...this.#replaced.map((old) => old.token),
    ];
    const now = [...this.#sources.values()].flatMap((source) =>
      source.secrets({}),
    );
    const keys = [...tokens.map(({ key }) => key), pendingKey];
    const given = keys.flatMap((values) =>
      values === undefined
        ? []
        : [...Object.values(values), ...this.#pair(values)],
    );
    return [
      ...new Set([...now, ...given, ...tokens.flatMap(({ values }) => values)]),
    ];
  }

  /** The forms HTTP Basic gives the username and the password. */
  #pair(values: Values): string[] {
    const { basic } = this.#login;
    if (basic === undefined) return [];
    const pair = `${textOf(basic.username, values)}:${textOf(basic.password, values)}`;
    return [pair, Buffer.from(pair, "utf8").toString("base64")];
  }

  #replacing(token: Token): void {
    this.#forgetReplaced();
    this.#replaced.push({ token, until: this.#now() + this.#timeoutMs });
    if (this.#login.logout === undefined || this.#loggedOut.has(token)) return;
    // Until then a call that is on its way may still carry it. It does not
    // keep the process running: what is left is sent by `close`.
    const timer = setTimeout(() => this.#endReplaced(token), this.#timeoutMs);
    timer.unref();
    this.#waiting.set(token, timer);
  }

  #forgetReplaced(): void {
    const now = this.#now();
    this.#replaced = this.#replaced.filter(({ until }) => now < until);
  }

  async #read(
    context: CredentialRequest,
  ): Promise<
    { readonly read: Values } | { readonly unavailable: CredentialUnavailable }
  > {
    const values = emptyRecord<string>();
    const answers = await Promise.all(
      [...this.#sources].map(
        async ([name, source]) =>
          [name, await source.resolve(context)] as const,
      ),
    );
    for (const [name, answer] of answers) {
      if ("unavailable" in answer) return { unavailable: answer };
      const value = answer.headers[PAIR_PART] ?? "";
      const problem = loginValueProblem(this.#ref.request, name, value);
      if (problem !== undefined) {
        const place =
          problem.place === "header" ? { place: "header" as const } : {};
        const from = this.#ref.secrets.get(name);
        return {
          unavailable:
            from?.keychain !== undefined
              ? {
                  unavailable: "keychain-invalid",
                  keychain: from.keychain,
                  ...place,
                }
              : { unavailable: "env-invalid", env: from?.env ?? "", ...place },
        };
      }
      setOwn(values, name, value);
    }
    return { read: values };
  }

  /** Makes one login. Never rejects, and never passes on what it answered. */
  async #request(values: Values): Promise<Token | NotObtained> {
    // A call that waited while the server stopped makes no session.
    if (this.#closing !== undefined)
      return {
        why: () => ({ unavailable: "not-obtained" }),
        retryAt: -Infinity,
      };
    const { method, url, headers, basic, body } = this.#login;
    const sent = emptyRecord<string>();
    for (const [name, value] of Object.entries(this.#apiHeaders))
      setOwn(sent, name.toLowerCase(), value);
    for (const [name, value] of headers)
      setOwn(sent, name, textOf(value, values));
    if (basic !== undefined)
      sent["authorization"] = `Basic ${this.#pair(values)[1] ?? ""}`;
    if (body !== undefined) sent["content-type"] = body.contentType;
    sent["user-agent"] = `instant-mcp/${readVersion()}`;
    sent["accept"] = this.#apiAccept;

    // As with a token endpoint, a token's life is counted from here: the API
    // counted from no earlier than this.
    const askedAt = this.#now();
    let response: HttpResponse;
    try {
      // Not tied to the call that asked first: other calls wait for the same
      // answer, and each stops waiting on its own.
      response = await this.#httpClient.send({
        method,
        url,
        headers: sent,
        ...(body !== undefined && { body: describedBody(body, values) }),
        timeoutMs: this.#timeoutMs,
        maxResponseBytes: MAX_LOGIN_RESPONSE_BYTES,
        signal: this.#over.signal,
      });
    } catch (error) {
      return this.#pause({
        kind: "unreachable",
        code: error instanceof HttpClientError ? error.code : "network",
      });
    }
    const { status } = response;
    if (status >= 500) return this.#pause({ kind: "wait", status });
    if (NOT_NOW.has(status)) return this.#wait(response);
    // A redirect is not followed: the password goes to one address only.
    if (status >= 300) return this.#refused({ kind: "refused", status });

    const answer = new Answer(response, this.#now());
    const found: { to: LoginDestination; value: string }[] = [];
    let isUnreadable = false;
    for (const { from, to } of this.#ref.tokens) {
      const value = answer.token(from);
      if (value === undefined && answer.isUnreadable(from)) {
        isUnreadable = true;
        continue;
      }
      // Many APIs answer a wrong password with a 200 that has no token.
      if (value === undefined || !canCarry(to, value))
        return this.#refused({ kind: "no-token", status, what: nameOf(from) });
      found.push({ to, value });
    }
    // Nothing in it says that the password is wrong. A token that is missing
    // from what could be read does, and has returned above.
    if (isUnreadable) return this.#pause({ kind: "unreadable" });

    const lifetimeMs = this.#lifetimeMs(answer);
    const obtainedAt = this.#now();
    if (obtainedAt >= askedAt + lifetimeMs)
      return this.#pause({ kind: "expired" });
    this.#unanswered = 0;
    const old = this.#keeper.token;
    if (old !== undefined) this.#replacing(old);
    return {
      applied: appliedFor(found),
      values: found.map(({ value }) => value),
      key: values,
      obtainedAt,
      ...(lifetimeMs === Infinity
        ? { renewAt: Infinity, expiresAt: Infinity }
        : tokenTimes(askedAt, lifetimeMs)),
    };
  }

  /** Infinity when nothing says how long: until the API refuses the token. */
  #lifetimeMs(answer: Answer): number {
    const { lifetimeSeconds, expiresIn, tokens } = this.#ref;
    if (lifetimeSeconds !== undefined) return lifetimeSeconds * 1000;
    const stated =
      expiresIn === undefined
        ? undefined
        : statedLifetimeMs(answer.json(expiresIn));
    // Some APIs write 0 or -1 for a session without an end.
    if (stated !== undefined && stated > 0) return stated;
    return Math.min(
      Infinity,
      ...tokens.flatMap(({ from }) => {
        const life =
          "cookie" in from ? answer.cookie(from.cookie)?.lifetimeMs : undefined;
        return life === undefined ? [] : [life];
      }),
    );
  }

  /** The login was refused: it is not made again with these values. */
  #refused(
    problem:
      | { readonly kind: "refused"; readonly status: number }
      | {
          readonly kind: "no-token";
          readonly status: number;
          readonly what: string;
        },
  ): NotObtained {
    this.#unanswered = 0;
    const sources = [...this.#ref.secrets.values()];
    const whole: LoginProblem = {
      ...problem,
      env: sources.flatMap(({ env }) => (env === undefined ? [] : [env])),
      keychain: sources.flatMap(({ keychain }) =>
        keychain === undefined ? [] : [keychain],
      ),
    };
    return {
      why: () => ({ unavailable: "login", problem: whole }),
      retryAt: Infinity,
    };
  }

  /** The API takes no login now, and says for how long, or does not. */
  #wait(response: HttpResponse): NotObtained {
    this.#unanswered = 0;
    const asked = retryAfterMs(response.headers["retry-after"], this.#now());
    return this.#until(
      { kind: "wait", status: response.status },
      Math.min(Math.max(asked ?? 0, MIN_WAIT_MS), MAX_WAIT_MS),
    );
  }

  /** No answer of use. Each time in a row the pause is twice as long. */
  #pause(
    problem:
      | { readonly kind: "wait"; readonly status: number }
      | Extract<
          LoginProblem,
          { kind: "unreachable" | "unreadable" | "expired" }
        >,
  ): NotObtained {
    const pause = Math.min(
      FIRST_PAUSE_MS * 2 ** this.#unanswered,
      MAX_PAUSE_MS,
    );
    this.#unanswered = Math.min(this.#unanswered + 1, 10);
    return this.#until(problem, pause);
  }

  #until(
    problem:
      | { readonly kind: "wait"; readonly status: number }
      | Extract<
          LoginProblem,
          { kind: "unreachable" | "unreadable" | "expired" }
        >,
    pauseMs: number,
  ): NotObtained {
    const retryAt = this.#now() + pauseMs;
    return {
      why: (now) => ({
        unavailable: "login",
        problem:
          problem.kind === "wait"
            ? {
                ...problem,
                seconds: Math.max(1, Math.ceil((retryAt - now) / 1000)),
              }
            : problem,
      }),
      retryAt,
    };
  }
}

/** The answer of a login, read as far as something asks for it. */
class Answer {
  #parsed: { readonly value: unknown } | undefined;
  readonly #cookies: ReadonlyMap<string, SetCookie>;

  constructor(
    private readonly response: HttpResponse,
    now: number,
  ) {
    const date = Date.parse(response.headers["date"] ?? "");
    this.#cookies = readSetCookie(response, Number.isNaN(date) ? now : date);
  }

  /** The value at a path of the JSON answer, own members only. */
  json(path: string): unknown {
    const parsed = parsePath(path);
    let value = this.#json();
    for (const step of parsed.ok ? parsed.steps : []) {
      if (
        step.kind !== "key" ||
        typeof value !== "object" ||
        value === null ||
        Array.isArray(value) ||
        !Object.hasOwn(value, step.key)
      )
        return undefined;
      value = (value as Record<string, unknown>)[step.key];
    }
    return value;
  }

  /** A cookie that is there: not empty, and not one the answer deletes. */
  cookie(name: string): SetCookie | undefined {
    const cookie = this.#cookies.get(name);
    return cookie === undefined ||
      cookie.value === "" ||
      (cookie.lifetimeMs ?? 1) <= 0
      ? undefined
      : cookie;
  }

  token(from: LoginSource): string | undefined {
    if ("cookie" in from) return this.cookie(from.cookie)?.value;
    if ("header" in from) {
      const name = from.header.toLowerCase();
      return Object.hasOwn(this.response.headers, name)
        ? this.response.headers[name]
        : undefined;
    }
    if ("json" in from) {
      const value = this.json(from.json);
      return typeof value === "string" ? value : undefined;
    }
    return this.#whole();
  }

  /**
   * Whether the part a token is in could not be read: it was cut off, is not
   * UTF-8, or says it is JSON and is not, for a token that is in the JSON. A page in place of JSON was read:
   * it is what a login form answers to a wrong password.
   */
  isUnreadable(from: LoginSource): boolean {
    if ("cookie" in from || "header" in from) return false;
    const text = this.#text();
    if (text === undefined) return true;
    // Plain text is an answer too, whatever type it is given.
    if ("body" in from) return false;
    const type = this.response.headers["content-type"]?.split(";")[0]?.trim();
    return (
      text.trim() !== "" &&
      isJsonType((type ?? "").toLowerCase()) &&
      this.#json() === undefined
    );
  }

  /** The whole answer: one JSON text, or plain text that is no other JSON. */
  #whole(): string | undefined {
    const value = this.#json();
    if (typeof value === "string") return value;
    if (typeof value === "object" || typeof value === "boolean")
      return undefined;
    const text = this.#text()?.trim();
    // A sentence, or a page, is not a token.
    return text !== undefined && TOKEN.test(text) ? text : undefined;
  }

  #text(): string | undefined {
    if (this.response.truncated) return undefined;
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(
        this.response.body,
      );
    } catch {
      return undefined;
    }
  }

  #json(): unknown {
    if (this.#parsed === undefined) {
      let value: unknown;
      try {
        value = JSON.parse(this.#text() ?? "");
      } catch {
        value = undefined;
      }
      this.#parsed = { value };
    }
    return this.#parsed.value;
  }
}

function sameValues(a: Values, b: Values): boolean {
  return Object.entries(a).every(([name, value]) => b[name] === value);
}

function textOf(text: LoginText, values: Values): string {
  return "fixed" in text ? text.fixed : (values[text.secret] ?? "");
}

/** What the configuration calls the place of a token in the answer. */
function nameOf(from: LoginSource): string {
  if ("json" in from) return from.json;
  if ("header" in from) return `the header ${from.header}`;
  return "cookie" in from ? `the cookie ${from.cookie}` : "a token";
}

/** Whether the place a token goes to can carry it as it is. */
function canCarry(to: LoginDestination, value: string): boolean {
  if (value === "" || value.length > MAX_TOKEN_LENGTH) return false;
  switch (to.type) {
    case "cookie":
      return cookieValueProblem(value) === undefined;
    case "header":
      return (to.scheme === undefined ? HEADER_TOKEN : TOKEN).test(value);
    case "query":
    case "bearer":
      return TOKEN.test(value);
  }
}

function appliedFor(
  tokens: readonly { readonly to: LoginDestination; readonly value: string }[],
): AppliedCredential {
  const headers = emptyRecord<string>();
  const query = emptyRecord<string>();
  const cookies = emptyRecord<string>();
  for (const { to, value } of tokens) {
    if (to.type === "bearer") headers["authorization"] = `Bearer ${value}`;
    else if (to.type === "header")
      setOwn(
        headers,
        to.header.toLowerCase(),
        to.scheme === undefined ? value : `${to.scheme} ${value}`,
      );
    else if (to.type === "query") setOwn(query, to.parameter, value);
    else setOwn(cookies, to.cookie, value);
  }
  return {
    headers,
    ...(Object.keys(query).length > 0 && { query }),
    ...(Object.keys(cookies).length > 0 && { cookies }),
  };
}

/** `Retry-After` in milliseconds from `now`: seconds, or a date. */
function retryAfterMs(
  value: string | undefined,
  now: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (/^\d{1,9}$/.test(value.trim())) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : at - now;
}

/** The message of a login that gave no token. Fixed text and names of the file. */
export function loginMessage(problem: LoginProblem): string {
  const next = (seconds: number) =>
    `The next one is made in ${seconds} second${seconds === 1 ? "" : "s"} or later`;
  switch (problem.kind) {
    case "refused":
    case "no-token": {
      const { status, env, keychain } = problem;
      const what =
        problem.kind === "no-token"
          ? `the login answered ${status} without ${problem.what}`
          : status < 400
            ? `the login answered with a redirect (${status}), which is not followed`
            : `the API refused the login (${status})`;
      const names = [
        ...env,
        ...keychain.map((name) => `the keychain entry ${name}`),
      ].join(" and ");
      return (
        `${what}. It is not tried again, because that can lock the account. ` +
        `Check ${names}${
          env.length > 0
            ? " and restart the server"
            : "; a corrected entry is used within 30 seconds"
        }`
      );
    }
    case "wait":
      return problem.status >= 500
        ? `the login answered ${problem.status}. ${next(problem.seconds)}`
        : `the API accepts no login for now (${problem.status}). ${next(problem.seconds)}`;
    case "expired":
      return "the token had already expired when the login's answer arrived";
    case "unreadable":
      return "the login's answer could not be read: it was cut off, or is not valid JSON or UTF-8";
    case "unreachable":
      return problem.code === "blocked-destination"
        ? "the login's address is private, loopback, link-local, or reserved; set http.allowPrivateNetwork to allow it"
        : problem.code === "timeout"
          ? "the login did not answer in time"
          : `the login could not be reached (${problem.code})`;
  }
}
