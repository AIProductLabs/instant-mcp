/**
 * Whether `server.auth.allow` admits an access token (specs/253-oauth-allow).
 */
import type { ClaimValue, UpstreamAllow } from "../config/index.js";

/**
 * The claims must satisfy every form that is present. Values are compared
 * exactly, and by type: `true` is not met by the text "true". A claim that is
 * a list, such as `groups`, is met when one of its members is the value; a
 * list has no other reading here, because the configuration names one value.
 * A section with no form admits nobody; the loader refuses one, and this
 * does not rely on it.
 */
export function admitsToken(
  allow: UpstreamAllow,
  token: Readonly<Record<string, unknown>>,
): boolean {
  const { subjects, claims, anyone } = allow;
  const wanted = Object.entries(claims ?? {});
  if (subjects === undefined && wanted.length === 0) return anyone === true;
  if (subjects !== undefined) {
    const { sub } = token;
    if (typeof sub !== "string" || !subjects.includes(sub)) return false;
  }
  return wanted.every(
    ([name, value]) =>
      // Own members only: a claim named like an object member finds nothing.
      Object.hasOwn(token, name) && carries(token[name], value),
  );
}

function carries(value: unknown, wanted: ClaimValue): boolean {
  return Array.isArray(value) ? value.includes(wanted) : value === wanted;
}
