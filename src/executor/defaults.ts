import type { CredentialsRef } from "../config/index.js";
import type {
  CachedResult,
  CacheProvider,
  CredentialProvider,
  ExecutionLogEntry,
  ExecutionLogger,
  ResolvedCredential,
} from "./types.js";

/** Reads the credential from an environment variable on every call. */
export class EnvCredentialProvider implements CredentialProvider {
  constructor(
    private readonly env: Readonly<
      Record<string, string | undefined>
    > = process.env,
  ) {}

  resolve(ref: CredentialsRef): Promise<ResolvedCredential | undefined> {
    // Own keys only, matching the config loader's check, so an injected plain
    // object never yields inherited members such as `toString`.
    const value = Object.hasOwn(this.env, ref.env)
      ? this.env[ref.env]
      : undefined;
    if (typeof value !== "string" || value === "")
      return Promise.resolve(undefined);
    return Promise.resolve(
      ref.type === "bearer"
        ? { header: "authorization", value: `Bearer ${value}` }
        : { header: ref.header.toLowerCase(), value },
    );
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
