/**
 * The check on callers of `/mcp` in per-person sign-in
 * (specs/136-per-person-upstream, "Tokens Instant MCP issues", D-09, D-16,
 * D-18). Instant MCP issued the token itself, so its keys are read from the
 * store in this process and never over the network.
 */
import {
  createLocalJWKSet,
  errors,
  jwtVerify,
  type JWK,
  type JWTPayload,
} from "jose";
import {
  bearerToken,
  type AuthDecision,
  type InboundAuthenticator,
  type PublicDocument,
} from "../transport/auth.js";
import { RESOURCE_SCOPE } from "./adapter.js";
import type { PersonStore, SigningKeys } from "./store.js";

/** Where protected resource metadata (RFC 9728) is served. */
const PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource";
/** Allowed difference between two readings of this server's own clock. */
const CLOCK_TOLERANCE_SECONDS = 5;

export interface PersonTokenAuthOptions {
  /** `server.auth.publicUrl`: the audience of every token, compared exactly. */
  readonly publicUrl: string;
  readonly people: Pick<PersonStore, "signIn" | "publishedKeys">;
  readonly now?: () => number;
}

/**
 * Accepts an access token Instant MCP issued, and nothing else: a JWT of
 * type `at+jwt`, signed with ES256 by a key that is published now, with
 * this server's origin as issuer and its URL as audience, not expired. An
 * upstream token is not such a token and is refused.
 *
 * Then, on every request, the store is asked whether the sign-in the token
 * names has ended and whether the person still has tokens stored. The store
 * reads its change counter first, so a person removed by a command, a
 * sign-in ended by a replayed refresh token and a key withdrawn at once all
 * take effect at the next request, whatever lifetime the token has left.
 */
export class PersonTokenAuth implements InboundAuthenticator {
  readonly metadata: PublicDocument;
  readonly #issuer: string;
  readonly #audience: string;
  readonly #people: Pick<PersonStore, "signIn" | "publishedKeys">;
  readonly #now: () => number;
  readonly #metadataUrl: string;
  #keys:
    | {
        readonly ids: string;
        readonly set: ReturnType<typeof createLocalJWKSet>;
      }
    | undefined;

  constructor(options: PersonTokenAuthOptions) {
    const url = new URL(options.publicUrl);
    this.#issuer = url.origin;
    this.#audience = options.publicUrl;
    this.#people = options.people;
    this.#now = options.now ?? (() => Date.now());
    // RFC 9728, section 3.1: the well-known segment goes before the path.
    const path = url.pathname.replace(/\/+$/, "");
    this.#metadataUrl = `${url.origin}${PROTECTED_RESOURCE_PATH}${path}`;
    this.metadata = {
      paths: [
        ...new Set([PROTECTED_RESOURCE_PATH, PROTECTED_RESOURCE_PATH + path]),
      ],
      body: {
        resource: options.publicUrl,
        authorization_servers: [this.#issuer],
        bearer_methods_supported: ["header"],
        scopes_supported: [RESOURCE_SCOPE],
      },
    };
  }

  async authenticate(header: string | undefined): Promise<AuthDecision> {
    if (header === undefined || header === "") return this.#refuse();
    const token = bearerToken(header);
    if (token === undefined)
      return this.#refuse("the Authorization header is not a bearer token");

    // Read at every request: a key rotated or withdrawn by a command is
    // seen here, and a token signed with a withdrawn key finds no key.
    const published = await this.#people.publishedKeys();
    if (published === undefined)
      return this.#refuse("the token was not signed with a key of this server");
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, this.#keySet(published), {
        issuer: this.#issuer,
        audience: this.#audience,
        algorithms: ["ES256"],
        typ: "at+jwt",
        requiredClaims: ["exp", "sub", "sid", "client_id"],
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        currentDate: new Date(this.#now()),
      }));
    } catch (error) {
      return this.#refuse(describe(error));
    }
    const { sub, sid } = payload;
    if (typeof sub !== "string" || sub === "" || typeof sid !== "string")
      return this.#refuse("the token is not valid");

    // A token is not the proof: the sign-in it came from must still stand.
    const signIn = await this.#people.signIn(sub, sid);
    if (signIn === undefined || signIn.clientId !== payload["client_id"])
      return this.#refuse("the sign-in this token came from has ended");
    return { ok: true, token, subject: sub };
  }

  #keySet(published: SigningKeys): ReturnType<typeof createLocalJWKSet> {
    const ids = published.published.map((key) => key.kid).join(" ");
    if (this.#keys?.ids !== ids)
      this.#keys = {
        ids,
        set: createLocalJWKSet({
          keys: published.published.map(
            (key) =>
              ({
                ...key.publicJwk,
                kid: key.kid,
                alg: key.alg,
                use: "sig",
              }) as JWK,
          ),
        }),
      };
    return this.#keys.set;
  }

  /** RFC 6750 section 3, with `resource_metadata` from RFC 9728 section 5.1. */
  #refuse(description?: string): AuthDecision {
    const parts =
      description === undefined
        ? []
        : ['error="invalid_token"', `error_description="${description}"`];
    parts.push(`resource_metadata="${this.#metadataUrl}"`);
    return { ok: false, status: 401, challenge: `Bearer ${parts.join(", ")}` };
  }
}

/** Why a token was refused. Fixed text: nothing from the token is repeated. */
function describe(error: unknown): string {
  if (error instanceof errors.JWTExpired) return "the token has expired";
  if (error instanceof errors.JWTClaimValidationFailed) {
    if (error.claim === "iss") return "the token is from another issuer";
    if (error.claim === "aud")
      return "the token was not issued for this server";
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
    return "the token was not signed with a key of this server";
  return "the token is not valid";
}
