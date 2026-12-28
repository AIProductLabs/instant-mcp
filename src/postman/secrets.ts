// What of a collection must not reach the OpenAPI document or the terminal.
// Values are never copied, so a secret can only arrive inside text that is:
// a name, a description, a key, a path segment. Everything the collection
// holds as a value is collected first and looked for there.

import { isObject, type Json } from "../openapi/refs.js";

export const REMOVED = "[removed]";
const VARIABLE = /\{\{[^{}]*\}\}/g;

/** Members of an `auth` block that say how a credential is sent, not what it is. */
const AUTH_SETTINGS: ReadonlySet<string> = new Set([
  "addparamstoheader",
  "addtokento",
  "algorithm",
  "challengealgorithm",
  "clientauthentication",
  "granttype",
  "grant_type",
  "headerprefix",
  "in",
  "key",
  "service",
  "region",
  "signaturemethod",
  "tokentype",
  "type",
  "version",
]);

/** Names, in lower case without punctuation, that hold a credential. */
const CREDENTIAL_NAMES: ReadonlySet<string> = new Set([
  "auth",
  "authorization",
  "cookie",
  "jwt",
  "passwd",
  "password",
  "secret",
  "sessiontoken",
  "sig",
  "signature",
  "token",
  "xauth",
  "xauthorization",
  "xtoken",
]);
const CREDENTIAL_ENDINGS =
  /(?:apikey|appkey|authkey|accesskey|accesskeyid|secretkey|privatekey|subscriptionkey|accesstoken|authtoken|apitoken|bearertoken|oauthtoken|privatetoken|refreshtoken|securitytoken|apisecret|appsecret|clientsecret)$/;

/** True for a name such as `X-Api-Key` or `access_token`; not for `page_token`. */
export function isCredentialName(name: string): boolean {
  const plain = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  return CREDENTIAL_NAMES.has(plain) || CREDENTIAL_ENDINGS.test(plain);
}

/** Letters and digits mixed, 16 or more in a row: a key, a token or a random id. */
const RANDOM_RUN =
  /(?<![A-Za-z0-9])(?=[A-Za-z]*[0-9])(?=[0-9]*[A-Za-z])[A-Za-z0-9]{16,}/g;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** The first word of an `Authorization` value names the scheme: no secret. */
const SCHEME =
  /^(?:apikey|aws4-hmac-sha256|basic|bearer|digest|hawk|oauth|token)$/i;

/** Every piece of a value that could be quoted elsewhere on its own. */
function pieces(value: Json | undefined): string[] {
  if (typeof value !== "string" && typeof value !== "number") return [];
  const whole = String(value).replace(VARIABLE, " ").trim();
  const words = whole.split(/\s+/);
  const found = [whole, ...words].filter((piece) => !SCHEME.test(piece));
  if (words.length === 2 && /^basic$/i.test(words[0] ?? "")) {
    // The username and the password, which a description may give in clear.
    const pair = Buffer.from(words[1] ?? "", "base64").toString("utf8");
    const colon = pair.indexOf(":");
    if (colon !== -1) found.push(pair.slice(0, colon), pair.slice(colon + 1));
  }
  return found;
}

const SHORTEST = 4;
/** A value this long is found inside a longer word too. */
const LONG = 12;
const WORD = /[A-Za-z0-9]/;

/** True when a short value stands alone: `rex` is not in `trex`. */
function standsAlone(text: string, index: number, value: string): boolean {
  const end = index + value.length;
  return (
    value.length >= LONG ||
    !(
      (WORD.test(value[0] ?? "") && WORD.test(text[index - 1] ?? "")) ||
      (WORD.test(value.at(-1) ?? "") && WORD.test(text[end] ?? ""))
    )
  );
}

/** Headers whose value is a media type. */
const MEDIA_TYPE_HEADER = /^(?:accept|content-type)$/i;

/** Finds any of many values in a text, in one pass over the text. */
class ValueSet {
  /** By their first characters, so that few are compared at each position. */
  private readonly byStart = new Map<string, Set<string>>();

  add(value: string): void {
    if (value.length < SHORTEST) return;
    const start = value.slice(0, SHORTEST);
    const known = this.byStart.get(start);
    if (known === undefined) this.byStart.set(start, new Set([value]));
    else known.add(value);
  }

  /** The length of the longest value at this position, or 0. */
  private at(text: string, index: number): number {
    let longest = 0;
    for (const value of this.byStart.get(text.slice(index, index + SHORTEST)) ??
      [])
      if (
        value.length > longest &&
        text.startsWith(value, index) &&
        standsAlone(text, index, value)
      )
        longest = value.length;
    return longest;
  }

  within(text: string): boolean {
    for (let i = 0; i < text.length; i++) if (this.at(text, i) > 0) return true;
    return false;
  }

  remove(text: string): string {
    let out = "";
    let from = 0;
    for (let i = 0; i < text.length;) {
      const length = this.at(text, i);
      if (length === 0) i++;
      else {
        out += text.slice(from, i) + REMOVED;
        i += length;
        from = i;
      }
    }
    return out + text.slice(from);
  }
}

export class Secrets {
  /** Looked for in prose, where removing a harmless word costs little. */
  private readonly inText = new ValueSet();
  /** Looked for in names and paths too, where a removal changes the request. */
  private readonly inNames = new ValueSet();

  constructor(collection: Json) {
    this.collect(collection);
  }

  private add(name: string, value: Json | undefined, credential: boolean) {
    const secret = credential || isCredentialName(name);
    for (const piece of pieces(value)) {
      const random = /[0-9]/.test(piece) && /[A-Za-z]/.test(piece);
      if (piece.length >= 8 || (secret && piece.length >= 4))
        if (secret || !/\s/.test(piece)) this.inText.add(piece);
      if (piece.length >= 8 && !/\s/.test(piece) && (secret || random))
        this.inNames.add(piece);
    }
  }

  /** Walks the whole file without recursing, whatever its depth. */
  private collect(collection: Json): void {
    const pending: Json[] = [collection];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      if (Array.isArray(node)) {
        for (const child of node) pending.push(child);
        continue;
      }
      if (!isObject(node)) continue;
      const { key, id, value, type } = node;
      // A variable, a query or form field, a header, an auth attribute.
      const name =
        typeof key === "string" ? key : typeof id === "string" ? id : "";
      if (value !== undefined && !MEDIA_TYPE_HEADER.test(name))
        this.add(name, value, type === "secret");
      for (const [member, child] of Object.entries(node)) {
        if (member === "auth") this.collectAuth(child);
        else if (typeof child === "object" && child !== null)
          pending.push(child);
      }
    }
  }

  private collectAuth(auth: Json): void {
    const pending: [string, Json][] = [["", auth]];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [name, node] = next;
      if (Array.isArray(node))
        for (const item of node) pending.push(["", item]);
      else if (isObject(node)) {
        const { key } = node;
        for (const [member, child] of Object.entries(node)) {
          // [{ key: "token", value: "..." }] in 2.1, { token: "..." } before.
          if (typeof key === "string" && member === "value")
            pending.push([key, child]);
          else if (typeof key !== "string" || typeof child === "object")
            pending.push([member, child]);
        }
      } else if (!AUTH_SETTINGS.has(name.toLowerCase()))
        this.add(name, node, true);
    }
  }

  /** Collects the plain values of an example body that was read as JSON. */
  addExample(value: Json): void {
    const pending: [string, Json][] = [["", value]];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [name, node] = next;
      if (Array.isArray(node))
        for (const item of node) pending.push([name, item]);
      else if (isObject(node))
        for (const entry of Object.entries(node)) pending.push(entry);
      else if (
        typeof node === "string" &&
        (isCredentialName(name) || /[0-9]/.test(node))
      )
        this.add(name, node, false);
    }
  }

  /** Prose without the values the collection holds, and without random runs. */
  clean(text: string): string {
    return this.inText
      .remove(text)
      .replace(UUID, REMOVED)
      .replace(RANDOM_RUN, REMOVED);
  }

  /** A host without what may be a secret. A word of prose is not one there. */
  cleanHost(host: string): string {
    return this.inNames.remove(host).replace(RANDOM_RUN, REMOVED);
  }

  /** True when a name or a path segment holds a value that may be a secret. */
  within(name: string): boolean {
    return (
      name.search(RANDOM_RUN) !== -1 ||
      name.search(UUID) !== -1 ||
      this.inNames.within(name)
    );
  }
}
