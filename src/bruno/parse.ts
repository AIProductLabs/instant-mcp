// A Bruno collection, read into the form of a Postman collection
// (specs/319-more-imports), so that the converter and its search for secrets
// are the same for both. The input is an OpenCollection tree: what Bruno
// exports as one YAML file, or what folder.ts made of a folder.

import { OpenApiLoadError, parseDocumentText } from "../openapi/index.js";
import { isObject, type Json, type JsonObject } from "../openapi/refs.js";
import { DEFAULT_MAX_OPERATIONS } from "../openapi/types.js";
import { decodedField, splitUrl } from "../postman/text.js";
import { BrunoImportError } from "./error.js";
import type { BrunoSource } from "./folder.js";
import { plainVariables, treeValues } from "./values.js";

const MAX_FOLDER_DEPTH = 64;
/** Every request gets a copy of its folders' headers, so they are bounded. */
const MAX_INHERITED_HEADERS = 200;

const tooMuch = (what: string) => new BrunoImportError("limit-exceeded", what);

const objects = (value: Json | undefined): JsonObject[] =>
  Array.isArray(value) ? value.filter(isObject) : [];
const text = (value: Json | undefined): string =>
  typeof value === "string" || typeof value === "number"
    ? plainVariables(String(value))
    : "";
const member = (node: JsonObject, name: string): JsonObject => {
  const value = node[name];
  return isObject(value) ? value : {};
};

/** Prose is a string, or `{ content, type }`. The first there is counts. */
function described(...from: readonly (Json | undefined)[]): JsonObject {
  for (const it of from) {
    const prose = isObject(it) ? it["content"] : it;
    if (typeof prose === "string" && prose.trim() !== "")
      return { description: prose };
  }
  return {};
}

/** Headers, parameters and form fields. One that is switched off is not sent. */
const fields = (value: Json | undefined): JsonObject[] =>
  objects(value)
    .filter((entry) => entry["disabled"] !== true)
    .map((entry) => ({
      key: text(entry["name"]),
      value: text(entry["value"]),
      ...described(entry["description"]),
    }));

/** The URL. Bruno writes its query in it, and once more as `params`. */
function urlOf(details: JsonObject): JsonObject | undefined {
  const raw = text(details["url"]).trim();
  if (raw === "") return undefined;
  const { host, segments } = splitUrl(raw);
  const params = objects(details["params"]);
  const named = fields(params.filter((it) => it["type"] !== "path"));
  const known = new Set(named.map(({ key }) => decodedField(String(key))));
  // As it is written: the converter decodes the names, and must do so once.
  const query = raw
    .replace(/#.*$/s, "")
    .split("?")
    .slice(1)
    .join("?")
    .split("&")
    .filter((pair) => !known.has(decodedField(pair.replace(/=.*$/s, ""))));
  return {
    // Only looked at for secrets: a login, and the query.
    raw,
    host,
    path: `${segments.map((it) => `/${it}`).join("")}?${query.join("&")}`,
    query: named,
    variable: fields(params.filter((it) => it["type"] === "path")),
  };
}

/** What Bruno sends as `Content-Type` when the request has none. */
const MEDIA_TYPES: Readonly<Record<string, string>> = {
  json: "application/json",
  text: "text/plain",
  xml: "application/xml",
  sparql: "application/sparql-query",
};

interface Body {
  readonly body?: JsonObject;
  readonly type?: string;
}

/** The body, in the mode Postman has for it. */
function bodyOf(details: JsonObject, graphql: boolean): Body {
  if (graphql) return { body: { mode: "graphql" } };
  // Several to choose from: the selected one is sent.
  const variants = objects(details["body"]);
  const chosen =
    variants.find((it) => it["selected"] === true) ?? variants.at(0);
  const body = chosen ? member(chosen, "body") : member(details, "body");
  const type = text(body["type"]);
  const { data } = body;
  if (type === "" || type === "none") return {};
  if (type === "form-urlencoded")
    return { body: { mode: "urlencoded", urlencoded: fields(data) } };
  if (type === "multipart-form")
    return { body: { mode: "formdata", formdata: fields(data) } };
  if (type === "graphql" || type === "file") return { body: { mode: type } };
  const media = Object.hasOwn(MEDIA_TYPES, type)
    ? MEDIA_TYPES[type]
    : undefined;
  return {
    body: { mode: "raw", raw: text(data) },
    // A type that is not known is not JSON either.
    type: media ?? "application/octet-stream",
  };
}

type Headers = ReadonlyMap<string, JsonObject>;
const headerName = (header: JsonObject): string =>
  String(header["key"]).trim().toLowerCase();

/** The headers of `node` with those of the folders it is in, which it replaces. */
function withHeaders(outer: Headers, node: JsonObject): Headers {
  const headers = new Map(outer);
  for (const header of fields(member(node, "request")["headers"]))
    headers.set(headerName(header), header);
  if (headers.size > MAX_INHERITED_HEADERS)
    throw tooMuch(`a folder has more than ${MAX_INHERITED_HEADERS} headers`);
  return headers;
}

/** What is only counted: scripts, and a sign-in. Its values are looked for. */
function counted(auth: Json | undefined, scripts: Json | undefined) {
  const type = isObject(auth) ? auth["type"] : undefined;
  return {
    event: objects(scripts)
      .filter(({ code }) => typeof code === "string" && code.trim() !== "")
      .map(() => ({ script: {} })),
    ...(typeof type === "string" &&
      type !== "none" &&
      type !== "inherit" && { auth: { type: "bruno" } }),
  };
}

class Items {
  readonly list: JsonObject[] = [];
  private requests = 0;

  /** A folder, or the collection. */
  addAll(
    node: JsonObject,
    outer: Headers,
    folders: readonly string[] = [],
  ): void {
    if (folders.length > MAX_FOLDER_DEPTH)
      throw tooMuch(
        `folders are nested deeper than ${MAX_FOLDER_DEPTH} levels`,
      );
    const request = member(node, "request");
    this.list.push(counted(request["auth"], request["scripts"]));
    const headers = withHeaders(outer, node);
    for (const item of objects(node["items"])) {
      const info = member(item, "info");
      if (info["type"] === "folder" || Array.isArray(item["items"]))
        this.addAll(item, headers, [...folders, text(info["name"])]);
      else this.add(item, info, headers, folders);
    }
  }

  private add(
    item: JsonObject,
    info: JsonObject,
    headers: Headers,
    folders: readonly string[],
  ): void {
    const type = text(info["type"] ?? item["type"]);
    // Files of scripts and pages, which are kept beside the requests.
    if (/^(?:script|js|app)$/.test(type)) {
      this.list.push(counted(undefined, type === "app" ? [] : [{ code: "-" }]));
      return;
    }
    if (++this.requests > DEFAULT_MAX_OPERATIONS)
      throw tooMuch(
        `the collection has more than ${DEFAULT_MAX_OPERATIONS} requests`,
      );
    const graphql = isObject(item["graphql"]) || type === "graphql";
    const details = isObject(item["graphql"])
      ? item["graphql"]
      : member(item, "http");
    const other = /^(?:grpc|ws|websocket)$/.test(type);
    const request: JsonObject = other
      ? { notHttp: true }
      : Object.keys(details).length === 0
        ? { unreadable: true }
        : requestOf(item, details, info, headers, graphql);
    const { scripts } = member(item, "runtime");
    this.list.push(
      folders.reduceRight<JsonObject>(
        (inner, name) => (name === "" ? inner : { name, item: [inner] }),
        {
          name: text(info["name"]),
          ...counted(details["auth"], scripts),
          request,
        },
      ),
    );
  }
}

function requestOf(
  item: JsonObject,
  details: JsonObject,
  info: JsonObject,
  inherited: Headers,
  graphql: boolean,
): JsonObject {
  const own = fields(details["headers"]);
  const names = new Set(own.map(headerName));
  const header = [
    ...own,
    ...[...inherited].filter(([name]) => !names.has(name)).map(([, it]) => it),
  ];
  const { body, type } = bodyOf(details, graphql);
  if (type !== undefined && !header.some((it) => headerName(it) === CONTENT))
    header.push({ key: "Content-Type", value: type });
  const url = urlOf(details);
  return {
    // GraphQL sent with GET is GraphQL all the same, and left out as such.
    method: graphql ? "POST" : text(details["method"]).toUpperCase() || "GET",
    ...described(info["description"], item["docs"]),
    header,
    ...(url !== undefined && { url }),
    ...(body !== undefined && { body }),
  };
}
const CONTENT = "content-type";

/** A collection in the form of Postman's. */
export function convertBruno({ root, values }: BrunoSource): JsonObject {
  const info = member(root, "info");
  const items = new Items();
  items.addAll(root, new Map());
  return {
    info: {
      name: text(info["name"]),
      ...described(info["description"] ?? info["summary"], root["docs"]),
      ...(text(info["version"]) !== "" && { version: text(info["version"]) }),
    },
    variable: [...values],
    item: items.list,
  };
}

/** The one file that Bruno exports, as a collection. */
export function parseBruno(source: string): JsonObject {
  let root: Json;
  try {
    root = parseDocumentText(source.replace(/^\uFEFF/, ""), "yaml");
  } catch (error) {
    if (!(error instanceof OpenApiLoadError)) throw error;
    // The parser's message quotes the file, so it is not repeated.
    throw new BrunoImportError(
      "parse-error",
      "the file is not valid YAML, or is nested too deeply",
    );
  }
  const version = isObject(root) ? root["opencollection"] : undefined;
  if (!isObject(root) || version === undefined)
    throw new BrunoImportError(
      "not-a-bruno-collection",
      "the file is not a Bruno collection: name the collection's folder, or the YAML file that Bruno exports",
    );
  if (!/^1(?:\.|$)/.test(String(version)))
    throw new BrunoImportError(
      "unsupported-version",
      "only version 1 of the OpenCollection format is supported",
    );
  if (!Array.isArray(root["items"]))
    throw new BrunoImportError(
      "not-a-bruno-collection",
      "the file has no requests: when they are in files of their own, name the collection's folder",
    );
  return convertBruno({ root, values: treeValues(root) });
}
