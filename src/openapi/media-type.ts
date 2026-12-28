// The media types a request body can be sent as.

export const JSON_MEDIA_TYPE = /^application\/json\s*(;.*)?$/i;

export const FORM_MEDIA_TYPE = /^application\/x-www-form-urlencoded\s*(;.*)?$/i;

const MAX_MEDIA_TYPE_LENGTH = 256;
// A concrete type (no "*"), and parameters in visible ASCII: the text comes
// from the description and is sent as a header.
const JSON_SUFFIX_TYPE =
  /^application\/[A-Za-z0-9!#$&^_.+-]+\+json\s*(;[\x20-\x7e]*)?$/i;

/** True for an `application/...+json` type that can be sent as written. */
export function isJsonSuffixType(type: string): boolean {
  return type.length <= MAX_MEDIA_TYPE_LENGTH && JSON_SUFFIX_TYPE.test(type);
}
