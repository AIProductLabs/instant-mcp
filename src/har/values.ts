// What a recorded session holds as a value. Unlike a collection, a recording
// has real values in its paths too: the number of an order, a person's name.

import { isObject, type Json, type JsonObject } from "../openapi/refs.js";
import { decoded, splitPairs, splitUrl, text } from "../postman/text.js";

export const objects = (value: Json | undefined): JsonObject[] =>
  Array.isArray(value) ? value.filter(isObject) : [];
export const member = (node: JsonObject, name: string): JsonObject => {
  const value = node[name];
  return isObject(value) ? value : {};
};

export const isJsonType = (type: string): boolean =>
  /^\s*[\w.+-]+\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i.test(type);
export const isFormType = (type: string): boolean =>
  /^\s*application\/x-www-form-urlencoded\s*(?:;|$)/i.test(type);

/** JSON text, also behind the prefix that keeps a page from running it. */
export function parseJson(source: string): Json | undefined {
  try {
    return JSON.parse(
      source.replace(/^\uFEFF?(?:\)\]\}',?|for\s*\(;;\);|while\s*\(1\);)?/, ""),
    ) as Json;
  } catch {
    // The parser's message quotes the text, so it is not passed on.
    return undefined;
  }
}

/**
 * Names of what only a session has, beside those that every format knows. A
 * word under one, such as `authMethod: password`, is no secret.
 */
const SESSION_NAME =
  /csrf|xsrf|session|token|secret|passw|cookie|credential|auth(?!or)/i;

/** Members whose value is a word that stands for a person or their things. */
const IDENTITY =
  /^(?:.*(?:user|login|screen|nick|given|family|first|last|full|display|account|owner|member|author|customer|org|organi[sz]ation|team|tenant|workspace)[_-]?name|(?:x-)?user|login|username|email|handle|slug|nickname|owner|preferred_username)$/i;
/** Members whose value is an id: a word there may be a word of the API too. */
const ID = /^(?:id|uuid|guid|key|number|code|.*(?:_id|Id|ID|-id))$/;

/** `Ana Lopez` in an answer is `ana-lopez` in a path. */
const plainWord = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");

export class RecordedValues {
  /** For the converter's search for secrets (src/postman/secrets.ts). */
  readonly list: JsonObject[] = [];
  /** Words that are a value where they are a whole part of a path. */
  private readonly words = new Set<string>();
  /** A session asks for the same thing again and again: each counts once. */
  private readonly bodies = new Set<string>();
  private readonly known = new Set<string>();

  constructor(readonly host: string) {}

  /** A field: a header, a cookie, a part of a query or a form. */
  field(name: string, value: string, secret = false): void {
    const known = JSON.stringify([name, value, secret]);
    if (value === "" || this.known.has(known)) return;
    this.known.add(known);
    this.list.push({
      key: name,
      value,
      ...((secret ||
        (SESSION_NAME.test(name) && /[0-9]|.{12}/.test(value))) && {
        type: "secret",
      }),
    });
    this.word(name, value);
  }

  fields(entries: Json | undefined, secret = false): void {
    for (const { name, value } of objects(entries))
      this.field(text(name), text(value), secret);
  }

  url(url: string): void {
    if (url === "") return;
    this.list.push({ url });
    for (const { key, value } of splitUrl(url).query)
      this.word(text(key), text(value));
    // A token is often behind the "#", where a sign-in puts it.
    const at = url.indexOf("#");
    if (at !== -1) {
      const fragment = url.slice(at + 1);
      this.field("", fragment);
      for (const { key, value } of splitPairs(fragment))
        this.field(text(key), text(value));
      // As written too: a "+" may be a part of the token.
      for (const pair of fragment.split("&"))
        this.field("", pair.slice(pair.indexOf("=") + 1));
    }
  }

  /** A body that was sent or received, when its values have names. */
  body(content: string, type: string): void {
    if (content === "" || this.bodies.has(content)) return;
    this.bodies.add(content);
    const json = isFormType(type) ? undefined : parseJson(content);
    if (json !== undefined) this.tree(json);
    else if (isFormType(type))
      for (const { key, value } of splitPairs(content))
        this.field(text(key), text(value));
    else if (/^\s*multipart\//i.test(type)) this.parts(content);
  }

  /** The parts of a multipart form: the lines after each empty one. */
  private parts(content: string): void {
    let name = "";
    let inside = false;
    for (const line of content.split(/\r\n|\n/)) {
      if (line.startsWith("--")) inside = false;
      else if (inside) this.field(name, line);
      else if (line === "") inside = true;
      else if (/^content-disposition:/i.test(line)) {
        name = /[; ]name="([^"]*)"/i.exec(line)?.[1] ?? "";
        this.field("", /filename="([^"]*)"/i.exec(line)?.[1] ?? "");
      }
    }
  }

  /** Walks JSON without recursing, whatever its depth. */
  private tree(root: Json): void {
    const pending: [string, Json][] = [["", root]];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [name, node] = next;
      if (Array.isArray(node))
        for (const child of node) pending.push([name, child]);
      else if (isObject(node))
        for (const entry of Object.entries(node)) pending.push(entry);
      else {
        const value = text(node);
        // Other words are of no use: a path has the same ones.
        if (SESSION_NAME.test(name) || /[0-9]|:\/\//.test(value))
          this.field(name, value);
        else this.word(name, value);
      }
    }
  }

  private word(name: string, value: string): void {
    if (value.length > 200) return;
    if (!IDENTITY.test(name) && !(ID.test(name) && /[0-9]/.test(value))) return;
    const word = plainWord(value);
    if (word.length > 1) this.words.add(word);
  }

  /**
   * True for a part of a path that is a value of the session, not a word of
   * the API. What is one by its look alone is one in every session.
   */
  readonly isValue = (segments: readonly string[], index: number): boolean => {
    const segment = decoded(segments[index] ?? "");
    const stem = segment.replace(/\.[A-Za-z]{1,5}$/, "");
    if (/^[@~].|.@.|\s|\([^)]/.test(segment)) return true;
    if (/^\+?[0-9][-0-9.,:_+]*$/.test(stem))
      // `/2/users`, `/rest/api/3/issue`, `/agile/1.0/board`: a version.
      return !(
        /^[0-9]\.[0-9]$/.test(segment) ||
        (/^(?:[0-9]{1,2}|[0-9]{4}-[0-9]{2}-[0-9]{2})$/.test(segment) &&
          (index === 0 ||
            /^(?:api|rest|v|version)$/i.test(segments[index - 1] ?? "")))
      );
    return (
      /[0-9]{4}/.test(stem) ||
      isMixed(stem) ||
      this.words.has(plainWord(stem)) ||
      this.words.has(plainWord(segment))
    );
  };

  readonly isSessionName = (name: string): boolean =>
    /csrf|xsrf|session(?!s)|credential/i.test(name);

  /** True for a name that is itself a value: an object with a member per person. */
  readonly isValueName = (name: string): boolean =>
    /[^\s@]@[^\s@]+\.[^\s@]/.test(name) || /^\+?[0-9][-0-9.,:_+]*$/.test(name);
}

/** `3f2a9c`: letters and digits in turn, as in an id. Not `oauth2` or `v1beta1`. */
const isMixed = (word: string): boolean =>
  /^[A-Za-z0-9]{6,}$/.test(word) &&
  !/^v[0-9]/i.test(word) &&
  (word.match(/[0-9](?=[A-Za-z])|[A-Za-z](?=[0-9])/g) ?? []).length >= 3;
