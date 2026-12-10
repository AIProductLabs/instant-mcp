import { encodedForms, redact } from "../executor/result.js";
import { setOwn } from "../executor/own.js";

/**
 * A copy of a JSON value with every secret replaced in every string, the
 * names of members included. An upstream that repeats the credential or the
 * session id, in a result or in a definition, does not hand it on.
 */
export function redactJson<T>(value: T, secrets: readonly string[]): T {
  const forms = encodedForms(secrets);
  if (forms.length === 0) return value;
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") return redact(node, forms);
    if (Array.isArray(node)) return node.map(walk);
    if (node !== null && typeof node === "object") {
      // Defined, not assigned: a member named "__proto__" stays a member.
      const out: Record<string, unknown> = {};
      for (const [key, member] of Object.entries(node))
        setOwn(out, redact(key, forms), walk(member));
      return out;
    }
    return node;
  };
  return walk(value) as T;
}

/** The same for one string. */
export function redactText(text: string, secrets: readonly string[]): string {
  return redact(text, encodedForms(secrets));
}
