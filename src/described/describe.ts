// From the `request` section of an entry to an operation of the `http` kind
// (specs/269-describe-by-hand, specs/289-describe-http-call). The section is
// written as a small OpenAPI object in memory and read by the normalizer that
// reads every API description, so the rules for paths, parameter names,
// reserved headers and schemas are the same ones. What OpenAPI cannot say
// (fixed values, a template for the body) is added afterwards, from the
// configuration only.
import { Ajv2020 } from "ajv/dist/2020.js";
import type {
  CredentialsRef,
  CredentialTarget,
  OperationPolicy,
  RequestInput,
  RequestSettings,
} from "../config/schema.js";
import {
  credentialTargets,
  takenByCredential,
  isUnquotedReference,
  QUERY_CREDENTIALS,
  UNQUOTED_REFERENCE,
} from "../config/schema.js";
import {
  JSON_MEDIA_TYPE,
  isAwsJsonType,
  isJsonSuffixType,
  isSingleBodyType,
  isXmlType,
} from "../openapi/media-type.js";
import { normalizeOpenApiDocument } from "../openapi/normalize.js";
import { sameQueryName } from "../openapi/query-name.js";
import type { Json, JsonObject } from "../openapi/refs.js";
import { hasUnsafeNameChars, quote } from "../openapi/sanitize.js";
import {
  OpenApiLoadError,
  type BodyTemplate,
  type DescribedCall,
  type NormalizedOperation,
} from "../openapi/types.js";
import {
  isPlain,
  MAX_BODY_DEPTH,
  MAX_BODY_VALUES,
  pathInputs,
  readText,
} from "./reference.js";
import { readXml } from "./xml.js";

/** A mistake in a `request`, with its place inside the entry. */
export interface DescribeIssue {
  readonly path: readonly (string | number)[];
  readonly message: string;
}

export type Described =
  | { readonly ok: true; readonly operation: NormalizedOperation }
  | { readonly ok: false; readonly issues: readonly DescribeIssue[] };

const FORM_TYPE = "application/x-www-form-urlencoded";
const RAW_TYPE = "application/octet-stream";
const READS: ReadonlySet<string> = new Set(["GET", "HEAD"]);
/** What `api.headers` accepts as a value. */
export const HEADER_VALUE = /^[\x21-\x7e]([\t\x20-\x7e]*[\x21-\x7e])?$/;
const MAX_HEADER_VALUE_LENGTH = 2048;

/** True for text with half a surrogate pair, which has no UTF-8 form. */
export function isBroken(text: string): boolean {
  return /[\uD800-\uDFFF]/u.test(text);
}

type Place = "path" | "query" | "header" | "body";

/** A use of an input: where it goes, and the parameter's own name there. */
interface Use {
  readonly place: Place;
  readonly name: string;
  readonly path: readonly (string | number)[];
}

/**
 * The operation an entry with a `request` describes, or every mistake found
 * in it. `credentials` is the configuration's: neither an input nor a fixed
 * value may be the header or the query parameter that carries the credential.
 */
export function describeOperation(
  operationId: string,
  policy: OperationPolicy & { readonly request: RequestSettings },
  credentials?: CredentialsRef,
): Described {
  const { request } = policy;
  const issues: DescribeIssue[] = [];
  const problem = (path: readonly (string | number)[], message: string) => {
    issues.push({ path: ["request", ...path], message });
  };
  const inputs = new Map<string, RequestInput>(
    Object.entries(request.inputs ?? {}),
  );
  const uses = new Map<string, Use[]>();
  const use = (name: string, where: Use) => {
    if (!inputs.has(name)) {
      problem(where.path, `the input {${name}} is not declared under inputs`);
      return;
    }
    uses.set(name, [...(uses.get(name) ?? []), where]);
  };

  if (policy.access === "read" && !READS.has(request.method))
    issues.push({
      path: ["access"],
      message: `must not be read with the method ${request.method}: every method except GET and HEAD is a write, so remove access and give the entry allowWrite: true`,
    });

  for (const name of pathInputs(request.path))
    use(name, { place: "path", name, path: ["path"] });

  const query: { name: string; value?: string }[] = [];
  // Where the credentials go, each with what says so.
  const secretParameters: { name: string; target: CredentialTarget }[] = [];
  const secretHeaders = new Map<string, CredentialTarget>();
  for (const target of credentialTargets(credentials)) {
    const { to } = target;
    if (to.type === QUERY_CREDENTIALS)
      secretParameters.push({ name: to.parameter, target });
    if (to.type === "header")
      secretHeaders.set(to.header.toLowerCase(), target);
  }
  for (const [name, value] of Object.entries(request.query ?? {})) {
    const path = ["query", name];
    if (hasUnsafeNameChars(name) || isBroken(name))
      problem(path, "is not a valid parameter name");
    const secret = secretParameters.find((p) => sameQueryName(name, p.name));
    if (secret !== undefined)
      problem(path, takenByCredential(secret.target, "query parameter"));
    const text = readText(value);
    if (text.kind === "refused") problem(path, text.problem);
    else if (text.kind === "input") {
      use(text.name, { place: "query", name, path });
      query.push({ name });
    } else {
      if (isBroken(text.value)) problem(path, "is not valid Unicode text");
      query.push({ name, value: text.value });
    }
  }

  const headers: [string, string][] = [];
  for (const [name, value] of Object.entries(request.headers ?? {})) {
    const path = ["headers", name];
    const secret = secretHeaders.get(name.toLowerCase());
    if (secret !== undefined)
      problem(path, takenByCredential(secret, "header"));
    const text = readText(value);
    if (text.kind === "refused") problem(path, text.problem);
    else if (text.kind === "input")
      use(text.name, { place: "header", name, path });
    else {
      if (
        text.value.length > MAX_HEADER_VALUE_LENGTH ||
        !HEADER_VALUE.test(text.value)
      )
        problem(
          path,
          `must be printable ASCII without line breaks, not empty, at most ${MAX_HEADER_VALUE_LENGTH} characters, and with no space at either end`,
        );
      headers.push([name.toLowerCase(), text.value]);
    }
  }

  const body = request.body && readBody(request.body, inputs, use, problem);
  if (request.body !== undefined && READS.has(request.method))
    problem(["body"], `is not sent with ${request.method}`);

  // An input whose place is written wrongly is not also called unused.
  const placesRead = issues.length === 0;
  for (const [name, input] of inputs) {
    const used = uses.get(name) ?? [];
    if (used.length === 0 && placesRead)
      problem(
        ["inputs", name],
        `is not used: write "{${name}}" where it goes, or remove it`,
      );
    if (used.length > 1)
      problem(
        ["inputs", name],
        `is used ${used.length} times; an input is used once, so declare another one for the second place`,
      );
    if (used[0]?.place === "path" && input.optional === true)
      problem(
        ["inputs", name, "optional"],
        "must not be true for an input in the path, which is always required",
      );
    const invalid = schemaProblem(input);
    if (invalid !== undefined)
      problem(
        ["inputs", name, ...(input.schema === undefined ? [] : ["schema"])],
        invalid,
      );
  }
  if (issues.length > 0) return { ok: false, issues };

  const normalized = normalize(operationId, request, inputs, uses);
  if (typeof normalized === "string")
    return {
      ok: false,
      issues: [{ path: ["request"], message: normalized }],
    };
  const described: DescribedCall = {
    query,
    headers,
    ...(body !== undefined && { body }),
  };
  return {
    ok: true,
    operation: {
      ...normalized,
      isWrite: !READS.has(request.method) || policy.access === "write",
      described,
    },
  };
}

/** Reads `body` into a template. `use` is told of each input in it. */
export function readBody(
  body: NonNullable<RequestSettings["body"]>,
  inputs: ReadonlyMap<string, RequestInput>,
  use: (name: string, where: Use) => void,
  problem: (path: readonly (string | number)[], message: string) => void,
): DescribedCall["body"] {
  let values = 0;
  const read = (
    value: unknown,
    path: readonly (string | number)[],
    depth: number,
  ): BodyTemplate => {
    const nothing: BodyTemplate = { kind: "fixed", value: null };
    const refuse = (message: string) => {
      problem(path, message);
      return nothing;
    };
    // Also what ends a value that contains itself.
    if (depth > MAX_BODY_DEPTH)
      return refuse(`is nested deeper than ${MAX_BODY_DEPTH} levels`);
    if (++values > MAX_BODY_VALUES)
      return values === MAX_BODY_VALUES + 1
        ? refuse(`has more than ${MAX_BODY_VALUES} values`)
        : nothing;
    if (typeof value === "string") {
      const text = readText(value);
      if (text.kind === "refused") return refuse(text.problem);
      if (text.kind === "text") {
        return isBroken(text.value)
          ? refuse("is not valid Unicode text")
          : { kind: "fixed", value: text.value };
      }
      use(text.name, { place: "body", name: text.name, path });
      const optional = inputs.get(text.name)?.optional === true;
      if (optional && depth === 0)
        return refuse(
          `is the input {${text.name}} alone, which must not be optional: there would be no body to send`,
        );
      return { kind: "input", name: text.name, optional };
    }
    if (value === null || typeof value === "boolean")
      return { kind: "fixed", value };
    if (typeof value === "number")
      return Number.isFinite(value) &&
        (!Number.isInteger(value) || Number.isSafeInteger(value))
        ? { kind: "fixed", value }
        : refuse(
            "is a number that would not be sent as it is written; write it in quotes",
          );
    if (Array.isArray(value))
      return {
        kind: "list",
        items: value.map((item, i) => read(item, [...path, i], depth + 1)),
      };
    if (typeof value !== "object" || !isPlain(value))
      return refuse("must be a value JSON can hold");
    if (isUnquotedReference(value)) return refuse(UNQUOTED_REFERENCE);
    return {
      kind: "object",
      members: Object.entries(value).map(([name, member]) => {
        if (name === "__proto__")
          problem([...path, name], "is not a valid name");
        else if (isBroken(name))
          problem([...path, name], "is not valid Unicode text");
        return [name, read(member, [...path, name], depth + 1)] as const;
      }),
    };
  };

  const { contentType } = body;
  if (body.raw !== undefined) {
    if (contentType !== undefined && !isSingleBodyType(contentType))
      problem(
        ["body", "contentType"],
        "must be one media type, such as text/csv, or a range, such as image/*, with raw; JSON, a form and XML are written under json, form and xml",
      );
    // No template: the normalizer reads it like the body of a description.
    return undefined;
  }
  if (body.xml !== undefined) {
    if (contentType !== undefined && !isXmlType(contentType))
      problem(
        ["body", "contentType"],
        "must be application/xml, text/xml or a type that ends in +xml with xml, and a charset can only be utf-8",
      );
    const root = readXml(body.xml, ["body", "xml"], {
      inputs,
      use: (name, path) => use(name, { place: "body", name, path }),
      problem,
    });
    return (
      root && {
        format: "xml",
        contentType: contentType ?? "application/xml",
        root,
      }
    );
  }
  if (body.form !== undefined) {
    if (contentType !== undefined && contentType.toLowerCase() !== FORM_TYPE)
      problem(["body", "contentType"], `must be ${FORM_TYPE} with form`);
    const template = read(body.form, ["body", "form"], 0);
    for (const [name, value] of Object.entries(body.form)) {
      const items = Array.isArray(value)
        ? value.map((v, i) => [v, [name, i]] as const)
        : [[value, [name]] as const];
      for (const [text, path] of items) {
        const found = readText(text);
        if (found.kind === "input" && inputs.get(found.name)?.type === "object")
          problem(
            ["body", "form", ...path],
            `the input {${found.name}} is an object, which a form field cannot carry; use a plain type or an array`,
          );
      }
    }
    return { format: "form", contentType: FORM_TYPE, template };
  }
  if (
    contentType !== undefined &&
    !JSON_MEDIA_TYPE.test(contentType) &&
    !isJsonSuffixType(contentType) &&
    !isAwsJsonType(contentType)
  )
    problem(
      ["body", "contentType"],
      "must be application/json, an application/...+json type, or application/x-amz-json-1.0 or -1.1 with json",
    );
  if (body.json === null) problem(["body", "json"], "must have a value");
  return {
    format: "json",
    // The one spelling the description loader sends, too.
    contentType:
      contentType === undefined || JSON_MEDIA_TYPE.test(contentType)
        ? "application/json"
        : contentType,
    template: read(body.json, ["body", "json"], 0),
  };
}

/** The JSON Schema of an input. Its description is written beside it. */
function schemaOf(input: RequestInput): JsonObject {
  if (input.schema !== undefined) return input.schema as JsonObject;
  // `optional` and `description` say something about the input, not the value.
  const { optional, description, schema, ...rest } = input;
  void [optional, description, schema];
  return rest as JsonObject;
}

const REFERENCE_KEYWORDS = ["$ref", "$dynamicRef", "$recursiveRef"];

function hasReference(value: unknown, depth = 0): boolean {
  if (typeof value !== "object" || value === null || depth > 100) return false;
  return (
    REFERENCE_KEYWORDS.some((key) => Object.hasOwn(value, key)) ||
    Object.values(value).some((item) => hasReference(item, depth + 1))
  );
}

let ajv: Ajv2020 | undefined;

/**
 * Why an input's schema cannot be used: found now, not at the first call. The
 * messages are fixed text, so that nothing of the file is quoted.
 */
function schemaProblem(input: RequestInput): string | undefined {
  const schema = schemaOf(input);
  if (hasReference(schema)) return "must not have a $ref";
  // The options the executor checks arguments with.
  ajv ??= new Ajv2020({
    strict: false,
    validateFormats: false,
    addUsedSchema: false,
    logger: false,
  });
  try {
    const { enum: allowed, ...rest } = schema;
    const accepts = ajv.compile(rest);
    if (
      input.schema === undefined &&
      Array.isArray(allowed) &&
      !allowed.every((value) => accepts(value))
    )
      return "has a value under enum that its type and limits do not accept";
    ajv.compile(schema);
  } catch {
    return input.pattern !== undefined
      ? "is not a valid JSON Schema; check that pattern is a regular expression"
      : "is not a valid JSON Schema";
  }
  return undefined;
}

/**
 * The operation the normalizer reads from the call, written as an OpenAPI
 * object with one path and one method; or why it refuses it. One object for
 * each entry, so that several entries can have the same method and path.
 */
function normalize(
  operationId: string,
  request: RequestSettings,
  inputs: ReadonlyMap<string, RequestInput>,
  uses: ReadonlyMap<string, readonly Use[]>,
): NormalizedOperation | string {
  const parameters: Json[] = [];
  const properties: [string, Json][] = [];
  const required: string[] = [];
  for (const [name, input] of inputs) {
    const where = uses.get(name)?.[0];
    if (where === undefined) continue;
    const schema = schemaOf(input);
    const description =
      input.description === undefined ? {} : { description: input.description };
    if (where.place === "body") {
      properties.push([name, { ...schema, ...description }]);
      if (input.optional !== true) required.push(name);
    } else {
      parameters.push({
        name: where.name,
        in: where.place,
        required: input.optional !== true,
        schema,
        ...description,
      });
    }
  }
  const document: Json = {
    openapi: "3.1.0",
    info: { title: "configuration", version: "1" },
    paths: {
      [request.path]: {
        [request.method.toLowerCase()]: {
          operationId,
          parameters,
          ...(request.body?.raw !== undefined && {
            requestBody: {
              required: true,
              content: {
                [request.body.contentType ?? RAW_TYPE]: {
                  schema: { type: "string", format: "binary" },
                },
              },
            },
          }),
          ...(properties.length > 0 && {
            requestBody: {
              required: required.length > 0,
              // The type sent is the template's, a form too: this schema is
              // the one of the inputs.
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: Object.fromEntries(properties),
                    ...(required.length > 0 && { required }),
                    additionalProperties: false,
                  },
                },
              },
            },
          }),
        },
      },
    },
  };
  let description;
  try {
    description = normalizeOpenApiDocument(document);
  } catch (error) {
    if (error instanceof OpenApiLoadError) return error.message;
    throw error;
  }
  // A warning is about something that was left out or changed. For someone
  // else's document that is worth a line; the operator's own is wrong.
  const [warning] = description.warnings;
  if (warning !== undefined)
    return warning.operation === undefined
      ? warning.message
      : warning.message
          .replace(warning.operation, "")
          .replace(/^ skipped: |^: /, "")
          .replace(/ and was ignored$/, "");
  const [operation] = description.operations;
  return operation ?? `${quote(operationId)} could not be read`;
}
