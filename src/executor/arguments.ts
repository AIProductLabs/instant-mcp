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
import { sanitizeLine } from "../openapi/sanitize.js";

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
  readonly body?: unknown;
}

const GROUPS: readonly ParameterLocation[] = ["path", "query", "header"];

/** The JSON Schema for an operation's tool arguments (see {@link ToolArguments}). */
export function buildInputSchema(
  operation: NormalizedOperation,
): Record<string, unknown> & { type: "object" } {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  for (const group of GROUPS) {
    const params = operation.parameters.filter((p) => p.in === group);
    if (params.length === 0) continue;
    const groupProps: Record<string, JsonSchema> = {};
    const groupRequired: string[] = [];
    for (const p of params) {
      groupProps[p.name] =
        p.description !== undefined &&
        typeof p.schema === "object" &&
        p.schema["description"] === undefined
          ? { ...p.schema, description: p.description }
          : p.schema;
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
    properties["body"] =
      body.description !== undefined &&
      typeof body.schema === "object" &&
      body.schema["description"] === undefined
        ? { ...body.schema, description: body.description }
        : body.schema;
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
    if (validate(value)) return { ok: true, args: value as ToolArguments };
    return { ok: false, message: describeErrors(validate.errors ?? []) };
  }

  private validatorFor(
    operation: NormalizedOperation,
  ): ValidateFunction | Error {
    let entry = this.compiled.get(operation);
    if (entry === undefined) {
      try {
        entry = this.ajv.compile(buildInputSchema(operation));
      } catch (error) {
        entry = error instanceof Error ? error : new Error(String(error));
      }
      this.compiled.set(operation, entry);
    }
    return entry;
  }
}

function describeErrors(errors: readonly ErrorObject[]): string {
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
