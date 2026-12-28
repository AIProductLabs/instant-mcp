// Text from an API description is untrusted and later becomes tool metadata
// that agents read. Keep it printable, bounded, and free of characters that
// can hide or reorder text.

// C0/C1 controls except tab and newline, bidi embeddings/overrides/isolates,
// zero-width characters, the BOM, and Unicode's tag characters. Tags spell
// ASCII text that most programs do not show and a model can read. The flags of
// regions (Scotland's, for example) are written with them and lose them too,
// leaving a black flag: keeping tags after U+1F3F4 would let any text through.
const UNSAFE_NAME_CHARS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u{E0000}-\u{E007F}]/u;

// The same but for tab and newline, and with surrogates that are not part of a
// pair: removing a character from between two of them would join them, and the
// pair could be a tag character.
const UNSAFE_CHARS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\uD800-\uDFFF\u{E0000}-\u{E007F}]/gu;

/** True when a name (not prose) contains any control, bidi, zero-width, or tag character. */
export function hasUnsafeNameChars(value: string): boolean {
  return UNSAFE_NAME_CHARS.test(value);
}

/** The text without the characters that `sanitizeText` takes out. */
export function withoutHiddenChars(value: string): string {
  return value.replace(UNSAFE_CHARS, "");
}

export const MAX_SUMMARY_LENGTH = 256;
export const MAX_DESCRIPTION_LENGTH = 4096;

function truncate(text: string, maxLength: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxLength) return text;
  return (
    chars
      .slice(0, maxLength - 1)
      .join("")
      .trimEnd() + "\u2026"
  );
}

/** Multi-line text such as descriptions. Returns undefined for non-strings and empty results. */
export function sanitizeText(
  value: unknown,
  maxLength: number,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value
    .replace(/\r\n?/g, "\n")
    .replace(UNSAFE_CHARS, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (cleaned === "") return undefined;
  return truncate(cleaned, maxLength);
}

/** Single-line text such as summaries and titles. */
export function sanitizeLine(
  value: unknown,
  maxLength: number,
): string | undefined {
  if (typeof value !== "string") return undefined;
  // Hidden characters go first: one between two spaces would otherwise leave
  // both spaces behind.
  return sanitizeText(
    withoutHiddenChars(value).replace(/\s+/g, " "),
    maxLength,
  );
}

/**
 * Quote an untrusted value for use inside a warning or error message. Never
 * calls the value's own coercion methods, so reporting bad input cannot fail.
 */
export function quote(value: unknown): string {
  let text: string;
  if (typeof value === "string") text = value;
  else if (
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "undefined"
  )
    text = `${value}`;
  else text = Array.isArray(value) ? "<array>" : `<${typeof value}>`;
  return JSON.stringify(sanitizeLine(text, 120) ?? "");
}
