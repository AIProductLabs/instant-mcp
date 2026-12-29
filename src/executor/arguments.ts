import {
  Ajv2020,
  type ErrorObject,
  type ValidateFunction,
} from "ajv/dist/2020.js";
import type {
  JsonSchema,
  NormalizedOperation,
  ParameterLocation,
} from "../openapi/index.js";
import { requestSchema } from "../openapi/request-schema.js";
import { sanitizeLine } from "../openapi/sanitize.js";
import { emptyRecord, setOwn } from "./own.js";

/**
 * Tool arguments are grouped by where they go in the request, so a query
 * parameter and a header (or the body) can share a name without colliding:
 *
 *     { "path": { "petId": "1" }, "query": { "limit": 10 }, "body": { ... } }
 *
 * A group appears only when the operation has members for it, and none of
 * the groups accept unknown keys. There is no argument for a URL, host, or
 * origin.
 */
export interface ToolArguments {
  readonly path?: Readonly<Record<string, unknown>>;
  readonly query?: Readonly<Record<string, unknown>>;
  readonly header?: Readonly<Record<string, unknown>>;
  readonly cookie?: Readonly<Record<string, unknown>>;
  readonly body?: unknown;
}

const GROUPS: readonly ParameterLocation[] = [
  "path",
  "query",
  "header",
  "cookie",
];

/** The JSON Schema for an operation's tool arguments (see {@link ToolArguments}). */
export function buildInputSchema(
  operation: NormalizedOperation,
): Record<string, unknown> & { type: "object" } {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  for (const group of GROUPS) {
    const params = operation.parameters.filter((p) => p.in === group);
    if (params.length === 0) continue;
    const groupProps = emptyRecord<JsonSchema>();
    const groupRequired: string[] = [];
    for (const p of params) {
      setOwn(
        groupProps,
        p.name,
        p.description !== undefined &&
          typeof p.schema === "object" &&
          p.schema["description"] === undefined
          ? { ...p.schema, description: p.description }
          : p.schema,
      );
      if (p.required) groupRequired.push(p.name);
    }
    properties[group] = {
      type: "object",
      properties: groupProps,
      ...(groupRequired.length > 0 && { required: groupRequired }),
      additionalProperties: false,
    };
    if (groupRequired.length > 0) required.push(group);
  }
  const body = operation.requestBody;
  if (body !== undefined) {
    const schema = requestSchema(body.schema);
    properties["body"] =
      body.description !== undefined &&
      typeof schema === "object" &&
      schema["description"] === undefined
        ? { ...schema, description: body.description }
        : schema;
    if (body.required) required.push("body");
  }
  return {
    type: "object",
    properties,
    ...(required.length > 0 && { required }),
    additionalProperties: false,
  };
}

export type ArgumentCheck =
  | { readonly ok: true; readonly args: ToolArguments }
  | { readonly ok: false; readonly message: string };

const MAX_REPORTED_ERRORS = 5;

/**
 * Validates tool arguments against {@link buildInputSchema}. Compiled
 * validators are cached per operation object.
 */
export class ArgumentValidator {
  private readonly ajv = new Ajv2020({
    // API descriptions use keywords ajv does not know (example, xml, ...).
    strict: false,
    allErrors: true,
    // Formats are hints to the upstream API, which validates them itself.
    validateFormats: false,
    // Do not register `$id`s from one document's schemas across operations.
    addUsedSchema: false,
    logger: false,
  });
  private readonly compiled = new WeakMap<
    NormalizedOperation,
    ValidateFunction | Error
  >();

  check(operation: NormalizedOperation, args: unknown): ArgumentCheck {
    const validate = this.validatorFor(operation);
    if (validate instanceof Error) {
      return {
        ok: false,
        message: `the input schema for ${operation.operationId} could not be compiled`,
      };
    }
    // An omitted arguments object means "no arguments".
    const value = args ?? {};
    if (validate(escapeProtoArgs(value)))
      return { ok: true, args: value as ToolArguments };
    return { ok: false, message: describeErrors(validate.errors ?? []) };
  }

  private validatorFor(
    operation: NormalizedOperation,
  ): ValidateFunction | Error {
    let entry = this.compiled.get(operation);
    if (entry === undefined) {
      try {
        entry = this.ajv.compile(
          escapeProtoSchema(buildInputSchema(operation)),
        );
      } catch (error) {
        entry = error instanceof Error ? error : new Error(String(error));
      }
      this.compiled.set(operation, entry);
    }
    return entry;
  }
}

/*
 * Ajv silently drops a schema property named "__proto__", so a parameter with
 * that (legal) name would always be reported as unknown. For validation only,
 * the name is swapped for a sentinel that no parameter can have (the
 * normalizer rejects names with control characters); sanitizeLine strips the
 * control character again in error messages.
 */
const PROTO = "__proto__";
const PROTO_SENTINEL = "\u0001__proto__";

export function renameProto(
  value: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k === PROTO ? PROTO_SENTINEL : k,
      v,
    ]),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * An object schema whose property `__proto__` (and its place in `required`)
 * is renamed as {@link renameProto} renames it in the value, for
 * validation only. A schema without one is returned as it is.
 */
export function escapeProtoObjectSchema(
  schema: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const properties = schema["properties"];
  if (!isRecord(properties) || !Object.hasOwn(properties, PROTO)) return schema;
  return {
    ...schema,
    properties: renameProto(properties),
    ...(Array.isArray(schema["required"]) && {
      required: schema["required"].map((n: unknown) =>
        n === PROTO ? PROTO_SENTINEL : n,
      ),
    }),
  };
}

function escapeProtoSchema(
  schema: ReturnType<typeof buildInputSchema>,
): ReturnType<typeof buildInputSchema> {
  const properties = schema["properties"];
  if (!isRecord(properties)) return schema;
  const groups: Record<string, unknown> = { ...properties };
  for (const group of GROUPS) {
    const g = properties[group];
    if (!isRecord(g) || !isRecord(g["properties"])) continue;
    if (!Object.hasOwn(g["properties"], PROTO)) continue;
    groups[group] = {
      ...g,
      properties: renameProto(g["properties"]),
      ...(Array.isArray(g["required"]) && {
        required: g["required"].map((n: unknown) =>
          n === PROTO ? PROTO_SENTINEL : n,
        ),
      }),
    };
  }
  return { ...schema, properties: groups };
}

function escapeProtoArgs(value: unknown): unknown {
  if (!isRecord(value)) return value;
  let out: Record<string, unknown> | undefined;
  for (const group of GROUPS) {
    const g = value[group];
    if (isRecord(g) && Object.hasOwn(g, PROTO)) {
      out ??= { ...value };
      out[group] = renameProto(g);
    }
  }
  return out ?? value;
}

/** What a validator found, as the message of `invalid-arguments`. */
export function describeErrors(errors: readonly ErrorObject[]): string {
  const lines = errors.slice(0, MAX_REPORTED_ERRORS).map((e) => {
    const where = e.instancePath === "" ? "arguments" : e.instancePath;
    let detail = e.message ?? "is invalid";
    if (e.keyword === "additionalProperties") {
      const extra = (e.params as { additionalProperty?: unknown })
        .additionalProperty;
      detail = `has unknown property ${JSON.stringify(sanitizeLine(extra, 64) ?? "")}`;
    }
    return `${sanitizeLine(where, 200) ?? ""} ${sanitizeLine(detail, 200) ?? ""}`;
  });
  if (errors.length > MAX_REPORTED_ERRORS) {
    lines.push(`and ${errors.length - MAX_REPORTED_ERRORS} more`);
  }
  return `invalid arguments: ${lines.join("; ")}`;
}
