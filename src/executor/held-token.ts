import type { AppliedCredential, CredentialUnavailable } from "./types.js";
import { sameCredential } from "./credential.js";

/** A token that was obtained, and how long it is used. */
export interface HeldToken<Key> {
  readonly applied: AppliedCredential;
  /** What it was obtained with, so a changed secret is not served an old token. */
  readonly key: Key;
  /** When the answer arrived. Its life is counted from when it was asked for. */
  readonly obtainedAt: number;
  /** From here on a new token is asked for. */
  readonly renewAt: number;
  /** From here on the token is not sent. */
  readonly expiresAt: number;
}

/** A request that gave no token. */
export interface NotObtained {
  /** The reason, as it is at the time `now`. */
  readonly why: (now: number) => CredentialUnavailable;
  /** Until then nobody asks again with the same key. May be Infinity. */
  readonly retryAt: number;
}

export interface TokenKeeperOptions<Key, Token extends HeldToken<Key>> {
  readonly now: () => number;
  readonly sameKey: (a: Key, b: Key) => boolean;
  /** Asks for a token. Never rejects. */
  readonly request: (key: Key) => Promise<Token | NotObtained>;
}

/**
 * Holds one token for every caller, for the credentials that ask an endpoint
 * for theirs: it is asked for on first use and again shortly before it
 * expires, calls that arrive together share one request, and after a failure
 * nobody asks again before its time.
 */
export class TokenKeeper<Key, Token extends HeldToken<Key> = HeldToken<Key>> {
  readonly #options: TokenKeeperOptions<Key, Token>;
  #token: Token | undefined;
  #pending:
    | { readonly key: Key; readonly answer: Promise<Token | NotObtained> }
    | undefined;
  #failed: { readonly key: Key; readonly failure: NotObtained } | undefined;

  constructor(options: TokenKeeperOptions<Key, Token>) {
    this.#options = options;
  }

  get token(): Token | undefined {
    return this.#token;
  }

  /** What the request that is on its way was made with. */
  get pendingKey(): Key | undefined {
    return this.#pending?.key;
  }

  /** Ends with the request that is on its way. */
  get pending(): Promise<unknown> | undefined {
    return this.#pending?.answer;
  }

  async resolve(key: Key): Promise<AppliedCredential | CredentialUnavailable> {
    const { now, sameKey } = this.#options;
    const held = this.#token;
    const current =
      held !== undefined && sameKey(held.key, key) ? held : undefined;
    if (current !== undefined && now() < current.renewAt)
      return current.applied;
    const obtained = await this.#obtain(key);
    if ("applied" in obtained) return obtained.applied;
    // The token being replaced is still good until it expires.
    if (
      current !== undefined &&
      this.#token === current &&
      now() < current.expiresAt
    )
      return current.applied;
    return obtained.why(now());
  }

  /**
   * The upstream refused a token. Says whether another one is there already
   * (`replaced`), or the refused one was dropped and a new one is to be
   * asked for (`dropped`), or it stays (`kept`), because `mayDrop` says that
   * asking again would not help.
   *
   * While a request is on its way its answer is waited for: `dropped`.
   */
  refused(
    refused: AppliedCredential | undefined,
    mayDrop: (held: Token, isHeld: boolean | undefined) => boolean,
  ): "replaced" | "dropped" | "kept" {
    const held = this.#token;
    if (this.#pending !== undefined || held === undefined) return "dropped";
    const isHeld =
      refused === undefined ? undefined : sameCredential(held.applied, refused);
    if (isHeld === false) return "replaced";
    if (!mayDrop(held, isHeld)) return "kept";
    this.#token = undefined;
    return "dropped";
  }

  /**
   * One request at a time: whoever asks with the same key while it runs gets
   * its answer. A caller whose key differs, because a secret changed
   * meanwhile, waits for it to end and then asks for a token of its own: it
   * is never given the token of another key.
   */
  #obtain(key: Key): Promise<Token | NotObtained> {
    const { now, sameKey, request } = this.#options;
    const running = this.#pending;
    if (running !== undefined)
      return sameKey(running.key, key)
        ? running.answer
        : running.answer.then(() => this.#obtain(key));
    const failed = this.#failed;
    if (
      failed !== undefined &&
      sameKey(failed.key, key) &&
      now() < failed.failure.retryAt
    )
      return Promise.resolve(failed.failure);
    const answer = request(key).then((obtained) => {
      this.#pending = undefined;
      if ("applied" in obtained) {
        this.#failed = undefined;
        this.#token = obtained;
      } else {
        this.#failed = { key, failure: obtained };
      }
      return obtained;
    });
    this.#pending = { key, answer };
    return answer;
  }
}
