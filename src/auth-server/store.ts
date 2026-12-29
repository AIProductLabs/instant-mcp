/**
 * What per-person sign-in keeps: each person's upstream tokens, one record
 * per sign-in with the digests of its refresh tokens, and the keys that sign
 * the access tokens Instant MCP issues. All of it is in the encrypted store
 * (`src/store`), opened as a shared store, so that `instant-mcp auth remove`
 * and `auth rotate-key` run beside a server and the server sees what they
 * did at its next read. See specs/183-per-person-store.
 */
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
  timingSafeEqual,
  type JsonWebKey,
} from "node:crypto";
import {
  SERVER_OWNER,
  StoreError,
  type FileSecretStore,
  type RecordKey,
  type StoreTransaction,
} from "../store/index.js";
import { endLease, sameTokens, takeLease, type RenewalStart } from "./lease.js";

/** The kinds of record this mode keeps in the store. */
export const PERSON_KINDS = {
  /** The key that turns a subject into a record's owner. One, of the server. */
  index: "auth.index-key",
  /** One person's upstream tokens. */
  grant: "auth.grant",
  /** One person's running renewal. */
  renewal: "auth.renewal",
  /** One sign-in of one person at one client. */
  signIn: "auth.sign-in",
  /** A key that signs access tokens. */
  signingKey: "auth.signing-key",
} as const;

const INDEX: RecordKey = {
  kind: PERSON_KINDS.index,
  owner: SERVER_OWNER,
  name: "1",
};
const GRANT_NAME = "upstream";
const VALUE_VERSION = 1;

/** Longest subject kept. A provider's stable id is far shorter. */
export const MAX_SUBJECT_LENGTH = 512;

/**
 * Most spent refresh tokens remembered for one sign-in. A sign-in that
 * reaches it ends, and the person signs in again: forgetting one would let
 * a replay of it go unseen. It is more than a client makes that renews a
 * 15-minute access token day and night for 30 days (2,880).
 */
export const MAX_SPENT_TOKENS = 3500;

// One spent token in a sign-in's record: the first 8 bytes of its digest,
// then the minute until which it is remembered, as 4 bytes.
const SPENT_DIGEST_BYTES = 8;
const SPENT_BYTES = SPENT_DIGEST_BYTES + 4;
const MINUTE_MS = 60_000;

type ClaimValue = string | number | boolean;

/** One person's upstream tokens, and who they are. */
export interface UpstreamGrant {
  /** The upstream provider's stable id for the account. */
  readonly subject: string;
  readonly accessToken: string;
  /** Absent when the provider gave none. */
  readonly refreshToken?: string;
  /** When the access token ends, in milliseconds. Absent: the provider did not say. */
  readonly expiresAt?: number;
  /**
   * When the request for the access token was sent, in milliseconds: its
   * life is counted from here, which says how long before `expiresAt` it is
   * replaced. Absent in a record written before this was kept.
   */
  readonly obtainedAt?: number;
  /** The scopes the provider granted. */
  readonly scopes: readonly string[];
  /** The claims `allow` was checked against. */
  readonly claims: Readonly<Record<string, ClaimValue>>;
}

/** One sign-in: one person, one client, one approval. Its tokens are not in it. */
export interface SignIn {
  /** The `sid` of the access tokens that came from it. */
  readonly id: string;
  readonly subject: string;
  readonly clientId: string;
  /** When it ends unless its refresh token is used before. */
  readonly endsAt: number;
}

/** A key that signs access tokens. */
export interface SigningKey {
  /** The key id: the RFC 7638 thumbprint of the public key. */
  readonly kid: string;
  readonly alg: "ES256";
  readonly privateJwk: JsonWebKey;
  readonly publicJwk: JsonWebKey;
  readonly createdAt: number;
  /**
   * When it stops being published. Set on a key that was replaced: tokens it
   * signed are accepted until then, and it signs no new one.
   */
  readonly withdrawAt?: number;
}

export interface SigningKeys {
  /** The key that signs. */
  readonly current: SigningKey;
  /** Every key a token is checked against: the current one, and those not yet withdrawn. */
  readonly published: readonly SigningKey[];
}

/** A person as `auth list` shows them. No token. */
export interface PersonInfo {
  readonly subject: string;
  /** When the tokens kept now were first stored. */
  readonly signedInAt: number;
  /** When their tokens were last read or written, to the minute. */
  readonly lastUsedAt: number;
  /** How many sign-ins of theirs have not ended. */
  readonly signIns: number;
}

export interface People {
  readonly people: readonly PersonInfo[];
  /** Records of a person that do not decrypt with the keys given. */
  readonly unreadable: number;
}

export type RenewOutcome =
  /** The new tokens are stored. */
  | "stored"
  /** The person was removed meanwhile. Nothing was stored: discard the new tokens. */
  | "removed"
  /** Other tokens were stored meanwhile, by a renewal or a new sign-in. Nothing was stored. */
  | "superseded";

export type EndOutcome =
  /** The tokens were still the ones kept. They are deleted, and the person's sign-ins ended. */
  | "ended"
  /** Nothing of the person was kept any more. */
  | "removed"
  /** Other tokens were stored meanwhile, by a renewal or a new sign-in. Nothing changed. */
  | "superseded";

export type RotateOutcome =
  /** The token was the current one. The next one is now, and it is spent. */
  | "rotated"
  /** The token was spent before. The sign-in has ended. */
  | "replayed"
  /**
   * The token was the current one and the sign-in cannot go on, so it has
   * ended: the person's tokens are gone, or it has as many spent tokens as
   * are remembered.
   */
  | "ended"
  /** No such sign-in, or a token that was never its own. Nothing changed. */
  | "unknown";

export interface RemovedPerson {
  /** The tokens that were kept, to revoke at the provider. Absent: there were none. */
  readonly grant?: UpstreamGrant;
  /** How many sign-ins were ended. */
  readonly signIns: number;
}

export interface KeyRotation {
  readonly current: SigningKey;
  /** Keys still published, each until its `withdrawAt`. */
  readonly kept: readonly SigningKey[];
  /** How many keys were withdrawn at once. */
  readonly withdrawn: number;
}

/** The SHA-256 digest of a refresh token, which is what is kept of it. */
export function refreshTokenDigest(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("base64url");
}

function unreadableValue(path: string, what: string): StoreError {
  return new StoreError(
    "damaged",
    `${what} in the store ${path} is not one this version of instant-mcp reads`,
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTime(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function checkSubject(subject: string): string {
  if (
    typeof subject !== "string" ||
    subject === "" ||
    subject.length > MAX_SUBJECT_LENGTH ||
    Buffer.from(subject, "utf8").toString("utf8") !== subject
  )
    throw new StoreError(
      "invalid-record",
      `a subject must be a string of 1 to ${MAX_SUBJECT_LENGTH} characters of well-formed text`,
    );
  return subject;
}

/** The grant, copied, or a {@link StoreError} when it is not one. */
export function checkGrant(grant: UpstreamGrant): UpstreamGrant {
  const { accessToken, refreshToken, expiresAt, obtainedAt, scopes, claims } =
    grant;
  const subject = checkSubject(grant.subject);
  const ok =
    typeof accessToken === "string" &&
    accessToken !== "" &&
    (refreshToken === undefined ||
      (typeof refreshToken === "string" && refreshToken !== "")) &&
    (expiresAt === undefined || isTime(expiresAt)) &&
    (obtainedAt === undefined || isTime(obtainedAt)) &&
    Array.isArray(scopes) &&
    scopes.every((scope) => typeof scope === "string") &&
    isObject(claims) &&
    Object.values(claims).every(
      (value) =>
        typeof value === "string" ||
        typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value)),
    );
  if (!ok)
    throw new StoreError(
      "invalid-record",
      "stored tokens must have an access token, and scopes, claims, a refresh token and an expiry of the right types",
    );
  return {
    subject,
    accessToken,
    ...(refreshToken !== undefined && { refreshToken }),
    ...(expiresAt !== undefined && { expiresAt }),
    ...(obtainedAt !== undefined && { obtainedAt }),
    scopes: [...scopes],
    // Own keys only, on an object with no prototype to reach.
    claims: Object.assign(
      Object.create(null) as Record<string, ClaimValue>,
      Object.fromEntries(Object.entries(claims)),
    ),
  };
}

/** A sign-in as its record keeps it. */
interface StoredSignIn extends SignIn {
  /** The digest of the refresh token that works now. */
  readonly current: string;
  /** The spent ones, oldest first: see {@link SPENT_BYTES}. */
  readonly spent: Buffer;
}

function sameDigest(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function spentEntry(digest: string, until: number): Buffer {
  const entry = Buffer.alloc(SPENT_BYTES);
  Buffer.from(digest, "base64url").copy(entry, 0, 0, SPENT_DIGEST_BYTES);
  entry.writeUInt32BE(
    Math.min(Math.ceil(until / MINUTE_MS), 0xffffffff),
    SPENT_DIGEST_BYTES,
  );
  return entry;
}

/** The entries of `spent` that are still remembered at `now`. */
function liveSpent(spent: Buffer, now: number): Buffer {
  const kept: Buffer[] = [];
  for (let at = 0; at + SPENT_BYTES <= spent.length; at += SPENT_BYTES) {
    if (spent.readUInt32BE(at + SPENT_DIGEST_BYTES) * MINUTE_MS > now)
      kept.push(spent.subarray(at, at + SPENT_BYTES));
  }
  return Buffer.concat(kept);
}

function wasSpent(spent: Buffer, digest: string): boolean {
  const prefix = Buffer.from(digest, "base64url").subarray(
    0,
    SPENT_DIGEST_BYTES,
  );
  if (prefix.length !== SPENT_DIGEST_BYTES) return false;
  let found = false;
  for (let at = 0; at + SPENT_BYTES <= spent.length; at += SPENT_BYTES) {
    // Every entry is compared, so the time taken says nothing about which.
    if (timingSafeEqual(spent.subarray(at, at + SPENT_DIGEST_BYTES), prefix))
      found = true;
  }
  return found;
}

function thumbprint(jwk: JsonWebKey): string {
  // RFC 7638: the required members of an EC key, in this order.
  return createHash("sha256")
    .update(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }))
    .digest("base64url");
}

function newSigningKey(now: number): SigningKey {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const publicJwk = publicKey.export({ format: "jwk" });
  return {
    kid: thumbprint(publicJwk),
    alg: "ES256",
    privateJwk: privateKey.export({ format: "jwk" }),
    publicJwk,
    createdAt: now,
  };
}

export interface PersonStoreOptions {
  /** The time, for tests. */
  readonly now?: () => number;
}

/**
 * The records of per-person sign-in, in a {@link FileSecretStore}.
 *
 * A record's owner is a keyed hash of the subject, and so is a sign-in's
 * name: a copy of the store without its key shows how many people signed in
 * and when, and no subject, token or key. The store binds each value to its
 * owner and name, so a record moved under another person does not decrypt;
 * the subject is in the value as well, and is compared when it is read.
 *
 * Every method reads the store as it is at that moment, also when another
 * process changed it, and every change is made under the store's lock. So a
 * person removed by a command is gone at the next call here, and nothing
 * written here puts back what was removed.
 */
export class PersonStore {
  readonly #store: FileSecretStore;
  readonly #now: () => number;

  constructor(store: FileSecretStore, options: PersonStoreOptions = {}) {
    this.#store = store;
    this.#now = options.now ?? (() => Date.now());
  }

  /** The path of the store, for messages. */
  get path(): string {
    return this.#store.path;
  }

  /** The person's upstream tokens; undefined when they have none stored. */
  async grant(subject: string): Promise<UpstreamGrant | undefined> {
    checkSubject(subject);
    const index = await this.#index();
    if (index === undefined) return undefined;
    const value = await this.#store.get(grantKey(index, subject));
    return value === undefined ? undefined : this.#parseGrant(value, subject);
  }

  /** Stores the tokens of a person who has just signed in, in place of any kept. */
  async putGrant(grant: UpstreamGrant): Promise<void> {
    const checked = checkGrant(grant);
    await this.#store.transact((tx) => {
      const index = indexIn(tx, true);
      tx.put(grantKey(index, checked.subject), renderGrant(checked));
      // It was for the tokens these replace.
      tx.delete(leaseKey(index, checked.subject));
    });
  }

  /**
   * Takes the lease for a renewal of `previous`, or says why not: another
   * process is renewing, or `previous` is not what is kept any more. `own`
   * is the id of a lease this process took before.
   */
  async startRenewal(
    previous: UpstreamGrant,
    own?: string,
  ): Promise<RenewalStart> {
    const subject = checkSubject(previous.subject);
    return this.#store.transact((tx): RenewalStart => {
      const index = indexIn(tx, false);
      if (index === undefined) return { state: "changed" };
      const key = leaseKey(index, subject);
      const value = tx.get(grantKey(index, subject));
      const grant =
        value === undefined ? undefined : this.#parseGrant(value, subject);
      if (grant === undefined || !sameTokens(grant, previous)) {
        endLease(tx, key, own);
        return { state: "changed" };
      }
      const lease = takeLease(tx, key, this.#now(), own);
      return lease.state === "busy" ? lease : { ...lease, grant };
    });
  }

  /** Ends the lease of a renewal that failed. */
  async stopRenewal(subject: string, lease: string): Promise<void> {
    checkSubject(subject);
    await this.#store.transact((tx) => {
      const index = indexIn(tx, false);
      if (index !== undefined) endLease(tx, leaseKey(index, subject), lease);
    });
  }

  /**
   * Stores renewed tokens, if `previous` is still what is kept. A renewal
   * that was in flight while the person was removed finds no record and
   * stores nothing: the caller discards `next`. One that finds other tokens
   * (a second renewal, or a new sign-in) stores nothing either. The same
   * change ends the renewal's `lease`.
   */
  async renewGrant(
    previous: UpstreamGrant,
    next: UpstreamGrant,
    lease?: string,
  ): Promise<RenewOutcome> {
    const checked = checkGrant(next);
    if (checked.subject !== previous.subject)
      throw new StoreError(
        "invalid-record",
        "renewed tokens must be of the same subject",
      );
    return this.#store.transact((tx): RenewOutcome => {
      const index = indexIn(tx, false);
      if (index === undefined) return "removed";
      endLease(tx, leaseKey(index, checked.subject), lease);
      const key = grantKey(index, checked.subject);
      const value = tx.get(key);
      if (value === undefined) return "removed";
      const kept = this.#parseGrant(value, checked.subject);
      if (!sameTokens(kept, previous)) return "superseded";
      tx.put(key, renderGrant(checked));
      return "stored";
    });
  }

  /**
   * Deletes the tokens of a person whose grant has ended at the provider,
   * and ends their sign-ins, if `previous` is still what is kept. Someone
   * who signed in again meanwhile keeps the tokens of that sign-in.
   */
  async endGrant(previous: UpstreamGrant, lease?: string): Promise<EndOutcome> {
    const subject = checkSubject(previous.subject);
    return this.#store.transact((tx): EndOutcome => {
      const index = indexIn(tx, false);
      if (index === undefined) return "removed";
      endLease(tx, leaseKey(index, subject), lease);
      const key = grantKey(index, subject);
      const value = tx.get(key);
      if (value === undefined) return "removed";
      const kept = this.#parseGrant(value, subject);
      if (!sameTokens(kept, previous)) return "superseded";
      tx.delete(key);
      for (const record of tx.list({
        kind: PERSON_KINDS.signIn,
        owner: ownerOf(index, subject),
      }))
        tx.delete(record);
      return "ended";
    });
  }

  /**
   * Deletes the person's upstream tokens and ends every sign-in of theirs.
   * Undefined when nothing of them was kept.
   */
  async removePerson(subject: string): Promise<RemovedPerson | undefined> {
    checkSubject(subject);
    return this.#store.transact((tx) => {
      const index = indexIn(tx, false);
      if (index === undefined) return undefined;
      const owner = ownerOf(index, subject);
      const key = grantKey(index, subject);
      let grant: UpstreamGrant | undefined;
      try {
        const value = tx.get(key);
        if (value !== undefined) grant = this.#parseGrant(value, subject);
      } catch (error) {
        // A record that cannot be read is removed all the same.
        if (!(error instanceof StoreError)) throw error;
      }
      const had = tx.delete(key);
      tx.delete(leaseKey(index, subject));
      let signIns = 0;
      for (const record of tx.list({ kind: PERSON_KINDS.signIn, owner })) {
        if (tx.delete(record)) signIns += 1;
      }
      if (!had && signIns === 0) return undefined;
      return { ...(grant !== undefined && { grant }), signIns };
    });
  }

  /** Everyone whose tokens are kept, by subject. */
  async people(): Promise<People> {
    const grants = await this.#store.list({ kind: PERSON_KINDS.grant });
    const signIns = await this.#store.list({ kind: PERSON_KINDS.signIn });
    const people: PersonInfo[] = [];
    let unreadable = 0;
    for (const record of grants) {
      let subject: string;
      try {
        const value = await this.#store.get(record);
        // Deleted since it was listed.
        if (value === undefined) continue;
        subject = this.#parseGrant(value).subject;
      } catch (error) {
        if (!(error instanceof StoreError) || error.code === "key-required")
          throw error;
        unreadable += 1;
        continue;
      }
      people.push({
        subject,
        signedInAt: record.createdAt,
        lastUsedAt: record.lastUsedAt,
        signIns: signIns.filter((s) => s.owner === record.owner).length,
      });
    }
    people.sort((a, b) =>
      a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0,
    );
    return { people, unreadable };
  }

  /**
   * Records a sign-in of a person whose tokens are stored, with the first
   * refresh token issued for it. Undefined, and nothing recorded, when the
   * person has no tokens stored: they were removed, or never signed in.
   */
  async startSignIn(input: {
    readonly subject: string;
    readonly clientId: string;
    readonly refreshToken: string;
    /** When it ends unless the refresh token is used before. */
    readonly endsAt: number;
  }): Promise<SignIn | undefined> {
    const { clientId, refreshToken, endsAt } = input;
    const subject = checkSubject(input.subject);
    if (typeof clientId !== "string" || clientId === "" || !isTime(endsAt))
      throw new StoreError(
        "invalid-record",
        "a sign-in must have a client id and a time at which it ends",
      );
    checkToken(refreshToken);
    const id = randomBytes(16).toString("base64url");
    return this.#store.transact((tx) => {
      const index = indexIn(tx, false);
      if (index === undefined) return undefined;
      if (tx.get(grantKey(index, subject)) === undefined) return undefined;
      const signIn: StoredSignIn = {
        id,
        subject,
        clientId,
        endsAt,
        current: refreshTokenDigest(refreshToken),
        spent: Buffer.alloc(0),
      };
      putSignIn(tx, index, signIn);
      return publicSignIn(signIn);
    });
  }

  /**
   * The sign-in an access token names, when the token may still be used:
   * the sign-in has not ended and the person's tokens are still stored.
   * Undefined otherwise, which is a request to refuse.
   */
  async signIn(subject: string, id: string): Promise<SignIn | undefined> {
    checkSubject(subject);
    if (typeof id !== "string" || id === "") return undefined;
    const index = await this.#index();
    if (index === undefined) return undefined;
    const value = await this.#store.get(signInKey(index, subject, id));
    if (value === undefined) return undefined;
    const signIn = this.#parseSignIn(value, subject, id);
    if ((await this.#store.get(grantKey(index, subject))) === undefined)
      return undefined;
    return publicSignIn(signIn);
  }

  /**
   * The sign-in with this id, whoever it belongs to, when its tokens may
   * still be used: as {@link signIn}, for a caller that holds the id and
   * not the subject (a refresh token names its sign-in, not the person).
   */
  async findSignIn(id: string): Promise<SignIn | undefined> {
    const found = await this.#signInById(id);
    return found === undefined ? undefined : publicSignIn(found);
  }

  /**
   * What a refresh token is to the sign-in it names: the one that works
   * now, or one that was used before. Undefined when there is no such
   * sign-in, the person's tokens are gone, or the token was never its own.
   * Nothing changes: {@link rotateRefreshToken} is what uses a token.
   */
  async refreshToken(
    id: string,
    token: string,
  ): Promise<
    { readonly signIn: SignIn; readonly state: "current" | "spent" } | undefined
  > {
    if (typeof token !== "string" || token === "") return undefined;
    const found = await this.#signInById(id);
    if (found === undefined) return undefined;
    const digest = refreshTokenDigest(token);
    const signIn = publicSignIn(found);
    if (sameDigest(found.current, digest)) return { signIn, state: "current" };
    return wasSpent(liveSpent(found.spent, this.#now()), digest)
      ? { signIn, state: "spent" }
      : undefined;
  }

  /** Ends the sign-in with this id, whoever it belongs to. True when there was one. */
  async endSignInById(id: string): Promise<boolean> {
    if (typeof id !== "string" || id === "") return false;
    return this.#store.transact((tx) => {
      const index = indexIn(tx, false);
      if (index === undefined) return false;
      const name = hashed(index, "sign-in", id);
      let ended = false;
      for (const record of tx.list({ kind: PERSON_KINDS.signIn })) {
        if (record.name === name && tx.delete(record)) ended = true;
      }
      return ended;
    });
  }

  /**
   * Uses a refresh token once. The current one is replaced by `next` and
   * remembered as spent until `endsAt`. One that was spent before ends the
   * sign-in: whoever holds its current token, and its access tokens, is
   * refused from then on. Two calls with the same token never both rotate.
   */
  async rotateRefreshToken(input: {
    readonly subject: string;
    readonly id: string;
    /** The refresh token the client presented. */
    readonly presented: string;
    /** The refresh token it gets in return. */
    readonly next: string;
    /** When the sign-in now ends unless `next` is used before. */
    readonly endsAt: number;
  }): Promise<RotateOutcome> {
    const { id, presented, next, endsAt } = input;
    const subject = checkSubject(input.subject);
    checkToken(next);
    if (!isTime(endsAt))
      throw new StoreError("invalid-record", "a sign-in must end at a time");
    if (typeof id !== "string" || id === "" || typeof presented !== "string")
      return "unknown";
    const digest = refreshTokenDigest(presented);
    return this.#store.transact((tx): RotateOutcome => {
      const index = indexIn(tx, false);
      if (index === undefined) return "unknown";
      const key = signInKey(index, subject, id);
      const value = tx.get(key);
      if (value === undefined) return "unknown";
      const signIn = this.#parseSignIn(value, subject, id);
      const now = this.#now();
      const spent = liveSpent(signIn.spent, now);
      if (!sameDigest(signIn.current, digest)) {
        if (!wasSpent(spent, digest)) return "unknown";
        tx.delete(key);
        return "replayed";
      }
      if (
        // Removing a person ends their sign-ins; this is one whose tokens
        // went another way.
        tx.get(grantKey(index, subject)) === undefined ||
        // Forgetting a spent token would let its replay pass unseen.
        spent.length / SPENT_BYTES >= MAX_SPENT_TOKENS
      ) {
        tx.delete(key);
        return "ended";
      }
      putSignIn(tx, index, {
        ...signIn,
        endsAt,
        current: refreshTokenDigest(next),
        spent: Buffer.concat([spent, spentEntry(signIn.current, endsAt)]),
      });
      return "rotated";
    });
  }

  /** Ends one sign-in. True when there was one. */
  async endSignIn(subject: string, id: string): Promise<boolean> {
    checkSubject(subject);
    if (typeof id !== "string" || id === "") return false;
    return this.#store.transact((tx) => {
      const index = indexIn(tx, false);
      return index !== undefined && tx.delete(signInKey(index, subject, id));
    });
  }

  /**
   * The keys access tokens are signed with and checked against. Makes the
   * first key when there is none.
   */
  async signingKeys(): Promise<SigningKeys> {
    return this.#store.transact((tx) => {
      const published = this.#keysIn(tx);
      let current = currentOf(published);
      if (current === undefined) {
        current = newSigningKey(this.#now());
        putSigningKey(tx, current);
        published.push(current);
      }
      return { current, published };
    });
  }

  /**
   * The keys as they are kept now, without making one and without taking
   * the store's lock: what a server asks at each request. Undefined when no
   * key signs, which {@link signingKeys} then makes.
   */
  async publishedKeys(): Promise<SigningKeys | undefined> {
    const keys: SigningKey[] = [];
    for (const record of await this.#store.list({
      kind: PERSON_KINDS.signingKey,
      owner: SERVER_OWNER,
    })) {
      const value = await this.#store.get(record);
      // Withdrawn since it was listed.
      if (value === undefined) continue;
      keys.push(this.#parseSigningKey(value, record.name));
    }
    const published = sortKeys(keys);
    const current = currentOf(published);
    return current === undefined ? undefined : { current, published };
  }

  /**
   * Replaces the signing key. The key that signed until now stays published
   * until `withdrawOldAt`, so that tokens it signed are accepted until they
   * expire; at or before the present time it is withdrawn at once, which
   * ends every access token in use.
   */
  async rotateSigningKey(withdrawOldAt: number): Promise<KeyRotation> {
    if (!isTime(withdrawOldAt))
      throw new StoreError("invalid-record", "a key is withdrawn at a time");
    return this.#store.transact((tx) => {
      const now = this.#now();
      const kept: SigningKey[] = [];
      let withdrawn = 0;
      for (const key of this.#keysIn(tx)) {
        // A key that is already going keeps its time, unless this is sooner.
        const at = Math.min(key.withdrawAt ?? withdrawOldAt, withdrawOldAt);
        if (at <= now) {
          tx.delete(signingKeyRecord(key.kid));
          withdrawn += 1;
          continue;
        }
        const going = { ...key, withdrawAt: at };
        putSigningKey(tx, going);
        kept.push(going);
      }
      const current = newSigningKey(now);
      putSigningKey(tx, current);
      return { current, kept, withdrawn };
    });
  }

  /** The key that hashes subjects; undefined when nothing of anyone is kept. */
  async #index(): Promise<Buffer | undefined> {
    const value = await this.#store.get(INDEX);
    return value === undefined ? undefined : parseIndex(value);
  }

  #keysIn(tx: StoreTransaction): SigningKey[] {
    const keys: SigningKey[] = [];
    for (const record of tx.list({
      kind: PERSON_KINDS.signingKey,
      owner: SERVER_OWNER,
    })) {
      const value = tx.get(record);
      if (value === undefined) continue;
      keys.push(this.#parseSigningKey(value, record.name));
    }
    return sortKeys(keys);
  }

  /** A sign-in found by its id alone, when the person's tokens are still stored. */
  async #signInById(id: string): Promise<StoredSignIn | undefined> {
    if (typeof id !== "string" || id === "") return undefined;
    const index = await this.#index();
    if (index === undefined) return undefined;
    const name = hashed(index, "sign-in", id);
    for (const record of await this.#store.list({
      kind: PERSON_KINDS.signIn,
    })) {
      if (record.name !== name) continue;
      const value = await this.#store.get(record);
      if (value === undefined) return undefined;
      const signIn = this.#parseSignIn(value, undefined, id);
      // The record is kept under its person, and names them.
      if (record.owner !== ownerOf(index, signIn.subject))
        throw unreadableValue(this.path, "a sign-in's record");
      if (
        (await this.#store.get(grantKey(index, signIn.subject))) === undefined
      )
        return undefined;
      return signIn;
    }
    return undefined;
  }

  #parseGrant(value: string, subject?: string): UpstreamGrant {
    const bad = unreadableValue(this.path, "a person's record");
    let doc: unknown;
    try {
      doc = JSON.parse(value);
    } catch {
      throw bad;
    }
    if (!isObject(doc) || doc["v"] !== VALUE_VERSION) throw bad;
    let grant: UpstreamGrant;
    try {
      grant = checkGrant(doc as unknown as UpstreamGrant);
    } catch {
      throw bad;
    }
    // The store already refuses a record moved under another owner.
    if (subject !== undefined && grant.subject !== subject) throw bad;
    return grant;
  }

  #parseSignIn(
    value: string,
    /** Undefined: whoever the record names. */
    expected: string | undefined,
    id: string,
  ): StoredSignIn {
    const bad = unreadableValue(this.path, "a sign-in's record");
    let doc: unknown;
    try {
      doc = JSON.parse(value);
    } catch {
      throw bad;
    }
    if (!isObject(doc) || doc["v"] !== VALUE_VERSION) throw bad;
    const { subject, clientId, endsAt, current, spent } = doc;
    if (
      doc["id"] !== id ||
      typeof subject !== "string" ||
      subject === "" ||
      (expected !== undefined && subject !== expected) ||
      typeof clientId !== "string" ||
      !isTime(endsAt) ||
      typeof current !== "string" ||
      typeof spent !== "string"
    )
      throw bad;
    const entries = Buffer.from(spent, "base64url");
    if (entries.length % SPENT_BYTES !== 0) throw bad;
    return { id, subject, clientId, endsAt, current, spent: entries };
  }

  #parseSigningKey(value: string, name: string): SigningKey {
    const bad = unreadableValue(this.path, "a signing key's record");
    let doc: unknown;
    try {
      doc = JSON.parse(value);
    } catch {
      throw bad;
    }
    if (!isObject(doc) || doc["v"] !== VALUE_VERSION) throw bad;
    const { kid, alg, privateJwk, publicJwk, createdAt, withdrawAt } = doc;
    if (
      kid !== name ||
      alg !== "ES256" ||
      !isObject(privateJwk) ||
      !isObject(publicJwk) ||
      thumbprint(publicJwk) !== kid ||
      !isTime(createdAt) ||
      (withdrawAt !== undefined && !isTime(withdrawAt))
    )
      throw bad;
    return {
      kid,
      alg,
      privateJwk,
      publicJwk,
      createdAt,
      ...(withdrawAt !== undefined && { withdrawAt }),
    };
  }
}

function checkToken(token: string): void {
  if (typeof token !== "string" || token === "")
    throw new StoreError(
      "invalid-record",
      "a refresh token must be a string that is not empty",
    );
}

function parseIndex(value: string): Buffer {
  return Buffer.from(value, "base64url");
}

/**
 * The key that hashes subjects, read inside a change. With `create`, made
 * when there is none; without, undefined then, and nothing of anyone is
 * kept.
 */
function indexIn(tx: StoreTransaction, create: true): Buffer;
function indexIn(tx: StoreTransaction, create: false): Buffer | undefined;
function indexIn(tx: StoreTransaction, create: boolean): Buffer | undefined {
  const value = tx.get(INDEX);
  if (value !== undefined) return parseIndex(value);
  if (!create) return undefined;
  const made = randomBytes(32);
  tx.put(INDEX, made.toString("base64url"));
  return made;
}

function hashed(index: Buffer, what: string, text: string): string {
  return createHmac("sha256", index)
    .update(`${what}\0${text}`, "utf8")
    .digest("hex");
}

function ownerOf(index: Buffer, subject: string): string {
  return `p-${hashed(index, "subject", subject)}`;
}

function grantKey(index: Buffer, subject: string): RecordKey {
  return {
    kind: PERSON_KINDS.grant,
    owner: ownerOf(index, subject),
    name: GRANT_NAME,
  };
}

function leaseKey(index: Buffer, subject: string): RecordKey {
  return { ...grantKey(index, subject), kind: PERSON_KINDS.renewal };
}

function signInKey(index: Buffer, subject: string, id: string): RecordKey {
  return {
    kind: PERSON_KINDS.signIn,
    owner: ownerOf(index, subject),
    name: hashed(index, "sign-in", id),
  };
}

function signingKeyRecord(kid: string): RecordKey {
  return { kind: PERSON_KINDS.signingKey, owner: SERVER_OWNER, name: kid };
}

function renderGrant(grant: UpstreamGrant): string {
  return JSON.stringify({ v: VALUE_VERSION, ...grant });
}

function publicSignIn(signIn: StoredSignIn): SignIn {
  return {
    id: signIn.id,
    subject: signIn.subject,
    clientId: signIn.clientId,
    endsAt: signIn.endsAt,
  };
}

function putSignIn(
  tx: StoreTransaction,
  index: Buffer,
  signIn: StoredSignIn,
): void {
  tx.put(
    signInKey(index, signIn.subject, signIn.id),
    JSON.stringify({
      v: VALUE_VERSION,
      ...publicSignIn(signIn),
      current: signIn.current,
      spent: signIn.spent.toString("base64url"),
    }),
    // The store stops answering for it at that time, and deletes it.
    { expiresAt: signIn.endsAt },
  );
}

function putSigningKey(tx: StoreTransaction, key: SigningKey): void {
  tx.put(
    signingKeyRecord(key.kid),
    JSON.stringify({ v: VALUE_VERSION, ...key }),
    key.withdrawAt === undefined ? {} : { expiresAt: key.withdrawAt },
  );
}

/**
 * Those that are going first, in the order they go; the one that signs
 * last. Two keys can be made in the same millisecond.
 */
function sortKeys(keys: SigningKey[]): SigningKey[] {
  return keys.sort(
    (a, b) =>
      (a.withdrawAt ?? Infinity) - (b.withdrawAt ?? Infinity) ||
      a.createdAt - b.createdAt,
  );
}

function currentOf(keys: readonly SigningKey[]): SigningKey | undefined {
  return keys.filter((key) => key.withdrawAt === undefined).at(-1);
}
