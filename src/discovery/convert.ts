// Google Discovery documents (specs/227-google-discovery, after
// specs/209-more-sources, "First: Google Discovery"). A Discovery document is
// converted here, in memory, into a whole OpenAPI 3.1 object, which the
// OpenAPI normalizer then reads like any other: its limits, sanitizing,
// reserved headers and unique ids apply without a second copy. The file on
// disk stays Google's document.
//
// The document is untrusted. Nothing here reads a file, follows a URL, or
// takes an address from the document for a request: `rootUrl` and
// `servicePath` only become `servers`, which `init` writes down as
// `api.baseUrl` for the operator to see.

import { isObject, type Json, type JsonObject } from "../openapi/refs.js";
import { quote, sanitizeLine } from "../openapi/sanitize.js";
import {
  OpenApiLoadError,
  type HttpMethod,
  type LoadWarning,
} from "../openapi/types.js";

/** The `kind` of a Discovery document that describes a REST API. */
export const DISCOVERY_KIND = "discovery#restDescription";

/** The name of the security scheme the converted document declares. */
export const DISCOVERY_SECURITY_SCHEME = "google_oauth2";

/** True for a document whose `kind` says it is a Google Discovery document. */
export function isDiscovery(document: Json): boolean {
  return isObject(document) && document["kind"] === DISCOVERY_KIND;
}

/**
 * Global parameters that are dropped, and why. They are in the document's
 * top-level `parameters` and apply to every method.
 *
 * - credentials, which an agent must not supply;
 * - parameters that change the form of the exchange;
 * - parameters that speak for someone else.
 *
 * `fields` is the one kept: it is offered on every method.
 */
const DROPPED_GLOBAL_PARAMETERS: ReadonlySet<string> = new Set([
  // Credentials.
  "key",
  "access_token",
  "oauth_token",
  "bearer_token",
  // The form of the exchange.
  "alt",
  "callback",
  "prettyPrint",
  "pp",
  "$.xgafv",
  "uploadType",
  "upload_protocol",
  // Someone else.
  "quotaUser",
  "userIp",
]);

/** The global parameter that every method offers. */
const KEPT_GLOBAL_PARAMETER = "fields";

const HTTP_METHODS: ReadonlySet<string> = new Set<HttpMethod>([
  "GET",
  "PUT",
  "POST",
  "DELETE",
  "OPTIONS",
  "HEAD",
  "PATCH",
  "TRACE",
]);

/** Deepest nesting of `resources` that is walked. */
export const MAX_RESOURCE_DEPTH = 32;
/** Deepest nesting of one schema that is converted. */
export const MAX_DISCOVERY_SCHEMA_DEPTH = 64;
/** How many method ids a schema's `annotations.required` names in its description. */
const MAX_ANNOTATED_METHODS = 8;

/** The name inside a template variable: RFC 6570 variable characters, no operator. */
const VARIABLE_NAME = /^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;
/** A template variable, simple (`{name}`) or reserved (`{+name}`). */
const TEMPLATE_VARIABLE = /\{([^{}]*)\}/g;

/** The converted document, and what was dropped or skipped on the way. */
export interface ConvertedDiscovery {
  /** An OpenAPI 3.1 document. */
  readonly document: JsonObject;
  /** In Discovery's words: each names the method id it is about. */
  readonly warnings: readonly LoadWarning[];
  /** `METHOD /path` of each converted operation, to its method id. */
  readonly methodIds: ReadonlyMap<string, string>;
  /** `METHOD /path` of each operation that can answer with a file's content. */
  readonly mediaDownloads: ReadonlySet<string>;
}

export interface ConvertOptions {
  /** More methods than this is a document-level error. */
  readonly maxOperations: number;
}

/** Set a member without letting a name such as `__proto__` reach the prototype. */
function put(target: JsonObject, key: string, value: Json): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/** A fresh object whose members are the given pairs. */
function objectOf(entries: Iterable<readonly [string, Json]>): JsonObject {
  const out: JsonObject = {};
  for (const [key, value] of entries) put(out, key, value);
  return out;
}

/** A local `$ref` to a schema of `components.schemas`, by its bare name. */
function schemaRef(name: string): string {
  return `#/components/schemas/${encodeURIComponent(name.replace(/~/g, "~0").replace(/\//g, "~1"))}`;
}

class MethodSkip extends Error {}

/** A number written as text in Discovery, as the type it is for. */
function typedValue(type: Json | undefined, value: Json): Json | undefined {
  switch (type) {
    case "integer": {
      const n =
        typeof value === "number"
          ? value
          : typeof value === "string" && /^-?\d{1,16}$/.test(value)
            ? Number(value)
            : NaN;
      return Number.isSafeInteger(n) ? n : undefined;
    }
    case "number": {
      const n =
        typeof value === "number"
          ? value
          : typeof value === "string" && value.trim() !== ""
            ? Number(value)
            : NaN;
      return Number.isFinite(n) ? n : undefined;
    }
    case "boolean":
      if (typeof value === "boolean") return value;
      return value === "true" ? true : value === "false" ? false : undefined;
    case "string":
      return typeof value === "string" ? value : undefined;
    default:
      return undefined;
  }
}

const JSON_TYPES: ReadonlySet<string> = new Set([
  "string",
  "integer",
  "number",
  "boolean",
  "object",
  "array",
  "null",
]);

/**
 * A Discovery schema (JSON Schema draft 3, as Google writes it) as a JSON
 * Schema the normalizer reads. Only the keywords listed here are copied;
 * anything else in the document is left out.
 */
function convertSchema(raw: Json, depth: number, notes: string[]): JsonObject {
  if (!isObject(raw)) return {};
  if (depth > MAX_DISCOVERY_SCHEMA_DEPTH) {
    notes.push(
      `a schema nests deeper than ${MAX_DISCOVERY_SCHEMA_DEPTH} levels; below that it accepts any value`,
    );
    return {};
  }
  const out: JsonObject = {};
  const ref = raw["$ref"];
  if (typeof ref === "string") {
    out["$ref"] = schemaRef(ref);
    // A description next to a reference applies alongside it in 3.1.
    if (typeof raw["description"] === "string")
      out["description"] = raw["description"];
    return out;
  }
  const rawType = raw["type"];
  const type =
    typeof rawType === "string" && JSON_TYPES.has(rawType)
      ? rawType
      : undefined;
  if (type !== undefined) out["type"] = type;
  if (typeof raw["format"] === "string") out["format"] = raw["format"];

  let description =
    typeof raw["description"] === "string" ? raw["description"] : "";
  const annotations = raw["annotations"];
  const requiredBy = isObject(annotations)
    ? annotations["required"]
    : undefined;
  if (Array.isArray(requiredBy)) {
    const ids = requiredBy.filter((id): id is string => typeof id === "string");
    if (ids.length > 0) {
      const shown = ids.slice(0, MAX_ANNOTATED_METHODS).join(", ");
      const more =
        ids.length > MAX_ANNOTATED_METHODS
          ? ` and ${ids.length - MAX_ANNOTATED_METHODS} more`
          : "";
      description = `${description}${description === "" ? "" : "\n\n"}Required by: ${shown}${more}.`;
    }
  }
  if (description !== "") out["description"] = description;

  // Bounds and defaults are written as text in Discovery. A string schema
  // (an int64, say) keeps its default and drops its bounds.
  for (const keyword of ["minimum", "maximum"] as const) {
    if (raw[keyword] === undefined || type === "string") continue;
    const value = typedValue(type, raw[keyword]);
    if (typeof value === "number") out[keyword] = value;
  }
  if (raw["default"] !== undefined) {
    const value = typedValue(type, raw["default"]);
    if (value !== undefined) out["default"] = value;
  }
  const values = raw["enum"];
  if (Array.isArray(values) && values.length > 0) {
    const converted = values.map((value) =>
      type === undefined ? value : typedValue(type, value),
    );
    if (converted.every((value) => value !== undefined))
      out["enum"] = converted as Json[];
  }
  if (raw["readOnly"] === true) out["readOnly"] = true;
  if (raw["deprecated"] === true) out["deprecated"] = true;

  const properties = raw["properties"];
  if (isObject(properties)) {
    out["properties"] = objectOf(
      Object.entries(properties).map(
        ([name, value]) =>
          [name, convertSchema(value, depth + 1, notes)] as const,
      ),
    );
  }
  const additional = raw["additionalProperties"];
  if (typeof additional === "boolean") out["additionalProperties"] = additional;
  else if (isObject(additional))
    out["additionalProperties"] = convertSchema(additional, depth + 1, notes);
  if (isObject(raw["items"]))
    out["items"] = convertSchema(raw["items"], depth + 1, notes);
  return out;
}

/** What a method's own parameter, or a kept global one, becomes. */
function convertParameter(
  name: string,
  raw: JsonObject,
  notes: string[],
): JsonObject {
  const location = raw["location"];
  let description =
    typeof raw["description"] === "string" ? raw["description"] : "";
  // Google's patterns are RE2; shown, not enforced.
  if (typeof raw["pattern"] === "string")
    description = `${description}${description === "" ? "" : " "}Pattern: ${raw["pattern"]}`;
  const single = convertSchema(
    { ...raw, description: "" } as JsonObject,
    1,
    notes,
  );
  const schema: JsonObject =
    raw["repeated"] === true ? { type: "array", items: single } : single;
  return {
    name,
    in: typeof location === "string" ? location : "",
    required: raw["required"] === true,
    ...(description !== "" && { description }),
    ...(raw["deprecated"] === true && { deprecated: true }),
    schema,
  };
}

/** One method of the document, where it was found. */
interface FoundMethod {
  readonly key: string;
  readonly method: JsonObject;
  /** The resource names it is nested in, outermost first. */
  readonly resources: readonly string[];
}

/** Every method of the document and of its resources, to any depth within the limit. */
function collectMethods(
  root: JsonObject,
  maxOperations: number,
  warnings: LoadWarning[],
): FoundMethod[] {
  const found: FoundMethod[] = [];
  const pending: { node: JsonObject; resources: string[] }[] = [
    { node: root, resources: [] },
  ];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { node, resources } = next;
    const methods = node["methods"];
    if (isObject(methods)) {
      for (const [key, method] of Object.entries(methods)) {
        if (!isObject(method)) continue;
        found.push({ key, method, resources });
        if (found.length > maxOperations) {
          throw new OpenApiLoadError(
            "limit-exceeded",
            `document has more than ${maxOperations} operations`,
          );
        }
      }
    }
    const children = node["resources"];
    if (!isObject(children)) continue;
    for (const [name, child] of Object.entries(children)) {
      if (!isObject(child)) continue;
      if (resources.length >= MAX_RESOURCE_DEPTH) {
        warnings.push({
          code: "unsupported-construct",
          message: `resource ${quote([...resources, name].join("."))} skipped: resources nest deeper than ${MAX_RESOURCE_DEPTH} levels`,
        });
        continue;
      }
      pending.push({ node: child, resources: [...resources, name] });
    }
  }
  return found;
}

/** The variables of a URI template, with whether each is a reserved expansion. */
function templateVariables(
  template: string,
): { name: string; reserved: boolean }[] {
  return [...template.matchAll(TEMPLATE_VARIABLE)].map((match) => {
    const body = match[1] ?? "";
    const reserved = body.startsWith("+");
    const name = reserved ? body.slice(1) : body;
    // Any other operator or modifier ({/name}, {?name}, {name*}) means
    // something else than one segment, and is not read.
    if (!VARIABLE_NAME.test(name))
      throw new MethodSkip(
        `its path ${quote(template)} has a variable ${quote(match[0])} that is not a plain name`,
      );
    return { name, reserved };
  });
}

/** True when a pattern lets a value span more than one path segment. */
function spansSegments(pattern: Json | undefined): boolean {
  if (typeof pattern !== "string") return false;
  // `[^/]+` keeps to one segment; `.*`, `.+` and the like do not.
  return /(^|[^\\])\.[*+]/.test(pattern.replace(/\[\^\/\]/g, ""));
}

/**
 * The path template and path parameters of a method. A `{+name}` variable
 * takes a value with slashes, which the executor refuses in a path value; the
 * method's `flatPath` is used instead, with one parameter per segment.
 */
function methodPath(
  method: JsonObject,
  ownParams: JsonObject,
  notes: string[],
): { template: string; params: JsonObject[] } {
  const path = method["path"];
  if (typeof path !== "string" || path === "")
    throw new MethodSkip('it has no "path"');
  const variables = templateVariables(path);
  const pathParam = (name: string): JsonObject | undefined => {
    const raw = Object.hasOwn(ownParams, name) ? ownParams[name] : undefined;
    return isObject(raw) && raw["location"] === "path" ? raw : undefined;
  };

  if (!variables.some((v) => v.reserved)) {
    return {
      template: path,
      params: variables.map((v) => {
        const raw = pathParam(v.name);
        if (raw === undefined)
          throw new MethodSkip(
            `its path variable ${quote(v.name)} has no path parameter`,
          );
        return convertParameter(v.name, { ...raw, required: true }, notes);
      }),
    };
  }

  const flat = method["flatPath"];
  if (typeof flat !== "string" || flat === "")
    throw new MethodSkip(
      `its path ${quote(path)} has a "{+...}" variable and it has no "flatPath"`,
    );
  const flatVariables = templateVariables(flat);
  if (flatVariables.some((v) => v.reserved))
    throw new MethodSkip(
      `its "flatPath" ${quote(flat)} has a "{+...}" variable too`,
    );

  // The original variables, for the descriptions of the segments that replace them.
  const originals = variables.filter((v) => v.reserved);
  const original = originals[originals.length - 1];
  const originalParam =
    original === undefined ? undefined : pathParam(original.name);
  const originalDescription =
    typeof originalParam?.["description"] === "string"
      ? originalParam["description"]
      : "";
  const originalPattern = originalParam?.["pattern"];
  const spans = spansSegments(originalPattern);

  const params = flatVariables.map((v, index) => {
    // A variable of `flatPath` that is also a simple variable of `path`
    // keeps that parameter.
    const same = variables.find((p) => !p.reserved && p.name === v.name);
    const raw = same === undefined ? undefined : pathParam(v.name);
    if (raw !== undefined)
      return convertParameter(v.name, { ...raw, required: true }, notes);
    const before = /([^/{}]+)\/\{[^{}]*\}$/.exec(
      flat.slice(0, flat.indexOf(`{${v.name}}`) + v.name.length + 2),
    )?.[1];
    const lines = [
      before === undefined
        ? `One segment of the resource name ${original === undefined ? "" : quote(original.name)}, as in ${flat}.`
        : `The id that follows "${before}/" in the resource name ${original === undefined ? "" : quote(original.name)}, as in ${flat}. Give the id alone, not the whole name.`,
    ];
    if (index === flatVariables.length - 1) {
      if (originalDescription !== "") lines.push(originalDescription);
      if (typeof originalPattern === "string")
        lines.push(`Pattern of the whole name: ${originalPattern}`);
      if (spans)
        lines.push(
          "Only a value of one segment can be given here: a value with a slash is refused.",
        );
    }
    return {
      name: v.name,
      in: "path",
      required: true,
      description: lines.join("\n\n"),
      schema: { type: "string" },
    } satisfies JsonObject;
  });
  return { template: flat, params };
}

/**
 * Convert a Google Discovery document to an OpenAPI 3.1 document. A method
 * that cannot be represented is skipped with a warning; the document is
 * refused only when it is not a REST description at all.
 */
export function convertDiscovery(
  root: JsonObject,
  options: ConvertOptions,
): ConvertedDiscovery {
  if (root["protocol"] !== "rest") {
    throw new OpenApiLoadError(
      "unsupported-version",
      `Google Discovery protocol ${quote(root["protocol"])} is not supported; only "rest" is`,
    );
  }
  const warnings: LoadWarning[] = [];
  const notes: string[] = [];

  const name = typeof root["name"] === "string" ? root["name"] : undefined;
  const title =
    typeof root["title"] === "string" && root["title"].trim() !== ""
      ? root["title"]
      : name;
  const info: JsonObject = {};
  if (title !== undefined) info["title"] = title;
  if (root["version"] !== undefined) info["version"] = root["version"] as Json;
  if (typeof root["description"] === "string")
    info["description"] = root["description"];

  const document: JsonObject = { openapi: "3.1.0", info };
  const rootUrl = root["rootUrl"];
  const servicePath = root["servicePath"];
  if (typeof rootUrl === "string" && typeof servicePath === "string")
    document["servers"] = [{ url: `${rootUrl}${servicePath}` }];
  else if (typeof root["baseUrl"] === "string")
    document["servers"] = [{ url: root["baseUrl"] }];

  // Global parameters: `fields` is kept; the rest are dropped.
  let fields: JsonObject | undefined;
  const globals = root["parameters"];
  if (isObject(globals)) {
    for (const [key, raw] of Object.entries(globals)) {
      if (key === KEPT_GLOBAL_PARAMETER && isObject(raw)) {
        fields = convertParameter(
          key,
          { ...raw, location: "query", required: false },
          notes,
        );
      } else if (!DROPPED_GLOBAL_PARAMETERS.has(key)) {
        warnings.push({
          code: "ignored-parameter",
          message: `global parameter ${quote(key)} is not one instant-mcp knows, and was dropped`,
        });
      }
    }
  }

  // Schemas, by bare name.
  const schemas: JsonObject = {};
  const rawSchemas = root["schemas"];
  if (isObject(rawSchemas)) {
    for (const [key, raw] of Object.entries(rawSchemas))
      put(schemas, key, convertSchema(raw, 0, notes));
  }

  // OAuth 2.0 scopes. No flow is written: the token is the operator's.
  const auth = root["auth"];
  const oauth2 = isObject(auth) ? auth["oauth2"] : undefined;
  const scopeList = isObject(oauth2) ? oauth2["scopes"] : undefined;
  const declaredScopes = isObject(scopeList);
  document["components"] = {
    schemas,
    ...(declaredScopes && {
      securitySchemes: {
        [DISCOVERY_SECURITY_SCHEME]: { type: "oauth2", flows: {} },
      },
    }),
  };

  const paths: JsonObject = {};
  const methodIds = new Map<string, string>();
  const mediaDownloads = new Set<string>();
  // `METHOD path` already taken, so that two methods on one path and
  // method are both skipped rather than one silently replacing the other.
  const taken = new Map<string, string>();
  const clashes = new Set<string>();
  const placed: {
    label: string;
    template: string;
    verb: string;
    operation: JsonObject;
  }[] = [];

  for (const found of collectMethods(root, options.maxOperations, warnings)) {
    const { method } = found;
    const id =
      typeof method["id"] === "string"
        ? method["id"]
        : [name, ...found.resources, found.key].join(".");
    const shownId = sanitizeLine(id, 200) ?? "(unnamed)";
    const skip = (why: string) =>
      warnings.push({
        code: "unsupported-construct",
        message: `${shownId} skipped: ${why}`,
        operation: shownId,
      });

    const httpMethod = method["httpMethod"];
    if (typeof httpMethod !== "string" || !HTTP_METHODS.has(httpMethod)) {
      skip(`its httpMethod ${quote(httpMethod)} is not an HTTP method`);
      continue;
    }
    const ownParams = isObject(method["parameters"])
      ? method["parameters"]
      : {};
    let path: { template: string; params: JsonObject[] };
    try {
      path = methodPath(method, ownParams, notes);
    } catch (error) {
      if (!(error instanceof MethodSkip)) throw error;
      skip(error.message);
      continue;
    }
    if (path.template.startsWith("/")) {
      skip(`its path ${quote(path.template)} starts with "/"`);
      continue;
    }
    const template = `/${path.template}`;

    const parameters: JsonObject[] = [...path.params];
    const pathNames = new Set(path.params.map((p) => p["name"]));
    let unusable: string | undefined;
    for (const [key, raw] of Object.entries(ownParams)) {
      if (!isObject(raw)) continue;
      // Path parameters come from the template, above.
      if (raw["location"] === "path") continue;
      // Discovery puts parameters in the path or the query, nowhere else.
      if (raw["location"] !== "query") {
        unusable = `its parameter ${quote(key)} has location ${quote(raw["location"])}; only "path" and "query" are read`;
        break;
      }
      if (pathNames.has(key)) continue;
      parameters.push(convertParameter(key, raw, notes));
    }
    if (unusable !== undefined) {
      skip(unusable);
      continue;
    }
    if (
      fields !== undefined &&
      !parameters.some((p) => p["name"] === KEPT_GLOBAL_PARAMETER)
    )
      parameters.push(fields);

    const operation: JsonObject = { operationId: id, parameters };
    const tag = found.resources.join(".");
    if (tag !== "") operation["tags"] = [tag];
    if (typeof method["description"] === "string")
      operation["description"] = method["description"];
    if (method["deprecated"] === true) operation["deprecated"] = true;

    const request = method["request"];
    if (isObject(request) && typeof request["$ref"] === "string") {
      operation["requestBody"] = {
        required: true,
        content: {
          "application/json": { schema: { $ref: schemaRef(request["$ref"]) } },
        },
      };
    }
    const response = method["response"];
    operation["responses"] = {
      "200":
        isObject(response) && typeof response["$ref"] === "string"
          ? {
              description: "Successful response",
              content: {
                "application/json": {
                  schema: { $ref: schemaRef(response["$ref"]) },
                },
              },
            }
          : { description: "Successful response" },
    };
    const scopes = method["scopes"];
    if (declaredScopes && Array.isArray(scopes)) {
      const named = scopes.filter((s): s is string => typeof s === "string");
      if (named.length > 0)
        operation["security"] = [{ [DISCOVERY_SECURITY_SCHEME]: named }];
    }

    const label = `${httpMethod} ${template}`;
    const other = taken.get(label);
    if (other !== undefined) {
      clashes.add(label);
      skip(`${quote(other)} has the same method and path (${label})`);
      continue;
    }
    taken.set(label, shownId);
    if (method["supportsMediaDownload"] === true) mediaDownloads.add(label);
    placed.push({ label, template, verb: httpMethod.toLowerCase(), operation });
  }

  // The first of two methods with the same path and method is skipped too,
  // so the result does not depend on the order of the document.
  for (const { label, template, verb, operation } of placed) {
    const id = taken.get(label) ?? label;
    if (clashes.has(label)) {
      warnings.push({
        code: "unsupported-construct",
        message: `${id} skipped: another method has the same method and path (${label})`,
        operation: id,
      });
      continue;
    }
    methodIds.set(label, id);
    let item = Object.hasOwn(paths, template) ? paths[template] : undefined;
    if (!isObject(item)) {
      item = {};
      put(paths, template, item);
    }
    put(item, verb, operation);
  }
  document["paths"] = paths;

  for (const note of new Set(notes))
    warnings.push({ code: "unsupported-construct", message: note });

  return { document, warnings, methodIds, mediaDownloads };
}
