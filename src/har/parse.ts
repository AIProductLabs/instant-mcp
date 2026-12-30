// A HAR file as a collection for `convertCollection`. The file holds a whole
// session: every site, cookie and answer. What is written comes only from the
// requests to one origin; the rest is read so that its values are looked for.

import { BROWSER_HEADERS } from "../curl/index.js";
import { isObject, type Json, type JsonObject } from "../openapi/refs.js";
import type { Recorded } from "../postman/index.js";
import { decodedField, splitPairs, text } from "../postman/text.js";
import {
  isFormType,
  isJsonType,
  member,
  objects,
  parseJson,
  RecordedValues,
} from "./values.js";

/** Why a HAR file cannot be read. The message never quotes the file. */
export class HarImportError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HarImportError";
  }
}

/** Headers of the browser's cache and settings, beside those curl shows. */
const MORE_BROWSER_HEADERS =
  /^(?::.*|accept-language|access-control-request-.*|alt-used|cache-control|device-memory|downlink|dpr|ect|if-modified-since|if-none-match|pragma|rtt|save-data|viewport-width|x-client-data)$/i;
const isBrowserHeader = (name: string): boolean =>
  BROWSER_HEADERS.test(name) || MORE_BROWSER_HEADERS.test(name);

/** What a page is made of, by the type of the answer. */
const PAGE_TYPE =
  /^\s*(?:text\/(?:html|css|javascript|ecmascript|x-component|vtt)|application\/(?:xhtml\+xml|(?:x-)?javascript|ecmascript|wasm|manifest\+json|font[\w.+-]*|x-font[\w.+-]*|vnd\.ms-fontobject)|(?:image|font|audio|video)\/.*)\s*(?:;|$)/i;

/** `https://api.example.com`, or undefined when it is more or less than that. */
export function parseOrigin(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return undefined;
  }
  const { protocol, username, password, pathname, origin } = url;
  return /^https?:$/.test(protocol) &&
    username + password === "" &&
    pathname === "/" &&
    !/[?#]/.test(value)
    ? origin
    : undefined;
}

/**
 * Where a request went. A WebSocket is opened at the address of its origin; a
 * `blob:` has the origin of its page, and goes nowhere.
 */
function address(value: string): URL | undefined {
  try {
    const url = new URL(value.replace(/^ws(s?):/i, "http$1:"));
    return /^https?:$/.test(url.protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}

/** The text of an answer. A browser may write it in base64. */
function answer(content: JsonObject): string {
  const written = text(content["text"]);
  return /^base64$/i.test(text(content["encoding"]))
    ? Buffer.from(written, "base64").toString("utf8")
    : written;
}

/** Everything an entry holds, whichever site it is of. */
function collect(entry: JsonObject, values: RecordedValues): void {
  const request = member(entry, "request");
  const response = member(entry, "response");
  values.url(text(request["url"]));
  values.url(text(response["redirectURL"]));
  for (const side of [request, response]) {
    values.fields(side["headers"]);
    values.fields(side["cookies"], true);
  }
  values.fields(request["queryString"]);
  const sent = member(request, "postData");
  values.body(text(sent["text"]), text(sent["mimeType"]));
  for (const { name, value, fileName } of objects(sent["params"])) {
    values.field(text(name), text(value));
    // Some browsers write them encoded, beside the text. Only looked for.
    values.field(text(name), decodedField(text(value)));
    values.field("", text(fileName));
  }
  const content = member(response, "content");
  const type = text(content["mimeType"]);
  if (isJsonType(type) || isFormType(type)) values.body(answer(content), type);
  for (const { data } of objects(entry["_webSocketMessages"]))
    values.body(text(data), "application/json");
}

const headerOf = (request: JsonObject, wanted: string): string =>
  text(
    objects(request["headers"]).find(
      ({ name }) => text(name).trim().toLowerCase() === wanted,
    )?.["value"],
  );

/** False for what a page is made of, and for what the browser asks by itself. */
function isCall(entry: JsonObject): boolean {
  const request = member(entry, "request");
  const kind = text(entry["_resourceType"]);
  if (
    kind === "preflight" ||
    (/^options$/i.test(text(request["method"])) &&
      headerOf(request, "access-control-request-method") !== "")
  )
    return false;
  // A script asked for it, whatever it is.
  if (/^(?:xhr|fetch|eventsource|websocket)$/i.test(kind)) return true;
  const content = member(member(entry, "response"), "content");
  return !PAGE_TYPE.test(text(content["mimeType"]));
}

/** A query in the language of GraphQL, or the hash that stands for one. */
const isGraphql = (node: Json | undefined): boolean =>
  Array.isArray(node)
    ? node.some((it) => !Array.isArray(it) && isGraphql(it))
    : isObject(node) &&
      (/^\s*(?:#|\{|(?:query|mutation|subscription|fragment)\b)/.test(
        text(node["query"]),
      ) ||
        isObject(member(node, "extensions")["persistedQuery"]));

/** GraphQL sent with GET has the members of its body in the query. */
function hasGraphqlQuery(url: URL): boolean {
  const extensions = url.searchParams.get("extensions") ?? "";
  const query = url.searchParams.get("query") ?? "";
  return (
    /^\s*(?:\{\s*[A-Za-z_]|(?:query|mutation|subscription)\b[^{]*\{)/.test(
      query,
    ) || isGraphql({ extensions: parseJson(extensions) ?? null })
  );
}

function bodyOf(request: JsonObject, type: string): JsonObject | undefined {
  const sent = member(request, "postData");
  const written = text(sent["text"]);
  const params = objects(sent["params"]);
  if (/^\s*multipart\//i.test(type))
    return { mode: "formdata", formdata: [{ key: "" }] };
  if (written === "" && params.length === 0)
    // Sent and not recorded: nothing is known of it but that there is one.
    return Number(request["bodySize"]) > 0
      ? { mode: "raw", raw: "?" }
      : undefined;
  if (
    /^\s*application\/graphql\b/i.test(type) ||
    (!isFormType(type) && isGraphql(parseJson(written)))
  )
    return { mode: "graphql" };
  if (isFormType(type) || written === "")
    // The text is as it was sent. The parameters were read from it, and are
    // not decoded again.
    return {
      mode: "urlencoded",
      urlencoded:
        written === ""
          ? params.map(({ name, value }) => ({
              key: text(name),
              value: text(value),
            }))
          : splitPairs(written.trim()),
    };
  return { mode: "raw", raw: written };
}

function requestOf(entry: JsonObject, url: URL): JsonObject {
  const request = member(entry, "request");
  const isSocket =
    /^wss?:/i.test(text(request["url"])) ||
    entry["_resourceType"] === "websocket";
  const header = objects(request["headers"])
    .map(({ name, value }) => ({ key: text(name).trim(), value: text(value) }))
    .filter(({ key }) => !isBrowserHeader(key));
  let type = headerOf(request, "content-type");
  if (type === "") {
    type = text(member(request, "postData")["mimeType"]);
    if (type !== "") header.push({ key: "Content-Type", value: type });
  }
  const graphql = hasGraphqlQuery(url);
  const body = graphql ? { mode: "graphql" } : bodyOf(request, type);
  return {
    // GraphQL sent with GET is GraphQL all the same, and left out as such.
    method: graphql ? "POST" : text(request["method"]),
    header,
    // The user of a template would write ":" and "{}"; here they are text.
    url:
      url.origin +
      url.pathname.replaceAll("/:", "/%3A") +
      url.search.replaceAll("{", "%7B").replaceAll("}", "%7D"),
    ...(body !== undefined && { body }),
    ...(isSocket && { notHttp: true }),
  };
}

export interface HarSource {
  readonly collection: JsonObject;
  readonly recorded: Recorded;
}

/** The requests to `origin`, as `parseOrigin` gives it. */
export function parseHar(source: string, origin: string): HarSource {
  let root: Json;
  try {
    root = JSON.parse(source.replace(/^\uFEFF/, "")) as Json;
  } catch {
    throw new HarImportError("parse-error", "the file is not valid JSON");
  }
  const log = isObject(root) ? member(root, "log") : {};
  if (!Array.isArray(log["entries"]))
    throw new HarImportError(
      "not-a-har-file",
      'the file is not a HAR file: it needs "log" with "entries"',
    );
  const values = new RecordedValues(new URL(origin).host);
  const item: JsonObject[] = [];
  let found = false;
  for (const entry of objects(log["entries"])) {
    collect(entry, values);
    const url = address(text(member(entry, "request")["url"]));
    if (url?.origin !== origin) continue;
    found = true;
    if (isCall(entry)) item.push({ request: requestOf(entry, url) });
  }
  // The other origins are not listed: they say where a person has been.
  if (!found)
    throw new HarImportError(
      "unknown-origin",
      "no request in the file goes to the origin given with --origin: its scheme, host and port must be those of the requests",
    );
  if (item.length === 0)
    throw new HarImportError(
      "no-operations",
      "the requests to that origin are only for pages, scripts, styles, images or fonts: the API may be at another origin",
    );
  return {
    collection: {
      info: { name: "API from a HAR file" },
      variable: values.list,
      item,
    },
    recorded: values,
  };
}
