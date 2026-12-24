import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { MIN_SERVER_TOKEN_LENGTH } from "../config/index.js";

/**
 * Inbound authentication cannot be set up. Messages name environment
 * variables and rules only; they never contain a token.
 */
export class InboundAuthError extends Error {
  override readonly name = "InboundAuthError";
  /** The same for every such error; it does not change between releases. */
  readonly code = "invalid-server-auth";
}

/**
 * The authorization server did not answer, or answered that it is not able
 * to now. It may later, unlike a configuration that is wrong.
 */
export class IssuerUnavailableError extends InboundAuthError {}

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Read the shared tokens `server.auth` names from the environment. A variable
 * that is unset or empty is skipped, so a second variable can stay listed
 * between rotations; at least one must be set. Every token that is set must
 * be at least {@link MIN_SERVER_TOKEN_LENGTH} characters long.
 */
export function resolveBearerTokens(
  ref: { readonly type?: "bearer"; readonly env: readonly string[] },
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

/** The token in an `Authorization: Bearer <token>` header value, if it is one. */
export function bearerToken(header: string | undefined): string | undefined {
  return header === undefined ? undefined : BEARER.exec(header)?.[1];
}

/** What the HTTP transport does with a request to `/mcp`. */
export type AuthDecision =
  | {
      readonly ok: true;
      /**
       * Who the caller is: the verified identity, exactly as issued, never
       * cleaned or cut. It may select the caller's upstream credential, so
       * it is an identifier, not text to show; whatever prints it cleans
       * it. Absent for a shared secret.
       */
      readonly subject?: string;
      /**
       * The credential the caller presented, when it is not known in
       * advance, so that it can be redacted from this request's output.
       */
      readonly token?: string;
      /**
       * Set when the caller may not call a tool whose operation is a write:
       * the value of the `WWW-Authenticate` header that refuses such a call,
       * naming the scopes it needs. Absent when the caller may call every
       * tool.
       */
      readonly writeChallenge?: string;
    }
  | {
      readonly ok: false;
      readonly status: 401 | 403;
      /**
       * The value of the `WWW-Authenticate` header. Absent when the caller
       * is known and `server.auth.allow` does not admit them: another token
       * for the same person would be refused too, so nothing may ask the
       * client to sign in again.
       */
      readonly challenge?: string;
    };

/** A document the HTTP transport serves without authentication. */
export interface PublicDocument {
  /** Request paths that answer with the document. */
  readonly paths: readonly string[];
  readonly body: Readonly<Record<string, unknown>>;
}

/**
 * Decides whether a request to `/mcp` is served. The HTTP transport calls it
 * with the `Authorization` header before it reads the body.
 */
export interface InboundAuthenticator {
  authenticate(
    header: string | undefined,
  ): AuthDecision | Promise<AuthDecision>;
  /** OAuth protected resource metadata (RFC 9728), when there is any. */
  readonly metadata?: PublicDocument;
}

/**
 * Checks `Authorization: Bearer <token>` against a fixed set of shared
 * secrets. A shared secret identifies the deployment, not a person.
 */
export class BearerTokenAuth implements InboundAuthenticator {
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

  authenticate(header: string | undefined): AuthDecision {
    const outcome = this.check(header);
    if (outcome === "ok") return { ok: true };
    return {
      ok: false,
      status: 401,
      challenge:
        outcome === "missing" ? "Bearer" : 'Bearer error="invalid_token"',
    };
  }
}

/**
 * Accepts a shared token, and otherwise decides as `signedIn` does. A shared
 * token is looked for first, so its callers do not depend on an identity
 * provider that cannot be reached. `writeChallenge` is what refuses such a
 * caller a write tool; without it, it may call every tool.
 */
export class SharedTokenOrSignInAuth implements InboundAuthenticator {
  readonly metadata?: PublicDocument;
  readonly #shared: BearerTokenAuth;
  readonly #signedIn: InboundAuthenticator;
  readonly #accepted: AuthDecision;

  constructor(
    tokens: readonly string[],
    signedIn: InboundAuthenticator,
    writeChallenge?: string,
  ) {
    this.#shared = new BearerTokenAuth(tokens);
    this.#signedIn = signedIn;
    this.#accepted = {
      ok: true,
      ...(writeChallenge !== undefined && { writeChallenge }),
    };
    if (signedIn.metadata !== undefined) this.metadata = signedIn.metadata;
  }

  authenticate(
    header: string | undefined,
  ): AuthDecision | Promise<AuthDecision> {
    // Every refusal is the other check's: it says where to sign in.
    return this.#shared.check(header) === "ok"
      ? this.#accepted
      : this.#signedIn.authenticate(header);
  }
}

function digest(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}
