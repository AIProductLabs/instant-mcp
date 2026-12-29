// When two names of a query parameter, or of a cookie, are the same one to a
// server. Used to keep an agent from naming the one that carries a credential.

/** Where a server puts a value: `a[b][c]` is the base `a`, the path `b`, `c`. */
interface Place {
  readonly base: string;
  readonly path: readonly string[];
}

/**
 * The places the loosest servers read a name as. Some frameworks ignore case;
 * PHP drops leading spaces, ends a name at a NUL, and turns "." and " " in the
 * base into "_", and also a "[" that is never closed. Others end the base at
 * that "[", so such a name has two places.
 */
function places(name: string): Place[] {
  const plain = (text: string) => text.replace(/[. []/g, "_").toLowerCase();
  // eslint-disable-next-line no-control-regex
  const [read = ""] = name.replace(/^ +/, "").split(/\u0000/, 1);
  const open = read.indexOf("[");
  if (read === "" || open === 0) return [{ base: plain(name), path: [] }];
  if (open < 0) return [{ base: plain(read), path: [] }];
  const base = plain(read.slice(0, open));
  if (!read.includes("]", open))
    return [
      { base, path: [] },
      { base: plain(read), path: [] },
    ];
  const path = [...read.slice(open).matchAll(/\[([^\]]*)\]/gy)];
  return [{ base, path: path.map(([, key = ""]) => key.toLowerCase()) }];
}

/** Whether a server could read the two (decoded) names as one parameter. */
export function sameQueryName(a: string, b: string): boolean {
  const others = places(b);
  return places(a).some((x) => others.some((y) => x.base === y.base));
}

/** Whether two keys can be one. `[]` is the next number in a list. */
const sameKey = (a: string, b: string): boolean =>
  a === b || (a === "" && /^\d+$/.test(b)) || (b === "" && /^\d+$/.test(a));

/**
 * Whether a server could put the value of one (decoded) name where the other's
 * is, or in place of it: `a[b]` and `a`, or `a.b[c]` and `a_b[c]`, but not
 * `a[b]` and `a[c]`.
 */
export function overlappingQueryNames(a: string, b: string): boolean {
  const others = places(b);
  return places(a).some((x) =>
    others.some(
      (y) =>
        x.base === y.base &&
        x.path.every((key, i) => {
          const other = y.path[i];
          return other === undefined || sameKey(key, other);
        }),
    ),
  );
}

/** Whether `inner` is a name inside `outer`, as `a[b]` is inside `a`. */
export function isInsideQueryName(inner: string, outer: string): boolean {
  const [x] = places(inner);
  const [y] = places(outer);
  return (
    x !== undefined &&
    y !== undefined &&
    x.path.length > y.path.length &&
    overlappingQueryNames(inner, outer)
  );
}

/**
 * Whether a server could read the two as one cookie. PHP reads a cookie's name
 * as it reads a query parameter's, percent-decoding included.
 */
export function sameCookieName(a: string, b: string): boolean {
  return sameQueryName(queryPairName(a), queryPairName(b));
}

/** The name in one `name=value` of a query string, decoded. */
export function queryPairName(pair: string): string {
  const [name = ""] = pair.split("=", 1);
  const spaced = name.replaceAll("+", " ");
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}
