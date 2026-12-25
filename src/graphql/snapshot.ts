// The schema snapshot of a GraphQL endpoint (specs/228-graphql-kind): SDL,
// sorted by name and printed by the GraphQL library, so that the same schema
// always gives the same bytes and the pin does not move when only the order
// of the server's answer does. This module, and the GraphQL library, are
// loaded only for a configuration with `api.graphql` and the commands that
// write one.
import {
  buildASTSchema,
  buildClientSchema,
  getIntrospectionQuery,
  GraphQLError,
  GraphQLSchema,
  lexicographicSortSchema,
  parse,
  printSchema,
  validateSchema,
  type IntrospectionQuery,
} from "graphql";
import { quote, sanitizeLine } from "../openapi/sanitize.js";

/**
 * The introspection query `init --graphql` and `refresh` send: the
 * library's, with descriptions and nothing a server of an older revision
 * of the specification would refuse.
 */
export const INTROSPECTION_QUERY = getIntrospectionQuery();

/** The operation name the introspection query carries. */
export const INTROSPECTION_OPERATION = "IntrospectionQuery";

/** Most tokens a schema or a document may have; bounds the parser's work. */
export const MAX_GRAPHQL_TOKENS = 2_000_000;

/** A schema that cannot be read or is not a valid schema. Says why, once. */
export class GraphqlSchemaError extends Error {
  override readonly name = "GraphqlSchemaError";
}

/** Where a parse error is, as `line L, column C`, when the library says. */
export function where(error: GraphQLError): string {
  const location = error.locations?.[0];
  return location === undefined
    ? ""
    : ` at line ${location.line}, column ${location.column}`;
}

/** The library's message as one clean line. It may name the schema's types. */
export function problemOf(error: unknown): string {
  const text =
    error instanceof Error ? error.message : "the schema cannot be read";
  return sanitizeLine(text.split("\n")[0], 300) ?? "the schema cannot be read";
}

/**
 * The one fault a schema may have (#261): a type deprecates a field its
 * interface does not. It changes nothing about a call, and published schemas
 * have it, GitHub's among them. The library gives its errors no code, so the
 * rule is known by its message, matched whole; if a release rewords it, such
 * a schema is refused again, and a test fails.
 */
const DEPRECATED_IMPLEMENTATION =
  /^Interface field \S+ is not deprecated, so implementation field \S+ must not be deprecated\.$/;

function checked(schema: GraphQLSchema): GraphQLSchema {
  const errors = validateSchema(schema);
  const first = errors.find(
    (error) => !DEPRECATED_IMPLEMENTATION.test(error.message),
  );
  if (first !== undefined)
    throw new GraphqlSchemaError(
      `it is not a valid GraphQL schema: ${problemOf(first)}${where(first)}`,
    );
  // The library's own rules include that there is a query type.
  if (errors.length === 0) return schema;
  // The library keeps the errors with the schema, and would refuse to
  // validate an operation against it. Every other rule was checked above.
  return new GraphQLSchema({ ...schema.toConfig(), assumeValid: true });
}

/** A schema from SDL. Throws `GraphqlSchemaError`. */
export function schemaFromSdl(text: string): GraphQLSchema {
  let schema: GraphQLSchema;
  try {
    schema = buildASTSchema(
      parse(text, { maxTokens: MAX_GRAPHQL_TOKENS, noLocation: false }),
    );
  } catch (error) {
    throw new GraphqlSchemaError(
      `it is not GraphQL SDL: ${problemOf(error)}${
        error instanceof GraphQLError ? where(error) : ""
      }`,
    );
  }
  return checked(schema);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A schema from the answer to the introspection query: `{ "data":
 * { "__schema": … } }`, or the `data` member alone, as published files
 * often are. An answer with `errors` is refused, whatever else it holds.
 */
export function schemaFromIntrospection(value: unknown): GraphQLSchema {
  if (!isObject(value))
    throw new GraphqlSchemaError(
      "it is not an introspection result: not a JSON object",
    );
  if (Array.isArray(value["errors"]) && value["errors"].length > 0) {
    const first: unknown = value["errors"][0];
    const message =
      isObject(first) && typeof first["message"] === "string"
        ? (sanitizeLine(first["message"], 300) ?? "")
        : "";
    throw new GraphqlSchemaError(
      `the server answered the introspection query with an error${
        message === "" ? "" : `: ${quote(message)}`
      }`,
    );
  }
  const data = isObject(value["data"]) ? value["data"] : value;
  if (!isObject(data["__schema"]))
    throw new GraphqlSchemaError(
      "it is not an introspection result: it has no __schema",
    );
  let schema: GraphQLSchema;
  try {
    schema = buildClientSchema(data as unknown as IntrospectionQuery);
  } catch (error) {
    throw new GraphqlSchemaError(
      `it is not a valid introspection result: ${problemOf(error)}`,
    );
  }
  return checked(schema);
}

/**
 * A schema from a published file or an answer: JSON is an introspection
 * result, anything else SDL.
 */
export function schemaFromText(text: string): GraphQLSchema {
  const start = text.trimStart();
  if (start.startsWith("{")) {
    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch {
      throw new GraphqlSchemaError("it is not valid JSON");
    }
    return schemaFromIntrospection(value);
  }
  return schemaFromSdl(text);
}

/** The text of a snapshot: the schema sorted by name, as SDL, one final newline. */
export function snapshotText(schema: GraphQLSchema): string {
  return `${printSchema(lexicographicSortSchema(schema)).trimEnd()}\n`;
}

/** The bytes of a snapshot, as they are written and hashed. */
export function renderSchemaSnapshot(schema: GraphQLSchema): Uint8Array {
  return new TextEncoder().encode(snapshotText(schema));
}

/**
 * The schema of a snapshot file. Throws `GraphqlSchemaError` when the bytes
 * are not UTF-8 SDL of a valid schema.
 */
export function parseSchemaSnapshot(bytes: Uint8Array): GraphQLSchema {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new GraphqlSchemaError("it is not UTF-8 text");
  }
  return schemaFromSdl(text);
}
