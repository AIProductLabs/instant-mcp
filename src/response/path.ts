/**
 * The path syntax of `operations.<id>.response.select` and `.omit`.
 *
 *   path    = segment *( "." segment )
 *   segment = key *( "[]" )        ; the first segment may be "[]" alone
 *   key     = 1*( char / "\" ( "." / "[" / "]" / "\" ) )
 *
 * A key names one member of an object. `[]` stands for every element of an
 * array. There are no indexes, wildcards, or expressions.
 */

/** One step of a parsed path: an object key, or every element of an array. */
export type PathStep =
  | { readonly kind: "key"; readonly key: string }
  | { readonly kind: "elements" };

export const ELEMENTS: PathStep = Object.freeze({ kind: "elements" });

/** Longest path accepted, in characters. */
export const MAX_PATH_LENGTH = 1_000;

export type ParsedPath =
  | { readonly ok: true; readonly steps: readonly PathStep[] }
  /** `problem` describes the rule that was broken and never quotes the path. */
  | { readonly ok: false; readonly problem: string };

const ESCAPABLE = new Set([".", "[", "]", "\\"]);

function fail(position: number, rule: string): ParsedPath {
  return {
    ok: false,
    problem: `is not a valid path: ${rule} at character ${position + 1}`,
  };
}

/** Parse a path. The result never contains the text of a malformed path. */
export function parsePath(text: string): ParsedPath {
  if (text === "")
    return { ok: false, problem: "is not a valid path: it is empty" };
  if (text.length > MAX_PATH_LENGTH)
    return {
      ok: false,
      problem: `is not a valid path: it is longer than ${MAX_PATH_LENGTH} characters`,
    };

  const steps: PathStep[] = [];
  let i = 0;
  for (;;) {
    // A segment: a key, then any number of "[]".
    const segmentStart = i;
    let key = "";
    let hasKey = false;
    while (i < text.length) {
      const ch = text.charAt(i);
      if (ch === "." || ch === "[") break;
      if (ch === "]") return fail(i, 'a "]" without a "[" before it');
      if (ch === "\\") {
        const next = text.charAt(i + 1);
        if (!ESCAPABLE.has(next))
          return fail(
            i,
            'a "\\" that is not followed by ".", "[", "]" or "\\"',
          );
        key += next;
        i += 2;
      } else {
        key += ch;
        i += 1;
      }
      hasKey = true;
    }
    if (hasKey) steps.push({ kind: "key", key });
    else if (segmentStart !== 0 || text.charAt(i) !== "[")
      // Only the first segment may be "[]" alone, for a response that is an array.
      return fail(i, "a missing key");

    while (text.charAt(i) === "[") {
      if (text.charAt(i + 1) !== "]")
        return fail(i, 'a "[" that is not followed by "]"');
      steps.push(ELEMENTS);
      i += 2;
    }

    if (i === text.length) return { ok: true, steps };
    if (text.charAt(i) !== ".")
      return fail(i, 'a character other than "." or "[]" after "[]"');
    i += 1;
    if (i === text.length) return fail(i - 1, 'a "." at the end');
  }
}
