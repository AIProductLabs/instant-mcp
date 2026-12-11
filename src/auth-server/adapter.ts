/**
 * What the protocol library keeps, and where (specs/136-per-person-upstream,
 * "Stored upstream tokens"; specs/185-authorization-server).
 *
 * The library asks one adapter per kind of thing for storage. Here:
 *
 * - **In the encrypted store**: refresh tokens and the grants they belong
 *   to, as the sign-in records of {@link PersonStore}. Only the digest of a
 *   refresh token is kept, spent ones included, so a replay is recognized
 *   after a restart and a removed person's tokens are unknown at once.
 * - **In memory**: authorization requests in progress, authorization codes
 *   and the grant of a sign-in until its first refresh token exists. Each is
 *   refused when it is not found, so a restart ends sign-ins in progress and
 *   weakens nothing.
 * - **Nowhere**: the library's browser session. Nothing is remembered about
 *   a browser between two sign-ins, so every sign-in shows the consent page
 *   and goes to the provider.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import type { Adapter, AdapterPayload } from "oidc-provider";
import type { PersonStore } from "./store.js";

/** The one scope of a token for this server. A client asks for nothing else. */
export const RESOURCE_SCOPE = "mcp";

/** Most entries of one kind held in memory. The oldest go first. */
export const MAX_PENDING = 5_000;

/** A new refresh token for a sign-in: its id, then 256 random bits. */
export function newRefreshToken(signInId: string): string {
  return `${signInId}.${randomBytes(32).toString("base64url")}`;
}

/** The sign-in a refresh token names, when it has the form of one. */
function signInOf(token: string): string | undefined {
  const dot = token.indexOf(".");
  return dot <= 0 ? undefined : token.slice(0, dot);
}

/** Entries that end at a time, in a map that never grows past a size. */
class Expiring<V> {
  readonly #entries = new Map<
    string,
    { readonly value: V; readonly until: number }
  >();
  readonly #now: () => number;

  constructor(now: () => number) {
    this.#now = now;
  }

  get(id: string): V | undefined {
    const entry = this.#entries.get(id);
    if (entry === undefined) return undefined;
    if (entry.until <= this.#now()) {
      this.#entries.delete(id);
      return undefined;
    }
    return entry.value;
  }

  set(id: string, value: V, until: number): void {
    // Again at the end: the oldest entry is the first.
    this.#entries.delete(id);
    if (this.#entries.size >= MAX_PENDING) {
      const now = this.#now();
      for (const [key, entry] of this.#entries)
        if (entry.until <= now) this.#entries.delete(key);
      for (const key of this.#entries.keys()) {
        if (this.#entries.size < MAX_PENDING) break;
        this.#entries.delete(key);
      }
    }
    this.#entries.set(id, { value, until });
  }

  delete(id: string): boolean {
    return this.#entries.delete(id);
  }

  /** Removes and returns: whatever happens next, the entry is used up. */
  take(id: string): V | undefined {
    const value = this.get(id);
    this.#entries.delete(id);
    return value;
  }

  deleteWhere(test: (value: V) => boolean): void {
    for (const [key, entry] of this.#entries)
      if (test(entry.value)) this.#entries.delete(key);
  }

  get size(): number {
    return this.#entries.size;
  }
}

export { Expiring };

export interface ProtocolStateOptions {
  readonly people: PersonStore;
  /** This server's URL: the resource every token is for. */
  readonly publicUrl: string;
  /** How long a sign-in lives without its refresh token being used. */
  readonly refreshTokenMs: number;
  /**
   * The error that refuses a token request with `invalid_grant`: the
   * library's own, so that its token endpoint answers as it does for a
   * token it refused itself.
   */
  readonly refuse: () => Error;
  readonly now?: () => number;
}

/**
 * Everything the protocol library stores, behind its adapter interface. One
 * instance lives as long as the server: the library is set up again when
 * the signing keys change, and what is in progress carries over.
 */
export class ProtocolState {
  /**
   * One per request to the library: the refresh token a request presented,
   * from the moment the library marks it used to the moment it stores the
   * one that replaces it. The two are one change to the store.
   */
  readonly request = new AsyncLocalStorage<{ presented?: string }>();
  readonly #people: PersonStore;
  readonly #publicUrl: string;
  readonly #refreshTokenMs: number;
  readonly #refuse: () => Error;
  readonly #now: () => number;
  readonly #memory = new Map<string, Expiring<AdapterPayload>>();
  /**
   * Sign-ins whose first refresh token has not been issued: the value its
   * record was started with, which nobody else holds.
   */
  readonly #started: Expiring<string>;

  constructor(options: ProtocolStateOptions) {
    this.#people = options.people;
    this.#publicUrl = options.publicUrl;
    this.#refreshTokenMs = options.refreshTokenMs;
    this.#refuse = options.refuse;
    this.#now = options.now ?? (() => Date.now());
    this.#started = new Expiring(this.#now);
  }

  /**
   * Remembers a sign-in the callback has just recorded, until the client
   * redeems its code: `placeholder` is what the record holds in place of a
   * refresh token.
   */
  started(signInId: string, placeholder: string, until: number): void {
    this.#started.set(signInId, placeholder, until);
  }

  /** The adapter for one kind, as the library asks for it. */
  readonly adapter = (name: string): Adapter => {
    if (name === "Session") return NOTHING;
    if (name === "RefreshToken") return this.#refreshTokens();
    if (name === "Grant") return this.#grants();
    return this.#inMemory(name);
  };

  #kept(name: string): Expiring<AdapterPayload> {
    let kept = this.#memory.get(name);
    if (kept === undefined) {
      kept = new Expiring(this.#now);
      this.#memory.set(name, kept);
    }
    return kept;
  }

  #seconds(): number {
    return Math.floor(this.#now() / 1000);
  }

  #inMemory(name: string): Adapter {
    const kept = this.#kept(name);
    return {
      upsert: (id, payload, expiresIn) => {
        kept.set(id, { ...payload }, this.#now() + expiresIn * 1000);
        return Promise.resolve();
      },
      find: (id) => {
        const payload = kept.get(id);
        return Promise.resolve(
          payload === undefined ? undefined : { ...payload },
        );
      },
      findByUid: () => Promise.resolve(undefined),
      findByUserCode: () => Promise.resolve(undefined),
      // Marks a code used. A code that is used a second time, also by a
      // request that found it unused a moment ago, ends the sign-in it was
      // issued for, and that request gets nothing.
      consume: async (id) => {
        const payload = kept.get(id);
        if (payload === undefined) throw this.#refuse();
        if (payload["consumed"] !== undefined) {
          kept.delete(id);
          const grantId = payload["grantId"];
          if (typeof grantId === "string") await this.#end(grantId);
          throw this.#refuse();
        }
        payload["consumed"] = this.#seconds();
      },
      destroy: (id) => {
        kept.delete(id);
        return Promise.resolve();
      },
      revokeByGrantId: (grantId) => {
        kept.deleteWhere((payload) => payload["grantId"] === grantId);
        return Promise.resolve();
      },
    };
  }

  /** Ends a sign-in: its refresh token, and its access tokens at their next request. */
  async #end(signInId: string): Promise<void> {
    this.#started.delete(signInId);
    this.#kept("Grant").delete(signInId);
    await this.#people.endSignInById(signInId);
  }

  #grants(): Adapter {
    const pending = this.#kept("Grant");
    return {
      ...NOTHING,
      // Made by the callback, and needed until the code is redeemed.
      upsert: (id, payload, expiresIn) => {
        pending.set(id, { ...payload }, this.#now() + expiresIn * 1000);
        return Promise.resolve();
      },
      find: async (id) => {
        const payload = pending.get(id);
        if (payload !== undefined) return { ...payload };
        // After that, and after a restart, the sign-in's record is the grant.
        const signIn = await this.#people.findSignIn(id);
        if (signIn === undefined) return undefined;
        return {
          jti: id,
          kind: "Grant",
          accountId: signIn.subject,
          clientId: signIn.clientId,
          resources: { [this.#publicUrl]: RESOURCE_SCOPE },
          iat: this.#seconds(),
          exp: Math.floor(signIn.endsAt / 1000),
        };
      },
      destroy: (id) => this.#end(id),
    };
  }

  #refreshTokens(): Adapter {
    return {
      ...NOTHING,
      find: async (token) => {
        const signInId = signInOf(token);
        if (signInId === undefined) return undefined;
        const found = await this.#people.refreshToken(signInId, token);
        if (found === undefined) return undefined;
        const now = this.#seconds();
        return {
          jti: token,
          kind: "RefreshToken",
          accountId: found.signIn.subject,
          clientId: found.signIn.clientId,
          grantId: signInId,
          gty: "authorization_code",
          iat: now,
          iiat: now,
          exp: Math.floor(found.signIn.endsAt / 1000),
          resource: this.#publicUrl,
          scope: RESOURCE_SCOPE,
          rotations: 0,
          // A token that was used before. The library ends the grant for it.
          ...(found.state === "spent" && { consumed: now }),
        };
      },
      // The library marks the presented token used, and then stores its
      // replacement. Nothing is written here: both happen in `upsert`, as
      // one change to the store.
      consume: (token) => {
        const request = this.request.getStore();
        if (request === undefined) return Promise.reject(this.#refuse());
        request.presented = token;
        return Promise.resolve();
      },
      upsert: async (token, payload) => {
        const subject = payload["accountId"];
        const signInId = payload["grantId"];
        if (
          typeof subject !== "string" ||
          typeof signInId !== "string" ||
          signInOf(token) !== signInId
        )
          throw this.#refuse();
        const rotations = payload["rotations"];
        const first = !(typeof rotations === "number" && rotations > 0);
        // The first token of a sign-in takes the place of the value its
        // record was started with; a later one, of the token presented.
        const presented = first
          ? this.#started.take(signInId)
          : this.request.getStore()?.presented;
        if (first) this.#kept("Grant").delete(signInId);
        if (presented === undefined) throw this.#refuse();
        const outcome = await this.#people.rotateRefreshToken({
          subject,
          id: signInId,
          presented,
          next: token,
          endsAt: this.#now() + this.#refreshTokenMs,
        });
        // Used twice at the same moment, the person removed meanwhile, or
        // the sign-in ended: the request gets no token.
        if (outcome !== "rotated") throw this.#refuse();
      },
      revokeByGrantId: (grantId) => this.#end(grantId),
    };
  }
}

/** An adapter that keeps nothing and finds nothing. */
const NOTHING: Adapter = {
  upsert: () => Promise.resolve(),
  find: () => Promise.resolve(undefined),
  findByUid: () => Promise.resolve(undefined),
  findByUserCode: () => Promise.resolve(undefined),
  consume: () => Promise.resolve(),
  destroy: () => Promise.resolve(),
  revokeByGrantId: () => Promise.resolve(),
};
