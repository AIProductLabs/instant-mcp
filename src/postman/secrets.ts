// What of a collection must not reach the OpenAPI document or the terminal.
// Values are never copied, so a secret can only arrive inside text that is:
// a name, a description, a key, a path segment. Everything the collection
// holds as a value is collected first and looked for there.

import { isObject, type Json, type JsonObject } from "../openapi/refs.js";
import { parseExample } from "./infer.js";
import {
  decoded,
  decodedField,
  hostText,
  pathText,
  splitHeaders,
  splitPairs,
  splitUrl,
} from "./text.js";

export const REMOVED = "[removed]";
const VARIABLE = /\{\{[^{}]*\}\}/g;

/** Members of an `auth` block that say how a credential is sent, not what it is. */
const AUTH_SETTINGS: ReadonlySet<string> = new Set([
  "addparamstoheader",
  "accesstokenurl",
  "addtokento",
  "algorithm",
  "audience",
  "authurl",
  "challengealgorithm",
  "clientauthentication",
  "granttype",
  "grant_type",
  "headerprefix",
  "in",
  "key",
  "qop",
  "realm",
  "redirect_uri",
  "refreshtokenurl",
  "region",
  "resource",
  "scope",
  "service",
  "signaturemethod",
  "tokenname",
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
  "setcookie",
  "sig",
  "signature",
  "token",
  "xauth",
  "xauthorization",
  "xtoken",
]);
const CREDENTIAL_ENDINGS =
  /(?:apikey|appkey|authkey|accesskey|accesskeyid|secretkey|privatekey|subscriptionkey|accesstoken|authtoken|apitoken|bearertoken|oauthtoken|privatetoken|refreshtoken|securitytoken|apisecret|appsecret|clientsecret)$/;

/**
 * True for a name such as `X-Api-Key` or `access_token`; not for `page_token`.
 * An encoded name counts as what it stands for, whoever asks: what is dropped
 * as a credential is then always looked for as one.
 */
export function isCredentialName(name: string): boolean {
  return [name, decodedField(name)].some((written) => {
    const plain = written.toLowerCase().replace(/[^a-z0-9]/g, "");
    return CREDENTIAL_NAMES.has(plain) || CREDENTIAL_ENDINGS.test(plain);
  });
}

/** Letters and digits mixed, 16 or more in a row: a key, a token or a random id. */
const RANDOM_RUN =
  /(?<![A-Za-z0-9])(?=[A-Za-z]*[0-9])(?=[0-9]*[A-Za-z])[A-Za-z0-9]{16,}/g;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** The first word of an `Authorization` value names the scheme: no secret. */
const SCHEME =
  /^(?:apikey|aws4-hmac-sha256|basic|bearer|digest|hawk|oauth|token)$/i;

/** Values of a credential's name that hold none. */
const NO_VALUE = /^(?:true|false|null|none|undefined)$/i;

/** Every piece of a value that could be quoted elsewhere on its own. */
function pieces(value: string): string[] {
  const whole = value.replace(VARIABLE, " ").trim();
  return [whole, ...whole.split(/\s+/)].filter(
    (piece) => !SCHEME.test(piece) && !NO_VALUE.test(piece),
  );
}

/** The username and password of `Basic <base64>`, as `username:password`. */
function basicPair(value: string): string | undefined {
  const encoded = /^\s*basic\s+(\S+)\s*$/i.exec(value)?.[1];
  return encoded === undefined
    ? undefined
    : Buffer.from(encoded, "base64").toString("utf8");
}

/** The values in `a=1; b="2"`: a cookie, or a scheme such as Digest. */
const attributes = (value: string): string[] =>
  [...value.matchAll(/=\s*"?([^",;\s]+)/g)].map((match) => match[1] ?? "");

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
  /**
   * By their first characters, then by length: the work at one position does
   * not grow with the number of values, though many start with `http`.
   */
  private readonly byStart = new Map<string, Map<number, Set<string>>>();

  add(value: string): void {
    if (value.length < SHORTEST) return;
    const start = value.slice(0, SHORTEST);
    let lengths = this.byStart.get(start);
    if (lengths === undefined) this.byStart.set(start, (lengths = new Map()));
    const known = lengths.get(value.length);
    if (known === undefined) lengths.set(value.length, new Set([value]));
    else known.add(value);
  }

  /** The length of the longest value at this position, or 0. */
  private at(text: string, index: number): number {
    let longest = 0;
    const lengths = this.byStart.get(text.slice(index, index + SHORTEST));
    for (const [length, values] of lengths ?? []) {
      if (length <= longest || index + length > text.length) continue;
      const found = text.slice(index, index + length);
      if (values.has(found) && standsAlone(text, index, found))
        longest = length;
    }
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

  /**
   * Registers a value. A credential is looked for from four characters on;
   * another value from eight, and in names only when it looks random.
   */
  private add(name: string, value: Json | undefined, credential: boolean) {
    if (typeof value !== "string" && typeof value !== "number") return;
    const whole = String(value);
    if (whole.includes("://")) this.addUrl(whole);
    const secret = credential || isCredentialName(name);
    const parts = pieces(whole);
    if (secret) {
      const pair = basicPair(whole);
      if (pair !== undefined) this.addLogin(pair);
      // What follows the first pair of Set-Cookie describes the cookie.
      const list = /^set-cookie$/i.test(name) ? whole.split(";")[0] : whole;
      for (const attribute of attributes(list ?? ""))
        for (const piece of pieces(attribute)) parts.push(piece);
    }
    for (const part of parts)
      for (const piece of new Set([part, decoded(part), decodedField(part)])) {
        const random = /[0-9]/.test(piece) && /[A-Za-z]/.test(piece);
        const spaced = /\s/.test(piece);
        if (secret || (piece.length >= 8 && !spaced)) this.inText.add(piece);
        if (secret || (piece.length >= 8 && !spaced && random))
          this.inNames.add(piece);
      }
  }

  /** A short username is a word such as `admin`, which a path may have. */
  private addUsername(name: string): void {
    this.inText.add(name);
    if (name.length >= 8) this.inNames.add(name);
  }

  private addLogin(pair: string): void {
    const colon = pair.indexOf(":");
    const end = colon === -1 ? pair.length : colon;
    this.addUsername(decoded(pair.slice(0, end)));
    this.add("password", pair.slice(end + 1), true);
  }

  private addFields(fields: readonly JsonObject[]): void {
    for (const { key, value } of fields)
      if (typeof key === "string" && !MEDIA_TYPE_HEADER.test(key))
        this.add(key, value, false);
  }

  /** What a URL written as text carries: a login before the host, a query. */
  private addUrl(url: string): void {
    const { userinfo, query } = splitUrl(url);
    if (userinfo !== "") this.addLogin(userinfo);
    for (const { key, value } of query)
      // A URL inside this one is read as a value, not opened again.
      if (typeof value === "string")
        this.add(String(key), value.replaceAll("://", " "), false);
  }

  /** A body written as text: JSON, or else the fields of a form. */
  private addBody(body: string): void {
    const example = parseExample(body);
    if (example !== undefined) this.addExample(example);
    else this.addFields(splitPairs(body.trim()));
  }

  /** A member that holds several values as one string. */
  private addText(member: string, value: string, parent: string): void {
    if (/^(?:url|request|originalRequest)$/.test(member)) this.addUrl(value);
    else if (member === "raw" && parent === "url") this.addUrl(value);
    else if (member === "header") this.addFields(splitHeaders(value));
    else if (member === "urlencoded") this.addFields(splitPairs(value));
    else if (member === "raw" || member === "body" || member === "variables")
      this.addBody(value);
  }

  /** Walks the whole file without recursing, whatever its depth. */
  private collect(collection: Json): void {
    /** With the member the node is in; an item of a list is in the list's. */
    const pending: [string, Json][] = [["", collection]];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [parent, node] = next;
      if (Array.isArray(node)) {
        for (const child of node)
          if (typeof child !== "string") pending.push([parent, child]);
          else if (parent === "header") this.addText(parent, child, "");
        continue;
      }
      if (!isObject(node)) continue;
      const { key, id, name: called, value, type } = node;
      // A variable, a query or form field, a header, an auth attribute. A
      // saved response's cookie has a "name".
      const name = [key, id, called].find((it) => typeof it === "string") ?? "";
      if (value !== undefined && !MEDIA_TYPE_HEADER.test(name as string))
        this.add(
          name as string,
          value,
          type === "secret" || parent === "cookie",
        );
      if (parent === "url") {
        this.addUrl(hostText(node["host"]));
        this.addUrl(pathText(node["path"]));
      }
      for (const [member, child] of Object.entries(node)) {
        if (member === "auth") this.collectAuth(child);
        else if (typeof child === "string") this.addText(member, child, parent);
        else if (typeof child === "object" && child !== null)
          pending.push([member, child]);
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
      } else if (/^user(?:name)?$/i.test(name) && typeof node === "string")
        this.addUsername(node.trim());
      else if (!AUTH_SETTINGS.has(name.toLowerCase()))
        this.add(name, node, true);
      else if (typeof node === "string" && node.includes("://"))
        this.addUrl(node);
    }
  }

  /** Collects the plain values of an example body that was read as JSON. */
  private addExample(value: Json): void {
    const pending: [string, Json][] = [["", value]];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [name, node] = next;
      if (Array.isArray(node))
        for (const item of node) pending.push([name, item]);
      else if (isObject(node))
        for (const entry of Object.entries(node)) pending.push(entry);
      else if (
        isCredentialName(name) ||
        (typeof node === "string" && /[0-9]|:\/\//.test(node))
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
    return [name, decoded(name)].some(
      (written) =>
        written.search(RANDOM_RUN) !== -1 ||
        written.search(UUID) !== -1 ||
        this.inNames.within(written),
    );
  }
}
