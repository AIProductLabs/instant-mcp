// What of a collection must not reach the OpenAPI document or the terminal.
// Values are never copied, so a secret can only arrive inside text that is:
// a name, a description, a key, a path segment. Everything the collection
// holds as a value is collected first and looked for there.

import { isObject, type Json, type JsonObject } from "../openapi/refs.js";
import {
  sanitizeLine,
  sanitizeText,
  withoutHiddenChars,
} from "../openapi/sanitize.js";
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
import { ValueSet } from "./value-set.js";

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

/** A value as a name or a summary shows it: no hidden character, single spaces. */
const shown = (value: string): string =>
  withoutHiddenChars(value).replace(/\s+/g, " ").trim();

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

/** Headers whose value is a media type. */
const MEDIA_TYPE_HEADER = /^(?:accept|content-type)$/i;

export class Secrets {
  /** Looked for in prose, where removing a harmless word costs little. */
  private readonly inText = new ValueSet(REMOVED);
  /** Looked for in names and paths too, where a removal changes the request. */
  private readonly inNames = new ValueSet(REMOVED);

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
    const parts = [...new Set([whole, shown(whole)])].flatMap(pieces);
    if (secret) {
      const pair = basicPair(whole);
      if (pair !== undefined) this.addLogin(pair);
      // What follows the first pair of Set-Cookie describes the cookie.
      const list = /^set-cookie$/i.test(name) ? whole.split(";")[0] : whole;
      for (const attribute of attributes(list ?? ""))
        for (const piece of pieces(attribute)) parts.push(piece);
    }
    for (const part of parts)
      for (const piece of new Set(
        [part, decoded(part), decodedField(part)].flatMap((written) => [
          written,
          shown(written),
        ]),
      )) {
        const random = /[0-9]/.test(piece) && /[A-Za-z]/.test(piece);
        const spaced = /\s/.test(piece);
        if (secret || (piece.length >= 8 && !spaced)) this.inText.add(piece);
        if (secret || (piece.length >= 8 && !spaced && random))
          this.inNames.add(piece);
      }
  }

  /** A short username is a word such as `admin`, which a path may have. */
  private addUsername(name: string): void {
    for (const written of new Set([name, shown(name)])) {
      this.inText.add(written);
      if (written.length >= 8) this.inNames.add(written);
    }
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

  /** Without the values the collection holds, and without random runs. */
  private readonly clean = (text: string): string =>
    this.inText
      .remove(text)
      .replace(UUID, REMOVED)
      .replace(RANDOM_RUN, REMOVED);

  /**
   * Text as it is written down. Taking out a hidden character can put a secret
   * together, so what is searched last is what remains without them. No text
   * is given out in another way.
   */
  private static written(
    value: string,
    max: number,
    clean: (text: string) => string,
    sanitize: typeof sanitizeText,
  ): string | undefined {
    const plain = sanitize(clean(value), Infinity);
    return plain === undefined ? undefined : sanitize(clean(plain), max);
  }

  /** Prose of several lines. */
  prose(value: string, max: number): string | undefined {
    return Secrets.written(value, max, this.clean, sanitizeText);
  }

  /** Prose on one line. */
  line(value: string, max: number): string | undefined {
    return Secrets.written(value, max, this.clean, sanitizeLine);
  }

  /** A host. What is only a word of prose is no secret there. */
  host(value: string, max: number): string | undefined {
    const clean = (text: string) =>
      this.inNames.remove(text).replace(RANDOM_RUN, REMOVED);
    return Secrets.written(value, max, clean, sanitizeLine);
  }

  /**
   * True when a name made from clean words holds a value all the same. Such a
   * name may be long and have a digit, which does not make it random.
   */
  joins(name: string): boolean {
    return this.inNames.within(name);
  }

  /** True when a name or a path segment holds a value that may be a secret. */
  within(name: string): boolean {
    return [name, decoded(name)]
      .flatMap((written) => [written, withoutHiddenChars(written)])
      .some(
        (written) =>
          written.search(RANDOM_RUN) !== -1 ||
          written.search(UUID) !== -1 ||
          this.inNames.within(written),
      );
  }
}
