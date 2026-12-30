// A Bruno collection as it is on disk: a folder with a file for each request,
// in the Bru language or in YAML. It is read into the form of the one file
// that Bruno exports, so that there is one reader for all of them (parse.ts).
// Nothing outside the folder is read: a link is not followed.

import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { OpenApiLoadError, readBoundedBytes } from "../openapi/index.js";
import { isObject, type Json, type JsonObject } from "../openapi/refs.js";
import { sanitizeLine } from "../openapi/sanitize.js";
import { BruSyntaxError, parseBru, type BruBlock } from "./bru.js";
import { BrunoImportError } from "./error.js";
import {
  bruValues,
  dotenvValues,
  looseValues,
  treeValues,
  yamlTree,
} from "./values.js";

const MAX_ENTRIES = 20_000;
const MAX_FOLDER_DEPTH = 64;

/** A collection, and every value that is in its files. */
export interface BrunoSource {
  readonly root: JsonObject;
  readonly values: readonly JsonObject[];
}

/** One that was read from a folder. */
export interface BrunoFolder extends BrunoSource {
  /** The path of every file that was read. */
  readonly files: readonly string[];
}

const METHODS =
  /^(?:get|post|put|delete|patch|options|head|connect|trace|http)$/;

/** `name: value` pairs as fields. */
const fields = (block: BruBlock | undefined, more: JsonObject = {}) =>
  (block?.pairs ?? []).map(({ name, value, disabled, description }) => ({
    name,
    value,
    ...(disabled && { disabled }),
    ...(description !== undefined && { description }),
    ...more,
  }));

const pairsOf = (block: BruBlock | undefined): JsonObject =>
  Object.fromEntries(
    (block?.pairs ?? []).map(({ name, value }) => [name, value]),
  );

/** The names of the modes of a body in the YAML format. */
const FORMS: Readonly<Record<string, string>> = {
  "form-urlencoded": "form-urlencoded",
  formUrlEncoded: "form-urlencoded",
  "multipart-form": "multipart-form",
  multipartForm: "multipart-form",
};

/** The blocks of a Bru file, as the same request, folder or collection in YAML. */
function fromBru(blocks: readonly BruBlock[]): JsonObject {
  const block = (name: string) => blocks.find((it) => it.name === name);
  const scripts = blocks
    .filter(
      ({ name, text }) =>
        /^(?:script:|tests$)/.test(name) && text.trim() !== "",
    )
    .map(() => ({ code: "-" }));
  const docs = block("docs")?.text ?? "";
  const headers = fields(block("headers"));
  const info = pairsOf(block("meta"));
  const shared = { info, ...(docs !== "" && { docs }) };

  const method = blocks.find(({ name }) => METHODS.test(name));
  if (method === undefined) {
    const other = ["grpc", "ws"].find((name) => block(name) !== undefined);
    if (other !== undefined)
      return { ...shared, info: { ...info, type: other } };
    // A folder's file, or the collection's.
    const mode = pairsOf(block("auth"))["mode"] ?? "none";
    return {
      ...shared,
      request: { headers, auth: { type: mode }, scripts },
    };
  }
  const details = pairsOf(method);
  const mode = String(details["body"] ?? "none");
  const form = Object.hasOwn(FORMS, mode) ? FORMS[mode] : undefined;
  return {
    ...shared,
    http: {
      method: method.name === "http" ? (details["method"] ?? "") : method.name,
      url: details["url"] ?? "",
      headers,
      params: [
        ...fields(block("params:query") ?? block("query"), { type: "query" }),
        ...fields(block("params:path"), { type: "path" }),
      ],
      ...(mode !== "none" && {
        body: {
          type: form ?? mode,
          data:
            form === undefined
              ? (block(`body:${mode}`) ?? block("body"))?.text
              : fields(block(`body:${form}`)),
        } as JsonObject,
      }),
      auth: { type: details["auth"] ?? "none" },
    },
    runtime: { scripts },
  };
}

type Format = "bru" | "yml";
const NAMES = {
  bru: { collection: "collection.bru", folder: "folder.bru" },
  yml: { collection: "opencollection.yml", folder: "folder.yml" },
} as const;

const yaml = (text: string): JsonObject => {
  const root = yamlTree(text);
  if (!isObject(root)) throw new BruSyntaxError();
  return root;
};

class FolderReader {
  readonly values: JsonObject[] = [];
  readonly files: string[] = [];
  /** Paths that the collection says are no part of it. */
  ignored: readonly string[] = [];
  private entries = 0;
  private bytes = 0;

  constructor(
    private readonly directory: string,
    private readonly maxBytes: number,
    private readonly format: Format,
  ) {}

  /** A collection may have too many values for one call of `push`. */
  take(values: readonly JsonObject[]): void {
    for (const value of values) this.values.push(value);
  }

  /**
   * Every file is read here, so that none is outside the collection: a link
   * is refused, whatever its name. `path` is inside the collection, with "/"
   * between its parts.
   */
  async read(path: string): Promise<string> {
    const file = join(this.directory, path);
    let bytes;
    try {
      if (!(await lstat(file)).isFile()) throw unreadable(path);
      bytes = await readBoundedBytes(
        file,
        // All files together have the limit that one file has.
        this.maxBytes - this.bytes,
        // It may have become a link since.
        { noFollow: true },
      );
    } catch (error) {
      if (error instanceof OpenApiLoadError && error.code === "too-large")
        throw error;
      throw unreadable(path);
    }
    this.files.push(file);
    this.bytes += bytes.length;
    return new TextDecoder().decode(bytes);
  }

  /** What is in a folder, without what the collection ignores. */
  private async list(path: string) {
    let found;
    try {
      found = await readdir(join(this.directory, path), {
        withFileTypes: true,
      });
    } catch {
      throw unreadable(path);
    }
    found = found.filter(({ name }) => {
      const inside = path === "" ? name : `${path}/${name}`;
      return !this.ignored.some(
        (it) => inside === it || inside.startsWith(`${it}/`),
      );
    });
    this.entries += found.length;
    if (this.entries > MAX_ENTRIES)
      throw new BrunoImportError(
        "limit-exceeded",
        `the folder has more than ${MAX_ENTRIES} files`,
      );
    return found.sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /** A file of the collection's format. Its values are taken in any case. */
  private async parsed(path: string): Promise<JsonObject | undefined> {
    const text = await this.read(path);
    try {
      if (this.format === "yml") {
        const root = yaml(text);
        this.take(treeValues(root));
        return root;
      }
      const blocks = parseBru(text);
      this.take(bruValues(blocks));
      return fromBru(blocks);
    } catch (error) {
      if (
        !(error instanceof BruSyntaxError) &&
        !(error instanceof OpenApiLoadError)
      )
        throw error;
      this.take(looseValues(text));
      return undefined;
    }
  }

  /** What a folder or the collection says for its requests, if it does. */
  async defaults(path: string): Promise<JsonObject> {
    const root = await this.parsed(path);
    // Its headers are a part of every request in it.
    if (root === undefined) throw unreadable(path);
    return root;
  }

  /** Files that hold values only: environments and mock servers. */
  async valuesIn(path: string, depth = 0): Promise<void> {
    if (depth > MAX_FOLDER_DEPTH) throw tooDeep();
    for (const entry of await this.list(path)) {
      const inside = `${path}/${entry.name}`;
      if (entry.isDirectory()) await this.valuesIn(inside, depth + 1);
      else if (entry.isFile() && entry.name.endsWith(`.${this.format}`))
        await this.parsed(inside);
    }
  }

  /** The requests and folders in a folder, and what its own file says. */
  async items(
    path: string,
    depth = 0,
  ): Promise<{ items: JsonObject[]; own: JsonObject }> {
    if (depth > MAX_FOLDER_DEPTH) throw tooDeep();
    const names = NAMES[this.format];
    const items: { seq: number; item: JsonObject }[] = [];
    let folder: JsonObject = {};
    const add = (item: JsonObject) => {
      const info = isObject(item["info"]) ? item["info"] : {};
      items.push({ seq: Number(info["seq"] ?? NaN) || Infinity, item });
    };
    for (const entry of await this.list(path)) {
      const { name } = entry;
      const inside = path === "" ? name : `${path}/${name}`;
      if (entry.isDirectory()) {
        if (/^(?:\.git|node_modules)$/.test(name)) continue;
        if (path === "" && /^(?:environments|mocks)$/.test(name)) {
          await this.valuesIn(inside);
          continue;
        }
        const { items, own } = await this.items(inside, depth + 1);
        const info = isObject(own["info"]) ? own["info"] : {};
        add({ ...own, info: { name, ...info, type: "folder" }, items });
      } else if (path === "" && /^\.env(?:\..+)?$/.test(name)) {
        if (entry.isFile()) this.take(dotenvValues(await this.read(inside)));
      } else if (name === names.folder && path !== "")
        folder = await this.defaults(inside);
      else if (
        name.endsWith(`.${this.format}`) &&
        !(path === "" && name === names.collection)
      ) {
        const item = entry.isFile() ? await this.parsed(inside) : undefined;
        const info = isObject(item?.["info"]) ? item["info"] : {};
        const stem = name.slice(0, -this.format.length - 1);
        add({ ...item, info: { name: stem, ...info } });
      }
    }
    items.sort((a, b) => (a.seq === b.seq ? 0 : a.seq - b.seq));
    return { items: items.map(({ item }) => item), own: folder };
  }
}

const tooDeep = () =>
  new BrunoImportError(
    "limit-exceeded",
    `folders are nested deeper than ${MAX_FOLDER_DEPTH} levels`,
  );

/** The path is the operator's own, and says which of many files to correct. */
const unreadable = (path: string) =>
  new BrunoImportError(
    "parse-error",
    `${sanitizeLine(path, 200) ?? "a file"} in the collection cannot be read, is a link, or is not valid`,
  );

const strings = (value: Json | undefined): string[] =>
  Array.isArray(value)
    ? value.filter((it) => typeof it === "string" && it !== "").map(String)
    : [];

/** Reads the collection in `directory`. */
export async function readBrunoFolder(
  directory: string,
  maxBytes: number,
): Promise<BrunoFolder> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    throw new OpenApiLoadError("file-not-found", "cannot read the folder");
  }
  const format = names.includes(NAMES.yml.collection)
    ? "yml"
    : names.includes("bruno.json")
      ? "bru"
      : undefined;
  if (format === undefined)
    throw new BrunoImportError(
      "not-a-bruno-collection",
      "the folder is not a Bruno collection: name the one with bruno.json or opencollection.yml in it",
    );

  let config: JsonObject = {};
  const reader = new FolderReader(directory, maxBytes, format);
  let root: JsonObject = {};
  if (format === "bru") {
    const text = await reader.read("bruno.json");
    try {
      const parsed = JSON.parse(text) as Json;
      if (isObject(parsed)) config = parsed;
    } catch {
      throw unreadable("bruno.json");
    }
    reader.take(treeValues(config));
    if (names.includes(NAMES.bru.collection))
      root = await reader.defaults(NAMES.bru.collection);
    root["info"] = { name: config["name"] ?? "" };
  } else {
    root = await reader.defaults(NAMES.yml.collection);
    const { extensions } = root;
    const { bruno } = isObject(extensions) ? extensions : {};
    if (isObject(bruno)) config = bruno;
  }
  reader.ignored = strings(config["ignore"]).map((it) =>
    it.replaceAll("\\", "/").replace(/\/$/, ""),
  );
  const { items } = await reader.items("");
  return {
    root: {
      ...root,
      items: [...(Array.isArray(root["items"]) ? root["items"] : []), ...items],
    },
    values: reader.values,
    files: reader.files,
  };
}
