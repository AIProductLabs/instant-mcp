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
import { hoistDefinitions } from "../openapi/definitions.js";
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
  // References in an argument's schema start at the root of this one.
  const body = operation.requestBody;
  const { entries, $defs } = hoistDefinitions([
    ...operation.parameters.map((p) => [p.name, p.schema] as const),
    ...(body === undefined
      ? []
      : [["body", requestSchema(body.schema)] as const]),
  ]);
  const schemas = new Map<unknown, JsonSchema>(
    operation.parameters.map((p, i) => [p, entries[i]?.[1] ?? p.schema]),
  );
  for (const group of GROUPS) {
    const params = operation.parameters.filter((p) => p.in === group);
    if (params.length === 0) continue;
    const groupProps = emptyRecord<JsonSchema>();
    const groupRequired: string[] = [];
    for (const p of params) {
      const schema = schemas.get(p) ?? p.schema;
      setOwn(
        groupProps,
        p.name,
        p.description !== undefined &&
          typeof schema === "object" &&
          schema["description"] === undefined
          ? { ...schema, description: p.description }
          : schema,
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
  if (body !== undefined) {
    const schema = entries.at(-1)?.[1] ?? {};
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
    ...($defs !== undefined && { $defs }),
  };
}

export type ArgumentCheck =
  | { readonly ok: true; readonly args: ToolArguments }
  | { readonly ok: false; readonly message: string };

const MAX_REPORTED_ERRORS = 5;

/** How deep the arguments of a tool whose schema contains itself may nest. */
export const MAX_RECURSIVE_ARGUMENT_DEPTH = 64;
/**
 * How often one check may apply a schema that contains itself. One that does
 * so in two alternatives doubles the work at every level, so the depth alone
 * does not bound it.
 */
export const MAX_RECURSIVE_CHECKS = 100_000;

const COUNT_KEYWORD = "x-instant-mcp-count";

class TooManyChecksError extends Error {}

/** The same schema, whose definitions count how often they are applied. */
function withCounters(
  schema: ReturnType<typeof buildInputSchema>,
): ReturnType<typeof buildInputSchema> {
  const definitions = schema["$defs"];
  if (!isRecord(definitions)) return schema;
  return {
    ...schema,
    $defs: Object.fromEntries(
      Object.entries(definitions).map(([name, definition]) => [
        name,
        isRecord(definition)
          ? { ...definition, [COUNT_KEYWORD]: true }
          : definition,
      ]),
    ),
  };
}

export function nestsDeeperThan(value: unknown, max: number): boolean {
  const pending = [{ value, depth: 0 }];
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    if (typeof at.value !== "object" || at.value === null) continue;
    if (at.depth >= max) return true;
    for (const inner of Object.values(at.value) as unknown[])
      pending.push({ value: inner, depth: at.depth + 1 });
  }
  return false;
}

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
  private checks = 0;

  constructor() {
    this.ajv.addKeyword({
      keyword: COUNT_KEYWORD,
      schema: false,
      validate: () => {
        if (++this.checks > MAX_RECURSIVE_CHECKS)
          throw new TooManyChecksError();
        return true;
      },
    });
  }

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
    // Only a schema that contains itself follows the arguments to any depth.
    if (
      isRecord(validate.schema) &&
      isRecord(validate.schema["$defs"]) &&
      nestsDeeperThan(value, MAX_RECURSIVE_ARGUMENT_DEPTH)
    )
      return {
        ok: false,
        message: `invalid arguments: they nest deeper than ${MAX_RECURSIVE_ARGUMENT_DEPTH} levels`,
      };
    this.checks = 0;
    try {
      if (validate(escapeProtoArgs(value)))
        return { ok: true, args: value as ToolArguments };
    } catch (error) {
      if (!(error instanceof TooManyChecksError)) throw error;
      return {
        ok: false,
        message:
          "invalid arguments: they take too many steps to check; send fewer or less deeply nested values",
      };
    }
    return { ok: false, message: describeErrors(validate.errors ?? []) };
  }

  private validatorFor(
    operation: NormalizedOperation,
  ): ValidateFunction | Error {
    let entry = this.compiled.get(operation);
    if (entry === undefined) {
      try {
        entry = this.ajv.compile(
          withCounters(escapeProtoSchema(buildInputSchema(operation))),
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
