// An Insomnia export, read into the form of a Postman collection
// (specs/319-more-imports), so that the converter and its search for secrets
// are the same for both. Two formats are read: version 5, a YAML file with the
// requests in their folders, and version 4, a list of resources that name
// their parents.

import { OpenApiLoadError, parseDocumentText } from "../openapi/index.js";
import { isObject, type Json, type JsonObject } from "../openapi/refs.js";
import { DEFAULT_MAX_OPERATIONS } from "../openapi/types.js";
import { plain } from "./template.js";
import { savedValues, signsIn } from "./values.js";

/** Why an Insomnia export cannot be read. The message never quotes it. */
export class InsomniaImportError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "InsomniaImportError";
  }
}

const MAX_FOLDER_DEPTH = 64;
/** Every request gets a copy of its folders' headers, so they are bounded. */
const MAX_INHERITED_HEADERS = 200;

const objects = (value: Json | undefined): JsonObject[] =>
  Array.isArray(value) ? value.filter(isObject) : [];
const text = (value: Json | undefined): string =>
  typeof value === "string" || typeof value === "number"
    ? plain(String(value))
    : "";
/** With its member's name when there is something to say. */
const described = (value: Json | undefined): JsonObject =>
  typeof value === "string" && value !== "" ? { description: value } : {};

/**
 * Headers, parameters and form fields: `name` is `key` for the converter.
 * One that is switched off is not sent, so it is no part of the operation;
 * its value is still among the saved ones (values.ts).
 */
const fields = (value: Json | undefined): JsonObject[] =>
  objects(value)
    .filter((entry) => entry["disabled"] !== true)
    .map((entry) => ({
      key: text(entry["name"]),
      value: text(entry["value"]),
      ...described(entry["description"]),
    }));

/** A folder, or the collection itself: what its requests take from it. */
interface Folder {
  readonly name: string;
  /** Each name once. */
  readonly headers: ReadonlyMap<string, JsonObject>;
}

const tooMuch = (what: string) =>
  new InsomniaImportError("limit-exceeded", what);
const tooDeep = () =>
  tooMuch(`folders are nested deeper than ${MAX_FOLDER_DEPTH} levels`);

/** The URL with its parameters beside it. The part after "#" is not sent. */
function urlOf(request: JsonObject): JsonObject | undefined {
  const raw = text(request["url"]).trim();
  if (raw === "") return undefined;
  const [address = "", ...query] = raw.replace(/#.*$/s, "").split("?");
  const [, scheme = "", authority = "", path = ""] =
    /^((?:[a-z][a-z0-9+.-]*|\{\{[^{}]*\}\}):\/\/)?([^/]*)(.*)$/is.exec(
      address,
    ) ?? [];
  return {
    // Only looked at for secrets: a login, and the query.
    raw,
    host: `${scheme}${authority}`,
    path: `${path}${query.length === 0 ? "" : `?${query.join("?")}`}`,
    query: fields(request["parameters"]),
    variable: fields(request["pathParameters"]),
  };
}

/** The body, in the mode Postman has for its type. */
function bodyOf(request: JsonObject): JsonObject | undefined {
  const { body } = request;
  // An old export has the text alone.
  if (typeof body === "string") return { mode: "raw", raw: plain(body) };
  if (!isObject(body)) return undefined;
  const type = mediaType(body);
  const content = text(body["text"]);
  if (type === "application/x-www-form-urlencoded")
    return {
      mode: "urlencoded",
      urlencoded: Array.isArray(body["params"])
        ? fields(body["params"])
        : content,
    };
  if (type === "multipart/form-data")
    return { mode: "formdata", formdata: fields(body["params"]) };
  if (type === "application/graphql") return { mode: "graphql" };
  if (typeof body["fileName"] === "string" && body["fileName"] !== "")
    return { mode: "file" };
  return { mode: "raw", raw: content };
}

const mediaType = (body: JsonObject): string =>
  text(body["mimeType"]).split(";")[0]?.trim().toLowerCase() ?? "";

const nameOf = (header: JsonObject): string =>
  (header["key"] as string).trim().toLowerCase();

/**
 * The request's headers, and those of its folders that it does not send
 * itself. The nearest folder counts.
 */
function headersOf(
  request: JsonObject,
  folders: readonly Folder[],
): JsonObject[] {
  const headers = fields(request["headers"]);
  const known = new Set(headers.map(nameOf));
  for (const folder of [...folders].reverse())
    for (const [name, header] of folder.headers) {
      if (known.has(name)) continue;
      known.add(name);
      headers.push(header);
    }
  const { body } = request;
  const type = isObject(body) ? mediaType(body) : "";
  if (type !== "" && !known.has("content-type"))
    headers.push({ key: "Content-Type", value: type });
  return headers;
}

/** The scripts of a request or a folder, as Postman lists them. */
const scriptsOf = (...scripts: readonly (Json | undefined)[]): JsonObject => ({
  event: scripts
    .filter((script) => typeof script === "string" && script.trim() !== "")
    .map(() => ({ script: {} })),
});

/** What is only counted: scripts, and an `authentication`. */
function counted(node: JsonObject): JsonObject {
  const scripts = isObject(node["scripts"]) ? node["scripts"] : {};
  return {
    ...scriptsOf(
      scripts["preRequest"] ?? node["preRequestScript"],
      scripts["afterResponse"] ?? node["afterResponseScript"],
    ),
    // Its values are among the saved ones.
    ...(signsIn(node["authentication"]) && { auth: { type: "insomnia" } }),
  };
}

function folderOf(node: JsonObject): Folder {
  const headers = new Map(
    fields(node["headers"]).map((header) => [nameOf(header), header]),
  );
  if (headers.size > MAX_INHERITED_HEADERS)
    throw tooMuch(`a folder has more than ${MAX_INHERITED_HEADERS} headers`);
  // The workspace or collection itself is no folder with a name.
  const named = node["_type"] !== "workspace" && node["type"] === undefined;
  return { name: named ? text(node["name"]) : "", headers };
}

/** gRPC, WebSocket and Socket.IO requests have a place in a collection too. */
function isHttp(node: JsonObject, id: Json | undefined): boolean {
  const { _type: type } = node;
  return (
    (type === undefined || type === "request") &&
    !/^(?:greq|ws-req|socketio-req)/.test(text(id)) &&
    !("protoMethodName" in node) &&
    !("eventListeners" in node) &&
    !/^\s*(?:wss?|grpcs?):\/\//i.test(text(node["url"]))
  );
}

/** One request, inside its folders. */
function itemOf(
  node: JsonObject,
  http: boolean,
  description: Json | undefined,
  folders: readonly Folder[],
): JsonObject {
  const url = urlOf(node);
  const body = bodyOf(node);
  const request: JsonObject = http
    ? {
        method: text(node["method"]) || "GET",
        ...described(description),
        header: headersOf(node, folders),
        ...(url !== undefined && { url }),
        ...(body !== undefined && { body }),
      }
    : { notHttp: true };
  return folders
    .filter(({ name }) => name !== "")
    .reduceRight<JsonObject>((item, { name }) => ({ name, item: [item] }), {
      name: text(node["name"]),
      ...counted(node),
      request,
    });
}

/** Refuses more requests than the converter takes, before they are built. */
class Items {
  readonly list: JsonObject[] = [];
  private requests = 0;

  /** Something that is only counted: a folder, or the collection. */
  addFolder(node: JsonObject): void {
    this.list.push(counted(node));
  }

  addRequest(
    node: JsonObject,
    id: Json | undefined,
    description: Json | undefined,
    folders: readonly Folder[],
  ): void {
    if (++this.requests > DEFAULT_MAX_OPERATIONS)
      throw tooMuch(
        `the export has more than ${DEFAULT_MAX_OPERATIONS} requests`,
      );
    this.list.push(itemOf(node, isHttp(node, id), description, folders));
  }
}

/** Version 5: folders have their requests as `children`. */
function itemsOf5(root: JsonObject): JsonObject[] {
  const items = new Items();
  items.addFolder(root);
  const walk = (nodes: Json | undefined, folders: readonly Folder[]): void => {
    if (folders.length > MAX_FOLDER_DEPTH) throw tooDeep();
    for (const node of objects(nodes)) {
      const meta = isObject(node["meta"]) ? node["meta"] : {};
      if (node["children"] !== undefined || /^fld/.test(text(meta["id"]))) {
        items.addFolder(node);
        walk(node["children"], [...folders, folderOf(node)]);
      } else
        items.addRequest(
          node,
          meta["id"],
          meta["description"] ?? node["description"],
          folders,
        );
    }
  };
  walk(root["collection"], [folderOf(root)]);
  return items.list;
}

/** Version 4: one list, in which each resource names its parent. */
function itemsOf4(resources: readonly JsonObject[]): JsonObject[] {
  const parents = new Map<string, { folder: Folder; parent: string }>();
  const items = new Items();
  for (const node of resources)
    if (/^(?:request_group|workspace)$/.test(text(node["_type"]))) {
      parents.set(text(node["_id"]), {
        folder: folderOf(node),
        parent: text(node["parentId"]),
      });
      items.addFolder(node);
    }
  for (const node of resources) {
    if (!/^(?:(?:grpc|websocket|socketio)_)?request$/.test(text(node["_type"])))
      continue;
    const folders: Folder[] = [];
    // A parent that is its own ancestor ends at the limit.
    for (
      let parent = parents.get(text(node["parentId"]));
      parent !== undefined;
      parent = parents.get(parent.parent)
    ) {
      if (folders.length > MAX_FOLDER_DEPTH) throw tooDeep();
      folders.unshift(parent.folder);
    }
    items.addRequest(node, node["_id"], node["description"], folders);
  }
  return items.list;
}

function read(source: string): Json {
  const content = source.replace(/^\uFEFF/, "");
  if (/^\s*\{/.test(content))
    try {
      return JSON.parse(content) as Json;
    } catch {
      // Insomnia once wrote YAML that starts with a brace too.
    }
  try {
    return parseDocumentText(content, "yaml");
  } catch (error) {
    if (!(error instanceof OpenApiLoadError)) throw error;
    // The parser's message quotes the file, so it is not repeated.
    throw new InsomniaImportError(
      "parse-error",
      "the file is not valid YAML or JSON, or is nested too deeply",
    );
  }
}

/** The file's text as a collection. */
export function parseInsomnia(source: string): JsonObject {
  const root = read(source);
  const type = isObject(root) ? root["type"] : undefined;
  const kind =
    typeof type === "string"
      ? /^(\w+)\.insomnia(?:\.rest)?\/(\d+)\./.exec(type)
      : null;
  const is4 = isObject(root) && root["_type"] === "export";
  if (!isObject(root) || (kind === null && !is4))
    throw new InsomniaImportError(
      "not-an-insomnia-export",
      "the file is not an Insomnia export: export the collection from Insomnia",
    );
  if (is4 ? root["__export_format"] !== 4 : kind?.[2] !== "5")
    throw new InsomniaImportError(
      "unsupported-version",
      "only Insomnia exports of version 4 and 5 are supported: export the collection from a current Insomnia",
    );
  if (kind !== null && kind[1] !== "collection" && kind[1] !== "spec")
    throw new InsomniaImportError(
      "not-an-insomnia-export",
      "the file is an Insomnia export with no requests, such as an environment or a mock server: export the collection",
    );

  const resources = objects(root["resources"]);
  const about = is4
    ? (resources.find((node) => node["_type"] === "workspace") ?? {})
    : root;
  const meta = isObject(about["meta"]) ? about["meta"] : {};
  return {
    info: {
      name: text(about["name"]),
      ...described(meta["description"] ?? about["description"]),
    },
    variable: savedValues(root),
    item: is4 ? itemsOf4(resources) : itemsOf5(root),
  };
}
