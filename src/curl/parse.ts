// One curl command, read as the request it would send (specs/319-more-imports).
// It is parsed, never run, and no file it names is opened. The result has the
// form of a Postman collection with one request, so that the converter and its
// search for secrets are the same for both.

import type { JsonObject } from "../openapi/refs.js";
import { parseExample } from "../postman/infer.js";
import {
  isFlag,
  SECRET_VALUES,
  SHORT_FLAGS,
  SHORT_WITH_VALUE,
  WITH_VALUE,
} from "./options.js";
import { CurlImportError, shellWords } from "./words.js";

/** Headers a browser adds to every request, which say nothing about the API. */
export const BROWSER_HEADERS =
  /^(?:dnt|origin|priority|referer|sec-.*|upgrade-insecure-requests)$/i;

interface Option {
  readonly name: string;
  readonly value: string;
}

/** The options in order; a URL is the option `url`, as curl has it too. */
function readOptions(words: readonly string[]): Option[] {
  const options: Option[] = [];
  let onlyUrls = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? "";
    const value = (): string => {
      const next = words[++i];
      if (next === undefined)
        throw new CurlImportError(
          "unsupported-syntax",
          "the last option of the command needs a value",
        );
      return next;
    };
    // The word is not repeated: it may be a value that lost its option.
    const unknown = () =>
      new CurlImportError(
        "unknown-option",
        `word ${i + 2} of the command looks like an option, and is none of curl's: correct it or take it out`,
      );
    if (onlyUrls || !word.startsWith("-") || word === "-")
      options.push({ name: "url", value: word });
    else if (word === "--") onlyUrls = true;
    else if (word.startsWith("--")) {
      const [, name = "", inline] = /^--([^=]*)(?:=([^]*))?$/.exec(word) ?? [];
      if (WITH_VALUE.has(name))
        options.push({ name, value: inline ?? value() });
      else if (isFlag(name) && inline === undefined)
        options.push({ name, value: "" });
      else throw unknown();
    } else
      for (let at = 1; at < word.length; at++) {
        const letter = word[at] ?? "";
        const name = SHORT_WITH_VALUE[letter];
        if (name !== undefined) {
          const rest = word.slice(at + 1);
          options.push({ name, value: rest === "" ? value() : rest });
          break;
        }
        const flag = SHORT_FLAGS[letter];
        if (flag === undefined) throw unknown();
        options.push({ name: flag, value: "" });
      }
  }
  return options;
}

const isContentType = ({ key }: JsonObject): boolean =>
  typeof key === "string" && /^\s*content-type\s*$/i.test(key);

const inFile = () =>
  new CurlImportError(
    "request-in-file",
    "a part of the request is in another file (@file or --config), which is not opened: write that part into the command",
  );

/** `name=content` as --data-urlencode and --url-query take it. */
function encoded(value: string): string {
  const at = value.search(/[=@]/);
  if (value[at] === "@") throw inFile();
  const name = value.slice(0, Math.max(at, 0));
  const content = encodeURIComponent(value.slice(at + 1));
  return name === "" ? content : `${name}=${content}`;
}

/** What `--user` gives, as an `auth` block. */
function basicAuth(user: string): JsonObject {
  const [username = "", ...password] = user.split(":");
  return {
    type: "basic",
    basic: [
      { key: "username", value: username },
      { key: "password", value: password.join(":") },
    ],
  };
}

/** Adds to the query. A fragment is not sent, so it goes. */
function withQuery(url: string, query: readonly string[]): string {
  const address = url.replace(/#.*$/s, "");
  if (query.length === 0) return address;
  const more = query.join("&").replaceAll("#", "%23");
  return `${address}${address.includes("?") ? "&" : "?"}${more}`;
}

/** The file's text as a collection with one request. */
export function parseCurl(source: string): JsonObject {
  // Documentation often shows the prompt.
  const [program, ...rest] = shellWords(source.replace(/^\s*[$%]\s+/, ""));
  if (program === undefined || !/^(?:.*\/)?curl(?:\.exe)?$/.test(program))
    throw new CurlImportError(
      "not-a-curl-command",
      "the file is not a curl command: it must start with curl",
    );

  const urls: string[] = [];
  const query: string[] = [];
  const headers: JsonObject[] = [];
  /** Values that are not part of the operation, only looked for in it. */
  const others: JsonObject[] = [];
  let data: string | undefined;
  let json = false;
  let multipart = false;
  let upload = false;
  let method: string | undefined;
  let head = false;
  let get = false;
  let user: string | undefined;
  let bearer: string | undefined;
  const addData = (value: string, separator = "&"): void => {
    data = data === undefined ? value : `${data}${separator}${value}`;
  };

  for (const { name, value } of readOptions(rest)) {
    const secret = SECRET_VALUES.has(name);
    switch (name) {
      case "url":
        urls.push(value);
        continue;
      case "url-query":
        query.push(value.startsWith("+") ? value.slice(1) : encoded(value));
        continue;
      case "request":
        method = value;
        break;
      case "head":
        head = true;
        continue;
      case "no-head":
        throw new CurlImportError(
          "unsupported-option",
          "the command has --no-head, which curl does not take together with --head: take it out",
        );
      // It can be turned off again; the last one counts.
      case "get":
      case "no-get":
        get = name === "get";
        continue;
      case "request-target":
        throw new CurlImportError(
          "unsupported-option",
          "the command has --request-target, which asks for another path than the URL has: write that path in the URL and take the option out",
        );
      case "next":
        throw new CurlImportError(
          "several-commands",
          "the command sends several requests (--next): give one at a time",
        );
      case "config":
        throw inFile();
      case "data":
      case "data-ascii":
      case "data-binary":
      case "json":
        if (value.startsWith("@")) throw inFile();
        json ||= name === "json";
        addData(value, name === "json" ? "" : "&");
        continue;
      case "data-raw":
        addData(value);
        continue;
      case "data-urlencode":
        addData(encoded(value));
        continue;
      case "form":
      case "form-string":
        multipart = true;
        break;
      case "upload-file":
        upload = true;
        break;
      case "header": {
        if (value.startsWith("@")) throw inFile();
        // `Name;` sends an empty header, `Name:` sends none.
        const [, key = "", mark, content = ""] =
          /^([^:;]*)([:;])\s*([^]*)$/.exec(value) ?? [];
        const sent = mark === ":" ? content.trim() !== "" : content === "";
        if (mark !== undefined && sent && !BROWSER_HEADERS.test(key.trim()))
          headers.push({ key, value: content });
        else others.push({ key, value: mark === undefined ? value : content });
        continue;
      }
      case "proxy-header": {
        const [key, ...content] = value.split(":");
        others.push({
          key: key ?? "",
          value: content.join(":").trim(),
          type: "secret",
        });
        continue;
      }
      case "cookie":
        // Without "=" it is the name of a file.
        if (value.includes("=")) headers.push({ key: "Cookie", value });
        break;
      // The last one is sent. One before it is a secret all the same, so each
      // is looked for.
      case "user":
        user = value;
        others.push({ auth: basicAuth(value) });
        // A key is often given as the username, with no password.
        if (/^[^:]*:$/.test(value))
          others.push({ key: name, value: value.slice(0, -1), type: "secret" });
        continue;
      case "oauth2-bearer":
        bearer = value;
        others.push({ key: name, value, type: "secret" });
        continue;
    }
    if (value === "") continue;
    others.push({ key: name, value, ...(secret && { type: "secret" }) });
    // `cert.pem:password`, `name=value`: each part may be quoted alone.
    if (secret && name !== "cookie" && !value.includes("://"))
      for (const part of value.split(/[:@=]/))
        others.push({ key: name, value: part, type: "secret" });
  }

  if (urls.length > 1)
    throw new CurlImportError(
      "several-commands",
      "the command has more than one URL: give one at a time, and put a value that has a space in quotes",
    );
  // `<id>` is how documentation writes a value to fill in.
  const url = urls[0]?.replace(/<([A-Za-z][\w .-]*)>/g, "{{$1}}");
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url ?? "")?.[1];
  if (scheme !== undefined && !/^https?$/i.test(scheme))
    throw new CurlImportError(
      "unsupported-url",
      "the URL is not one of http or https",
    );
  const fragment = url?.split("#").slice(1).join("#");
  if (fragment) others.push({ key: "", value: fragment });

  if (get && data !== undefined) query.push(data);
  const sent = get ? undefined : data;
  if (json && !headers.some(isContentType))
    headers.push({ key: "Content-Type", value: "application/json" });

  const request: JsonObject = {
    method:
      method ??
      (head
        ? "HEAD"
        : upload
          ? "PUT"
          : sent !== undefined || multipart
            ? "POST"
            : "GET"),
    header: headers,
    ...(url !== undefined && { url: withQuery(url, query) }),
    ...(user !== undefined && { auth: basicAuth(user) }),
    ...(multipart
      ? { body: { mode: "formdata", formdata: [{ key: "" }] } }
      : upload
        ? { body: { mode: "file", file: {} } }
        : sent !== undefined && { body: bodyOf(sent, headers) }),
  };
  return {
    info: { name: "API from a curl command" },
    variable: others,
    item: [
      {
        request,
        ...(bearer !== undefined && {
          auth: { type: "bearer", bearer: [{ key: "token", value: bearer }] },
        }),
      },
    ],
  };
}

/**
 * curl calls every body a form when no header says otherwise. JSON is taken
 * for what it is all the same: the header is often forgotten.
 */
function bodyOf(data: string, headers: readonly JsonObject[]): JsonObject {
  const type = headers.find(isContentType)?.["value"] as string | undefined;
  const example = type === undefined ? parseExample(data) : undefined;
  const form =
    type === undefined
      ? typeof example !== "object" || example === null
      : /^\s*application\/x-www-form-urlencoded\s*(?:;|$)/i.test(type);
  return form
    ? { mode: "urlencoded", urlencoded: data }
    : { mode: "raw", raw: data };
}
