// When two names of a query parameter, or of a cookie, are the same one to a
// server. Used to keep an agent from naming the one that carries a credential.

/**
 * A name as the loosest server reads it. Some frameworks ignore case; PHP
 * drops leading spaces, ends a name at a NUL or "[", and turns "." and " "
 * into "_".
 */
function loosest(name: string): string {
  // eslint-disable-next-line no-control-regex
  const [base = ""] = name.replace(/^ +/, "").split(/[\u0000[]/, 1);
  return (base === "" ? name : base).replace(/[. ]/g, "_").toLowerCase();
}

/** Whether a server could read the two (decoded) names as one parameter. */
export function sameQueryName(a: string, b: string): boolean {
  return loosest(a) === loosest(b);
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
