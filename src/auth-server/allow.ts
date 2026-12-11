/**
 * Who may sign in (specs/136-per-person-upstream, "Who may sign in", D-17).
 * Being able to sign in at the provider says nothing about being welcome
 * here: the answer is the configuration's, and the default is nobody.
 */
import type { UpstreamAllow } from "../config/index.js";
import type { SignedIn } from "./upstream.js";

/**
 * Whether `allow` admits the person the provider signed in. They must
 * satisfy every form that is present. Subjects and claims are compared
 * exactly, and by type: `email_verified: true` is not met by the text
 * "true". A section with no form admits nobody; the loader refuses one, and
 * this does not rely on it.
 */
export function admitted(
  allow: UpstreamAllow,
  person: Pick<SignedIn, "subject" | "claims">,
): boolean {
  const { subjects, claims, anyone } = allow;
  if (subjects === undefined && claims === undefined && anyone !== true)
    return false;
  if (subjects !== undefined && !subjects.includes(person.subject))
    return false;
  if (claims !== undefined) {
    for (const [name, wanted] of Object.entries(claims)) {
      // Own members only: a claim named like an object member finds nothing.
      if (!Object.hasOwn(person.claims, name)) return false;
      if (person.claims[name] !== wanted) return false;
    }
  }
  return true;
}

/**
 * The claims kept with a person's tokens: the ones `allow.claims` was
 * checked against, and no other part of their identity.
 */
export function checkedClaims(
  allow: UpstreamAllow,
  person: Pick<SignedIn, "claims">,
): Record<string, string | number | boolean> {
  // No prototype, so a claim named like an object member is only a member.
  const kept = Object.create(null) as Record<string, string | number | boolean>;
  for (const name of Object.keys(allow.claims ?? {})) {
    const value = Object.hasOwn(person.claims, name)
      ? person.claims[name]
      : undefined;
    if (value !== undefined) kept[name] = value;
  }
  return kept;
}
