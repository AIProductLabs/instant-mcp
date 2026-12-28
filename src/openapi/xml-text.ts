// What XML 1.0 can carry: https://www.w3.org/TR/xml/#charsets

/** Any character outside the production `Char`; half a surrogate pair is one. */
const NOT_CHAR = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;

/** True for text that XML 1.0 can carry, once it is escaped. */
export function isXmlText(text: string): boolean {
  return !NOT_CHAR.test(text);
}
