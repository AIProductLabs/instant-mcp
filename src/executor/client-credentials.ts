import {
  OAUTH_JWT_BEARER,
  type HttpSettings,
  type OAuthClientCredentialsRef,
  type OAuthJwtBearerCredentialsRef,
  type SignedTokenRef,
} from "../config/index.js";
import type { Keychain } from "../keychain/index.js";
import { readVersion } from "../cli/version.js";
import { sameCredential, statedLifetimeMs, tokenTimes } from "./credential.js";
import { NodeHttpClient } from "./node-http-client.js";
import { readKeyFrom, signToken } from "./signed-token.js";
import {
  HttpClientError,
  TOKEN_ERROR_CODES,
  type AppliedCredential,
  type CredentialProvider,
  type CredentialUnavailable,
  type HttpClient,
  type RefusedCredentialRequest,
  type TokenEndpointProblem,
} from "./types.js";

type Env = Readonly<Record<string, string | undefined>>;

/** A token response is a small JSON object; anything longer is not one. */
const MAX_TOKEN_RESPONSE_BYTES = 64 * 1024;
const MAX_TOKEN_LENGTH = 16 * 1024;
/** Visible ASCII: what can be sent in an Authorization header. */
const TOKEN_CHARS = /^[\x21-\x7e]+$/;
/** How long a token is used when the answer does not say (`expires_in`). */
const DEFAULT_LIFETIME_MS = 60_000;
/**
 * The shortest time between two token requests that the upstream API or a
 * failing token endpoint can cause. An API that answers 401 to every token,
 * or an endpoint that refuses the client, is then asked at this rate and
 * not once per tool call.
 */
const MIN_REQUEST_INTERVAL_MS = 5_000;

export interface OAuthClientCredentialsOptions {
  /** The limits and the address rule of upstream requests: the token request has the same. */
  readonly http: Pick<HttpSettings, "timeoutMs" | "allowPrivateNetwork">;
  /** Default: {@link NodeHttpClient} honoring `http.allowPrivateNetwork`. */
  readonly httpClient?: HttpClient;
  /** Default: the clock. */
  readonly now?: () => number;
  /** Where a private key named by `jwt.key.keychain` is read from. */
  readonly keychain?: Keychain;
}

/** Who asks for a token, as far as the environment says it. */
interface Client {
  /** Empty with the JWT bearer grant: the signed token names who asks. */
  readonly id: string;
  /** Absent when a signed token stands in for it. */
  readonly secret?: string;
}

/** How one token request says what it asks for, and who asks. */
interface Identified {
  readonly form: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string>>;
}

const CLIENT_CREDENTIALS_GRANT = "client_credentials";
const JWT_BEARER_GRANT = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const JWT_BEARER_ASSERTION =
  "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

interface Token {
  readonly value: string;
  /** The client it was issued to, so a changed variable is not served an old token. */
  readonly client: Client;
  /** What it was asked for with: the client secret, or the key and the signed token. */
  readonly secrets: readonly string[];
  /** When the answer arrived. Its life is counted from when it was asked for. */
  readonly obtainedAt: number;
  /** From here on a new token is asked for. */
  readonly renewAt: number;
  /** From here on the token is not sent. */
  readonly expiresAt: number;
}

type Obtained = Token | Extract<CredentialUnavailable, { unavailable: string }>;

function sameClient(a: Client, b: Client): boolean {
  return a.id === b.id && a.secret === b.secret;
}

/** A value as `application/x-www-form-urlencoded` writes it (RFC 6749, appendix B). */
function formEncode(value: string): string {
  return new URLSearchParams({ v: value }).toString().slice(2);
}

/**
 * An `oauth2-client-credentials` or `oauth2-jwt-bearer` credential: an access
 * token obtained from the token endpoint, sent as a bearer token. What the
 * token request carries differs, and `#identify` makes it; all else is the
 * same for:
 *
 * - client credentials with a secret, in HTTP Basic (RFC 6749, 4.4);
 * - client credentials with a token signed in place of the secret,
 *   `private_key_jwt` (RFC 7523, 2.2);
 * - the JWT bearer grant (RFC 7523, 2.1).
 *
 * A signed token is made for each token request, with the key as it is then.
 * A replaced key is noticed there, and not on every call.
 *
 * The token is kept in memory only, is the same for every caller, and is
 * asked for on first use and again shortly before it expires. Concurrent
 * calls share one token request. Nothing the token endpoint answers leaves
 * this class except the token, a status code, an error code from a fixed
 * list, or a fixed reason.
 */
export class OAuthClientCredentialsProvider implements CredentialProvider {
  readonly #ref: OAuthClientCredentialsRef | OAuthJwtBearerCredentialsRef;
  readonly #env: Env;
  readonly #timeoutMs: number;
  readonly #httpClient: HttpClient;
  readonly #now: () => number;
  readonly #keychain: Keychain | undefined;
  readonly #userAgent = `instant-mcp/${readVersion()}`;
  #token: Token | undefined;
  #pending:
    | {
        readonly client: Client;
        /** Filled as the request is made. */
        readonly secrets: readonly string[];
        readonly answer: Promise<Obtained>;
      }
    | undefined;
  #failed:
    | { readonly at: number; readonly client: Client; readonly why: Obtained }
    | undefined;

  constructor(
    ref: OAuthClientCredentialsRef | OAuthJwtBearerCredentialsRef,
    env: Env,
    options: OAuthClientCredentialsOptions,
  ) {
    this.#ref = ref;
    this.#env = env;
    this.#timeoutMs = options.http.timeoutMs;
    this.#httpClient =
      options.httpClient ??
      new NodeHttpClient({
        allowPrivateNetwork: options.http.allowPrivateNetwork,
      });
    this.#now = options.now ?? Date.now;
    this.#keychain = options.keychain;
  }

  #read(name: string): string | undefined {
    // Own keys only, as the config loader reads the environment.
    const value = Object.hasOwn(this.#env, name) ? this.#env[name] : undefined;
    return typeof value === "string" && value !== "" ? value : undefined;
  }

  #client(): Client | CredentialUnavailable {
    if (this.#ref.type === OAUTH_JWT_BEARER) return { id: "" };
    const id = this.#read(this.#ref.clientIdEnv);
    if (id === undefined)
      return { unavailable: "env-unset", env: this.#ref.clientIdEnv };
    if (this.#ref.jwt !== undefined) return { id };
    const secret = this.#read(this.#ref.clientSecretEnv);
    if (secret === undefined)
      return { unavailable: "env-unset", env: this.#ref.clientSecretEnv };
    return { id, secret };
  }

  async resolve(): Promise<AppliedCredential | CredentialUnavailable> {
    const client = this.#client();
    if ("unavailable" in client) return client;
    const held = this.#token;
    const current =
      held !== undefined && sameClient(held.client, client) ? held : undefined;
    if (current !== undefined && this.#now() < current.renewAt)
      return applied(current);
    const obtained = await this.#obtain(client);
    if (!("unavailable" in obtained)) return applied(obtained);
    // The token being replaced is still good until it expires.
    if (
      current !== undefined &&
      this.#token === current &&
      this.#now() < current.expiresAt
    )
      return applied(current);
    return obtained;
  }

  /**
   * The upstream refused a token. When it is the one held, it is dropped
   * and a new one is asked for, unless it was obtained moments ago: an API
   * that refuses a token that new refuses every token, and asking again
   * would not help. When the token held is another one, the refused token
   * has been replaced already, by a call that was refused first or shortly
   * before it expired, and nothing is asked for.
   *
   * A caller that does not say which token was refused gets the guess that
   * was made before it could: a token obtained moments ago is taken to be
   * the replacement.
   */
  async invalidate(
    context?: Pick<RefusedCredentialRequest, "refused">,
  ): Promise<boolean> {
    const held = this.#token;
    const refused = context?.refused;
    if (this.#pending === undefined && held !== undefined) {
      const isHeld =
        refused === undefined
          ? undefined
          : sameCredential(applied(held), refused);
      if (isHeld === false) return true;
      if (this.#now() - held.obtainedAt < MIN_REQUEST_INTERVAL_MS)
        return isHeld === undefined;
      this.#token = undefined;
    }
    return "headers" in (await this.resolve());
  }

  /**
   * The client secret as the environment has it now, the token that is
   * served, and what each of them was asked for with (the secret, or the
   * private key and the signed token): of the token,
   * for as long as it is served, and of a request that is on its way. When
   * the variable changes during a token request, `resolve()` still answers
   * with the token of the old secret, so that secret is listed with it.
   */
  secrets(): readonly string[] {
    const listed = new Set<string>();
    const ref = this.#ref;
    const secret =
      ref.jwt === undefined ? this.#read(ref.clientSecretEnv) : undefined;
    if (secret !== undefined) listed.add(secret);
    if (this.#token !== undefined) {
      listed.add(this.#token.value);
      for (const secret of this.#token.secrets) listed.add(secret);
    }
    for (const secret of this.#pending?.secrets ?? []) listed.add(secret);
    return [...listed];
  }

  /**
   * One token request at a time: whoever asks for the same client while it
   * runs gets its answer. A caller whose client id or secret differs, because
   * the variables changed meanwhile, waits for it to end and then asks for a
   * token of its own: it is never given the token of another client.
   */
  #obtain(client: Client): Promise<Obtained> {
    const running = this.#pending;
    if (running !== undefined)
      return sameClient(running.client, client)
        ? running.answer
        : running.answer.then(() => this.#obtain(client));
    const failed = this.#failed;
    if (
      failed !== undefined &&
      sameClient(failed.client, client) &&
      this.#now() - failed.at < MIN_REQUEST_INTERVAL_MS
    )
      return Promise.resolve(failed.why);
    const secrets = client.secret === undefined ? [] : [client.secret];
    const answer = this.#request(client, secrets).then((obtained) => {
      this.#pending = undefined;
      if ("unavailable" in obtained) {
        // A key that cannot be read caused no request, so there is nothing
        // to hold back, and the next call finds it once it is there again.
        if (obtained.unavailable === "token-endpoint")
          this.#failed = { at: this.#now(), client, why: obtained };
      } else {
        this.#failed = undefined;
        this.#token = obtained;
      }
      return obtained;
    });
    this.#pending = { client, secrets, answer };
    return answer;
  }

  /**
   * The grant, and what proves who asks. A signed token is new for each
   * request. What must not be shown is added to `secrets`.
   */
  async #identify(
    client: Client,
    secrets: string[],
  ): Promise<Identified | Extract<Obtained, { unavailable: string }>> {
    const ref = this.#ref;
    if (ref.jwt === undefined) {
      const basic = Buffer.from(
        `${formEncode(client.id)}:${formEncode(client.secret ?? "")}`,
      ).toString("base64");
      return {
        form: { grant_type: CLIENT_CREDENTIALS_GRANT },
        headers: { authorization: `Basic ${basic}` },
      };
    }
    const isGrant = ref.type === OAUTH_JWT_BEARER;
    const token: SignedTokenRef = isGrant
      ? ref.jwt
      : { ...ref.jwt, issuer: client.id, subject: client.id };
    const read = await readKeyFrom(token.key, this.#env, this.#keychain);
    if ("unavailable" in read) return read;
    secrets.push(...read.key.secrets);
    let value: string;
    try {
      ({ value } = await signToken(token, read.key, this.#now(), {
        once: true,
      }));
    } catch {
      // The key was checked, so this is not expected. A rejection would
      // leave the request pending for every later call.
      return { unavailable: "not-obtained" };
    }
    secrets.push(value);
    return {
      form: isGrant
        ? { grant_type: JWT_BEARER_GRANT, assertion: value }
        : {
            grant_type: CLIENT_CREDENTIALS_GRANT,
            client_id: client.id,
            client_assertion_type: JWT_BEARER_ASSERTION,
            client_assertion: value,
          },
      headers: {},
    };
  }

  /**
   * Never rejects, and passes on nothing the endpoint said but a status and
   * a listed error code.
   */
  async #request(client: Client, secrets: string[]): Promise<Obtained> {
    const problem = (problem: TokenEndpointProblem): Obtained => ({
      unavailable: "token-endpoint",
      problem,
    });
    const ref = this.#ref;
    const identified = await this.#identify(client, secrets);
    if ("unavailable" in identified) return identified;
    const form = new URLSearchParams(identified.form);
    if (ref.scopes.length > 0) form.set("scope", ref.scopes.join(" "));
    if (ref.type !== OAUTH_JWT_BEARER && ref.audience !== undefined)
      form.set("audience", ref.audience);
    // The token's life is counted from here, not from when the answer
    // arrives: the authorization server counted from when it issued the
    // token, which is no earlier than this. A slow answer then shortens the
    // time the token is used, and never lets it be sent after it expired.
    const askedAt = this.#now();
    let response;
    try {
      // Not tied to the call that asked first: other calls wait for the
      // same answer, and each stops waiting on its own.
      response = await this.#httpClient.send({
        method: "POST",
        url: new URL(ref.tokenUrl),
        headers: {
          "user-agent": this.#userAgent,
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
          ...identified.headers,
        },
        body: new TextEncoder().encode(form.toString()),
        timeoutMs: this.#timeoutMs,
        maxResponseBytes: MAX_TOKEN_RESPONSE_BYTES,
      });
    } catch (error) {
      return problem({
        kind: "unreachable",
        code: error instanceof HttpClientError ? error.code : "network",
      });
    }
    const own = response.truncated ? undefined : membersOf(response.body);
    // A redirect is not followed: what proves who asks goes to the
    // configured URL only.
    if (response.status !== 200) {
      const stated = own?.("error");
      const error = TOKEN_ERROR_CODES.find((code) => code === stated);
      return problem({
        kind: "status",
        status: response.status,
        ...(error !== undefined && { error }),
        ...(ref.jwt !== undefined && { signed: true }),
      });
    }
    if (own === undefined) return problem({ kind: "invalid-response" });
    const value = own("access_token");
    const type = own("token_type");
    if (
      typeof value !== "string" ||
      value.length > MAX_TOKEN_LENGTH ||
      !TOKEN_CHARS.test(value) ||
      // Only a bearer token can be sent. Some servers leave the type out.
      (type !== undefined &&
        (typeof type !== "string" || type.toLowerCase() !== "bearer"))
    )
      return problem({ kind: "invalid-response" });
    const lifetimeMs =
      statedLifetimeMs(own("expires_in")) ?? DEFAULT_LIFETIME_MS;
    const obtainedAt = this.#now();
    // A token whose life ended while the answer was on its way is not one
    // to send: the API would refuse it, and a write is not sent again.
    if (obtainedAt >= askedAt + lifetimeMs) return problem({ kind: "expired" });
    return {
      value,
      client,
      secrets,
      obtainedAt,
      ...tokenTimes(askedAt, lifetimeMs),
    };
  }
}

/** The members of a JSON object, by name; undefined when it is not one. */
function membersOf(body: Uint8Array): ((key: string) => unknown) | undefined {
  let answer: unknown;
  try {
    answer = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return undefined;
  }
  if (typeof answer !== "object" || answer === null || Array.isArray(answer))
    return undefined;
  const members = answer as Record<string, unknown>;
  return (key) => (Object.hasOwn(members, key) ? members[key] : undefined);
}

function applied(token: Token): AppliedCredential {
  return { headers: { authorization: `Bearer ${token.value}` } };
}
