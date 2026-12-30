/**
 * The record that says a renewal is running: at most one process at a time
 * sends a refresh token. A provider that replaces refresh tokens refuses
 * the second of two requests with the same one, and the sign-in is lost.
 * See specs/316-account-refresh-token, "One renewal at a time, across
 * processes".
 *
 * A lease does not expire by itself. One that is left over means that its
 * process died, or that it holds new tokens it could not store yet, and
 * whoever takes it over first gives that process time to store them.
 */
import { randomBytes } from "node:crypto";
import type { RecordKey, StoreTransaction } from "../store/index.js";
import type { UpstreamGrant } from "./store.js";

/**
 * A lease older than this may be taken over. Reading a discovery document
 * and the token request are each given up after 10 seconds, so no request
 * of its holder is still running.
 */
export const LEASE_MS = 30_000;

export type RenewalStart<G extends UpstreamGrant = UpstreamGrant> =
  | {
      /**
       * `taken`: the caller may send the refresh token. `taken-over`: from
       * a holder that is gone or could not store its answer. The caller
       * waits, and asks again with the lease's id, before it sends anything.
       */
      readonly state: "taken" | "taken-over";
      readonly lease: string;
      /** What is stored at this moment. */
      readonly grant: G;
    }
  /** Another process is renewing. Nothing changed. */
  | { readonly state: "busy" }
  /** Other tokens are stored than the caller has, or none. It holds no lease. */
  | { readonly state: "changed" };

function parse(
  value: string,
): { readonly id: string; readonly at: number } | undefined {
  try {
    const { id, at } = JSON.parse(value) as Record<string, unknown>;
    return typeof id === "string" && typeof at === "number"
      ? { id, at }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Takes the lease at `key`, or confirms the one with the id `own`. */
export function takeLease(
  tx: StoreTransaction,
  key: RecordKey,
  now: number,
  own?: string,
):
  | { readonly state: "taken" | "taken-over"; readonly lease: string }
  | { readonly state: "busy" } {
  const value = tx.get(key);
  const found = value === undefined ? undefined : parse(value);
  const mine = found !== undefined && found.id === own;
  // Either way: a clock that was set back must not keep a lease for longer.
  if (found !== undefined && !mine && Math.abs(now - found.at) < LEASE_MS)
    return { state: "busy" };
  const lease = mine ? found.id : randomBytes(12).toString("base64url");
  tx.put(key, JSON.stringify({ id: lease, at: now }));
  return {
    state: value === undefined || mine ? "taken" : "taken-over",
    lease,
  };
}

/** Ends the lease at `key` if it is the one with the id `own`. */
export function endLease(
  tx: StoreTransaction,
  key: RecordKey,
  own: string | undefined,
): void {
  if (own === undefined) return;
  const value = tx.get(key);
  if (value !== undefined && parse(value)?.id === own) tx.delete(key);
}

type Tokens = Pick<UpstreamGrant, "accessToken" | "refreshToken">;

/** Whether two grants hold the same tokens. */
export function sameTokens(a: Tokens, b: Tokens): boolean {
  return a.accessToken === b.accessToken && a.refreshToken === b.refreshToken;
}

/**
 * Whether nothing changed in the store between two grants read from it: the
 * same tokens, and, for one account, the same sign-in beside a given token.
 * That token is the operator's and stays the same when a person signs in.
 */
export function sameStored(
  a: Tokens & { readonly base?: Tokens },
  b: Tokens & { readonly base?: Tokens },
): boolean {
  return (
    sameTokens(a, b) &&
    (a.base === undefined || b.base === undefined
      ? a.base === b.base
      : sameTokens(a.base, b.base))
  );
}
