// The places where a collection writes several values as one string: a URL,
// a header block, a form. The converter and the search for secrets both read
// them here, so that neither sees a value the other does not.

import { isObject, type Json, type JsonObject } from "../openapi/refs.js";

export const text = (value: Json | undefined): string =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";

/** Percent-decoded, or as it is when it is not valid percent-encoding. */
export function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** A name or value of a query or a form, where `+` is a space. */
export const decodedField = (value: string): string =>
  decoded(value.replaceAll("+", " "));

/** `a=1&b=2`, decoded, so that a request encodes each name once. */
export function splitPairs(raw: string): JsonObject[] {
  return raw
    .split("&")
    .filter((pair) => pair !== "")
    .map((pair): JsonObject => {
      const at = pair.indexOf("=");
      return at === -1
        ? { key: decodedField(pair) }
        : {
            key: decodedField(pair.slice(0, at)),
            value: decodedField(pair.slice(at + 1)),
          };
    });
}

export interface UrlParts {
  /** The username and password before the host, "" when there are none. */
  readonly userinfo: string;
  readonly host: string;
  readonly segments: readonly string[];
  readonly query: readonly JsonObject[];
}

export function splitUrl(raw: string): UrlParts {
  const [beforeQuery = "", ...rest] = raw
    .trim()
    .replace(/#.*$/s, "")
    .split("?");
  const address = beforeQuery.replace(
    /^(?:[a-z][a-z0-9+.-]*|\{\{[^{}]*\}\}):\/\//i,
    "",
  );
  const [authority = "", ...segments] = address.split("/");
  const at = authority.lastIndexOf("@");
  return {
    userinfo: authority.slice(0, Math.max(at, 0)),
    host: authority.slice(at + 1),
    segments,
    query: splitPairs(rest.join("?")),
  };
}

/** The host of a structured URL, written as one string. */
export const hostText = (host: Json | undefined): string =>
  Array.isArray(host) ? host.map(text).join(".") : text(host);

/** The path of a structured URL, written as one string that starts with "/". */
export const pathText = (path: Json | undefined): string =>
  Array.isArray(path)
    ? path
        .map((part) => `/${text(isObject(part) ? part["value"] : part)}`)
        .join("")
    : text(path).replace(/^(?=[^/])/, "/");

/** `Name: value`, one on each line. */
export function splitHeaders(raw: string): JsonObject[] {
  return raw.split("\n").map((line): JsonObject => {
    const at = line.indexOf(":");
    return at === -1
      ? { key: line.trim() }
      : { key: line.slice(0, at).trim(), value: line.slice(at + 1).trim() };
  });
}
