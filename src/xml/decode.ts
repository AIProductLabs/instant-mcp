// Which characters the bytes of an XML answer are. Loads no parser.

export interface DecodedXml {
  readonly text: string;
  /**
   * Why `text` is not exactly what was sent: the character set is not known,
   * and `text` is read as UTF-8, or some bytes are not valid in it, and
   * `text` has U+FFFD in their place.
   */
  readonly problem?: "unknown-character-set" | "invalid-bytes";
}

/** What the first bytes say: a byte order mark, or `<` in UTF-16. */
function sniff(bytes: Uint8Array): string | undefined {
  const [a, b, c] = bytes;
  if (a === 0xef && b === 0xbb && c === 0xbf) return "utf-8";
  if ((a === 0xfe && b === 0xff) || (a === 0 && b === 0x3c)) return "utf-16be";
  if ((a === 0xff && b === 0xfe) || (a === 0x3c && b === 0)) return "utf-16le";
  return undefined;
}

/** The `encoding` of an XML declaration, in bytes that can be read as ASCII. */
function declared(bytes: Uint8Array): string | undefined {
  const start = new TextDecoder("latin1").decode(bytes.subarray(0, 200));
  const label = /^<\?xml\s[^>]*?\sencoding\s*=\s*["']([^"']+)["']/.exec(
    start,
  )?.[1];
  // It was just read one byte at a time, so it is not UTF-16. Some servers
  // declare the character set of a string in memory and send UTF-8.
  return label !== undefined && /^utf-?16/i.test(label) ? "utf-8" : label;
}

/**
 * The text of an XML answer. The first bytes decide when they can only mean
 * one thing (RFC 7303), then the `charset` of the `Content-Type`, then the
 * XML declaration, then UTF-8.
 */
export function decodeXml(bytes: Uint8Array, contentType: string): DecodedXml {
  const charset = /;\s*charset\s*=\s*["']?([^\s"';]+)/i.exec(contentType)?.[1];
  const label = sniff(bytes) ?? charset ?? declared(bytes) ?? "utf-8";
  let lenient;
  try {
    lenient = new TextDecoder(label);
  } catch {
    return {
      text: new TextDecoder().decode(bytes),
      problem: "unknown-character-set",
    };
  }
  try {
    return { text: new TextDecoder(label, { fatal: true }).decode(bytes) };
  } catch {
    return { text: lenient.decode(bytes), problem: "invalid-bytes" };
  }
}
