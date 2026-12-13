/** The time `http.maxCallsPerMinute` counts in. */
const WINDOW_MS = 60_000;

/** The room one call takes in the limit, from when it may go on. */
export interface CallSlot {
  /**
   * The call's request leaves now: the call counts for one minute from this
   * moment. Only the first time matters, so a redirect is not counted again.
   */
  use(): void;
  /** The call ended and nothing was sent: it does not count. No effect after `use`. */
  release(): void;
}

/**
 * At most `limit` calls in any 60 seconds (`http.maxCallsPerMinute`,
 * specs/219-call-limit). It keeps the time of each counted call, so no
 * minute, wherever it begins, has more calls than the limit.
 *
 * A call takes its room before it waits for anything, and in one step, so
 * calls at the same moment cannot pass together. While it waits (for a
 * credential, for a handshake) the room is held.
 */
export class CallLimiter {
  /** When each call of the last minute was sent, oldest first. */
  #used: number[] = [];
  /** Calls that have room and have not sent anything yet. */
  #held = 0;

  constructor(
    readonly limit: number,
    /** Milliseconds that never go back, unlike the time of day. */
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** Room for one call, or the message that says there is none. */
  take(): CallSlot | { readonly refused: string } {
    const now = this.now();
    this.#used = this.#used.filter((at) => now - at < WINDOW_MS);
    if (this.#used.length + this.#held >= this.limit) {
      // With every room held by a call that is about to be sent, the first
      // becomes free a minute from now.
      const oldest = this.#used[0] ?? now;
      const seconds = Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000));
      return {
        refused: `the limit of ${this.limit} call${this.limit === 1 ? "" : "s"} per minute (http.maxCallsPerMinute) is reached; try again in ${seconds} second${seconds === 1 ? "" : "s"}`,
      };
    }
    this.#held++;
    let open = true;
    const close = () => {
      if (!open) return false;
      open = false;
      this.#held--;
      return true;
    };
    return {
      use: () => {
        if (close()) this.#used.push(this.now());
      },
      release: () => void close(),
    };
  }
}
