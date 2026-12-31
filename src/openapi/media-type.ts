// The media types a request body can be sent as.

export const JSON_MEDIA_TYPE = /^application\/json\s*(;.*)?$/i;

export const FORM_MEDIA_TYPE = /^application\/x-www-form-urlencoded\s*(;.*)?$/i;

const MAX_MEDIA_TYPE_LENGTH = 256;
// A concrete type (no "*"), and parameters in visible ASCII: the text comes
// from the description and is sent as a header.
const JSON_SUFFIX_TYPE =
  /^application\/[A-Za-z0-9!#$&^_.+-]+\+json *(;[\x20-\x7e]*)?$/i;

/** True for an `application/...+json` type that can be sent as written. */
export function isJsonSuffixType(type: string): boolean {
  return type.length <= MAX_MEDIA_TYPE_LENGTH && JSON_SUFFIX_TYPE.test(type);
}

/** True for the types of AWS's JSON protocol, which have no `+json`. */
export function isAwsJsonType(type: string): boolean {
  return /^application\/x-amz-json-1\.[01]$/i.test(type);
}

export const MULTIPART_MEDIA_TYPE = /^multipart\/form-data\s*(;.*)?$/i;

const TEXT_ANSWER_TYPE =
  /^(text\/[^;]+|application\/(json|x-amz-json-1\.[01]|[^;]*\+json|xml|[^;]*\+xml|javascript|x-www-form-urlencoded|yaml|x-yaml|problem\+json))\s*(;|$)/i;

/**
 * True for the type of an answer that is given to the agent as text. An
 * image in SVG is not: it is a file like any other.
 */
export function isTextAnswerType(type: string): boolean {
  return TEXT_ANSWER_TYPE.test(type);
}

// RFC 9110 "token" without "*", which only a range such as `image/*` has.
const TOKEN = "[A-Za-z0-9!#$%&'+.^_`|~-]+";
const PART_TYPE = new RegExp(
  `^${TOKEN}/${TOKEN}(?: *; *${TOKEN}=(?:${TOKEN}|"[\\x20\\x21\\x23-\\x5b\\x5d-\\x7e]*"))*$`,
);
const TYPE_RANGE = new RegExp(`^(?:\\*|${TOKEN})/\\*$`);
// The content of a part of these types is read as parts of its own.
const COMPOSITE_TYPE = /^(?:multipart|message)\//i;

/** True for a concrete media type that can be written as a part's `Content-Type`. */
export function isPartType(type: string): boolean {
  return (
    type.length <= MAX_MEDIA_TYPE_LENGTH &&
    PART_TYPE.test(type) &&
    !COMPOSITE_TYPE.test(type)
  );
}

/** True for a range of media types: `image/*` or `*\/*`. */
export function isTypeRange(type: string): boolean {
  return (
    type.length <= MAX_MEDIA_TYPE_LENGTH &&
    TYPE_RANGE.test(type) &&
    !COMPOSITE_TYPE.test(type)
  );
}

/**
 * True unless the type names a charset other than UTF-8, the one that text is
 * written in: a receiver would read other characters.
 */
export function isUtf8Type(type: string): boolean {
  // A quoted value is matched whole, so that nothing in it is a parameter.
  return [...type.matchAll(/;\s*([^=;"\s]+)\s*=\s*("[^"]*"|[^;"]*)/g)].every(
    ([, name, value]) =>
      name?.toLowerCase() !== "charset" ||
      /^(?:utf-?8|"utf-?8")$/i.test((value ?? "").trim()),
  );
}

/**
 * True for `application/xml`, `text/xml` or a `+xml` type that can be sent as
 * written, for a body in UTF-8.
 */
export function isXmlType(type: string): boolean {
  return (
    isPartType(type) &&
    isUtf8Type(type) &&
    /^(?:(?:application|text)\/xml|.+\+xml)$/.test(essence(type))
  );
}

/**
 * True for a type, or a range of types, of a body that is one text or one
 * file. JSON, forms and XML have a structure that is sent in ways of its own.
 */
export function isSingleBodyType(type: string): boolean {
  return (
    (isPartType(type) || isTypeRange(type)) &&
    !isJsonType(type) &&
    !FORM_MEDIA_TYPE.test(type) &&
    // An image in SVG is a file like any other.
    !/^(?:application|text)\/(?:.+\+)?xml$/.test(essence(type))
  );
}

/** The media types of a comma-separated list. A comma in quotes separates nothing. */
export function splitTypes(list: string): string[] {
  const types: string[] = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '"') quoted = !quoted;
    else if (list[i] === "," && !quoted) {
      types.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  types.push(list.slice(start).trim());
  return types;
}

/** True for `application/json` and `application/...+json`. */
export function isJsonType(type: string): boolean {
  return JSON_MEDIA_TYPE.test(type) || isJsonSuffixType(type);
}

const essence = (type: string): string =>
  (type.split(";")[0] ?? "").trim().toLowerCase();

/** True when a concrete type is `allowed`, or in the range that it is. */
export function typeMatches(type: string, allowed: string): boolean {
  if (allowed === "*/*") return true;
  const wanted = essence(allowed);
  return wanted.endsWith("/*")
    ? essence(type).startsWith(wanted.slice(0, -1))
    : essence(type) === wanted;
}

/**
 * True for text that can be written between the quotes of a
 * `Content-Disposition` parameter as it is. Receivers read an escaped quote
 * or a backslash in different ways, so neither is written.
 */
export function isPartName(text: string): boolean {
  return text !== "" && !/["\\\p{Cc}\p{Cs}\u2028\u2029]/u.test(text);
}
