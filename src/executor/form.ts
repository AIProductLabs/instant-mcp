// The body of an `application/x-www-form-urlencoded` request. Every name and
// value goes through one serializer, so "&", "=", "%" and "+" in a value stay
// in that value. The checks before it cover what a server reads after
// decoding: a comma in a comma-joined list, brackets in a key, and a key that
// is the name of another field.
import type { FormField } from "../openapi/index.js";
import { quote } from "../openapi/sanitize.js";
import { ArgumentError } from "./argument-error.js";

type Pair = [name: string, value: string];

/** The one place where names and values are percent-encoded. */
function encodePairs(pairs: readonly Pair[]): string {
  for (const [name, value] of pairs) {
    try {
      // The serializer would replace a lone surrogate without saying so.
      encodeURIComponent(name + "\n" + value);
    } catch {
      throw new ArgumentError(
        `form field ${quote(name)} is not valid Unicode text`,
      );
    }
  }
  return new URLSearchParams(pairs as Pair[]).toString();
}

function scalar(field: string, value: unknown): string {
  if (
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return String(value);
  throw new ArgumentError(
    value === null
      ? `form field ${quote(field)} has a null, which a form cannot carry; leave it out`
      : `form field ${quote(field)} has a nested value the description defines no encoding for`,
  );
}

/** Joins the parts of one value with commas. */
function joined(field: string, parts: readonly string[]): string {
  if (parts.some((part) => part.includes(",")))
    throw new ArgumentError(
      `form field ${quote(field)} is sent as a comma-separated list, so its values must not contain a comma`,
    );
  return parts.join(",");
}

/**
 * Encode a validated body as a form. Only the declared fields are sent, each
 * as the description says. A value that has no exact form is refused, never
 * changed or dropped. `omitted` names the described fields that are not
 * sent; a key of an object may not set one of those either.
 */
export function encodeForm(
  body: unknown,
  fields: readonly FormField[],
  omitted: readonly string[] = [],
): string {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    throw new ArgumentError("the form body must be an object");
  const known = new Map(fields.map((field) => [field.name, field]));
  const reserved = new Set([...known.keys(), ...omitted]);
  /** Which field wrote a name that came from an argument. */
  const owners = new Map<string, string>();
  const pairs: Pair[] = [];

  for (const [name, value] of Object.entries(body as object) as [
    string,
    unknown,
  ][]) {
    const field = known.get(name);
    if (field === undefined)
      throw new ArgumentError(`${quote(name)} is not a field of the form`);
    const deep = field.style === "deepObject";
    if (typeof value !== "object" || value === null) {
      const text = scalar(name, value);
      if (deep)
        throw new ArgumentError(`form field ${quote(name)} must be an object`);
      pairs.push([name, text]);
      continue;
    }
    if (Object.keys(value).length === 0)
      throw new ArgumentError(
        `form field ${quote(name)} is empty, which a form cannot carry; leave it out`,
      );
    if (Array.isArray(value)) {
      if (deep)
        throw new ArgumentError(`form field ${quote(name)} must be an object`);
      const items = value.map((item) => scalar(name, item));
      if (field.explode) for (const item of items) pairs.push([name, item]);
      else pairs.push([name, joined(name, items)]);
      continue;
    }
    const entries = Object.entries(value).map(([key, item]): Pair => [
      key,
      scalar(name, item),
    ]);
    if (!deep && !field.explode) {
      pairs.push([name, joined(name, entries.flat())]);
      continue;
    }
    for (const [key, text] of entries) {
      if (key === "" || /[[\]]/.test(key))
        throw new ArgumentError(
          `form field ${quote(name)} has the key ${quote(key)}; a key must not be empty or contain "[" or "]"`,
        );
      const sent = deep ? `${name}[${key}]` : key;
      if (reserved.has(sent) || (owners.get(sent) ?? name) !== name)
        throw new ArgumentError(
          `form field ${quote(name)} has the key ${quote(key)}, which would set another field`,
        );
      owners.set(sent, name);
      pairs.push([sent, text]);
    }
  }
  return encodePairs(pairs);
}
