import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  MIN_SERVER_TOKEN_LENGTH,
  type ServerAuthRef,
} from "../config/index.js";

/**
 * Inbound authentication cannot be set up. Messages name environment
 * variables and rules only; they never contain a token.
 */
export class InboundAuthError extends Error {
  override readonly name = "InboundAuthError";
}

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Read the tokens named by `server.auth` from the environment. A variable
 * that is unset or empty is skipped, so a second variable can stay listed
 * between rotations; at least one must be set. Every token that is set must
 * be at least {@link MIN_SERVER_TOKEN_LENGTH} characters long.
 */
export function resolveBearerTokens(
  ref: ServerAuthRef,
  env: Env = process.env,
): readonly string[] {
  const tokens: string[] = [];
  for (const name of ref.env) {
    // Own keys only, as for the upstream credential.
    const value: unknown = Object.hasOwn(env, name) ? env[name] : undefined;
    if (typeof value !== "string" || value === "") continue;
    if (value.length < MIN_SERVER_TOKEN_LENGTH) {
      throw new InboundAuthError(
        `the token in environment variable ${name} is shorter than ${MIN_SERVER_TOKEN_LENGTH} characters; ` +
          "run `instant-mcp token` to make one",
      );
    }
    // The header is compared after trimming, so such a token could never match.
    if (!TOKEN.test(value)) {
      throw new InboundAuthError(
        `the token in environment variable ${name} contains a space or a character ` +
          "that cannot be sent in a header; run `instant-mcp token` to make one",
      );
    }
    tokens.push(value);
  }
  if (tokens.length === 0) {
    throw new InboundAuthError(
      ref.env.length === 1
        ? `server.auth: environment variable ${ref.env[0] ?? ""} is not set`
        : `server.auth: none of the environment variables ${ref.env.join(", ")} is set`,
    );
  }
  return tokens;
}

/** A new random token: 32 random bytes, in the URL-safe base64 alphabet. */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

// Visible ASCII without spaces: what a client can put after "Bearer ".
const TOKEN = /^[\x21-\x7e]+$/;
const BEARER = /^bearer +([\x21-\x7e]+) *$/i;

export type AuthResult = "ok" | "missing" | "invalid";

/**
 * Checks `Authorization: Bearer <token>` against a fixed set of shared
 * secrets. A shared secret identifies the deployment, not a person.
 */
export class BearerTokenAuth {
  readonly #digests: readonly Buffer[];

  /** Throws {@link InboundAuthError} for an empty list or a short token. */
  constructor(tokens: readonly string[]) {
    if (tokens.length === 0)
      throw new InboundAuthError("at least one token is required");
    if (
      tokens.some((t) => t.length < MIN_SERVER_TOKEN_LENGTH || !TOKEN.test(t))
    )
      throw new InboundAuthError(
        `a token must be at least ${MIN_SERVER_TOKEN_LENGTH} visible characters without spaces`,
      );
    this.#digests = tokens.map(digest);
  }

  /** Number of tokens that are accepted. */
  get size(): number {
    return this.#digests.length;
  }

  /**
   * Check the value of an Authorization header. The comparison takes the
   * same time whichever token matches, or none: digests have one length, and
   * every configured token is compared.
   */
  check(header: string | undefined): AuthResult {
    if (header === undefined || header === "") return "missing";
    const presented = BEARER.exec(header)?.[1];
    if (presented === undefined) return "invalid";
    const candidate = digest(presented);
    let ok = false;
    for (const expected of this.#digests) {
      if (timingSafeEqual(candidate, expected)) ok = true;
    }
    return ok ? "ok" : "invalid";
  }
}

function digest(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}
