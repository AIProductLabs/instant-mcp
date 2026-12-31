import {
  ACCOUNT_CREDENTIALS,
  AWS_CREDENTIALS,
  BASIC_CREDENTIALS,
  DIGEST_CREDENTIALS,
  COOKIE_CREDENTIALS,
  cookieValueProblem,
  DEFAULT_TIMEOUT_MS,
  LOGIN_CREDENTIALS,
  OAUTH_CLIENT_CREDENTIALS,
  OAUTH_JWT_BEARER,
  PERSON_CREDENTIALS,
  QUERY_CREDENTIALS,
  SIGNED_JWT,
  SOAP_HEADER_CREDENTIALS,
  TOGETHER_CREDENTIALS,
  type CredentialSource,
  WSS_USERNAME_CREDENTIALS,
  wssValueProblem,
  type CredentialsRef,
  type HttpSettings,
  type ValueCredentialsRef,
} from "../config/index.js";
import {
  parseSecretName,
  type Keychain,
  type SecretName,
} from "../keychain/index.js";
import { AwsCredentialProvider } from "./aws-credentials.js";
import { DigestCredentialProvider } from "./digest-credentials.js";
import { PairCredentialProvider } from "./pair-credentials.js";
import { PAIR_PART } from "./username-password.js";
import { OAuthClientCredentialsProvider } from "./client-credentials.js";
import { sameCredential } from "./credential.js";
import { LoginProvider } from "./login.js";
import { SignedJwtProvider } from "./signed-token.js";
import { TogetherCredentialProvider } from "./together-credentials.js";
import type {
  AppliedCredential,
  CachedResult,
  CacheProvider,
  CredentialProvider,
  CredentialUnavailable,
  ExecutionLogEntry,
  ExecutionLogger,
  HttpClient,
  RefusedCredentialRequest,
} from "./types.js";

type Env = Readonly<Record<string, string | undefined>>;

function appliedFor(
  ref: ValueCredentialsRef,
  value: string,
): AppliedCredential {
  switch (ref.type) {
    case "bearer":
      return { headers: { authorization: `Bearer ${value}` } };
    case "header":
      return { headers: { [ref.header.toLowerCase()]: value } };
    case QUERY_CREDENTIALS:
      return { headers: {}, query: { [ref.parameter]: value } };
    case COOKIE_CREDENTIALS:
      return { headers: {}, cookies: { [ref.cookie]: value } };
    case SOAP_HEADER_CREDENTIALS:
      return { headers: {}, soapHeaders: { [ref.element]: value } };
  }
}

/**
 * The place that cannot carry a value as it is, or undefined. It is read
 * again for every call, so the check at startup is not enough: a ";" in a
 * cookie starts another one.
 */
function cannotBeSent(
  ref: ValueCredentialsRef,
  value: string,
): "cookie" | "soap-header" | undefined {
  if (ref.type === COOKIE_CREDENTIALS)
    return cookieValueProblem(value) === undefined ? undefined : "cookie";
  if (ref.type === SOAP_HEADER_CREDENTIALS)
    return wssValueProblem(value) === undefined ? undefined : "soap-header";
  return undefined;
}

/**
 * A `bearer`, `header`, `query` or `cookie` credential: one value, read from
 * an environment variable on every call and sent the same way for every caller. It has no
 * `invalidate`: a value the upstream refuses stays refused until the
 * operator changes it.
 */
export class EnvCredentialProvider implements CredentialProvider {
  constructor(
    private readonly ref: ValueCredentialsRef & { readonly env: string },
    private readonly env: Env = process.env,
  ) {}

  #value(): string | undefined {
    // Own keys only, matching the config loader's check, so an injected plain
    // object never yields inherited members such as `toString`.
    const value = Object.hasOwn(this.env, this.ref.env)
      ? this.env[this.ref.env]
      : undefined;
    return typeof value === "string" && value !== "" ? value : undefined;
  }

  resolve(): Promise<AppliedCredential | CredentialUnavailable> {
    const value = this.#value();
    if (value === undefined)
      return Promise.resolve({ unavailable: "env-unset", env: this.ref.env });
    const place = cannotBeSent(this.ref, value);
    if (place !== undefined)
      return Promise.resolve({
        unavailable: "env-invalid",
        env: this.ref.env,
        place,
      });
    return Promise.resolve(appliedFor(this.ref, value));
  }

  secrets(): readonly string[] {
    const value = this.#value();
    return value === undefined ? [] : [value];
  }
}

/** How long a value read from the keychain is used before it is read again. */
export const KEYCHAIN_CACHE_MS = 30_000;

/** After a 401, the entry is read again unless it was read this recently. */
export const KEYCHAIN_REREAD_MS = 5_000;

export interface KeychainCredentialOptions {
  /** Default {@link KEYCHAIN_CACHE_MS}. */
  readonly cacheMs?: number;
  /** The time, in milliseconds. Default: Date.now. */
  readonly now?: () => number;
}

/**
 * A `bearer`, `header`, `query` or `cookie` credential whose value is an entry in the
 * operating system's keychain. It is read when a call needs it and kept in
 * memory for a short time, since a read starts the keychain's own tool. A
 * 401 from the upstream reads it again at once: when the entry was changed,
 * a read is repeated with the new value.
 */
export class KeychainCredentialProvider implements CredentialProvider {
  readonly #name: SecretName | undefined;
  readonly #cacheMs: number;
  readonly #now: () => number;
  /** The last value read, for redaction even after it is no longer fresh. */
  #value: string | undefined;
  #readAt: number | undefined;
  #reading: Promise<string | undefined> | undefined;

  constructor(
    private readonly ref: ValueCredentialsRef & { readonly keychain: string },
    private readonly keychain: Keychain | undefined,
    options: KeychainCredentialOptions = {},
  ) {
    this.#name = parseSecretName(ref.keychain);
    this.#cacheMs = options.cacheMs ?? KEYCHAIN_CACHE_MS;
    this.#now = options.now ?? Date.now;
  }

  /**
   * One read at a time, shared by the calls that wait for it. It is not
   * tied to one call's signal: the executor stops waiting on its own, and
   * the keychain's tool has a time limit.
   */
  #read(): Promise<string | undefined> {
    const { keychain } = this;
    const name = this.#name;
    if (keychain === undefined || name === undefined)
      return Promise.reject(new Error("no keychain"));
    this.#reading ??= keychain
      .get(name)
      .then((value) => {
        const usable = value === "" ? undefined : value;
        this.#value = usable;
        this.#readAt = usable === undefined ? undefined : this.#now();
        return usable;
      })
      .finally(() => {
        this.#reading = undefined;
      });
    return this.#reading;
  }

  async resolve(): Promise<AppliedCredential | CredentialUnavailable> {
    let value: string | undefined;
    if (
      this.#value !== undefined &&
      this.#readAt !== undefined &&
      this.#now() - this.#readAt < this.#cacheMs
    ) {
      value = this.#value;
    } else {
      try {
        value = await this.#read();
      } catch {
        // What the keychain's tool said stays out of the result.
        return { unavailable: "not-obtained" };
      }
    }
    const { keychain } = this.ref;
    if (value === undefined)
      return { unavailable: "keychain-missing", keychain };
    const place = cannotBeSent(this.ref, value);
    return place !== undefined
      ? { unavailable: "keychain-invalid", keychain, place }
      : appliedFor(this.ref, value);
  }

  async invalidate(
    context?: Pick<RefusedCredentialRequest, "refused">,
  ): Promise<boolean> {
    const refused = this.#value;
    // The value in hand is not the one that was refused: it was read since
    // the refused request was sent, and may work.
    if (
      context?.refused !== undefined &&
      refused !== undefined &&
      !sameCredential(appliedFor(this.ref, refused), context.refused)
    )
      return true;
    // A value read a moment ago is what the keychain holds: a server whose
    // token is refused does not start the tool again for every call.
    if (
      this.#readAt !== undefined &&
      this.#now() - this.#readAt < KEYCHAIN_REREAD_MS
    )
      return false;
    this.#readAt = undefined;
    try {
      const value = await this.#read();
      // The same value would be refused the same way.
      return value !== undefined && value !== refused;
    } catch {
      return false;
    }
  }

  secrets(): readonly string[] {
    return this.#value === undefined ? [] : [this.#value];
  }
}

/** What a provider that makes requests of its own needs. */
export interface CredentialProviderOptions {
  /**
   * The `http` section: a token request has the time limit and the address
   * rule of an upstream request. Default: 30 seconds, no private address.
   */
  readonly http?: Pick<HttpSettings, "timeoutMs" | "allowPrivateNetwork">;
  /** The `api` section, which `credentials.type: login` needs. */
  readonly api?: {
    readonly baseUrl?: string | undefined;
    readonly headers?: Readonly<Record<string, string>> | undefined;
    readonly accept?: string | undefined;
  };
  /** Sends token requests and logins. Default: a client honoring `http.allowPrivateNetwork`. */
  readonly httpClient?: HttpClient;
}

const NO_STORED_CREDENTIAL: CredentialProvider = {
  resolve: () => Promise.resolve({ unavailable: "not-obtained" }),
  secrets: () => [],
};

/**
 * The provider for a `credentials` section. Every credential type the
 * configuration can name is mapped to its implementation here. Without a
 * `keychain`, a section that names a keychain entry has no credential:
 * nothing reaches for the operating system unasked.
 */
export function credentialProviderFor(
  ref: CredentialsRef,
  env: Env = process.env,
  keychain?: Keychain,
  options: CredentialProviderOptions = {},
): CredentialProvider {
  // A token that comes from a sign-in is kept in the store, a person's own
  // and one account's: the provider for both is PersonCredentialProvider
  // (src/auth-server), which `serve` makes with the store it opened and
  // hands to the runtime. Nothing here opens a store, so a runtime that was not given
  // that provider has no credential to send, and a call says so instead of
  // reaching the API without one.
  if (ref.type === PERSON_CREDENTIALS || ref.type === ACCOUNT_CREDENTIALS)
    return NO_STORED_CREDENTIAL;
  const requests = {
    http: options.http ?? {
      timeoutMs: DEFAULT_TIMEOUT_MS,
      allowPrivateNetwork: false,
    },
    ...(options.httpClient !== undefined && {
      httpClient: options.httpClient,
    }),
  };
  if (ref.type === OAUTH_CLIENT_CREDENTIALS || ref.type === OAUTH_JWT_BEARER)
    return new OAuthClientCredentialsProvider(ref, env, {
      ...requests,
      ...(keychain !== undefined && { keychain }),
    });
  if (ref.type === SIGNED_JWT)
    return new SignedJwtProvider(ref.jwt, env, keychain);
  const partProviderFor = (source: CredentialSource) =>
    valueProviderFor({ type: "header", header: PAIR_PART, ...source });
  if (ref.type === LOGIN_CREDENTIALS) {
    const { baseUrl, headers, accept } = options.api ?? {};
    // Whoever makes the provider without the API's address has no login.
    if (baseUrl === undefined) return NO_STORED_CREDENTIAL;
    return new LoginProvider(ref, partProviderFor, {
      ...requests,
      baseUrl,
      ...(headers !== undefined && { headers }),
      ...(accept !== undefined && { accept }),
    });
  }
  if (ref.type === BASIC_CREDENTIALS || ref.type === WSS_USERNAME_CREDENTIALS)
    return new PairCredentialProvider(ref, partProviderFor);
  if (ref.type === DIGEST_CREDENTIALS)
    return new DigestCredentialProvider(ref, partProviderFor);
  if (ref.type === AWS_CREDENTIALS)
    return new AwsCredentialProvider(ref, partProviderFor);
  if (ref.type === TOGETHER_CREDENTIALS)
    return new TogetherCredentialProvider(ref.all.map(valueProviderFor));
  return valueProviderFor(ref);

  function valueProviderFor(value: ValueCredentialsRef): CredentialProvider {
    return value.keychain !== undefined
      ? new KeychainCredentialProvider(value, keychain)
      : new EnvCredentialProvider(value, env);
  }
}

/** Default cache: stores nothing. */
export class NoopCacheProvider implements CacheProvider {
  get(): Promise<CachedResult | undefined> {
    return Promise.resolve(undefined);
  }
  set(): Promise<void> {
    return Promise.resolve();
  }
}

export const noopLogger: ExecutionLogger = { log() {} };

/**
 * Writes one JSON line per invocation to a stream (stderr by default, since
 * stdout carries the stdio MCP transport).
 */
export function createStreamLogger(
  stream: NodeJS.WritableStream = process.stderr,
): ExecutionLogger {
  return {
    log(entry: ExecutionLogEntry) {
      stream.write(`${JSON.stringify({ event: "tool-call", ...entry })}\n`);
    },
  };
}
