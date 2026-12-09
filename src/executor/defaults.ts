import {
  DEFAULT_TIMEOUT_MS,
  OAUTH_CLIENT_CREDENTIALS,
  type CredentialsRef,
  type EnvCredentialsRef,
  type HttpSettings,
} from "../config/index.js";
import { OAuthClientCredentialsProvider } from "./client-credentials.js";
import type {
  AppliedCredential,
  CachedResult,
  CacheProvider,
  CredentialProvider,
  CredentialUnavailable,
  ExecutionLogEntry,
  ExecutionLogger,
  HttpClient,
} from "./types.js";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * A `bearer` or `header` credential: one value, read from an environment
 * variable on every call and sent the same way for every caller. It has no
 * `invalidate`: a value the upstream refuses stays refused until the
 * operator changes it.
 */
export class EnvCredentialProvider implements CredentialProvider {
  constructor(
    private readonly ref: EnvCredentialsRef,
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
    return Promise.resolve({
      headers:
        this.ref.type === "bearer"
          ? { authorization: `Bearer ${value}` }
          : { [this.ref.header.toLowerCase()]: value },
    });
  }

  secrets(): readonly string[] {
    const value = this.#value();
    return value === undefined ? [] : [value];
  }
}

/** What a provider that makes requests of its own needs. */
export interface CredentialProviderOptions {
  /**
   * The `http` section: a token request has the time limit and the address
   * rule of an upstream request. Default: 30 seconds, no private address.
   */
  readonly http?: Pick<HttpSettings, "timeoutMs" | "allowPrivateNetwork">;
  /** Sends token requests. Default: a client honoring `http.allowPrivateNetwork`. */
  readonly httpClient?: HttpClient;
}

/**
 * The provider for a `credentials` section. Every credential type the
 * configuration can name is mapped to its implementation here.
 */
export function credentialProviderFor(
  ref: CredentialsRef,
  env: Env = process.env,
  options: CredentialProviderOptions = {},
): CredentialProvider {
  if (ref.type !== OAUTH_CLIENT_CREDENTIALS)
    return new EnvCredentialProvider(ref, env);
  return new OAuthClientCredentialsProvider(ref, env, {
    http: options.http ?? {
      timeoutMs: DEFAULT_TIMEOUT_MS,
      allowPrivateNetwork: false,
    },
    ...(options.httpClient !== undefined && { httpClient: options.httpClient }),
  });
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
