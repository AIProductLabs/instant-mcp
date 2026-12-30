/**
 * The `person` credential: per upstream request, the stored upstream token
 * of the person the request is for, renewed with their refresh token before
 * it expires. See specs/184-upstream-client and specs/136-per-person-upstream
 * ("Stored upstream tokens", FR-002, FR-010).
 *
 * Each call reads the person's tokens from the store, which looks at its
 * change counter, so a person removed by `instant-mcp auth remove` has no
 * credential at the next call, and tokens another sign-in stored are the
 * ones sent. One thing is held here that the store does not hold: an answer
 * of the provider that could not be stored, until it can be.
 *
 * With `account` the same code serves one account in place of each person
 * (specs/316-account-refresh-token).
 */
import { setTimeout as sleep } from "node:timers/promises";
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
import { LEASE_MS, sameStored, type RenewalStart } from "./lease.js";
import type { EndOutcome, RenewOutcome, UpstreamGrant } from "./store.js";
import type {
  UpstreamClient,
  UpstreamProblem,
  UpstreamTokens,
} from "./upstream.js";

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

/** How long a renewal waits before it looks again whether another process has finished. */
const POLL_MS = 200;

/**
 * How long whoever takes a lease over waits before it sends anything. Its
 * own write has just shown that the store can be written, so a process that
 * holds newer tokens stores them in this time: it tries every
 * {@link RETRY_MS}.
 */
export const TAKEOVER_WAIT_MS = 5_000;

/** How often storing an answer that could not be stored is tried again. */
export const RETRY_MS = 1_000;

/** People whose last tokens are remembered for redaction. */
const MAX_REMEMBERED = 2_000;

const NOT_OBTAINED: CredentialUnavailable = { unavailable: "not-obtained" };
const EXPIRED: CredentialUnavailable = {
  unavailable: "token-endpoint",
  problem: { kind: "expired" },
};

/**
 * What a renewal needs of the store. `PersonStore` keeps one grant for each
 * person, `AccountStore` one for the account. A method is only ever given a
 * `previous` that the same store returned.
 */
export interface GrantStore {
  /** The tokens kept for the subject. Undefined: a person must sign in. */
  grant(subject: string): Promise<UpstreamGrant | undefined>;
  /** Takes the lease: nothing is sent to the provider without it. */
  startRenewal(previous: UpstreamGrant, own?: string): Promise<RenewalStart>;
  /** Ends the lease of a renewal that failed. */
  stopRenewal(subject: string, lease: string): Promise<void>;
  /** Stores new tokens and ends the lease, in one change. */
  renewGrant(
    previous: UpstreamGrant,
    next: UpstreamGrant,
    lease?: string,
  ): Promise<RenewOutcome>;
  /** Records that the grant ended and ends the lease, in one change. */
  endGrant(previous: UpstreamGrant, lease?: string): Promise<EndOutcome>;
}

export interface PersonCredentialOptions {
  /** What is kept, in a store opened as a shared store. */
  readonly store: GrantStore;
  /** The OAuth client of the upstream provider. */
  readonly upstream: Pick<
    UpstreamClient,
    "refresh" | "revoke" | "canRevoke" | "secrets"
  >;
  /** Set: every request is for this subject, whoever the caller is. */
  readonly account?: string;
  /** What a call is told when no sign-in is left. Default: `not-obtained`. */
  readonly ended?: () => CredentialUnavailable;
  /** Further values to redact from a result, such as a token an operator gave. */
  readonly given?: () => readonly string[];
  /** One line for the operator. Never a token, and no person's name. */
  readonly notify?: (line: string) => void;
  /** Default: the clock. */
  readonly now?: () => number;
  /** How long a renewal waits for a lease that is never free. For tests. */
  readonly leaseWaitMs?: number;
  /** For tests: {@link TAKEOVER_WAIT_MS} and {@link RETRY_MS}. */
  readonly takeoverWaitMs?: number;
  readonly retryMs?: number;
}

/** An answer of the provider, which is stored before anything else is done with it. */
interface Answer {
  /** What was stored when the renewal began. */
  readonly previous: UpstreamGrant;
  readonly lease: string;
  /** The new tokens. Absent: the provider said that the grant ended. */
  readonly next?: UpstreamGrant;
  /** What to revoke when nobody wants the new tokens any more. */
  readonly issued?: readonly [string, "refresh_token" | "access_token"];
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

function hasExpired(grant: UpstreamGrant, now: number): boolean {
  const times = timesOf(grant);
  return times !== undefined && now >= times.expiresAt;
}

/**
 * The upstream credential of `credentials.type: person`, and, with
 * `account` set, of `oauth2-refresh-token`.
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
 * - Across processes too, one renewal runs at a time: a lease in the store
 *   is taken before the request, so a store that cannot be written stops a
 *   renewal while the old refresh token still works.
 * - An answer that cannot be stored is kept in memory and used, and storing
 *   it is tried again every second and by {@link close}.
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
      readonly refreshToken: string;
      readonly result: Renewal;
    }
  >();
  /** An answer for a subject that could not be stored yet. */
  readonly #held = new Map<string, Answer>();
  /** The attempt to store a held answer that is running. */
  readonly #storing = new Map<string, Promise<void>>();
  /** A lease this process has not given back. */
  readonly #leases = new Map<string, string>();
  readonly #account: string | undefined;
  readonly #ended: () => CredentialUnavailable;
  readonly #given: () => readonly string[];
  readonly #notify: (line: string) => void;
  readonly #leaseWaitMs: number;
  readonly #takeoverWaitMs: number;
  readonly #retryMs: number;
  readonly #closing = new AbortController();
  #retry: NodeJS.Timeout | undefined;
  /** The grants last used for a subject: the current one, and the one before. */
  readonly #sent = new Map<string, readonly UpstreamGrant[]>();

  constructor(options: PersonCredentialOptions) {
    this.#store = options.store;
    this.#upstream = options.upstream;
    this.#account = options.account;
    this.#ended = options.ended ?? (() => NOT_OBTAINED);
    this.#given = options.given ?? (() => []);
    this.#notify = options.notify ?? (() => {});
    this.#now = options.now ?? (() => Date.now());
    this.#leaseWaitMs = options.leaseWaitMs ?? 2 * LEASE_MS;
    this.#takeoverWaitMs = options.takeoverWaitMs ?? TAKEOVER_WAIT_MS;
    this.#retryMs = options.retryMs ?? RETRY_MS;
  }

  /**
   * Waits for the renewals that run, and tries once more to store what
   * could not be stored. No renewal starts once this was called: its answer
   * could arrive after the store was closed. Before the store is closed.
   */
  async close(): Promise<void> {
    this.#closing.abort();
    clearTimeout(this.#retry);
    await Promise.all(this.#renewing.values());
    clearTimeout(this.#retry);
    // Also an attempt that has stored its answer and still revokes.
    await Promise.all(this.#storing.values());
    await Promise.all([...this.#held.keys()].map((s) => this.#storeHeld(s)));
    if (this.#held.size > 0)
      this.#notify(
        `${this.#held.size} answer(s) of the provider could not be stored before the server stopped. Whoever they were for may have to sign in again`,
      );
  }

  async resolve(
    context: CredentialRequest,
  ): Promise<AppliedCredential | CredentialUnavailable> {
    const subject = this.#account ?? context.subject;
    if (subject === undefined) return NOT_OBTAINED;
    try {
      const grant = await this.#current(subject);
      if (grant === undefined) {
        this.#forget(subject);
        return this.#ended();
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
        return this.#ended();
      }
      const renewal = await this.#renew(grant, grant.refreshToken);
      if ("grant" in renewal) return this.#send(renewal.grant);
      if (renewal.ended) return renewal.failed;
      // The token being replaced is still good until it expires, if it is
      // still the person's: the store is asked again, because the renewal
      // took time, and a person removed meanwhile has no token, and one who
      // signed in again has another.
      const current = await this.#current(subject);
      if (current === undefined) {
        this.#forget(subject);
        return this.#ended();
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
    const { refused } = context;
    const subject = this.#account ?? context.subject;
    if (subject === undefined) return false;
    try {
      const grant = await this.#current(subject);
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
   * Renews the account's tokens now, whether or not it is time, for a
   * command that has no later call. What could not be stored is tried again
   * for up to `storeWaitMs`. `not-stored`: the new tokens are lost with
   * this process, and the one they replaced may have ended.
   */
  async renewNow(
    storeWaitMs: number,
  ): Promise<"renewed" | "not-stored" | CredentialUnavailable> {
    const subject = this.#account;
    if (subject === undefined) return NOT_OBTAINED;
    try {
      const grant = await this.#current(subject);
      if (grant?.refreshToken === undefined) return this.#ended();
      const renewal = await this.#renew(grant, grant.refreshToken);
      for (
        let waited = 0;
        this.#held.has(subject) && waited < storeWaitMs;
        waited += this.#retryMs
      ) {
        await sleep(this.#retryMs);
        await this.#storeHeld(subject);
      }
      if ("failed" in renewal) return renewal.failed;
      if (this.#held.has(subject)) return "not-stored";
      return hasExpired(renewal.grant, this.#now()) ? EXPIRED : "renewed";
    } catch {
      return NOT_OBTAINED;
    }
  }

  /**
   * The tokens used for this person, the client secret and what was given.
   * An API can repeat a refresh token too, and one may work for long. The
   * values `resolve` returned are redacted by the executor already; these
   * cover a token that was replaced while a request carried it.
   */
  secrets(context: CredentialContext): readonly string[] {
    const subject = this.#account ?? context.subject;
    const sent = subject === undefined ? undefined : this.#sent.get(subject);
    return [
      ...(sent ?? []).flatMap(({ accessToken, refreshToken }) =>
        refreshToken === undefined
          ? [accessToken]
          : [accessToken, refreshToken],
      ),
      ...this.#upstream.secrets(),
      ...this.#given(),
    ];
  }

  /**
   * The tokens to use for a subject: what is stored, or, while the store
   * still has what a held answer replaces, that answer.
   */
  async #current(subject: string): Promise<UpstreamGrant | undefined> {
    let tried: Answer | undefined;
    for (;;) {
      const held = this.#held.get(subject);
      const stored = await this.#store.grant(subject);
      // Stored, or first held, while the store was read: what was read may
      // be what that answer replaces.
      if (this.#held.get(subject) !== held) continue;
      if (held === undefined) return stored;
      if (stored !== undefined && sameStored(stored, held.previous))
        return held.next;
      // Something else is stored, or nothing, and the answer still cannot be.
      if (held === tried) return stored;
      // The store decides whether the answer is still wanted.
      tried = held;
      await this.#storeHeld(subject);
    }
  }

  #forget(subject: string): void {
    this.#sent.delete(subject);
    this.#failed.delete(subject);
  }

  /** The credential for a grant, unless its token has ended. */
  #send(grant: UpstreamGrant): AppliedCredential | CredentialUnavailable {
    // A token whose life ended while the answer was on its way is not one
    // to send: the API would refuse it, and a write is not sent again.
    if (hasExpired(grant, this.#now())) return EXPIRED;
    const before = this.#sent.get(grant.subject) ?? [];
    if (
      before[0]?.accessToken !== grant.accessToken ||
      before[0].refreshToken !== grant.refreshToken
    ) {
      this.#sent.delete(grant.subject);
      this.#sent.set(grant.subject, [grant, ...before.slice(0, 1)]);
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
    // `close` waits for the renewals it finds, and this would not be one.
    if (this.#closing.signal.aborted)
      return Promise.resolve({ failed: NOT_OBTAINED, ended: false });
    const failed = this.#failed.get(subject);
    if (
      failed !== undefined &&
      failed.accessToken === grant.accessToken &&
      failed.refreshToken === refreshToken &&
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
            refreshToken,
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
    // A store that still cannot be written stops this renewal too.
    await this.#storeHeld(subject);
    if (this.#held.has(subject)) return { failed: NOT_OBTAINED, ended: false };
    const started = await this.#lease(grant);
    if (started === undefined) return this.#stored(subject);
    const { lease, previous } = started;
    let tokens: UpstreamTokens | UpstreamProblem;
    try {
      tokens = await this.#upstream.refresh(refreshToken);
    } catch (error) {
      await this.#giveBack(subject, lease);
      throw error;
    }
    if ("problem" in tokens) {
      if (
        tokens.problem === "refused" &&
        tokens.error !== undefined &&
        GRANT_ENDED_ERRORS.has(tokens.error)
      )
        return this.#keep({ previous, lease });
      await this.#giveBack(subject, lease);
      return { failed: unavailableFor(tokens), ended: false };
    }
    return this.#keep({
      previous,
      lease,
      next: {
        subject,
        accessToken: tokens.accessToken,
        // A provider that does not rotate sends none: the one in use stays.
        refreshToken: tokens.refreshToken ?? refreshToken,
        obtainedAt: tokens.obtainedAt,
        ...(tokens.expiresAt !== undefined && { expiresAt: tokens.expiresAt }),
        scopes: tokens.scopes ?? previous.scopes,
        claims: previous.claims,
      },
      issued:
        tokens.refreshToken !== undefined
          ? [tokens.refreshToken, "refresh_token"]
          : [tokens.accessToken, "access_token"],
    });
  }

  /**
   * Takes the lease, and waits while another process has it. Undefined when
   * the tokens are no longer the ones stored: then nothing is sent. Rejects
   * when the store cannot be written.
   */
  async #lease(
    grant: UpstreamGrant,
  ): Promise<
    { readonly lease: string; readonly previous: UpstreamGrant } | undefined
  > {
    const { subject } = grant;
    let own = this.#leases.get(subject);
    for (let waited = 0; ;) {
      const start = await this.#store.startRenewal(grant, own);
      if (start.state === "changed") {
        this.#leases.delete(subject);
        return undefined;
      }
      if (start.state === "taken") {
        this.#leases.set(subject, start.lease);
        return { lease: start.lease, previous: start.grant };
      }
      let pause = POLL_MS;
      if (start.state === "taken-over") {
        // Remembered here only, until it is confirmed after the wait. When
        // the wait is interrupted, or the store fails after it, the lease
        // stays and is nobody's: it still says that another process may
        // hold newer tokens, and whoever is next waits in its turn.
        own = start.lease;
        pause = this.#takeoverWaitMs;
      } else if (waited >= this.#leaseWaitMs) {
        // Others take turns and none succeeds.
        throw new Error("the lease was not free");
      }
      waited += pause;
      await sleep(pause, undefined, { signal: this.#closing.signal });
    }
  }

  /** Ends the lease of a renewal that failed. One that stays is taken up again here. */
  async #giveBack(subject: string, lease: string): Promise<void> {
    try {
      await this.#store.stopRenewal(subject, lease);
      this.#leases.delete(subject);
    } catch {
      // The store cannot be written. The next renewal of this process
      // confirms the lease, and another process takes it over in time.
    }
  }

  /** Stores an answer, or holds it in memory when it cannot be stored. */
  async #keep(answer: Answer): Promise<Renewal> {
    let outcome: RenewOutcome | EndOutcome;
    try {
      outcome = await this.#apply(answer);
    } catch {
      if (this.#held.size === 0)
        this.#notify(
          "an answer of the provider could not be stored. It is used from memory, and storing it is tried again every second. Stopping the server before that would lose the sign-in",
        );
      this.#held.set(answer.previous.subject, answer);
      this.#schedule();
      return answer.next === undefined
        ? { failed: this.#ended(), ended: true }
        : { grant: answer.next };
    }
    const { previous, next } = answer;
    this.#leases.delete(previous.subject);
    if (outcome === "stored" && next !== undefined) return { grant: next };
    // Someone who signed in again meanwhile keeps the tokens of that
    // sign-in. The new ones are dropped and not revoked: at some providers
    // that would end the other sign-in too.
    if (outcome === "superseded") return this.#stored(previous.subject);
    await this.#discard(answer);
    return { failed: this.#ended(), ended: true };
  }

  #apply({
    previous,
    next,
    lease,
  }: Answer): Promise<RenewOutcome | EndOutcome> {
    return next === undefined
      ? this.#store.endGrant(previous, lease)
      : this.#store.renewGrant(previous, next, lease);
  }

  /**
   * After the person was removed while the renewal was on its way. Nothing
   * was stored, and what the provider just issued is ended there too. Where
   * it cannot be, or the request fails, the tokens are dropped unused.
   */
  async #discard({ previous, issued }: Answer): Promise<void> {
    // First: someone may sign in again while the provider is asked.
    this.#forget(previous.subject);
    if (issued !== undefined && this.#upstream.canRevoke)
      await this.#upstream.revoke(...issued);
  }

  /** Tries to store the answer held for a subject, if there is one. Never rejects. */
  #storeHeld(subject: string): Promise<void> {
    const running = this.#storing.get(subject);
    if (running !== undefined) return running;
    const answer = this.#held.get(subject);
    if (answer === undefined) return Promise.resolve();
    const attempt = this.#apply(answer)
      .then(async (outcome) => {
        this.#held.delete(subject);
        this.#leases.delete(subject);
        if (this.#held.size === 0)
          this.#notify(
            "the store can be written again. No answer of the provider is waiting",
          );
        if (outcome === "removed" || outcome === "ended")
          await this.#discard(answer);
      })
      .catch(() => undefined)
      .finally(() => this.#storing.delete(subject));
    this.#storing.set(subject, attempt);
    return attempt;
  }

  /**
   * Tries again after a while, whether or not anyone calls. The timer is one
   * for everybody, so nobody's answer puts off the attempts for the others:
   * one that is running stays, and the next does not wait for these to end.
   */
  #schedule(): void {
    if (this.#closing.signal.aborted || this.#retry !== undefined) return;
    this.#retry = setTimeout(() => {
      this.#retry = undefined;
      if (this.#held.size === 0) return;
      for (const subject of this.#held.keys()) void this.#storeHeld(subject);
      this.#schedule();
    }, this.#retryMs);
    // Not a reason to keep the process: `close` tries once more.
    this.#retry.unref();
  }

  /** What is stored for the person now, after someone else stored it. */
  async #stored(subject: string): Promise<Renewal> {
    const current = await this.#current(subject);
    if (current !== undefined) return { grant: current };
    this.#forget(subject);
    return { failed: this.#ended(), ended: true };
  }
}
