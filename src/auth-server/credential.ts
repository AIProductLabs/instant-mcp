/**
 * The `person` credential: per upstream request, the stored upstream token
 * of the person the request is for, renewed with their refresh token before
 * it expires. See specs/184-upstream-client and specs/136-per-person-upstream
 * ("Stored upstream tokens", FR-002, FR-010).
 *
 * Nothing is held here that the store does not hold: each call reads the
 * person's tokens from the store, which looks at its change counter, so a
 * person removed by `instant-mcp auth remove` has no credential at the next
 * call, and tokens another sign-in stored are the ones sent.
 */
import {
  MAX_RENEW_MARGIN_MS,
  sameCredential,
  tokenTimes,
  type TokenTimes,
} from "../executor/credential.js";
import type {
  AppliedCredential,
  CredentialContext,
  CredentialProvider,
  CredentialRequest,
  CredentialUnavailable,
  RefusedCredentialRequest,
} from "../executor/types.js";
import type { PersonStore, UpstreamGrant } from "./store.js";
import type { UpstreamClient, UpstreamProblem } from "./upstream.js";

/**
 * The error codes with which a provider says that a refresh token no longer
 * works: the grant was revoked, or the token expired or was used before.
 * `invalid_grant` is RFC 6749's; `bad_refresh_token` is GitHub's. Any other
 * error (a wrong client secret, a provider that is down) says nothing about
 * the person, and their tokens are kept.
 */
export const GRANT_ENDED_ERRORS: ReadonlySet<string> = new Set([
  "invalid_grant",
  "bad_refresh_token",
]);

/**
 * The shortest time between two renewals that the upstream API or a failing
 * token endpoint can cause for one person. An API that answers 401 to every
 * token, or an endpoint that is down, is then asked at this rate and not
 * once per tool call.
 */
export const MIN_RENEWAL_INTERVAL_MS = 5_000;

/** People whose last tokens are remembered for redaction. */
const MAX_REMEMBERED = 2_000;

const NOT_OBTAINED: CredentialUnavailable = { unavailable: "not-obtained" };

export interface PersonCredentialOptions {
  /** What per-person sign-in keeps, opened as a shared store. */
  readonly store: Pick<PersonStore, "grant" | "renewGrant" | "endGrant">;
  /** The OAuth client of the upstream provider. */
  readonly upstream: Pick<
    UpstreamClient,
    "refresh" | "revoke" | "canRevoke" | "secrets"
  >;
  /** Default: the clock. */
  readonly now?: () => number;
}

type Renewal =
  /** What is stored now, and may be sent. */
  | { readonly grant: UpstreamGrant }
  | {
      readonly failed: CredentialUnavailable;
      /** Nothing of the person is kept any more. */
      readonly ended: boolean;
    };

function applied(grant: UpstreamGrant): AppliedCredential {
  return { headers: { authorization: `Bearer ${grant.accessToken}` } };
}

/**
 * When a person's access token is replaced and when it is no longer sent,
 * by the rule every credential that expires goes by ({@link tokenTimes}).
 * Undefined when the provider stated no expiry: such a token is sent until
 * the API refuses it.
 */
function timesOf(grant: UpstreamGrant): TokenTimes | undefined {
  const { expiresAt, obtainedAt } = grant;
  if (expiresAt === undefined) return undefined;
  return obtainedAt !== undefined && obtainedAt < expiresAt
    ? tokenTimes(obtainedAt, expiresAt - obtainedAt)
    : // A record that does not say when it was obtained: the whole margin.
      { renewAt: expiresAt - MAX_RENEW_MARGIN_MS, expiresAt };
}

/** A problem of a renewal, as the reason a call is given. Fixed text only. */
function unavailableFor(problem: UpstreamProblem): CredentialUnavailable {
  if (problem.problem === "secret-unset")
    return { unavailable: "env-unset", env: problem.env };
  if (problem.step !== "token") return NOT_OBTAINED;
  switch (problem.problem) {
    case "unreachable":
      return {
        unavailable: "token-endpoint",
        problem: { kind: "unreachable", code: problem.code },
      };
    case "status":
      return {
        unavailable: "token-endpoint",
        problem: { kind: "status", status: problem.status },
      };
    case "refused":
      // An error reported with 200 has no status worth naming.
      return {
        unavailable: "token-endpoint",
        problem:
          problem.status === undefined || problem.status === 200
            ? { kind: "invalid-response" }
            : { kind: "status", status: problem.status },
      };
    default:
      return {
        unavailable: "token-endpoint",
        problem: { kind: "invalid-response" },
      };
  }
}

/**
 * The upstream credential of `credentials.type: person`.
 *
 * - `resolve` gives the token of the request's subject, and renews it first
 *   when it is about to expire, so that a write, which is never sent twice,
 *   does not meet an expired token.
 * - `invalidate` renews after a `401` from the API, for a provider that
 *   states no expiry or ends a token early. It renews nothing when the
 *   refused token is no longer the stored one: it was renewed already, and
 *   renewing again would, at a provider that ends the old token with each
 *   new one, end the token the other calls were just given.
 * - One renewal runs at a time for one person; calls that arrive meanwhile
 *   wait for it and are answered with its result.
 * - A provider that refuses the refresh token ends the grant: the person's
 *   tokens and sign-ins are deleted, so their client is sent to sign in
 *   again. A renewal that fails for another reason deletes nothing, and the
 *   token in hand is sent until it expires.
 * - A renewal that finds the person removed meanwhile stores nothing and
 *   revokes what it was given, where the provider has a revocation endpoint.
 *
 * Without a subject (stdio, a shared bearer token) there is no person and
 * no credential.
 */
export class PersonCredentialProvider implements CredentialProvider {
  readonly #store: PersonCredentialOptions["store"];
  readonly #upstream: PersonCredentialOptions["upstream"];
  readonly #now: () => number;
  /** The renewal running for a subject. */
  readonly #renewing = new Map<string, Promise<Renewal>>();
  /** The last renewal of a subject that failed and left their tokens. */
  readonly #failed = new Map<
    string,
    {
      readonly at: number;
      readonly accessToken: string;
      readonly result: Renewal;
    }
  >();
  /** The access tokens last sent for a subject: the current one, and the one before. */
  readonly #sent = new Map<string, readonly string[]>();

  constructor(options: PersonCredentialOptions) {
    this.#store = options.store;
    this.#upstream = options.upstream;
    this.#now = options.now ?? (() => Date.now());
  }

  async resolve(
    context: CredentialRequest,
  ): Promise<AppliedCredential | CredentialUnavailable> {
    const { subject } = context;
    if (subject === undefined) return NOT_OBTAINED;
    try {
      const grant = await this.#store.grant(subject);
      if (grant === undefined) {
        this.#forget(subject);
        return NOT_OBTAINED;
      }
      const times = timesOf(grant);
      if (times === undefined || this.#now() < times.renewAt)
        return this.#send(grant);
      if (grant.refreshToken === undefined) {
        // Nothing renews it. It is sent for as long as it lives, and then
        // the person signs in again.
        if (this.#now() < times.expiresAt) return this.#send(grant);
        await this.#store.endGrant(grant);
        this.#forget(subject);
        return NOT_OBTAINED;
      }
      const renewal = await this.#renew(grant, grant.refreshToken);
      if ("grant" in renewal) return this.#send(renewal.grant);
      if (renewal.ended) return renewal.failed;
      // The token being replaced is still good until it expires, if it is
      // still the person's: the store is asked again, because the renewal
      // took time, and a person removed meanwhile has no token, and one who
      // signed in again has another.
      const current = await this.#store.grant(subject);
      if (current === undefined) {
        this.#forget(subject);
        return NOT_OBTAINED;
      }
      const left = timesOf(current);
      if (left === undefined || this.#now() < left.expiresAt)
        return this.#send(current);
      return renewal.failed;
    } catch {
      // A store that cannot be read. What it said stays out of the result.
      return NOT_OBTAINED;
    }
  }

  async invalidate(context: RefusedCredentialRequest): Promise<boolean> {
    const { subject, refused } = context;
    if (subject === undefined) return false;
    try {
      const grant = await this.#store.grant(subject);
      if (grant === undefined) return false;
      // Renewed since the refused request was sent, by a call that was
      // refused first or because it was about to expire.
      if (refused !== undefined && !sameCredential(applied(grant), refused))
        return true;
      const running = this.#renewing.get(subject);
      if (running !== undefined) {
        const renewal = await running;
        return (
          "grant" in renewal &&
          (refused === undefined ||
            !sameCredential(applied(renewal.grant), refused))
        );
      }
      // An API that refuses a token this new refuses every token, and
      // asking again would not help. A caller that does not say which token
      // was refused gets the guess that a token this new is the replacement.
      if (
        grant.obtainedAt !== undefined &&
        this.#now() - grant.obtainedAt < MIN_RENEWAL_INTERVAL_MS
      )
        return refused === undefined;
      // The API's word alone ends nothing: only the provider's does.
      if (grant.refreshToken === undefined) return false;
      const renewal = await this.#renew(grant, grant.refreshToken);
      return (
        "grant" in renewal && renewal.grant.accessToken !== grant.accessToken
      );
    } catch {
      return false;
    }
  }

  /**
   * The access tokens sent for this person, and the client secret. The
   * values `resolve` returned are redacted by the executor already; these
   * cover a token that was replaced while a request carried it.
   */
  secrets(context: CredentialContext): readonly string[] {
    const sent =
      context.subject === undefined
        ? undefined
        : this.#sent.get(context.subject);
    return [...(sent ?? []), ...this.#upstream.secrets()];
  }

  #forget(subject: string): void {
    this.#sent.delete(subject);
    this.#failed.delete(subject);
  }

  /** The credential for a grant, unless its token has ended. */
  #send(grant: UpstreamGrant): AppliedCredential | CredentialUnavailable {
    const times = timesOf(grant);
    // A token whose life ended while the answer was on its way is not one
    // to send: the API would refuse it, and a write is not sent again.
    if (times !== undefined && this.#now() >= times.expiresAt)
      return { unavailable: "token-endpoint", problem: { kind: "expired" } };
    const before = this.#sent.get(grant.subject) ?? [];
    if (before[0] !== grant.accessToken) {
      this.#sent.delete(grant.subject);
      this.#sent.set(grant.subject, [grant.accessToken, ...before.slice(0, 1)]);
      if (this.#sent.size > MAX_REMEMBERED)
        for (const oldest of this.#sent.keys()) {
          this.#sent.delete(oldest);
          break;
        }
    }
    return applied(grant);
  }

  /**
   * One renewal at a time for one person: whoever asks while it runs gets
   * its answer. One that failed and left the tokens as they were is not
   * tried again for {@link MIN_RENEWAL_INTERVAL_MS}.
   */
  #renew(grant: UpstreamGrant, refreshToken: string): Promise<Renewal> {
    const { subject } = grant;
    const running = this.#renewing.get(subject);
    if (running !== undefined) return running;
    const failed = this.#failed.get(subject);
    if (
      failed !== undefined &&
      failed.accessToken === grant.accessToken &&
      this.#now() - failed.at < MIN_RENEWAL_INTERVAL_MS
    )
      return Promise.resolve(failed.result);
    const answer = this.#renewOnce(grant, refreshToken)
      .catch((): Renewal => ({ failed: NOT_OBTAINED, ended: false }))
      .then((result) => {
        this.#renewing.delete(subject);
        this.#failed.delete(subject);
        if ("failed" in result && !result.ended) {
          this.#failed.set(subject, {
            at: this.#now(),
            accessToken: grant.accessToken,
            result,
          });
          if (this.#failed.size > MAX_REMEMBERED)
            for (const oldest of this.#failed.keys()) {
              this.#failed.delete(oldest);
              break;
            }
        }
        return result;
      });
    this.#renewing.set(subject, answer);
    return answer;
  }

  async #renewOnce(
    grant: UpstreamGrant,
    refreshToken: string,
  ): Promise<Renewal> {
    const { subject } = grant;
    const tokens = await this.#upstream.refresh(refreshToken);
    if ("problem" in tokens) {
      if (
        tokens.problem === "refused" &&
        tokens.error !== undefined &&
        GRANT_ENDED_ERRORS.has(tokens.error)
      ) {
        // Only if these are still the tokens kept: someone who signed in
        // again meanwhile keeps the tokens of that sign-in.
        if ((await this.#store.endGrant(grant)) === "superseded")
          return this.#stored(subject);
        this.#forget(subject);
        return { failed: NOT_OBTAINED, ended: true };
      }
      return { failed: unavailableFor(tokens), ended: false };
    }
    const next: UpstreamGrant = {
      subject,
      accessToken: tokens.accessToken,
      // A provider that does not rotate sends none: the one in use stays.
      refreshToken: tokens.refreshToken ?? refreshToken,
      obtainedAt: tokens.obtainedAt,
      ...(tokens.expiresAt !== undefined && { expiresAt: tokens.expiresAt }),
      scopes: tokens.scopes ?? grant.scopes,
      claims: grant.claims,
    };
    const outcome = await this.#store.renewGrant(grant, next);
    if (outcome === "stored") return { grant: next };
    if (outcome === "superseded") return this.#stored(subject);
    // The person was removed while the renewal was on its way. Nothing was
    // stored, and what the provider just issued is ended there too. Where
    // it cannot be, or the request fails, the tokens are dropped unused.
    if (this.#upstream.canRevoke)
      await (tokens.refreshToken !== undefined
        ? this.#upstream.revoke(tokens.refreshToken, "refresh_token")
        : this.#upstream.revoke(tokens.accessToken, "access_token"));
    this.#forget(subject);
    return { failed: NOT_OBTAINED, ended: true };
  }

  /** What is stored for the person now, after someone else stored it. */
  async #stored(subject: string): Promise<Renewal> {
    const current = await this.#store.grant(subject);
    if (current !== undefined) return { grant: current };
    this.#forget(subject);
    return { failed: NOT_OBTAINED, ended: true };
  }
}
