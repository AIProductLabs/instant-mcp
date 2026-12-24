import {
  createLocalJWKSet,
  errors,
  jwtVerify,
  type JSONWebKeySet,
  type JWTPayload,
  type JWTVerifyGetKey,
} from "jose";
import { readVersion } from "../cli/version.js";
import {
  HttpClientError,
  NodeHttpClient,
  type HttpClient,
} from "../executor/index.js";
import type { UpstreamAllow } from "../config/index.js";
import { quote, sanitizeLine } from "../openapi/sanitize.js";
import { admitsToken } from "./allow.js";
import {
  bearerToken,
  InboundAuthError,
  IssuerUnavailableError,
  type AuthDecision,
  type InboundAuthenticator,
  type PublicDocument,
} from "./auth.js";

/** Where protected resource metadata (RFC 9728) is served. */
export const PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource";

/**
 * Signature algorithms a token may use. All are asymmetric: the key that
 * checks a token cannot make one. `none` and the HMAC family are not here.
 */
export const ACCEPTED_ALGORITHMS: readonly string[] = [
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
  "EdDSA",
  "Ed25519",
];

/** Largest metadata or key document read from the authorization server. */
export const MAX_AUTH_DOCUMENT_BYTES = 512 * 1024;
export const DEFAULT_AUTH_FETCH_TIMEOUT_MS = 5_000;
/** Shortest time between two downloads of the keys. */
export const DEFAULT_MIN_KEY_REFRESH_MS = 60_000;
/** Keys older than this are downloaded again before the next token is checked. */
export const DEFAULT_MAX_KEY_AGE_MS = 15 * 60_000;
/** Allowed difference between this clock and the authorization server's. */
export const DEFAULT_CLOCK_TOLERANCE_SECONDS = 30;

export interface OAuthTokenAuthOptions {
  /** The issuer identifier; a token's `iss` must equal it exactly. */
  readonly issuer: string;
  /** A token's `aud` must contain it. */
  readonly audience: string;
  /** This server's public URL, for the metadata. Default: `audience`. */
  readonly resource?: string;
  /** Scopes every token must carry. */
  readonly requiredScopes?: readonly string[];
  /**
   * Scopes a token must carry as well to call a tool whose operation is a
   * write. Default: none, and every accepted token may call every tool.
   */
  readonly writeScopes?: readonly string[];
  /**
   * The issuer's scope hierarchy: a broader scope, and the scopes it
   * implies. A token that carries the broader scope satisfies a requirement
   * for an implied one. Default: none.
   */
  readonly impliedScopes?: Readonly<Record<string, readonly string[]>>;
  /**
   * Who may call the server, compared with the token's claims. Default:
   * whoever holds an accepted token.
   */
  readonly allow?: UpstreamAllow;
  /**
   * Allow the authorization server on plain http and on private, loopback
   * and link-local addresses. Default false.
   */
  readonly allowPrivateNetwork?: boolean;
  /** Default: {@link NodeHttpClient} honoring `allowPrivateNetwork`. */
  readonly httpClient?: HttpClient;
  /** Milliseconds since the epoch. Default: `Date.now`. */
  readonly now?: () => number;
  readonly fetchTimeoutMs?: number;
  readonly minKeyRefreshMs?: number;
  readonly maxKeyAgeMs?: number;
  readonly clockToleranceSeconds?: number;
  /**
   * Told, as one line without a secret, when keys that {@link
   * OAuthTokenAuth.startOrWait} could not load are loaded, and why when a
   * later attempt fails for another reason than the last one.
   */
  readonly notify?: (message: string) => void;
}

/**
 * Validates OAuth access tokens for the HTTP transport. Instant MCP is a
 * resource server: an authorization server the operator already has signs
 * people in and issues the tokens; this class only checks them.
 *
 * A token is a JWT. It is accepted when its signature verifies against a key
 * the issuer publishes, its `iss` is the configured issuer, it has not
 * expired, its `aud` names this server, `allow` admits its claims, and it
 * carries every required scope.
 * With `writeScopes`, a token that lacks one of them is still accepted, and
 * the decision carries the challenge that refuses a call to a write tool;
 * the HTTP transport sends it once it has read which tool is called.
 *
 * The keys are downloaded once by {@link start}, kept in memory, and
 * downloaded again when a token names a key that is not among them (a
 * rotation) or when they are older than `maxKeyAgeMs`, but never more often
 * than `minKeyRefreshMs`, so that tokens with made-up key ids cannot make
 * the server send requests.
 */
export class OAuthTokenAuth implements InboundAuthenticator {
  readonly metadata: PublicDocument;
  readonly #issuer: string;
  readonly #audience: string;
  readonly #scopes: readonly string[];
  readonly #writeScopes: readonly string[];
  /** What a write needs: the required scopes, then the write scopes. */
  readonly #allScopes: readonly string[];
  readonly #implied: ReadonlyMap<string, readonly string[]>;
  readonly #allow: UpstreamAllow | undefined;
  readonly #allowPrivateNetwork: boolean;
  readonly #client: HttpClient;
  readonly #now: () => number;
  readonly #fetchTimeoutMs: number;
  readonly #minKeyRefreshMs: number;
  readonly #maxKeyAgeMs: number;
  readonly #clockToleranceSeconds: number;
  readonly #metadataUrl: string;
  readonly #notify: (message: string) => void;

  /** Why the keys were not loaded, as last told. */
  #waitingFor: string | undefined;
  #jwksUrl: URL | undefined;
  #keys: JWTVerifyGetKey | undefined;
  #keysLoadedAt = 0;
  // The first token with an unknown key id is always allowed one download.
  #lastAttemptAt = Number.NEGATIVE_INFINITY;
  #refreshing: Promise<boolean> | undefined;

  /** Throws {@link InboundAuthError} for an issuer or resource that is not a URL. */
  constructor(options: OAuthTokenAuthOptions) {
    this.#allowPrivateNetwork = options.allowPrivateNetwork ?? false;
    this.#allow = options.allow;
    this.#issuer = options.issuer;
    this.#audience = options.audience;
    this.#scopes = options.requiredScopes ?? [];
    this.#writeScopes = options.writeScopes ?? [];
    this.#allScopes = [...new Set([...this.#scopes, ...this.#writeScopes])];
    // A Map, so that a scope named like an object member finds nothing.
    this.#implied = new Map(Object.entries(options.impliedScopes ?? {}));
    this.#client =
      options.httpClient ??
      new NodeHttpClient({ allowPrivateNetwork: this.#allowPrivateNetwork });
    this.#now = options.now ?? Date.now;
    this.#notify = options.notify ?? (() => undefined);
    this.#fetchTimeoutMs =
      options.fetchTimeoutMs ?? DEFAULT_AUTH_FETCH_TIMEOUT_MS;
    this.#minKeyRefreshMs =
      options.minKeyRefreshMs ?? DEFAULT_MIN_KEY_REFRESH_MS;
    this.#maxKeyAgeMs = options.maxKeyAgeMs ?? DEFAULT_MAX_KEY_AGE_MS;
    this.#clockToleranceSeconds =
      options.clockToleranceSeconds ?? DEFAULT_CLOCK_TOLERANCE_SECONDS;

    this.#checkUrl(parseUrl(this.#issuer, "server.auth.issuer"), "issuer");
    const resource = options.resource ?? options.audience;
    const url = parseUrl(resource, "server.auth.resource");
    this.#checkUrl(url, "resource");
    // RFC 9728, section 3.1: the well-known segment goes before the path.
    const path = url.pathname.replace(/\/+$/, "");
    this.#metadataUrl = `${url.origin}${PROTECTED_RESOURCE_PATH}${path}`;
    this.metadata = {
      paths: [
        ...new Set([PROTECTED_RESOURCE_PATH, PROTECTED_RESOURCE_PATH + path]),
      ],
      body: {
        resource,
        authorization_servers: [this.#issuer],
        bearer_methods_supported: ["header"],
        ...(this.#allScopes.length > 0 && {
          scopes_supported: [...this.#allScopes],
        }),
      },
    };
  }

  /** The URL clients are pointed to in `WWW-Authenticate`. */
  get metadataUrl(): string {
    return this.#metadataUrl;
  }

  /**
   * Read the authorization server's metadata and download its keys. Throws
   * {@link InboundAuthError} when either cannot be done; the message names
   * the URL and the reason.
   */
  async start(): Promise<void> {
    await this.#loadKeys();
  }

  /**
   * As {@link start}, for a server that has other callers to serve: when the
   * authorization server cannot be reached, resolves to the reason instead
   * of throwing. Every access token is then refused, and one that arrives
   * makes this class try again, at most once in `minKeyRefreshMs`. A reason
   * that waiting does not mend, such as another issuer's metadata, is thrown.
   */
  async startOrWait(): Promise<string | undefined> {
    try {
      await this.start();
      return undefined;
    } catch (error) {
      if (!(error instanceof IssuerUnavailableError)) throw error;
      this.#waitingFor = error.message;
      return error.message;
    }
  }

  /**
   * The challenge that refuses a write to a caller with a shared token, who
   * has no scopes. Undefined without `writeScopes`.
   */
  get sharedTokenWriteChallenge(): string | undefined {
    return this.#writeScopes.length === 0
      ? undefined
      : this.#challenge(
          this.#allScopes,
          "insufficient_scope",
          "a shared token may not call write operations",
        );
  }

  async authenticate(header: string | undefined): Promise<AuthDecision> {
    if (header === undefined || header === "") return this.#refuse(401);
    const token = bearerToken(header);
    if (token === undefined)
      return this.#refuse(
        401,
        "invalid_token",
        "the Authorization header is not a bearer token",
      );
    if (this.#keys === undefined) {
      if (this.#waitingFor === undefined)
        throw new Error("start() has not completed");
      if (!(await this.#refresh()))
        return this.#refuse(
          401,
          "invalid_token",
          "the identity provider's keys are not loaded yet",
        );
    }

    // A key the issuer has withdrawn must stop being trusted. If the
    // download fails, the keys already held stay in use.
    if (this.#now() - this.#keysLoadedAt > this.#maxKeyAgeMs)
      await this.#refresh();

    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, this.#getKey, {
        issuer: this.#issuer,
        audience: this.#audience,
        algorithms: [...ACCEPTED_ALGORITHMS],
        requiredClaims: ["exp"],
        clockTolerance: this.#clockToleranceSeconds,
        currentDate: new Date(this.#now()),
      }));
    } catch (error) {
      return this.#refuse(401, "invalid_token", describe(error));
    }

    // Before the scopes: a person who is not admitted must not be sent to
    // sign in again for a scope that would not let them in.
    if (this.#allow !== undefined && !admitsToken(this.#allow, payload))
      return { ok: false, status: 403 };

    const granted = withImplied(scopesOf(payload), this.#implied);
    if (!this.#scopes.every((scope) => granted.has(scope)))
      return this.#refuse(
        403,
        "insufficient_scope",
        "the token does not carry a required scope",
      );

    // Exactly as the authorization server signed it. It selects the
    // caller's upstream credential, so two subjects that only look alike
    // must stay two; it is cleaned where it is written to the log.
    const subject =
      typeof payload.sub === "string" && payload.sub !== ""
        ? payload.sub
        : undefined;
    // Decided here, where the scopes are known; used only if the request
    // turns out to call a write tool. The challenge names everything such a
    // call needs, so a client that asks for exactly these scopes gets a
    // token that also passes the check above.
    const mayWrite = this.#writeScopes.every((scope) => granted.has(scope));
    return {
      ok: true,
      token,
      ...(subject !== undefined && { subject }),
      ...(!mayWrite && {
        writeChallenge: this.#challenge(
          this.#allScopes,
          "insufficient_scope",
          "the token does not carry a scope required for write operations",
        ),
      }),
    };
  }

  /** The key for a token, after one download when the key id is new. */
  readonly #getKey: JWTVerifyGetKey = async (header, token) => {
    const keys = this.#keys as JWTVerifyGetKey;
    try {
      return await keys(header, token);
    } catch (error) {
      if (!(error instanceof errors.JWKSNoMatchingKey)) throw error;
      if (!(await this.#refresh())) throw error;
      return (this.#keys as JWTVerifyGetKey)(header, token);
    }
  };

  /**
   * Download the keys again. Resolves to false when it was not done: the
   * last attempt was too recent, or the download failed. Concurrent callers
   * share one download.
   */
  #refresh(): Promise<boolean> {
    if (this.#refreshing !== undefined) return this.#refreshing;
    if (this.#now() - this.#lastAttemptAt < this.#minKeyRefreshMs)
      return Promise.resolve(false);
    this.#lastAttemptAt = this.#now();
    this.#refreshing = this.#loadKeys()
      .then(
        () => {
          if (this.#waitingFor !== undefined)
            this.#notify(
              `the keys of ${this.#issuer} are loaded; its access tokens are accepted now`,
            );
          this.#waitingFor = undefined;
          return true;
        },
        (error: unknown) => {
          const reason =
            error instanceof InboundAuthError
              ? error.message
              : "unexpected error";
          if (this.#waitingFor !== undefined && this.#waitingFor !== reason) {
            this.#waitingFor = reason;
            this.#notify(`access tokens are still refused: ${reason}`);
          }
          return false;
        },
      )
      .finally(() => {
        this.#refreshing = undefined;
      });
    return this.#refreshing;
  }

  async #loadKeys(): Promise<void> {
    const url = (this.#jwksUrl ??= await this.#discover());
    const document = await this.#getJson(url);
    try {
      this.#keys = createLocalJWKSet(document as unknown as JSONWebKeySet);
    } catch {
      throw new InboundAuthError(
        `server.auth: ${display(url)} is not a JSON Web Key Set`,
      );
    }
    this.#keysLoadedAt = this.#now();
  }

  /** The issuer's `jwks_uri`, from the first metadata document that names it. */
  async #discover(): Promise<URL> {
    const issuer = new URL(this.#issuer);
    const path = issuer.pathname.replace(/\/+$/, "");
    // RFC 8414 first, then OpenID Connect Discovery: the order the MCP
    // specification gives to clients.
    const candidates = [
      `${issuer.origin}/.well-known/oauth-authorization-server${path}`,
      ...(path === ""
        ? []
        : [`${issuer.origin}/.well-known/openid-configuration${path}`]),
      `${issuer.origin}${path}/.well-known/openid-configuration`,
    ];
    let reason = "";
    // Whether waiting may help: an address did not answer, and none of the
    // others gave metadata that is wrong.
    let unavailable = false;
    let wrong = false;
    for (const candidate of candidates) {
      const url = new URL(candidate);
      let document: Record<string, unknown>;
      try {
        document = await this.#getJson(url);
      } catch (error) {
        if (!(error instanceof InboundAuthError)) throw error;
        // Said in place of another address's "not found".
        if (error instanceof IssuerUnavailableError && !unavailable && !wrong) {
          unavailable = true;
          reason = error.message;
        }
        reason ||= error.message;
        continue;
      }
      if (document["issuer"] !== this.#issuer) {
        wrong = true;
        const named = sanitizeLine(document["issuer"], 200);
        // This is the answer the operator needs, so it replaces "not found".
        reason =
          `server.auth: ${display(url)} names the issuer ` +
          `${named === undefined ? "(none)" : quote(named)}; ` +
          "server.auth.issuer must be that value exactly, including a trailing slash";
        continue;
      }
      const jwksUri = document["jwks_uri"];
      if (typeof jwksUri !== "string") {
        wrong = true;
        reason = `server.auth: ${display(url)} has no jwks_uri`;
        continue;
      }
      const jwksUrl = parseUrl(jwksUri, "the issuer's jwks_uri");
      this.#checkUrl(jwksUrl, "the issuer's jwks_uri");
      return jwksUrl;
    }
    const message = `cannot read the authorization server's metadata: ${reason.replace(/^server\.auth: /, "")}`;
    throw unavailable && !wrong
      ? new IssuerUnavailableError(message)
      : new InboundAuthError(message);
  }

  /** One bounded GET that must answer 200 with a JSON object. */
  async #getJson(url: URL): Promise<Record<string, unknown>> {
    this.#checkUrl(url, display(url));
    const fail = (why: string, Kind = InboundAuthError) =>
      new Kind(`server.auth: ${display(url)}: ${why}`);
    let response;
    try {
      response = await this.#client.send({
        method: "GET",
        url,
        headers: {
          accept: "application/json",
          // node:http does not decompress, and the size limit is on the bytes read.
          "accept-encoding": "identity",
          "user-agent": `instant-mcp/${readVersion()}`,
        },
        timeoutMs: this.#fetchTimeoutMs,
        maxResponseBytes: MAX_AUTH_DOCUMENT_BYTES,
      });
    } catch (error) {
      if (!(error instanceof HttpClientError)) throw error;
      throw fail(
        error.code === "blocked-destination"
          ? "the address is private, loopback, link-local, or reserved; " +
              "set server.auth.allowPrivateNetwork to allow it"
          : error.message,
        error.code === "blocked-destination"
          ? InboundAuthError
          : IssuerUnavailableError,
      );
    }
    // Redirects are not followed: the keys come from where the issuer says.
    if (response.status !== 200)
      throw fail(
        `answered HTTP ${response.status}`,
        response.status >= 500 || response.status === 429
          ? IssuerUnavailableError
          : InboundAuthError,
      );
    if (response.truncated)
      throw fail(`is larger than ${MAX_AUTH_DOCUMENT_BYTES} bytes`);
    let document: unknown;
    try {
      document = JSON.parse(new TextDecoder().decode(response.body));
    } catch {
      throw fail("is not JSON");
    }
    if (
      typeof document !== "object" ||
      document === null ||
      Array.isArray(document)
    )
      throw fail("is not a JSON object");
    return document as Record<string, unknown>;
  }

  #checkUrl(url: URL, what: string): void {
    if (url.username !== "" || url.password !== "")
      throw new InboundAuthError(
        `server.auth: ${what} must not contain credentials`,
      );
    if (
      url.protocol !== "https:" &&
      !(url.protocol === "http:" && this.#allowPrivateNetwork)
    )
      throw new InboundAuthError(
        `server.auth: ${what} must use https; plain http is accepted only ` +
          "with server.auth.allowPrivateNetwork",
      );
  }

  /** RFC 6750 section 3, with `resource_metadata` from RFC 9728 section 5.1. */
  #refuse(
    status: 401 | 403,
    error?: "invalid_token" | "insufficient_scope",
    description?: string,
  ): AuthDecision {
    return {
      ok: false,
      status,
      challenge: this.#challenge(this.#scopes, error, description),
    };
  }

  #challenge(
    scopes: readonly string[],
    error?: "invalid_token" | "insufficient_scope",
    description?: string,
  ): string {
    const parts: string[] = [];
    if (error !== undefined) parts.push(`error="${error}"`);
    if (description !== undefined)
      parts.push(`error_description="${description}"`);
    // Scope names and the URL cannot contain a quote or a backslash.
    if (scopes.length > 0) parts.push(`scope="${scopes.join(" ")}"`);
    parts.push(`resource_metadata="${this.#metadataUrl}"`);
    return `Bearer ${parts.join(", ")}`;
  }
}

function parseUrl(value: string, what: string): URL {
  try {
    return new URL(value);
  } catch {
    throw new InboundAuthError(`${what} must be an absolute https URL`);
  }
}

/** `origin + path`, for messages. */
function display(url: URL): string {
  return `${url.origin}${url.pathname}`;
}

/**
 * Why a token was refused, for `error_description`. Fixed text: nothing from
 * the token is repeated. The signature is checked before the claims, so the
 * claim messages are only ever given for a token the issuer signed.
 */
function describe(error: unknown): string {
  if (error instanceof errors.JWTExpired) return "the token has expired";
  if (error instanceof errors.JWTClaimValidationFailed) {
    if (error.claim === "iss") return "the token is from another issuer";
    if (error.claim === "aud")
      return "the token was not issued for this server";
    if (error.claim === "nbf") return "the token is not valid yet";
    return "the token is not valid";
  }
  if (error instanceof errors.JOSEAlgNotAllowed)
    return "the token's signing algorithm is not accepted";
  if (error instanceof errors.JWSSignatureVerificationFailed)
    return "the token's signature is not valid";
  if (
    error instanceof errors.JWKSNoMatchingKey ||
    error instanceof errors.JWKSMultipleMatchingKeys
  )
    return "the token was not signed with a key of the issuer";
  return "the token is not valid";
}

/**
 * The scopes a token carries, with every scope those imply, however many
 * steps away. Each scope is expanded once, so a ring in the hierarchy ends.
 */
function withImplied(
  granted: Set<string>,
  implied: ReadonlyMap<string, readonly string[]>,
): ReadonlySet<string> {
  if (implied.size === 0) return granted;
  const pending = [...granted];
  for (let scope = pending.pop(); scope !== undefined; scope = pending.pop()) {
    for (const narrower of implied.get(scope) ?? []) {
      if (granted.has(narrower)) continue;
      granted.add(narrower);
      pending.push(narrower);
    }
  }
  return granted;
}

/** `scope` (RFC 9068: space-separated) or `scp` (a list, or space-separated). */
function scopesOf(payload: JWTPayload): Set<string> {
  const out = new Set<string>();
  for (const claim of [payload["scope"], payload["scp"]]) {
    const values = typeof claim === "string" ? claim.split(" ") : claim;
    if (!Array.isArray(values)) continue;
    for (const value of values)
      if (typeof value === "string" && value !== "") out.add(value);
  }
  return out;
}
