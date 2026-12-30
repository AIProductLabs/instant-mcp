// Postman Collection Format 2.1 to OpenAPI 3.1 (specs/270-import-postman).
//
// The collection is untrusted, and may hold real secrets. No script is run,
// no `auth` block is copied, and no saved value becomes a default, an example
// or part of a message. A collection does not say where the API is: the
// document has no `servers`, and the operator states the base URL.

import { madeOperationId } from "../openapi/made-id.js";
import { isJsonSuffixType, JSON_MEDIA_TYPE } from "../openapi/media-type.js";
import { isObject, type Json, type JsonObject } from "../openapi/refs.js";
import {
  hasUnsafeNameChars,
  MAX_DESCRIPTION_LENGTH,
  MAX_SUMMARY_LENGTH,
} from "../openapi/sanitize.js";
import {
  DEFAULT_MAX_OPERATIONS,
  READ_METHODS,
  type HttpMethod,
} from "../openapi/types.js";
import { joinSchemas, jsonSchema, parseExample, textSchema } from "./infer.js";
import { isCredentialName, Secrets } from "./secrets.js";
import {
  decodedField,
  hostText,
  pathText,
  splitHeaders,
  splitPairs,
  splitUrl,
  text,
} from "./text.js";

/** Marks a parameter or a body whose schema was guessed from an example. */
export const INFERRED = "x-inferred";

const MAX_FOLDER_DEPTH = 64;
const MAX_ID_LENGTH = 64;
const MAX_NAME_LENGTH = 128;
const METHODS: ReadonlySet<string> = new Set<HttpMethod>([
  "GET",
  "PUT",
  "POST",
  "DELETE",
  "OPTIONS",
  "HEAD",
  "PATCH",
]);
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;
/** Headers the runtime sets itself; the loader ignores them. */
const OWN_HEADERS =
  /^(?:accept|accept-encoding|connection|content-length|content-type|expect|forwarded|host|keep-alive|postman-token|proxy-.*|te|trailer|transfer-encoding|upgrade|user-agent|x-forwarded-.*)$/i;

/** A host with the number of requests that go to it. */
export interface HostRequests {
  /**
   * As `--host` takes it. Null for a host that `--host` cannot name: there is
   * none, or its name is not written down as it is.
   */
  readonly host: string | null;
  readonly requests: number;
}

export class PostmanImportError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** What a program needs to act on the error. */
    readonly detail: {
      /** The hosts to choose from. */
      readonly hosts?: readonly HostRequests[];
      /** Why no request can be imported. */
      readonly leftOut?: readonly LeftOut[];
    } = {},
  ) {
    super(message);
    this.name = "PostmanImportError";
  }
}

/** Why something is not in the document, or is to be checked. In docs/json-output.md. */
export type ReasonCode =
  // A request that is left out.
  | "no-url"
  | "not-http"
  | "unreadable"
  | "other-host"
  | "unsupported-method"
  | "duplicate-request"
  | "dot-segment"
  | "unsupported-body"
  | "multipart-body"
  | "file-body"
  | "graphql-request"
  | "secret-content-type"
  // A part of an operation that is left out.
  | "credential-parameter"
  | "unusable-name"
  | "read-request-body"
  // Something to check.
  | "path-value-replaced"
  | "path-parameters-renamed"
  | "credential-in-path"
  | "credential-in-body"
  | "repeated-name"
  | "unknown-body-schema"
  | "content-type-parameters";

/** A request, or a part of one, that is not in the document. */
export interface LeftOut {
  readonly request: string;
  readonly code: ReasonCode;
  readonly reason: string;
}

/** Why a request cannot be imported. */
class Refusal {
  constructor(
    readonly code: ReasonCode,
    readonly reason: string,
  ) {}
}

export interface ConvertedCollection {
  readonly document: JsonObject;
  readonly operations: number;
  /** The hosts of the imported requests, as the collection writes them. */
  readonly hosts: readonly string[];
  /** The same hosts for a program, each once, with the number of operations. */
  readonly hostRequests: readonly HostRequests[];
  /** Requests that are not in the document. */
  readonly leftOut: readonly LeftOut[];
  /** Parts of an imported request that are not in the document. */
  readonly dropped: readonly LeftOut[];
  /** What a person should look at in the document. */
  readonly check: readonly LeftOut[];
  /** How many scripts the collection has. None was run or copied. */
  readonly scripts: number;
  /** How many `auth` blocks it has. None was copied. */
  readonly authBlocks: number;
}

/** The code for a file that is not a collection of format 2. */
function otherFile(root: Json): string {
  if (!isObject(root) || root["item"] !== undefined) return "not-a-collection";
  // An environment, or the globals, as Postman exports them.
  if (Array.isArray(root["values"])) return "postman-environment";
  // Format 1 has its requests in one list, and no "info".
  return Array.isArray(root["requests"]) && root["info"] === undefined
    ? "unsupported-version"
    : "not-a-collection";
}

/** Reads the file's text. The parser's message quotes it, so it is not repeated. */
export function parseCollection(text: string): JsonObject {
  let root: Json;
  try {
    root = JSON.parse(text.replace(/^\uFEFF/, "")) as Json;
  } catch {
    throw new PostmanImportError("parse-error", "the file is not valid JSON");
  }
  const info = isObject(root) ? root["info"] : undefined;
  if (!isObject(root) || !isObject(info) || !Array.isArray(root["item"]))
    throw new PostmanImportError(
      otherFile(root),
      'the file is not a Postman collection: it needs "info" and "item"',
    );
  const schema = info["schema"];
  if (typeof schema !== "string" || !/\/v2\.1\.\d+\//.test(schema))
    throw new PostmanImportError(
      "unsupported-version",
      "only Postman Collection Format 2.1 is supported; export the collection from Postman as Collection v2.1",
    );
  return root;
}

/**
 * What a reader knows of a recorded session: its paths and names hold values,
 * and it has no names for its requests, which come again and again.
 */
export interface Recorded {
  /** The one host, which the operator stated: it is no secret. */
  readonly host: string;
  /** True when a segment of a path is a value. */
  readonly isValue: (segments: readonly string[], index: number) => boolean;
  /** True when the name of a field is a value. */
  readonly isValueName: (name: string) => boolean;
  /** True for a header or a query parameter that only the session had. */
  readonly isSessionName: (name: string) => boolean;
}

interface Found {
  readonly name: string;
  readonly folders: readonly string[];
  readonly request: Json;
}

interface Tally {
  scripts: number;
  authBlocks: number;
}

function count(node: JsonObject, tally: Tally): void {
  const { event, auth } = node;
  if (Array.isArray(event))
    tally.scripts += event.filter(
      (entry) => isObject(entry) && entry["script"] !== undefined,
    ).length;
  if (isObject(auth) && auth["type"] !== "noauth") tally.authBlocks++;
}

/** Every request, in the order of the file, with the folders it is in. */
function requests(root: JsonObject, tally: Tally): Found[] {
  const found: Found[] = [];
  const walk = (items: readonly Json[], folders: readonly string[]): void => {
    if (folders.length > MAX_FOLDER_DEPTH)
      throw new PostmanImportError(
        "limit-exceeded",
        `folders are nested deeper than ${MAX_FOLDER_DEPTH} levels`,
      );
    for (const item of items) {
      if (!isObject(item)) continue;
      count(item, tally);
      const name = typeof item["name"] === "string" ? item["name"] : "";
      if (Array.isArray(item["item"])) walk(item["item"], [...folders, name]);
      else if (item["request"] !== undefined) {
        if (isObject(item["request"])) count(item["request"], tally);
        found.push({ name, folders, request: item["request"] });
        if (found.length > DEFAULT_MAX_OPERATIONS)
          throw new PostmanImportError(
            "limit-exceeded",
            `the collection has more than ${DEFAULT_MAX_OPERATIONS} requests`,
          );
      }
    }
  };
  count(root, tally);
  walk(root["item"] as Json[], []);
  return found;
}

interface Address {
  /** As written, without a scheme and without a username or password. */
  readonly host: string;
  readonly segments: readonly string[];
  readonly query: readonly JsonObject[];
  readonly variables: readonly JsonObject[];
}

const objects = (value: Json | undefined): JsonObject[] =>
  Array.isArray(value) ? value.filter(isObject) : [];

/** A host name has no case. A variable's name does: `{{API}}` is not `{{api}}`. */
const hostKey = (host: string): string =>
  host.replace(/\{\{[^{}]*\}\}|[^{]+|\{/g, (part) =>
    part.startsWith("{{") ? part : part.toLowerCase(),
  );

function readUrl(url: Json | undefined): Address | undefined {
  if (typeof url === "string") return { ...splitUrl(url), variables: [] };
  if (!isObject(url)) return undefined;
  const variables = objects(url["variable"]);
  const { host, path, port, query } = url;
  if (host === undefined && path === undefined)
    return typeof url["raw"] === "string"
      ? { ...splitUrl(url["raw"]), variables }
      : undefined;
  // A path may be written with a query of its own.
  const written = splitUrl(pathText(path));
  return {
    host: splitUrl(hostText(host) + (text(port) === "" ? "" : `:${text(port)}`))
      .host,
    segments: written.segments,
    query: [
      // Postman keeps a name as it was typed, which may be encoded already.
      ...objects(query).map((entry) => ({
        ...entry,
        key: decodedField(text(entry["key"])),
      })),
      ...written.query,
    ],
    variables,
  };
}

/** A variable's name as a parameter name: `{{user id}}` is `user_id`. */
function parameterName(name: string): string {
  const plain = name
    .replace(/[^A-Za-z0-9_.-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return plain === "" ? "value" : plain;
}

/** Half of a surrogate pair cannot be percent-encoded; it becomes U+FFFD. */
const wellFormed = (value: string): string =>
  new TextDecoder().decode(new TextEncoder().encode(value));

/** A number, a pair of coordinates: an example, not a part of the path. A version or a date is one. */
const isExampleNumber = (segment: string): boolean =>
  /^[-0-9.,]+$/.test(segment) &&
  (segment.includes(",") || /[0-9]{3}/.test(segment)) &&
  !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(segment);

class RequestConverter {
  readonly dropped: LeftOut[] = [];
  readonly check: LeftOut[] = [];
  private readonly label: string;

  constructor(
    private readonly secrets: Secrets,
    label: string,
    private readonly recorded?: Recorded,
  ) {
    this.label = label;
  }

  private drop(code: ReasonCode, reason: string): void {
    this.dropped.push({ request: this.label, code, reason });
  }

  private look(code: ReasonCode, reason: string): void {
    this.check.push({ request: this.label, code, reason });
  }

  private line(value: Json | undefined, max: number): string | undefined {
    return typeof value === "string"
      ? this.secrets.line(value, max)
      : undefined;
  }

  description(value: Json | undefined): string | undefined {
    const content = isObject(value) ? value["content"] : value;
    return typeof content === "string"
      ? this.secrets.prose(content, MAX_DESCRIPTION_LENGTH)
      : undefined;
  }

  /** True for a name that cannot be written down. It is not repeated. */
  private refused = (name: string): boolean =>
    name === "" ||
    name.length > MAX_NAME_LENGTH ||
    hasUnsafeNameChars(name) ||
    name.includes("{{") ||
    this.recorded?.isValueName(name) === true ||
    this.secrets.within(name);

  /** The path template and its parameters, or the reason there is none. */
  path(
    address: Address,
  ): { template: string; parameters: JsonObject[] } | Refusal {
    const names = new Map<string, string>();
    const used = new Set<string>();
    /** The number to try next for a name that is taken. */
    const next = new Map<string, number>();
    /** `key` is what the collection calls it: the same key is one parameter. */
    const parameter = (key: string, wanted: string): string => {
      let name = names.get(key);
      if (name === undefined) {
        const base = parameterName(
          // Leaving characters out can put a secret together too.
          this.secrets.within(wanted) ||
            this.secrets.within(parameterName(wanted))
            ? "value"
            : wanted,
        );
        name = base;
        for (let n = next.get(base) ?? 2; used.has(name); n++) {
          name = `${base}_${n}`;
          next.set(base, n + 1);
        }
        names.set(key, name);
        used.add(name);
      }
      return `{${name}}`;
    };
    const written: string[] = [];
    let previous = "";
    for (const [index, segment] of address.segments.entries()) {
      if (segment.startsWith(":") && segment.length > 1) {
        const name = segment.slice(1);
        written.push(parameter(name, name));
        continue;
      }
      const literal = segment.replace(/\{\{?[^{}]*\}\}?/g, "");
      if (
        this.secrets.within(literal) ||
        (this.recorded?.isValue(address.segments, index) ??
          isExampleNumber(segment))
      ) {
        const name = parameter(
          `segment ${index}`,
          previous === "" ? "value" : `${previous}_value`,
        );
        written.push(name);
        this.look(
          "path-value-replaced",
          `a part of the path looked like an example value and is now the parameter ${name}`,
        );
        continue;
      }
      if (/^(?:\.|%2e){1,2}$/i.test(segment))
        return new Refusal("dot-segment", 'its path has a "." or ".." segment');
      written.push(
        segment
          .split(/(\{\{[^{}]*\}\}|\{[^{}]+\})/)
          .map((part, at) => {
            if (at % 2 === 0)
              // What is no path character is percent-encoded.
              return part.replace(
                /[^A-Za-z0-9\-._~!$&'()*+,;=:@%]+/g,
                (chars) => encodeURIComponent(wellFormed(chars)),
              );
            const name = part.replace(/^\{+|\}+$/g, "");
            return parameter(name, name);
          })
          .join(""),
      );
      if (literal === segment) previous = parameterName(segment);
    }
    const described = new Map<string, Json | undefined>();
    for (const variable of address.variables) {
      const key = text(variable["key"] ?? variable["id"]);
      if (!described.has(key)) described.set(key, variable["description"]);
    }
    const parameters = [...names].map(([key, name]): JsonObject => {
      if (isCredentialName(name))
        this.look(
          "credential-in-path",
          `the path parameter ${name} looks like a credential: an agent would have to know it`,
        );
      const description = this.description(described.get(key));
      return {
        name,
        in: "path",
        required: true,
        ...(description !== undefined && { description }),
        [INFERRED]: true,
        schema: { type: "string" },
      };
    });
    return { template: `/${written.join("/")}`, parameters };
  }

  /** Query parameters, headers or form fields: names, and types from the values. */
  fields(
    entries: readonly JsonObject[],
    place: "query" | "header" | "form",
  ): Map<string, { schema: JsonObject; description?: string }> {
    const what =
      place === "form"
        ? "form field"
        : place === "query"
          ? "query parameter"
          : "header";
    const fields = new Map<
      string,
      { schema: JsonObject; description?: string }
    >();
    const seen = new Set<string>();
    for (const entry of entries) {
      let name = text(entry["key"]);
      if (place === "header") {
        name = name.trim();
        if (OWN_HEADERS.test(name)) continue;
      }
      if (name === "" && text(entry["value"]) === "") continue;
      if (
        this.refused(name) ||
        (place === "header" && !HEADER_NAME.test(name))
      ) {
        this.drop("unusable-name", `a ${what} whose name cannot be used`);
        continue;
      }
      const from = /^\s*(?:\w+\s+)?\{\{([^{}]*)\}\}\s*$/.exec(
        text(entry["value"]),
      )?.[1];
      if (
        place !== "form" &&
        (isCredentialName(name) ||
          this.recorded?.isSessionName(name) === true ||
          (from !== undefined && isCredentialName(from)))
      ) {
        this.drop(
          "credential-parameter",
          `the ${what} ${name}, which carries a credential`,
        );
        continue;
      }
      if (place === "form" && isCredentialName(name))
        this.look(
          "credential-in-body",
          `the form field ${name} looks like a credential`,
        );
      const key = place === "header" ? name.toLowerCase() : name;
      if (seen.has(key)) {
        this.look(
          "repeated-name",
          `the ${what} ${name} is repeated; the document takes one value`,
        );
        continue;
      }
      seen.add(key);
      const description = this.description(entry["description"]);
      fields.set(name, {
        schema: textSchema(entry["value"]),
        ...(description !== undefined && { description }),
      });
    }
    return fields;
  }

  /** The request body, undefined when there is none, or the reason it cannot be sent. */
  body(
    body: Json | undefined,
    contentType: string,
  ): JsonObject | Refusal | undefined {
    if (!isObject(body) || body["disabled"] === true) return undefined;
    const mode = body["mode"];
    const content = typeof mode === "string" ? body[mode] : undefined;
    const media = (type: string, schema: JsonObject): JsonObject => ({
      [INFERRED]: true,
      content: { [type]: { schema } },
    });
    if (mode === "raw") {
      if (typeof content !== "string" || content.trim() === "")
        return undefined;
      const example = parseExample(content);
      const options = isObject(body["options"]) ? body["options"]["raw"] : null;
      const language = isObject(options) ? options["language"] : undefined;
      const json =
        JSON_MEDIA_TYPE.test(contentType) || isJsonSuffixType(contentType);
      const typed = contentType !== "" && !contentType.includes("{{");
      if (typed ? !json : language !== "json" && example === undefined)
        return new Refusal(
          "unsupported-body",
          "its body is not JSON or a URL-encoded form",
        );
      if (example === undefined || example === null)
        this.look(
          "unknown-body-schema",
          example === null
            ? "its body is null or a variable, so any JSON is accepted"
            : "its body could not be read as JSON, so any JSON is accepted",
        );
      const refused = (name: string): boolean => {
        const no = name !== "" && this.refused(name);
        if (no)
          this.drop(
            "unusable-name",
            "a body property whose name cannot be used",
          );
        else if (isCredentialName(name))
          this.look(
            "credential-in-body",
            `the body property ${name} looks like a credential`,
          );
        return no;
      };
      // Its parameters are values, which are not copied.
      const [suffixed = "", ...rest] = isJsonSuffixType(contentType)
        ? contentType.split(";")
        : [];
      if (this.secrets.within(suffixed))
        return new Refusal(
          "secret-content-type",
          "its Content-Type holds what may be a secret",
        );
      if (rest.some((part) => !/^\s*(?:charset=.*)?$/i.test(part)))
        this.look(
          "content-type-parameters",
          "the parameters of its Content-Type were not copied: add them if the API needs them",
        );
      return media(
        suffixed === "" ? "application/json" : suffixed.trim(),
        example === undefined ? {} : jsonSchema(example, refused),
      );
    }
    if (mode === "urlencoded") {
      const entries =
        typeof content === "string" ? splitPairs(content) : objects(content);
      const fields = this.fields(entries, "form");
      if (fields.size === 0) return undefined;
      return media("application/x-www-form-urlencoded", {
        type: "object",
        properties: Object.fromEntries(
          [...fields].map(([name, { schema, description }]) => [
            name,
            { ...schema, ...(description !== undefined && { description }) },
          ]),
        ),
      });
    }
    if (mode === "formdata")
      return objects(content).length === 0
        ? undefined
        : new Refusal(
            "multipart-body",
            "its body is a multipart form, which cannot be sent",
          );
    if (mode === "graphql")
      return new Refusal(
        "graphql-request",
        "it is a GraphQL request; use instant-mcp init --graphql <url>",
      );
    if (mode === "file")
      return new Refusal(
        "file-body",
        "its body is a file, which cannot be sent",
      );
    return undefined;
  }

  operation(
    found: Found,
    method: HttpMethod,
    address: Address,
  ): { template: string; operation: JsonObject } | Refusal {
    const request = isObject(found.request) ? found.request : {};
    const path = this.path(address);
    if (path instanceof Refusal) return path;
    const headers =
      typeof request["header"] === "string"
        ? splitHeaders(request["header"])
        : objects(request["header"]);
    const contentType = text(
      headers.find(
        (header) =>
          header["disabled"] !== true &&
          text(header["key"]).trim().toLowerCase() === "content-type",
      )?.["value"],
    ).trim();
    let body = this.body(request["body"], contentType);
    if (READ_METHODS.has(method) && body !== undefined) {
      this.drop("read-request-body", `the body of a ${method} request`);
      body = undefined;
    }
    if (body instanceof Refusal) return body;
    const parameters = [...path.parameters];
    for (const place of ["query", "header"] as const) {
      const entries = place === "query" ? address.query : headers;
      for (const [name, field] of this.fields(entries, place))
        parameters.push({
          name,
          in: place,
          ...(field.description !== undefined && {
            description: field.description,
          }),
          [INFERRED]: true,
          schema: field.schema,
        });
    }
    const summary = this.line(found.name, MAX_SUMMARY_LENGTH);
    const description = this.description(request["description"]);
    const tags = found.folders
      .map((folder) => this.line(folder, MAX_NAME_LENGTH))
      .filter((tag) => tag !== undefined);
    return {
      template: path.template,
      operation: {
        ...(summary !== undefined && { summary }),
        ...(description !== undefined && { description }),
        ...(tags.length > 0 && { tags: [...new Set(tags)] }),
        ...(parameters.length > 0 && { parameters }),
        ...(body !== undefined && { requestBody: body }),
        responses: { default: { description: "Not described" } },
      },
    };
  }
}

/** `List all pets` is `listAllPets`. Undefined for a name that gives no good id. */
function idFromName(name: string | undefined): string | undefined {
  if (name === undefined || /[/\\{}[\]]|[^\x20-\x7e]/.test(name))
    return undefined;
  const words = name.replace(/['"]/g, "").match(/[A-Za-z0-9]+/g) ?? [];
  const id = words
    .map((word, index) => {
      const rest = /^[A-Z0-9]+$/.test(word)
        ? word.slice(1).toLowerCase()
        : word.slice(1);
      const first = word.charAt(0);
      return (index === 0 ? first.toLowerCase() : first.toUpperCase()) + rest;
    })
    .join("");
  return /^[a-z]/.test(id) && id.length <= MAX_ID_LENGTH ? id : undefined;
}

const VARIABLE = /\{([^{}]*)\}/g;
/** Two templates that differ in the names of their variables are one path. */
const shapeOf = (template: string): string => template.replace(VARIABLE, "{}");
const variablesOf = (template: string): string[] =>
  [...template.matchAll(VARIABLE)].map((match) => match[1] ?? "");

interface Placed {
  readonly template: string;
  readonly operation: JsonObject;
}

/**
 * Gives the requests to one path one template, as OpenAPI requires: `/a/{id}`
 * and `/a/{key}` cannot both be in a document. The names are those of the
 * first request that has a different one in each place.
 */
function sharePaths<T extends Placed>(
  operations: readonly T[],
): (T & { readonly note?: string })[] {
  const templates = new Map<string, Set<string>>();
  for (const { template } of operations) {
    const shape = shapeOf(template);
    const known = templates.get(shape);
    if (known === undefined) templates.set(shape, new Set([template]));
    else known.add(template);
  }
  const shared = new Map<string, string>();
  for (const [shape, known] of templates) {
    const [first = ""] = known;
    // When none has, two that repeat a name in different places are left:
    // each place then gets a name of its own.
    const distinct = [...known].find((template) => {
      const names = variablesOf(template);
      return new Set(names).size === names.length;
    });
    let place = 0;
    shared.set(
      shape,
      known.size === 1
        ? first
        : (distinct ?? shape.replace(/\{\}/g, () => `{value_${++place}}`)),
    );
  }
  return operations.map((entry) => {
    const { template, operation } = entry;
    const common = shared.get(shapeOf(template)) ?? template;
    if (common === template) return entry;
    const own = variablesOf(template);
    const parameters = operation["parameters"] as JsonObject[];
    const inPath = new Map(
      parameters
        .filter((it) => it["in"] === "path")
        .map((it) => [it["name"], it]),
    );
    const names = variablesOf(common);
    const changes = names.flatMap((name, i) =>
      name === own[i] ? [] : [`${own[i]} is ${name}`],
    );
    return {
      ...entry,
      template: common,
      operation: {
        ...operation,
        parameters: [
          ...names.map((name, i) => ({ ...inPath.get(own[i] ?? ""), name })),
          ...parameters.filter((it) => it["in"] !== "path"),
        ],
      },
      note: `its path parameters have the names another request to the same path gives them: ${changes.join(", ")}`,
    };
  });
}

/** Adds to an operation what another request with its method and path has. */
function joinOperations(into: JsonObject, other: JsonObject): void {
  const keyOf = ({ in: place, name }: JsonObject): string =>
    `${text(place)} ${place === "header" ? text(name).toLowerCase() : text(name)}`;
  const parameters = new Map(
    objects(into["parameters"]).map((it) => [keyOf(it), it]),
  );
  for (const it of objects(other["parameters"])) {
    const known = parameters.get(keyOf(it));
    const same =
      known !== undefined &&
      (known["schema"] as JsonObject)["type"] ===
        (it["schema"] as JsonObject)["type"];
    // A value that is a number once and a word once is text.
    if (!same)
      parameters.set(keyOf(it), {
        ...(known ?? it),
        ...(known !== undefined && { schema: { type: "string" } }),
      });
  }
  if (parameters.size > 0) into["parameters"] = [...parameters.values()];
  const body = other["requestBody"] as JsonObject | undefined;
  const known = into["requestBody"] as JsonObject | undefined;
  if (body === undefined) return;
  if (known === undefined) {
    into["requestBody"] = body;
    return;
  }
  type Content = Record<string, { schema: JsonObject }>;
  const content = { ...(known["content"] as Content) };
  for (const [type, { schema }] of Object.entries(body["content"] as Content))
    content[type] = {
      schema:
        content[type] === undefined
          ? schema
          : joinSchemas(content[type].schema, schema),
    };
  into["requestBody"] = { ...known, content };
}

/** Each thing there is to say, once. */
const distinct = (entries: readonly LeftOut[]): LeftOut[] => [
  ...new Map(entries.map((entry) => [JSON.stringify(entry), entry])).values(),
];

/**
 * Converts a collection. With `hosts`, only the requests to those hosts are
 * taken. Without, all must go to one: a document describes one API, and a
 * request must not end up at another one's address.
 */
export function convertCollection(
  root: JsonObject,
  options: {
    readonly hosts?: readonly string[];
    /** What another format was read from, when this is not Postman's own. */
    readonly source?: string;
    /** What a request without a name is called in the lists. */
    readonly unnamed?: string;
    /** For a recorded session: a request is called by its method and path. */
    readonly recorded?: Recorded;
  } = {},
): ConvertedCollection {
  const { recorded } = options;
  const secrets = new Secrets(root);
  const tally: Tally = { scripts: 0, authBlocks: 0 };
  const found = requests(root, tally);
  const label = (value: string): string =>
    secrets.line(value, 120) ?? "(no name)";
  const hostLabel = (host: string): string =>
    host === ""
      ? "(no host)"
      : host === recorded?.host
        ? host
        : (secrets.host(host, 120) ?? "(no host)");

  const addressed = found.map((entry) => ({
    ...entry,
    address: readUrl(
      isObject(entry.request) ? entry.request["url"] : entry.request,
    ),
  }));
  const perHost = new Map<string, { host: string; requests: number }>();
  for (const { address } of addressed) {
    if (address === undefined) continue;
    const known = perHost.get(hostKey(address.host));
    if (known !== undefined) known.requests++;
    else
      perHost.set(hostKey(address.host), { host: address.host, requests: 1 });
  }
  const wanted = options.hosts?.map((host) => hostKey(splitUrl(host).host));
  /** The host if `--host` finds it by that name, null if not. */
  const hostName = (host: string): string | null => {
    const name = hostLabel(host);
    return !name.includes(",") && hostKey(splitUrl(name).host) === hostKey(host)
      ? name
      : null;
  };
  const choices = [...perHost.values()].map(({ host, requests: n }) => ({
    host: hostName(host),
    requests: n,
  }));
  const listed = [...perHost.values()]
    .map(({ host, requests: n }) => `${hostLabel(host)} (${n})`)
    .join(", ");
  if (wanted === undefined && perHost.size > 1)
    throw new PostmanImportError(
      "several-hosts",
      `the requests go to ${perHost.size} hosts, and a document describes one API: ${listed}. ` +
        "Name the one to import with --host, or several, separated by commas, when they are the same API",
      { hosts: choices },
    );
  if (wanted?.some((host) => !perHost.has(host)))
    throw new PostmanImportError(
      "unknown-host",
      `no request goes to a host given with --host; the hosts are: ${listed}`,
      { hosts: choices },
    );

  const leftOut: LeftOut[] = [];
  const dropped: LeftOut[] = [];
  const check: LeftOut[] = [];
  const hosts = new Set<string>();
  const imported = new Map<string, number>();
  const taken = new Map<string, { request: string; operation: JsonObject }>();
  const operations: {
    method: HttpMethod;
    template: string;
    operation: JsonObject;
    request: string;
    id: string | undefined;
  }[] = [];
  for (const entry of addressed) {
    const { address } = entry;
    const rawMethod = isObject(entry.request)
      ? (entry.request["method"] ?? "GET")
      : "GET";
    const method = text(rawMethod).toUpperCase();
    const calledByPath = (): string | undefined => {
      if (recorded === undefined || address === undefined) return undefined;
      const path = new RequestConverter(secrets, "", recorded).path(address);
      const verb = METHODS.has(method) ? method : "(another method)";
      return path instanceof Refusal ? verb : `${verb} ${path.template}`;
    };
    const request =
      secrets.line(entry.name, 120) ??
      calledByPath() ??
      options.unnamed ??
      "(no name)";
    const skip = (code: ReasonCode, reason: string) =>
      leftOut.push({ request, code, reason });
    // Only a reader of another format writes these (src/insomnia, src/bruno,
    // src/har).
    const given = isObject(entry.request) ? entry.request : {};
    if (given["notHttp"] === true) {
      skip("not-http", "it is a gRPC, WebSocket or Socket.IO request");
      continue;
    }
    if (address === undefined) {
      if (given["unreadable"] === true)
        skip("unreadable", "its file is not a request that can be read");
      else skip("no-url", "it has no URL");
      continue;
    }
    if (wanted !== undefined && !wanted.includes(hostKey(address.host))) {
      skip("other-host", `it goes to another host, ${hostLabel(address.host)}`);
      continue;
    }
    if (!METHODS.has(method)) {
      skip("unsupported-method", "its method is not one OpenAPI describes");
      continue;
    }
    const converter = new RequestConverter(secrets, request, recorded);
    const result = converter.operation(entry, method as HttpMethod, address);
    if (result instanceof Refusal) {
      skip(result.code, result.reason);
      continue;
    }
    const same = `${method} ${shapeOf(result.template)}`;
    const first = taken.get(same);
    if (first !== undefined && recorded !== undefined) {
      joinOperations(first.operation, result.operation);
      dropped.push(...converter.dropped);
      check.push(...converter.check);
      const key = hostKey(address.host);
      imported.set(key, (imported.get(key) ?? 0) + 1);
      continue;
    }
    if (first !== undefined) {
      skip(
        "duplicate-request",
        `it has the method and path of "${first.request}", which was imported`,
      );
      continue;
    }
    taken.set(same, { request, operation: result.operation });
    dropped.push(...converter.dropped);
    check.push(...converter.check);
    hosts.add(hostLabel(address.host));
    const key = hostKey(address.host);
    imported.set(key, (imported.get(key) ?? 0) + 1);
    const id = idFromName(result.operation["summary"] as string | undefined);
    operations.push({
      method: method as HttpMethod,
      template: result.template,
      operation: result.operation,
      request,
      // `hun'ter` is the id `hunter`.
      id: id !== undefined && secrets.joins(id) ? undefined : id,
    });
  }
  if (operations.length === 0)
    throw new PostmanImportError(
      "no-operations",
      leftOut.length === 0
        ? "the collection has no requests"
        : `no request can be imported: ${leftOut
            .slice(0, 5)
            .map(({ request, reason }) => `"${request}": ${reason}`)
            .join("; ")}`,
      { leftOut },
    );

  // An id that two requests share is given to neither, so that it does not
  // depend on their order.
  const uses = new Map<string, number>();
  for (const { id } of operations)
    if (id !== undefined) uses.set(id, (uses.get(id) ?? 0) + 1);
  const paths = new Map<string, Record<string, Json>>();
  for (const renamed of sharePaths(operations)) {
    const { method, template, operation, id } = renamed;
    if (renamed.note !== undefined)
      check.push({
        request: renamed.request,
        code: "path-parameters-renamed",
        reason: renamed.note,
      });
    const item = paths.get(template) ?? {};
    paths.set(template, item);
    item[method.toLowerCase()] = {
      operationId:
        id !== undefined && uses.get(id) === 1
          ? id
          : madeOperationId(method, template),
      ...operation,
    };
  }

  const info = root["info"] as JsonObject;
  const about = new RequestConverter(secrets, "").description(
    info["description"],
  );
  const note =
    `Imported from ${options.source ?? "a Postman collection"} by instant-mcp. The schemas marked ` +
    `${INFERRED} were guessed from example values: review them.`;
  return {
    document: {
      openapi: "3.1.0",
      info: {
        title: label(text(info["name"])),
        version:
          typeof info["version"] === "string"
            ? label(info["version"])
            : "unversioned",
        description: about === undefined ? note : `${note}\n\n${about}`,
      },
      paths: Object.fromEntries(paths),
    },
    operations: operations.length,
    hosts: [...hosts],
    hostRequests: [...imported].map(([key, n]) => ({
      host: hostName(perHost.get(key)?.host ?? ""),
      requests: n,
    })),
    ...(recorded === undefined
      ? { leftOut, dropped, check }
      : {
          leftOut: distinct(leftOut),
          dropped: distinct(dropped),
          check: distinct(check),
        }),
    ...tally,
  };
}
