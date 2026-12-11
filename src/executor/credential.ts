/**
 * What credential providers share: telling two credentials apart, and when
 * a token that expires is replaced.
 */
import type { AppliedCredential } from "./types.js";

/**
 * Whether two credentials put the same headers on a request. Header names
 * are compared without regard to case, values exactly.
 */
export function sameCredential(
  a: AppliedCredential,
  b: AppliedCredential,
): boolean {
  const lower = (credential: AppliedCredential) =>
    new Map(
      Object.entries(credential.headers).map(([name, value]) => [
        name.toLowerCase(),
        value,
      ]),
    );
  const left = lower(a);
  const right = lower(b);
  if (left.size !== right.size) return false;
  for (const [name, value] of left) if (right.get(name) !== value) return false;
  return true;
}

/** A token is replaced this long before it expires, or a tenth of its life if that is less. */
export const MAX_RENEW_MARGIN_MS = 60_000;

/** When a token is replaced and when it is no longer sent. */
export interface TokenTimes {
  /** From here on a new token is asked for. */
  readonly renewAt: number;
  /** From here on the token is not sent. */
  readonly expiresAt: number;
}

/**
 * The times of a token that lives `lifetimeMs`, counted from `askedAt`: when
 * the request for it was sent, not when the answer arrived. The server that
 * issued it counted from no earlier than that, so a slow answer shortens
 * the time the token is used and never lets it be sent after it expired.
 *
 * It is replaced before it expires because a write is never sent twice: a
 * write that met an expired token would hand its `401` to the agent.
 */
export function tokenTimes(askedAt: number, lifetimeMs: number): TokenTimes {
  return {
    renewAt:
      askedAt + lifetimeMs - Math.min(MAX_RENEW_MARGIN_MS, lifetimeMs / 10),
    expiresAt: askedAt + lifetimeMs,
  };
}

/**
 * The life a token response states (`expires_in`), in milliseconds, or
 * undefined when it states none that can be used. Seconds as a number; some
 * servers send a string of digits.
 */
export function statedLifetimeMs(expiresIn: unknown): number | undefined {
  const seconds =
    typeof expiresIn === "string" && /^\d{1,12}$/.test(expiresIn)
      ? Number(expiresIn)
      : expiresIn;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0
    ? seconds * 1000
    : undefined;
}
