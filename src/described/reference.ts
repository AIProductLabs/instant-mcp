// The one notation of a `request`: "{name}" stands for an input, and only as
// a whole value. Text around a reference is refused, so that no argument can
// change the text next to it.

/** What a string in a `request` says. */
export type RequestText =
  | { readonly kind: "input"; readonly name: string }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "refused"; readonly problem: string };

const NAME = "[A-Za-z0-9_][A-Za-z0-9_.-]*";
const WHOLE = new RegExp(`^\\{(${NAME})\\}$`);
// "{{name}}" is matched first, so that what is left is a reference.
const ANY = new RegExp(`\\{\\{(${NAME})\\}\\}|\\{\\s*(${NAME})\\s*\\}`, "g");

/** Read a string of `query`, `headers` or `body`. */
export function readText(value: string): RequestText {
  const whole = WHOLE.exec(value)?.[1];
  if (whole !== undefined) return { kind: "input", name: whole };
  let joined: string | undefined;
  const text = value.replace(
    ANY,
    (match, escaped: string | undefined, name: string | undefined) => {
      if (escaped !== undefined) return `{${escaped}}`;
      joined ??= name;
      return match;
    },
  );
  if (joined === undefined) return { kind: "text", value: text };
  return {
    kind: "refused",
    problem: `the input {${joined}} must be the whole value, written "{${joined}}" with nothing around or inside the braces; "{{${joined}}}" is the text {${joined}}`,
  };
}

/** The inputs a path names, in order, with repeats. */
export function pathInputs(path: string): string[] {
  return [...path.matchAll(/\{([^{}]*)\}/g)].map((match) => match[1] ?? "");
}

/** The limits of a body template, whatever it is written as. */
export const MAX_BODY_DEPTH = 32;
export const MAX_BODY_VALUES = 10_000;

/** True for a mapping of the file, and not for a list or a date. */
export function isPlain(value: object): value is Record<string, unknown> {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
