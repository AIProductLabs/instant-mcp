/**
 * What the store keeps for one account's sign-in
 * (specs/316-account-refresh-token, "What the store keeps"): the sign-in
 * itself, one **ended mark** for each given token that must not be sent
 * again, and the lease of a running renewal.
 *
 * It answers the same questions as {@link PersonStore}, for one account in
 * place of each person, so that the renewal is the same code. What an
 * answer of the provider does to the records is decided here, inside one
 * change, by the table "What an answer does to the store".
 */
import { createHash, randomBytes } from "node:crypto";
import {
  SERVER_OWNER,
  StoreError,
  type FileSecretStore,
  type RecordKey,
  type StoreTransaction,
} from "../store/index.js";
import { endLease, sameTokens, takeLease, type RenewalStart } from "./lease.js";
import {
  checkGrant,
  refreshTokenDigest,
  type EndOutcome,
  type RenewOutcome,
  type UpstreamGrant,
} from "./store.js";
import type { OAuthProvider, UpstreamTokens } from "./upstream.js";

/** The kinds of record one account's sign-in keeps in the store. */
export const ACCOUNT_KINDS = {
  signIn: "auth.account",
  /** One for each token that ended. Kept until a person deletes it. */
  ended: "auth.account-ended",
  lease: "auth.account-renewal",
  /** Written and deleted at once: it shows that the store can be written. */
  probe: "auth.account-probe",
} as const;

/** The `subject` of the account's grant: every call is for this one. */
export const ACCOUNT_SUBJECT = "account";

const SIGN_IN: RecordKey = {
  kind: ACCOUNT_KINDS.signIn,
  owner: SERVER_OWNER,
  name: "1",
};
const LEASE: RecordKey = { ...SIGN_IN, kind: ACCOUNT_KINDS.lease };
const PROBE: RecordKey = { ...SIGN_IN, kind: ACCOUNT_KINDS.probe };
const PROBE_MS = 60_000;
const VALUE_VERSION = 1;

type Tokens = Pick<UpstreamGrant, "accessToken" | "refreshToken">;

/** The account's tokens, and what an answer about them is compared with. */
export interface AccountGrant extends UpstreamGrant {
  readonly refreshToken: string;
  /** The sign-in that was stored when this was read. Absent: none was. */
  readonly base?: Tokens;
  /** Which sign-in of a person `base` is from. See {@link StoredSignIn}. */
  readonly signInId?: string;
  /**
   * The digest of the given token: the one the sign-in started from, or,
   * with `sendsGiven`, the one that is about to be sent itself.
   */
  readonly given?: string;
  /** The refresh token is the operator's, and nothing came of it yet. */
  readonly sendsGiven: boolean;
}

/** The sign-in as its record keeps it. */
interface StoredSignIn {
  readonly grant: UpstreamGrant & { readonly refreshToken: string };
  readonly given?: string;
  /**
   * Made when a person signs in, and kept over its renewals. So a sign-in
   * that a person made since is told from one that was only renewed.
   * Absent: it started from a given token.
   */
  readonly id?: string;
  /** The provider's stable id for the account, when `identity` is configured. */
  readonly account?: string;
  /** When the sign-in began. Absent: a version that did not keep it wrote it. */
  readonly since?: number;
}

/** What `auth status` says of the records. No token is in it. */
export interface AccountStatus {
  /** The sign-in that is stored, whether or not a call uses it now. */
  readonly signIn?: {
    readonly account?: string;
    readonly since?: number;
    readonly scopes: readonly string[];
    readonly expiresAt?: number;
  };
  /**
   * What a call does: use the stored sign-in, send the given token first,
   * or fail, because the given token ended or because there is nothing.
   */
  readonly next: "stored" | "given" | "refused" | "logout" | "nothing";
}

/**
 * Why a token must not be sent again.
 *
 * - `refused`: the provider said that the grant ended.
 * - `logout`: `auth logout` ended it.
 * - `superseded`: a sign-in that began later took its place. That sign-in
 *   is the one to use, also where the variable still has the old token.
 */
type EndedBy = "refused" | "logout" | "superseded";

interface Mark {
  readonly by: EndedBy;
  /** With `refused`: the digest of the refresh token the provider refused. */
  readonly refused?: string;
}

export interface AccountStoreOptions {
  /** The provider and the client a stored token is bound to. */
  readonly provider: Pick<
    OAuthProvider,
    "issuer" | "tokenEndpoint" | "clientId"
  >;
  /** The given token, as the environment has it now. Absent: the configuration names none. */
  readonly givenToken?: () => string | undefined;
  /** The time, for tests. */
  readonly now?: () => number;
}

/** What `auth logout` ended, to revoke at the provider. */
export interface EndedAccount {
  /** The stored refresh token. */
  readonly refreshToken?: string;
  /** The given token, when the caller passed one. */
  readonly given?: string;
  /** A sign-in for another provider or client was there, and is deleted too. */
  readonly other?: true;
}

/** The records of one account's sign-in, in a {@link FileSecretStore}. */
export class AccountStore {
  readonly #store: FileSecretStore;
  readonly #provider: string;
  readonly #clientId: string;
  readonly #givenToken: () => string | undefined;
  readonly #now: () => number;

  constructor(store: FileSecretStore, options: AccountStoreOptions) {
    const { issuer, tokenEndpoint, clientId } = options.provider;
    this.#store = store;
    this.#provider = issuer ?? tokenEndpoint ?? "";
    this.#clientId = clientId;
    this.#givenToken = options.givenToken ?? (() => undefined);
    this.#now = options.now ?? (() => Date.now());
  }

  /**
   * The tokens a call uses, by the table "Which token is used". A given
   * token nothing came of yet is a grant whose access token has ended, so
   * it is renewed before anything is sent. Undefined: a person must sign
   * in, or give another token.
   */
  async grant(): Promise<AccountGrant | undefined> {
    const given = this.#given();
    // The mark first: a sign-in that ends between the two reads is then
    // missing, and what is about to be sent is checked again in `startRenewal`.
    const mark =
      given === undefined
        ? undefined
        : await this.#store.get(this.#markKey("given", given.digest));
    return this.#choose(
      given,
      mark === undefined ? undefined : this.#parseMark(mark),
      this.#parseSignIn(await this.#store.get(SIGN_IN)),
    );
  }

  /** What is stored, and what a call would do with it. */
  async status(): Promise<AccountStatus> {
    const given = this.#given();
    const value =
      given === undefined
        ? undefined
        : await this.#store.get(this.#markKey("given", given.digest));
    const mark = value === undefined ? undefined : this.#parseMark(value);
    const signIn = this.#parseSignIn(await this.#store.get(SIGN_IN));
    const grant = this.#choose(given, mark, signIn);
    return {
      ...(signIn !== undefined && {
        signIn: {
          ...(signIn.account !== undefined && { account: signIn.account }),
          ...(signIn.since !== undefined && { since: signIn.since }),
          scopes: signIn.grant.scopes,
          ...(signIn.grant.expiresAt !== undefined && {
            expiresAt: signIn.grant.expiresAt,
          }),
        },
      }),
      next:
        grant !== undefined
          ? grant.sendsGiven
            ? "given"
            : "stored"
          : mark?.by === "refused" || mark?.by === "logout"
            ? mark.by
            : "nothing",
    };
  }

  /**
   * Rejects when the store cannot be written: asked before a person signs
   * in, because what they get then has to be stored. Leaves nothing behind.
   */
  async checkWritable(): Promise<void> {
    await this.#store.transact((tx) =>
      tx.put(PROBE, "{}", { expiresAt: this.#now() + PROBE_MS }),
    );
    await this.#store.transact((tx) => tx.delete(PROBE));
  }

  /** Stores the tokens of a person who has just signed in, in place of any kept. */
  async putSignIn(
    tokens: UpstreamTokens & { readonly refreshToken: string },
    account?: string,
  ): Promise<void> {
    const grant = checkGrant({
      subject: ACCOUNT_SUBJECT,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      obtainedAt: tokens.obtainedAt,
      ...(tokens.expiresAt !== undefined && { expiresAt: tokens.expiresAt }),
      scopes: tokens.scopes ?? [],
      claims: {},
    });
    await this.#store.transact((tx) => {
      const before = this.#signInIn(tx);
      // A server that still has the old token in its variable must not
      // replace this sign-in with it.
      if (before?.given !== undefined)
        this.#putMark(tx, "given", before.given, { by: "superseded" });
      this.#putSignIn(tx, grant, {
        id: randomBytes(12).toString("base64url"),
        ...(account !== undefined && { account }),
        since: this.#now(),
      });
      tx.delete(LEASE);
    });
  }

  /**
   * Ends the sign-in, and the given token with it: no process on this store
   * sends either again. All of it is one change, so a store that cannot be
   * written leaves everything as it was. Returns what to revoke.
   */
  async logout(given?: string): Promise<EndedAccount> {
    return this.#store.transact((tx) => {
      const signIn = this.#signInIn(tx);
      const other = signIn === undefined && tx.get(SIGN_IN) !== undefined;
      // Of every mark: a process that still holds newer tokens of a grant
      // that was refused must find that a person ended it since.
      for (const record of tx.list({
        kind: ACCOUNT_KINDS.ended,
        owner: SERVER_OWNER,
      })) {
        if (record.name.startsWith("sent-")) tx.delete(record);
        else this.#writeMark(tx, record, { by: "logout" });
      }
      const digest =
        given === undefined ? undefined : refreshTokenDigest(given);
      for (const ended of [signIn?.given, digest])
        if (ended !== undefined)
          this.#putMark(tx, "given", ended, { by: "logout" });
      tx.delete(SIGN_IN);
      tx.delete(LEASE);
      return {
        ...(signIn !== undefined && {
          refreshToken: signIn.grant.refreshToken,
        }),
        ...(given !== undefined && { given }),
        ...(other && { other }),
      };
    });
  }

  /**
   * Takes the lease for a renewal of `previous`, or says why not. Also not
   * when a person signed in since `previous` was read: that sign-in is used
   * in place of a given token that was about to be sent. One that another
   * process only renewed since still gives way to the operator's new token.
   */
  async startRenewal(
    previous: UpstreamGrant & Partial<AccountGrant>,
    own?: string,
  ): Promise<RenewalStart<AccountGrant>> {
    const given = this.#given();
    return this.#store.transact((tx): RenewalStart<AccountGrant> => {
      const signIn = this.#signInIn(tx);
      const grant = this.#choose(
        given,
        given === undefined
          ? undefined
          : this.#markIn(tx, "given", given.digest),
        signIn,
      );
      const later =
        previous.sendsGiven === true &&
        signIn?.id !== undefined &&
        signIn.id !== previous.signInId;
      if (later) this.#supersede(tx, previous, signIn);
      if (grant === undefined || later || !sameTokens(grant, previous)) {
        endLease(tx, LEASE, own);
        return { state: "changed" };
      }
      const lease = takeLease(tx, LEASE, this.#now(), own);
      return lease.state === "busy" ? lease : { ...lease, grant };
    });
  }

  /** Ends the lease of a renewal that failed. */
  async stopRenewal(_subject: string, lease: string): Promise<void> {
    await this.#store.transact((tx) => endLease(tx, LEASE, lease));
  }

  /** The column "New tokens arrived" of the table. */
  async renewGrant(
    previous: AccountGrant,
    next: UpstreamGrant,
    lease?: string,
  ): Promise<RenewOutcome> {
    const checked = checkGrant(next);
    return this.#store.transact((tx): RenewOutcome => {
      endLease(tx, LEASE, lease);
      const found = this.#compare(tx, previous);
      if (found.row === "another") {
        this.#supersede(tx, previous, found.signIn);
        return "superseded";
      }
      if (found.row === "logout" || found.row === "gone") return "removed";
      const { given, sendsGiven, signInId } = previous;
      const account = found.signIn?.account;
      // A given token begins a sign-in of its own.
      const since = sendsGiven ? this.#now() : found.signIn?.since;
      this.#putSignIn(tx, checked, {
        ...(given !== undefined && { given }),
        ...(!sendsGiven && signInId !== undefined && { id: signInId }),
        ...(account !== undefined && !sendsGiven && { account }),
        ...(since !== undefined && { since }),
      });
      if (found.row === "refused") tx.delete(this.#refusedKey(previous));
      return "stored";
    });
  }

  /** The column "The provider says the grant ended" of the table. */
  async endGrant(previous: AccountGrant, lease?: string): Promise<EndOutcome> {
    return this.#store.transact((tx): EndOutcome => {
      endLease(tx, LEASE, lease);
      const found = this.#compare(tx, previous);
      if (found.row === "another") {
        this.#supersede(tx, previous, found.signIn);
        return "superseded";
      }
      if (found.row !== "same") return "removed";
      // A new given token that is refused does not cost the old sign-in.
      if (!previous.sendsGiven) tx.delete(SIGN_IN);
      this.#writeMark(tx, this.#refusedKey(previous), {
        by: "refused",
        refused: refreshTokenDigest(previous.refreshToken),
      });
      return "ended";
    });
  }

  /**
   * The first row of the table that fits: what the store has now, compared
   * with what it had when the renewal of `previous` began.
   */
  #compare(
    tx: StoreTransaction,
    previous: AccountGrant,
  ):
    | { readonly row: "another"; readonly signIn: StoredSignIn }
    | {
        readonly row: "logout" | "refused" | "same" | "gone";
        readonly signIn?: StoredSignIn;
      } {
    const signIn = this.#signInIn(tx);
    if (
      signIn !== undefined &&
      (previous.base === undefined || !sameTokens(signIn.grant, previous.base))
    )
      return { row: "another", signIn };
    const kept = signIn === undefined ? {} : { signIn };
    if (
      previous.given !== undefined &&
      this.#markIn(tx, "given", previous.given)?.by === "logout"
    )
      return { row: "logout", ...kept };
    const refused = tx.get(this.#refusedKey(previous));
    if (
      refused !== undefined &&
      this.#parseMark(refused).refused ===
        refreshTokenDigest(previous.refreshToken)
    )
      return { row: "refused", ...kept };
    return (signIn === undefined) === (previous.base === undefined)
      ? { row: "same", ...kept }
      : { row: "gone" };
  }

  /**
   * A given token that lost to a sign-in stored since its request began:
   * it is not sent again, and that sign-in is used in its place.
   */
  #supersede(
    tx: StoreTransaction,
    previous: Partial<AccountGrant>,
    signIn: StoredSignIn,
  ): void {
    const { given, sendsGiven } = previous;
    if (
      sendsGiven === true &&
      given !== undefined &&
      signIn.given !== given &&
      this.#markIn(tx, "given", given) === undefined
    )
      this.#putMark(tx, "given", given, { by: "superseded" });
  }

  #given(): { readonly token: string; readonly digest: string } | undefined {
    const token = this.#givenToken();
    return token === undefined || token === ""
      ? undefined
      : { token, digest: refreshTokenDigest(token) };
  }

  /** The table "Which token is used". */
  #choose(
    given: { readonly token: string; readonly digest: string } | undefined,
    mark: Mark | undefined,
    signIn: StoredSignIn | undefined,
  ): AccountGrant | undefined {
    if (mark !== undefined && mark.by !== "superseded") return undefined;
    if (
      given === undefined ||
      mark !== undefined ||
      signIn?.given === given.digest
    )
      return signIn === undefined
        ? undefined
        : {
            ...signIn.grant,
            base: signIn.grant,
            ...(signIn.id !== undefined && { signInId: signIn.id }),
            ...(signIn.given !== undefined && { given: signIn.given }),
            sendsGiven: false,
          };
    return {
      subject: ACCOUNT_SUBJECT,
      // Never sent: it ended before it began.
      accessToken: "",
      expiresAt: 0,
      refreshToken: given.token,
      scopes: [],
      claims: {},
      ...(signIn !== undefined && { base: signIn.grant }),
      ...(signIn?.id !== undefined && { signInId: signIn.id }),
      given: given.digest,
      sendsGiven: true,
    };
  }

  /**
   * The name says which provider and client a mark is for, so it counts
   * again when the configuration is set back to them. `given`: the token is
   * the operator's. `sent`: a sign-in that started from no given token.
   */
  #markKey(what: "given" | "sent", digest: string): RecordKey {
    const name = createHash("sha256")
      .update(JSON.stringify([this.#provider, this.#clientId, digest]))
      .digest("base64url");
    return {
      kind: ACCOUNT_KINDS.ended,
      owner: SERVER_OWNER,
      name: `${what}-${name}`,
    };
  }

  /** Where a refusal of the token of `previous` is marked. */
  #refusedKey(previous: AccountGrant): RecordKey {
    return previous.given !== undefined
      ? this.#markKey("given", previous.given)
      : this.#markKey("sent", refreshTokenDigest(previous.refreshToken));
  }

  #putMark(
    tx: StoreTransaction,
    what: "given" | "sent",
    digest: string,
    mark: Mark,
  ): void {
    this.#writeMark(tx, this.#markKey(what, digest), mark);
  }

  #writeMark(tx: StoreTransaction, key: RecordKey, mark: Mark): void {
    tx.put(
      key,
      JSON.stringify({ v: VALUE_VERSION, ...mark, at: this.#now() }),
      { keepUnused: true },
    );
  }

  #markIn(
    tx: StoreTransaction,
    what: "given" | "sent",
    digest: string,
  ): Mark | undefined {
    const value = tx.get(this.#markKey(what, digest));
    return value === undefined ? undefined : this.#parseMark(value);
  }

  #parseMark(value: string): Mark {
    const { by, refused } = this.#parse(value);
    if (
      (by !== "refused" && by !== "logout" && by !== "superseded") ||
      (refused !== undefined && typeof refused !== "string")
    )
      throw this.#unreadable();
    return { by, ...(refused !== undefined && { refused }) };
  }

  #signInIn(tx: StoreTransaction): StoredSignIn | undefined {
    return this.#parseSignIn(tx.get(SIGN_IN));
  }

  /** The sign-in, when it is of the configured provider and client. */
  #parseSignIn(value: string | undefined): StoredSignIn | undefined {
    if (value === undefined) return undefined;
    const doc = this.#parse(value);
    const { provider, clientId, given, id, account, since } = doc;
    // The refresh token is sent only to the provider and client it is from.
    if (provider !== this.#provider || clientId !== this.#clientId)
      return undefined;
    let grant: UpstreamGrant;
    try {
      grant = checkGrant(doc as unknown as UpstreamGrant);
    } catch {
      throw this.#unreadable();
    }
    const { refreshToken } = grant;
    if (
      refreshToken === undefined ||
      (given !== undefined && typeof given !== "string") ||
      (id !== undefined && typeof id !== "string") ||
      (account !== undefined && typeof account !== "string") ||
      (since !== undefined && typeof since !== "number")
    )
      throw this.#unreadable();
    return {
      grant: { ...grant, refreshToken },
      ...(given !== undefined && { given }),
      ...(id !== undefined && { id }),
      ...(account !== undefined && { account }),
      ...(since !== undefined && { since }),
    };
  }

  #putSignIn(
    tx: StoreTransaction,
    grant: UpstreamGrant,
    about: Omit<StoredSignIn, "grant">,
  ): void {
    tx.put(
      SIGN_IN,
      JSON.stringify({
        v: VALUE_VERSION,
        ...grant,
        provider: this.#provider,
        clientId: this.#clientId,
        ...about,
      }),
    );
  }

  #parse(value: string): Record<string, unknown> {
    let doc: unknown;
    try {
      doc = JSON.parse(value);
    } catch {
      throw this.#unreadable();
    }
    if (
      typeof doc !== "object" ||
      doc === null ||
      (doc as Record<string, unknown>)["v"] !== VALUE_VERSION
    )
      throw this.#unreadable();
    return doc as Record<string, unknown>;
  }

  #unreadable(): StoreError {
    return new StoreError(
      "damaged",
      `the account's record in the store ${this.#store.path} is not one this version of instant-mcp reads`,
    );
  }
}
