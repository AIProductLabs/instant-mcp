/**
 * Instant MCP as the one pre-registered OAuth client of the upstream
 * provider, in `server.auth.type: upstream`: the address a person is sent to
 * in order to sign in, the exchange of the code they come back with, who
 * they are, the renewal of their token and its revocation. See
 * specs/184-upstream-client and specs/136-per-person-upstream.
 *
 * Every request goes through an {@link HttpClient}, so that the address
 * guard is the tested one, and to a URL that is fixed by the configuration
 * or by the issuer's discovery document. No redirect is followed. Nothing
 * the provider answers leaves this module except tokens, the claims of an
 * identity, a status code, and an error code of a few plain letters.
 */
import {
  createHash,
  randomBytes,
  timingSafeEqual,
  type BinaryLike,
} from "node:crypto";
import {
  createLocalJWKSet,
  errors,
  jwtVerify,
  type JSONWebKeySet,
  type JWTPayload,
  type JWTVerifyGetKey,
} from "jose";
import { readVersion } from "../cli/version.js";
import type { UpstreamProvider } from "../config/index.js";
import { statedLifetimeMs } from "../executor/credential.js";
import { NodeHttpClient } from "../executor/node-http-client.js";
import {
  HttpClientError,
  type HttpClient,
  type HttpClientErrorCode,
  type HttpResponse,
} from "../executor/types.js";

type Env = Readonly<Record<string, string | undefined>>;

/** Where the upstream provider sends the person back to, under the origin of `publicUrl`. */
export const UPSTREAM_CALLBACK_PATH = "/oauth/callback";

/**
 * Signature algorithms an ID token may use. All are asymmetric: the key
 * that checks a token cannot make one. `none` and the HMAC family are not
 * here. The same list as for access tokens in `oauth` mode.
 */
export const ID_TOKEN_ALGORITHMS: readonly string[] = [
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

/** A token response and an identity are small JSON objects. */
const MAX_ANSWER_BYTES = 64 * 1024;
/** A discovery document or a key set. */
const MAX_DOCUMENT_BYTES = 512 * 1024;
const MAX_TOKEN_LENGTH = 16 * 1024;
/** Visible ASCII: what can be sent in an Authorization header. */
const TOKEN_CHARS = /^[\x21-\x7e]+$/;
/** An OAuth error code (RFC 6749, 5.2), as far as it is passed on. */
const ERROR_CODE = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_SUBJECT_LENGTH = 512;
const MAX_CLAIMS = 200;
const MAX_CLAIM_LENGTH = 2048;
const MAX_SCOPES = 200;

const DEFAULT_TIMEOUT_MS = 10_000;
/** A discovery document is read again after this long. */
const DISCOVERY_MAX_AGE_MS = 60 * 60_000;
/** Shortest time between two requests for a document that failed, or for the keys. */
const MIN_REFETCH_MS = 30_000;
/** Keys older than this are downloaded again before the next ID token is checked. */
const KEYS_MAX_AGE_MS = 15 * 60_000;
/** Allowed difference between this clock and the provider's, for an ID token. */
const CLOCK_TOLERANCE_SECONDS = 30;

/** Which request, or which check, did not succeed. */
export type UpstreamStep =
  "discovery" | "keys" | "callback" | "token" | "identity" | "revocation";

/**
 * Why the upstream provider gave nothing. A closed set, as
 * `CredentialUnavailable` is: nothing the provider wrote is in it except a
 * status code and an error code that is checked to be a short plain word.
 */
export type UpstreamProblem = { readonly step: UpstreamStep } & (
  | {
      /** The variable with the client secret has no value. */
      readonly problem: "secret-unset";
      readonly env: string;
    }
  | { readonly problem: "unreachable"; readonly code: HttpClientErrorCode }
  | { readonly problem: "status"; readonly status: number }
  /** The answer is not what the step must return. */
  | { readonly problem: "invalid-response" }
  | {
      /**
       * The provider answered with an OAuth error. `error` is its code
       * (`invalid_grant`, `access_denied`), or undefined when it is not a
       * short plain word. Never its description.
       */
      readonly problem: "refused";
      readonly error?: string;
      readonly status?: number;
    }
  | {
      /** A value does not agree with the one it must equal. */
      readonly problem: "mismatch";
      readonly what: "state" | "issuer" | "nonce";
    }
  /** The ID token is absent or does not verify. */
  | { readonly problem: "id-token" }
  /** The identity has no usable value for the claim that is the subject. */
  | { readonly problem: "no-subject" }
  /** The configuration names no such endpoint. */
  | { readonly problem: "not-configured" }
);

/** A value an identity carries that `allow.claims` can be compared with. */
export type IdentityClaim = string | number | boolean;

/** What the provider issued for one person. */
export interface UpstreamTokens {
  readonly accessToken: string;
  /** Absent when the answer had none. On a renewal: keep the one in use. */
  readonly refreshToken?: string;
  /**
   * When the request for the tokens was sent. Their life is counted from
   * here, not from when the answer arrived, so that a slow answer never
   * lets a token be sent after it expired.
   */
  readonly obtainedAt: number;
  /** Absent when the provider stated no `expires_in`. */
  readonly expiresAt?: number;
  /** The scopes the answer named. Absent when it named none. */
  readonly scopes?: readonly string[];
}

/** What a sign-in that was begun must be completed with. Kept server-side. */
export interface SignInStart {
  /** Where the person's browser is sent. */
  readonly url: string;
  /** 256 random bits. The callback must carry it. */
  readonly state: string;
  /** Sent to the token endpoint with the code (PKCE). */
  readonly codeVerifier: string;
  /** With an ID token: the value it must carry. */
  readonly nonce?: string;
}

/** A person who signed in at the provider. */
export interface SignedIn {
  /** The provider's stable id for the account, as a string. */
  readonly subject: string;
  /** The scalar members of the identity, for `allow.claims`. */
  readonly claims: Readonly<Record<string, IdentityClaim>>;
  readonly tokens: UpstreamTokens;
}

/**
 * The provider, and this client's registration there. Per-person sign-in
 * always has a secret and an identity ({@link UpstreamProvider}); one
 * account's sign-in may have neither, and needs no authorization endpoint
 * when nobody signs in here (specs/316-account-refresh-token).
 */
export interface OAuthProvider extends Omit<
  UpstreamProvider,
  "clientSecretEnv" | "identity"
> {
  /** Absent: a client that was registered without a secret. */
  readonly clientSecretEnv?: string;
  /**
   * How the secret is sent. Absent: as the discovery document says, and in
   * the body when the endpoints are written out.
   */
  readonly clientAuthentication?: "basic" | "body";
  /** Absent: nobody's identity is read, and {@link UpstreamClient.exchange} finishes a sign-in. */
  readonly identity?: UpstreamProvider["identity"];
}

/** What an {@link UpstreamClient} is configured with. */
export interface UpstreamClientConfig {
  readonly provider: OAuthProvider;
  /** Allow plain http, and a provider on a private or loopback address. */
  readonly allowPrivateNetwork: boolean;
  /** This server's URL. The redirect URI is {@link UPSTREAM_CALLBACK_PATH} at its origin. */
  readonly publicUrl?: string;
  /** The redirect URI itself, in place of one made from `publicUrl`. */
  readonly redirectUri?: string;
}

export interface UpstreamClientOptions {
  /** Default: {@link NodeHttpClient} honoring `allowPrivateNetwork`. */
  readonly httpClient?: HttpClient;
  /** Default: the clock. */
  readonly now?: () => number;
  /** Time limit of one request to the provider. Default 10 seconds. */
  readonly timeoutMs?: number;
}

interface Endpoints {
  /** Absent when the configuration names none: nobody signs in here. */
  readonly authorization?: URL;
  readonly token: URL;
  /** Only from a discovery document. */
  readonly jwks?: URL;
  /** How the client secret is sent to the token endpoint. */
  readonly secretIn: "basic" | "body";
  /** The provider says it sends `iss` with every authorization response. */
  readonly issRequired: boolean;
}

type Failed<S extends UpstreamStep = UpstreamStep> = UpstreamProblem & {
  readonly step: S;
};

/** A JSON object a provider sent, kept apart from what is said about it. */
interface Answered {
  readonly json: Record<string, unknown>;
}

/**
 * Only for a value made in this module. What a provider sent is never told
 * apart by a member it could name itself: it is handed on inside
 * {@link Answered}.
 */
function isProblem(value: object): value is UpstreamProblem {
  return "problem" in value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An own member of a parsed JSON object. */
function own(object: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

function random(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}

function sha256(value: BinaryLike): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Compared through their digests, so the time taken says nothing about where they differ. */
function sameText(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

/** A value as `application/x-www-form-urlencoded` writes it (RFC 6749, appendix B). */
function formEncode(value: string): string {
  return new URLSearchParams({ v: value }).toString().slice(2);
}

function isToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_TOKEN_LENGTH &&
    TOKEN_CHARS.test(value)
  );
}

function errorCode(value: unknown): string | undefined {
  return typeof value === "string" && ERROR_CODE.test(value)
    ? value
    : undefined;
}

function parseJsonObject(
  response: HttpResponse,
): Record<string, unknown> | undefined {
  if (response.truncated) return undefined;
  let answer: unknown;
  try {
    answer = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(response.body),
    );
  } catch {
    return undefined;
  }
  return isObject(answer) ? answer : undefined;
}

/**
 * The scopes a token response names. RFC 6749 separates them with spaces;
 * GitHub separates them with commas.
 */
function scopesOf(value: unknown): readonly string[] | undefined {
  if (typeof value !== "string" || value.length > MAX_TOKEN_LENGTH)
    return undefined;
  const scopes = [...new Set(value.split(/[\s,]+/).filter((s) => s !== ""))];
  return scopes.length > MAX_SCOPES ? undefined : scopes;
}

/**
 * The scalar members of an identity. No prototype, so that a claim named
 * like an object member finds nothing but itself.
 */
function claimsOf(
  identity: Record<string, unknown>,
): Record<string, IdentityClaim> {
  const claims = Object.create(null) as Record<string, IdentityClaim>;
  let kept = 0;
  for (const [name, value] of Object.entries(identity)) {
    if (kept >= MAX_CLAIMS) break;
    if (name === "__proto__" || name.length > MAX_CLAIM_LENGTH) continue;
    if (
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value)) ||
      (typeof value === "string" && value.length <= MAX_CLAIM_LENGTH)
    ) {
      claims[name] = value;
      kept += 1;
    }
  }
  return claims;
}

/**
 * The subject: the claim's value as a string. A string is taken as it is
 * and a whole number in digits (GitHub's `id`). Anything else is not a
 * stable id.
 */
function subjectOf(value: unknown): string | undefined {
  const subject =
    typeof value === "number" && Number.isSafeInteger(value)
      ? String(value)
      : value;
  return typeof subject === "string" &&
    subject !== "" &&
    subject.length <= MAX_SUBJECT_LENGTH &&
    Buffer.from(subject, "utf8").toString("utf8") === subject
    ? subject
    : undefined;
}

/**
 * The OAuth client of the upstream provider.
 *
 * A sign-in has two halves. {@link begin} makes the address the person is
 * sent to, with a new `state`, a PKCE challenge and, for an ID token, a
 * nonce. {@link complete} takes the query the provider sent the person back
 * with and what `begin` returned, and gives the person's tokens and
 * identity. Keeping what `begin` returned, tying it to the person's browser
 * and using it once are the caller's part (specs/136, D-08).
 *
 * The client secret is read from the environment at each request and sent
 * to the token and revocation endpoints only.
 */
export class UpstreamClient {
  /** The redirect URI registered at the provider. Undefined: nobody signs in here. */
  readonly redirectUri: string | undefined;
  readonly #provider: OAuthProvider;
  readonly #env: Env;
  readonly #allowPrivateNetwork: boolean;
  readonly #httpClient: HttpClient;
  readonly #now: () => number;
  readonly #timeoutMs: number;
  readonly #userAgent = `instant-mcp/${readVersion()}`;

  #endpoints: { readonly value: Endpoints; readonly at: number } | undefined;
  #discovering: Promise<Endpoints | Failed> | undefined;
  #discoveryFailed: { readonly at: number; readonly why: Failed } | undefined;
  #keys: JWTVerifyGetKey | undefined;
  #keysAskedAt = Number.NEGATIVE_INFINITY;
  #keysLoadedAt = 0;
  #loadingKeys: Promise<boolean> | undefined;

  constructor(
    auth: UpstreamClientConfig,
    env: Env = process.env,
    options: UpstreamClientOptions = {},
  ) {
    this.#provider = auth.provider;
    this.#env = env;
    this.#allowPrivateNetwork = auth.allowPrivateNetwork;
    this.#httpClient =
      options.httpClient ??
      new NodeHttpClient({ allowPrivateNetwork: auth.allowPrivateNetwork });
    this.#now = options.now ?? (() => Date.now());
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.redirectUri =
      auth.redirectUri ??
      (auth.publicUrl === undefined
        ? undefined
        : `${new URL(auth.publicUrl).origin}${UPSTREAM_CALLBACK_PATH}`);
  }

  /** Whether a removed person's tokens can be revoked at the provider. */
  get canRevoke(): boolean {
    return this.#provider.revocationEndpoint !== undefined;
  }

  /** The client secret as the environment has it now, to redact. */
  secrets(): readonly string[] {
    const { secret } = this.#secret();
    return secret === undefined ? [] : [secret];
  }

  /**
   * The address to send the person to, and what {@link complete} needs
   * afterwards. PKCE with `S256` is always used: a provider that does not
   * know the parameters ignores them (RFC 6749, 3.1).
   */
  async begin(): Promise<SignInStart | UpstreamProblem> {
    const endpoints = await this.#discover();
    if (isProblem(endpoints)) return endpoints;
    if (endpoints.authorization === undefined || this.redirectUri === undefined)
      return { step: "callback", problem: "not-configured" };
    const state = random(32);
    const codeVerifier = random(32);
    const nonce =
      this.#provider.identity?.idToken === true ? random(32) : undefined;
    const url = new URL(endpoints.authorization);
    for (const [name, value] of Object.entries(
      this.#provider.authorizationParams,
    ))
      url.searchParams.set(name, value);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", this.#provider.clientId);
    url.searchParams.set("redirect_uri", this.redirectUri);
    // Also what is left out wins over a query the configured endpoint has.
    if (this.#provider.scopes.length > 0)
      url.searchParams.set("scope", this.#provider.scopes.join(" "));
    else url.searchParams.delete("scope");
    url.searchParams.set("state", state);
    url.searchParams.set(
      "code_challenge",
      sha256(codeVerifier).toString("base64url"),
    );
    url.searchParams.set("code_challenge_method", "S256");
    if (nonce !== undefined) url.searchParams.set("nonce", nonce);
    else url.searchParams.delete("nonce");
    return {
      url: url.toString(),
      state,
      codeVerifier,
      ...(nonce !== undefined && { nonce }),
    };
  }

  /**
   * Finishes a sign-in: `callback` is the query of the request the provider
   * sent the person back with, `started` what {@link begin} returned for
   * it. In this order: the `state` must be the one sent; an `iss` must name
   * the configured issuer, and must be there when the provider says it
   * sends one (RFC 9207); an error is passed on by its code; then the code
   * is exchanged, with the PKCE verifier, and the identity is read.
   */
  async complete(
    callback: URLSearchParams,
    started: Pick<SignInStart, "state" | "codeVerifier" | "nonce">,
  ): Promise<SignedIn | UpstreamProblem> {
    const { identity: configured } = this.#provider;
    // Before the code is used: it works once.
    if (configured === undefined)
      return { step: "identity", problem: "not-configured" };
    const answer = await this.#exchange(callback, started);
    if (isProblem(answer)) return answer;
    const identity = await this.#identity(
      configured,
      answer.endpoints,
      answer.tokens,
      answer.idToken,
      started.nonce,
    );
    if (isProblem(identity)) return identity;
    const subject = subjectOf(own(identity.json, configured.subject));
    if (subject === undefined)
      return { step: "identity", problem: "no-subject" };
    return { subject, claims: claimsOf(identity.json), tokens: answer.tokens };
  }

  /**
   * As {@link complete}, without asking who signed in: for a provider whose
   * configuration names no `identity`.
   */
  async exchange(
    callback: URLSearchParams,
    started: Pick<SignInStart, "state" | "codeVerifier">,
  ): Promise<UpstreamTokens | UpstreamProblem> {
    const answer = await this.#exchange(callback, started);
    return isProblem(answer) ? answer : answer.tokens;
  }

  /** Checks the answer to a sign-in and exchanges its code. */
  async #exchange(
    callback: URLSearchParams,
    started: Pick<SignInStart, "state" | "codeVerifier">,
  ): Promise<
    | {
        readonly endpoints: Endpoints;
        readonly tokens: UpstreamTokens;
        readonly idToken?: string;
      }
    | UpstreamProblem
  > {
    const step = "callback" as const;
    const state = callback.get("state");
    if (state === null || !sameText(state, started.state))
      return { step, problem: "mismatch", what: "state" };
    const endpoints = await this.#discover();
    if (isProblem(endpoints)) return endpoints;
    const iss = callback.get("iss");
    const issuer = this.#provider.issuer;
    if (
      iss === null
        ? endpoints.issRequired
        : issuer !== undefined && iss !== issuer
    )
      return { step, problem: "mismatch", what: "issuer" };
    const refused = callback.get("error");
    if (refused !== null) {
      const error = errorCode(refused);
      return {
        step,
        problem: "refused",
        ...(error !== undefined && { error }),
      };
    }
    const code = callback.get("code");
    if (code === null || code === "" || code.length > MAX_TOKEN_LENGTH)
      return { step, problem: "invalid-response" };
    if (this.redirectUri === undefined)
      return { step, problem: "not-configured" };

    const answer = await this.#token(endpoints, {
      grant_type: "authorization_code",
      code,
      redirect_uri: this.redirectUri,
      code_verifier: started.codeVerifier,
    });
    return isProblem(answer) ? answer : { endpoints, ...answer };
  }

  /**
   * New tokens for a refresh token. An answer without a refresh token
   * means the one presented stays in use (Google); one with a refresh
   * token means the presented one has ended (GitHub).
   */
  async refresh(
    refreshToken: string,
  ): Promise<UpstreamTokens | UpstreamProblem> {
    const endpoints = await this.#discover();
    if (isProblem(endpoints)) return endpoints;
    const answer = await this.#token(endpoints, {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });
    return isProblem(answer) ? answer : answer.tokens;
  }

  /**
   * Revokes a token at `provider.revocationEndpoint` (RFC 7009). The
   * provider answers 200 also for a token it does not know.
   */
  async revoke(
    token: string,
    hint: "access_token" | "refresh_token",
  ): Promise<true | UpstreamProblem> {
    const step = "revocation" as const;
    const endpoint = this.#provider.revocationEndpoint;
    if (endpoint === undefined) return { step, problem: "not-configured" };
    // The secret goes in the body unless the configuration says otherwise,
    // as it does for a provider whose endpoints are written out: a
    // discovery document rarely says how this endpoint takes it. Not run
    // against a real provider yet (#186).
    const client = this.#authentication("body");
    if ("unset" in client)
      return { step, problem: "secret-unset", env: client.unset };
    const response = await this.#post(
      step,
      new URL(endpoint),
      { token, token_type_hint: hint, ...client.form },
      client.headers,
    );
    if ("problem" in response) return response;
    if (response.status === 200) return true;
    const error = errorCode(own(parseJsonObject(response) ?? {}, "error"));
    return error === undefined
      ? { step, problem: "status", status: response.status }
      : { step, problem: "refused", error, status: response.status };
  }

  /** The secret, or the variable that should hold it. Neither: the client has none. */
  #secret(): { readonly secret?: string; readonly unset?: string } {
    const name = this.#provider.clientSecretEnv;
    if (name === undefined) return {};
    // Own keys only, as the config loader reads the environment.
    const value = Object.hasOwn(this.#env, name) ? this.#env[name] : undefined;
    return typeof value === "string" && value !== ""
      ? { secret: value }
      : { unset: name };
  }

  /**
   * How a request says which client sends it: the id and the secret, in the
   * body or as HTTP Basic, or the id alone in the body for a client without
   * a secret (RFC 6749, 2.3.1 and 3.2.1).
   */
  #authentication(otherwise: "basic" | "body"):
    | {
        readonly form: Readonly<Record<string, string>>;
        readonly headers: Readonly<Record<string, string>>;
      }
    | { readonly unset: string } {
    const { secret, unset } = this.#secret();
    if (unset !== undefined) return { unset };
    const { clientId, clientAuthentication } = this.#provider;
    if (secret === undefined)
      return { form: { client_id: clientId }, headers: {} };
    if ((clientAuthentication ?? otherwise) === "body")
      return {
        form: { client_id: clientId, client_secret: secret },
        headers: {},
      };
    const basic = `${formEncode(clientId)}:${formEncode(secret)}`;
    return {
      form: {},
      headers: {
        authorization: `Basic ${Buffer.from(basic).toString("base64")}`,
      },
    };
  }

  /** A URL the provider is asked at: https, unless the operator allowed otherwise. */
  #endpointUrl(value: unknown): URL | undefined {
    if (typeof value !== "string") return undefined;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return undefined;
    }
    if (url.username !== "" || url.password !== "") return undefined;
    return url.protocol === "https:" ||
      (url.protocol === "http:" && this.#allowPrivateNetwork)
      ? url
      : undefined;
  }

  /**
   * The provider's endpoints: written out in the configuration, or read
   * from the issuer's OpenID Connect discovery document, which must name
   * the configured issuer exactly. The document is read again after an
   * hour; when that fails the endpoints already known stay in use.
   */
  #discover(): Promise<Endpoints | Failed> {
    const step = "discovery" as const;
    const provider = this.#provider;
    if (provider.issuer === undefined) {
      const authorization = this.#endpointUrl(provider.authorizationEndpoint);
      const token = this.#endpointUrl(provider.tokenEndpoint);
      // The loader checked both; this is for a caller that built its own.
      return Promise.resolve(
        token === undefined ||
          (authorization === undefined &&
            provider.authorizationEndpoint !== undefined)
          ? { step, problem: "not-configured" }
          : {
              ...(authorization !== undefined && { authorization }),
              token,
              secretIn: "body",
              issRequired: false,
            },
      );
    }
    const known = this.#endpoints;
    if (known !== undefined && this.#now() - known.at < DISCOVERY_MAX_AGE_MS)
      return Promise.resolve(known.value);
    if (this.#discovering !== undefined) return this.#discovering;
    const failed = this.#discoveryFailed;
    if (failed !== undefined && this.#now() - failed.at < MIN_REFETCH_MS)
      return Promise.resolve(known?.value ?? failed.why);
    const issuer = provider.issuer;
    this.#discovering = this.#readDiscovery(issuer)
      .then((found) => {
        if (isProblem(found)) {
          this.#discoveryFailed = { at: this.#now(), why: found };
          return known?.value ?? found;
        }
        this.#discoveryFailed = undefined;
        this.#endpoints = { value: found, at: this.#now() };
        return found;
      })
      .finally(() => {
        this.#discovering = undefined;
      });
    return this.#discovering;
  }

  async #readDiscovery(issuer: string): Promise<Endpoints | Failed> {
    const step = "discovery" as const;
    const bad: Failed = { step, problem: "invalid-response" };
    // OpenID Connect Discovery, 4.1: the path is appended to the issuer.
    const url = this.#endpointUrl(
      `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`,
    );
    if (url === undefined) return { step, problem: "not-configured" };
    const read = await this.#getJson(step, url, MAX_DOCUMENT_BYTES);
    if (isProblem(read)) return read;
    const document = read.json;
    // A document that names another issuer is another provider's.
    if (own(document, "issuer") !== issuer) return bad;
    const authorization = this.#endpointUrl(
      own(document, "authorization_endpoint"),
    );
    const token = this.#endpointUrl(own(document, "token_endpoint"));
    if (authorization === undefined || token === undefined) return bad;
    const jwksUri = own(document, "jwks_uri");
    const jwks = jwksUri === undefined ? undefined : this.#endpointUrl(jwksUri);
    if (jwksUri !== undefined && jwks === undefined) return bad;
    const methods = own(document, "token_endpoint_auth_methods_supported");
    // The default of OpenID Connect Discovery is client_secret_basic.
    const secretIn =
      Array.isArray(methods) &&
      !methods.includes("client_secret_basic") &&
      methods.includes("client_secret_post")
        ? "body"
        : "basic";
    return {
      authorization,
      token,
      ...(jwks !== undefined && { jwks }),
      secretIn,
      issRequired:
        own(document, "authorization_response_iss_parameter_supported") ===
        true,
    };
  }

  /** One request to the token endpoint, and what it answered. */
  async #token(
    endpoints: Endpoints,
    form: Readonly<Record<string, string>>,
  ): Promise<
    | { readonly tokens: UpstreamTokens; readonly idToken?: string }
    | Failed<"token">
  > {
    const step = "token" as const;
    const bad: Failed<"token"> = { step, problem: "invalid-response" };
    const client = this.#authentication(endpoints.secretIn);
    if ("unset" in client)
      return { step, problem: "secret-unset", env: client.unset };
    const askedAt = this.#now();
    const response = await this.#post(
      step,
      endpoints.token,
      { ...form, ...client.form },
      client.headers,
    );
    if ("problem" in response) return response;
    const answer = parseJsonObject(response);
    // An error is an error whatever the status: GitHub reports one with 200.
    const refused = answer === undefined ? undefined : own(answer, "error");
    if (refused !== undefined) {
      const error = errorCode(refused);
      return {
        step,
        problem: "refused",
        ...(error !== undefined && { error }),
        status: response.status,
      };
    }
    // A redirect is not followed: the secret goes to the configured URL only.
    if (response.status !== 200)
      return { step, problem: "status", status: response.status };
    if (answer === undefined) return bad;
    const accessToken = own(answer, "access_token");
    const type = own(answer, "token_type");
    const refreshToken = own(answer, "refresh_token");
    const idToken = own(answer, "id_token");
    if (
      !isToken(accessToken) ||
      // Only a bearer token can be sent. Some servers leave the type out.
      (type !== undefined &&
        (typeof type !== "string" || type.toLowerCase() !== "bearer")) ||
      (refreshToken !== undefined && !isToken(refreshToken)) ||
      (idToken !== undefined && !isToken(idToken))
    )
      return bad;
    const lifetimeMs = statedLifetimeMs(own(answer, "expires_in"));
    const scopes = scopesOf(own(answer, "scope"));
    return {
      tokens: {
        accessToken,
        ...(refreshToken !== undefined && { refreshToken }),
        obtainedAt: askedAt,
        ...(lifetimeMs !== undefined && { expiresAt: askedAt + lifetimeMs }),
        ...(scopes !== undefined && { scopes }),
      },
      ...(idToken !== undefined && { idToken }),
    };
  }

  /** Who signed in: the verified ID token, or the configured endpoint's answer. */
  async #identity(
    identity: UpstreamProvider["identity"],
    endpoints: Endpoints,
    tokens: UpstreamTokens,
    idToken: string | undefined,
    nonce: string | undefined,
  ): Promise<Answered | Failed> {
    const step = "identity" as const;
    if (identity.idToken !== true) {
      const url = this.#endpointUrl(identity.endpoint);
      if (url === undefined) return { step, problem: "not-configured" };
      return this.#getJson(step, url, MAX_ANSWER_BYTES, {
        authorization: `Bearer ${tokens.accessToken}`,
      });
    }
    // The loader refuses idToken without an issuer; this is for a caller
    // that built its own.
    const issuer = this.#provider.issuer;
    if (issuer === undefined || endpoints.jwks === undefined)
      return { step: "keys", problem: "not-configured" };
    if (idToken === undefined || nonce === undefined)
      return { step, problem: "id-token" };
    if (this.#keys === undefined) {
      if (!(await this.#loadKeys(endpoints.jwks)))
        return { step: "keys", problem: "invalid-response" };
    } else if (this.#now() - this.#keysLoadedAt >= KEYS_MAX_AGE_MS) {
      // A key the provider has withdrawn must stop being trusted, and one
      // it replaced under the same key id, or without one, is found by no
      // key id. If the download fails, the keys already held stay in use.
      await this.#loadKeys(endpoints.jwks);
    }
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(
        idToken,
        async (header, token) => {
          try {
            return await (this.#keys as JWTVerifyGetKey)(header, token);
          } catch (error) {
            // A key id that is not among the keys: the provider replaced
            // its key. One download, and not for every made-up key id.
            if (!(error instanceof errors.JWKSNoMatchingKey)) throw error;
            if (!(await this.#loadKeys(endpoints.jwks as URL))) throw error;
            return (this.#keys as JWTVerifyGetKey)(header, token);
          }
        },
        {
          issuer,
          audience: this.#provider.clientId,
          algorithms: [...ID_TOKEN_ALGORITHMS],
          requiredClaims: ["exp", "iat"],
          clockTolerance: CLOCK_TOLERANCE_SECONDS,
          currentDate: new Date(this.#now()),
        },
      ));
    } catch {
      return { step, problem: "id-token" };
    }
    // OpenID Connect Core, 3.1.3.7: a token for several audiences names
    // the one it was issued to, and that must be this client.
    const azp = payload["azp"];
    if (
      Array.isArray(payload.aud) && payload.aud.length > 1
        ? azp !== this.#provider.clientId
        : azp !== undefined && azp !== this.#provider.clientId
    )
      return { step, problem: "id-token" };
    const carried = payload["nonce"];
    if (typeof carried !== "string" || !sameText(carried, nonce))
      return { step, problem: "mismatch", what: "nonce" };
    return { json: payload };
  }

  /**
   * Downloads the provider's keys. False when it was not done: the last
   * download was too recent, or it failed. Concurrent callers share one.
   */
  #loadKeys(url: URL): Promise<boolean> {
    if (this.#loadingKeys !== undefined) return this.#loadingKeys;
    if (this.#now() - this.#keysAskedAt < MIN_REFETCH_MS)
      return Promise.resolve(false);
    this.#keysAskedAt = this.#now();
    this.#loadingKeys = this.#getJson("keys", url, MAX_DOCUMENT_BYTES)
      .then((read) => {
        if (isProblem(read)) return false;
        try {
          this.#keys = createLocalJWKSet(read.json as unknown as JSONWebKeySet);
        } catch {
          return false;
        }
        this.#keysLoadedAt = this.#now();
        return true;
      })
      .finally(() => {
        this.#loadingKeys = undefined;
      });
    return this.#loadingKeys;
  }

  async #send<S extends UpstreamStep>(
    step: S,
    request: {
      readonly method: "GET" | "POST";
      readonly url: URL;
      readonly headers: Readonly<Record<string, string>>;
      readonly body?: Uint8Array;
      readonly maxResponseBytes: number;
    },
  ): Promise<HttpResponse | Failed<S>> {
    try {
      // Not tied to one caller's signal: a renewal is shared by the calls
      // that wait for it, and each stops waiting on its own.
      return await this.#httpClient.send({
        ...request,
        headers: {
          "user-agent": this.#userAgent,
          accept: "application/json",
          // node:http does not decompress, and the size limit is on the bytes read.
          "accept-encoding": "identity",
          ...request.headers,
        },
        timeoutMs: this.#timeoutMs,
      });
    } catch (error) {
      return {
        step,
        problem: "unreachable",
        code: error instanceof HttpClientError ? error.code : "network",
      } as Failed<S>;
    }
  }

  #post<S extends UpstreamStep>(
    step: S,
    url: URL,
    form: Readonly<Record<string, string>>,
    headers: Readonly<Record<string, string>> = {},
  ): Promise<HttpResponse | Failed<S>> {
    return this.#send(step, {
      method: "POST",
      url,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        ...headers,
      },
      body: new TextEncoder().encode(new URLSearchParams(form).toString()),
      maxResponseBytes: MAX_ANSWER_BYTES,
    });
  }

  /** One bounded GET that must answer 200 with a JSON object. */
  async #getJson<S extends UpstreamStep>(
    step: S,
    url: URL,
    maxResponseBytes: number,
    headers: Readonly<Record<string, string>> = {},
  ): Promise<Answered | Failed<S>> {
    const response = await this.#send(step, {
      method: "GET",
      url,
      headers,
      maxResponseBytes,
    });
    if ("problem" in response) return response;
    if (response.status !== 200)
      return { step, problem: "status", status: response.status } as Failed<S>;
    const json = parseJsonObject(response);
    return json === undefined
      ? ({ step, problem: "invalid-response" } as Failed<S>)
      : { json };
  }
}

const STEP_NAMES: Readonly<Record<UpstreamStep, string>> = {
  discovery: "discovery document",
  keys: "keys",
  callback: "answer to the sign-in",
  token: "token endpoint",
  identity: "identity endpoint",
  revocation: "revocation endpoint",
};

/**
 * One line about a problem, for the operator. Fixed text plus a name from
 * the configuration, a status code, or the provider's error code: never a
 * token, the secret, or a description the provider wrote.
 */
export function describeUpstreamProblem(
  problem: UpstreamProblem,
  providerName: string,
  /** The settings to name, by the section the provider is configured in. */
  settings = {
    network: "server.auth.allowPrivateNetwork",
    provider: "server.auth.provider",
  },
): string {
  const what = `${providerName}'s ${STEP_NAMES[problem.step]}`;
  switch (problem.problem) {
    case "secret-unset":
      return `the client secret is not available (environment variable ${problem.env} is unset or empty)`;
    case "unreachable":
      return problem.code === "blocked-destination"
        ? `the address of ${what} is private, loopback, link-local, or reserved; set ${settings.network} to allow it`
        : problem.code === "timeout"
          ? `${what} did not answer in time`
          : `${what} could not be reached (${problem.code})`;
    case "status":
      return `${what} answered HTTP ${problem.status}`;
    case "invalid-response":
      return `${what} gave an answer that cannot be used`;
    case "refused": {
      const code = problem.error === undefined ? "" : ` (${problem.error})`;
      return problem.step === "callback"
        ? `${providerName} answered the sign-in with an error${code}`
        : `${what} refused the request${code}`;
    }
    case "mismatch":
      return problem.what === "state"
        ? "the answer to the sign-in does not carry the state that was sent"
        : problem.what === "issuer"
          ? `the answer to the sign-in does not name ${providerName} as its issuer`
          : "the ID token does not carry the nonce that was sent";
    case "id-token":
      return `${providerName} gave no ID token that verifies against its keys, issuer and this client`;
    case "no-subject":
      return `the identity ${providerName} gave has no usable value for the claim named by ${settings.provider}.identity.subject`;
    case "not-configured":
      return `the configuration names no ${STEP_NAMES[problem.step]} for ${providerName}`;
  }
}
