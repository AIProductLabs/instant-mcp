// The catalog source for an MCP upstream: the operations of a snapshot
// (specs/137-mcp-upstream, "Catalog source", "Reads and writes" and
// "Untrusted text and schemas"). It reads a local file and makes no request.
// Everything in a definition was written by someone else and is read by a
// model, so each one is checked here before it is an operation.
import { Ajv2020 } from "ajv/dist/2020.js";
import { CatalogError } from "../catalog/index.js";
import type { OperationPolicy } from "../config/index.js";
import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  readBoundedBytes,
} from "../openapi/parse.js";
import {
  hasUnsafeNameChars,
  MAX_DESCRIPTION_LENGTH,
  MAX_SUMMARY_LENGTH,
  quote,
  sanitizeLine,
  sanitizeText,
} from "../openapi/sanitize.js";
import { sha256Hex } from "../openapi/source.js";
import {
  OpenApiLoadError,
  type ApiDescription,
  type ApiDescriptionSource,
  type LoadWarning,
  type McpInputSchema,
  type McpOperation,
} from "../openapi/types.js";
import {
  canonicalJson,
  definitionFingerprint,
  fieldFingerprint,
  parseSnapshot,
  type Snapshot,
} from "./snapshot.js";
import { DEFINITION_FIELDS, type UpstreamToolDefinition } from "./types.js";

/** Longest tool name: the limit of the MCP specification. */
export const MAX_TOOL_NAME_LENGTH = 128;
/** Largest input schema, as canonical JSON. */
export const MAX_INPUT_SCHEMA_BYTES = 256 * 1024;
/** Deepest input schema. */
export const MAX_INPUT_SCHEMA_DEPTH = 64;

/** A definition no operation can be made from, and the rule it breaks. */
export interface UnusableTool {
  readonly name: string;
  readonly rule: string;
}

/** What a snapshot gives: its operations, and the tools that cannot be listed. */
export interface SnapshotOperations {
  /** Sorted by name. */
  readonly operations: readonly McpOperation[];
  readonly unusable: readonly UnusableTool[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Keywords whose value is data, not a schema: nothing in them is text for a model to clean. */
const DATA_KEYWORDS = new Set(["const", "default", "enum", "examples"]);
/** Keywords whose value maps names to schemas: the names are not keywords. */
const SCHEMA_MAPS = new Set([
  "$defs",
  "definitions",
  "dependentSchemas",
  "patternProperties",
  "properties",
]);
/** Keywords that point at another schema. Nothing is fetched to follow one. */
const REFERENCES = ["$ref", "$dynamicRef", "$recursiveRef"];

/**
 * A copy of a schema with every `title` and `description` cleaned, or the
 * rule it breaks. Members are defined, not assigned, so that a property
 * named `__proto__` stays a property.
 */
function cleanSchema(
  schema: unknown,
  depth: number,
): { readonly value: unknown } | { readonly rule: string } {
  if (depth > MAX_INPUT_SCHEMA_DEPTH)
    return {
      rule: `its input schema is nested more than ${MAX_INPUT_SCHEMA_DEPTH} levels deep`,
    };
  if (Array.isArray(schema)) {
    const out: unknown[] = [];
    for (const item of schema) {
      const cleaned = cleanSchema(item, depth + 1);
      if ("rule" in cleaned) return cleaned;
      out.push(cleaned.value);
    }
    return { value: out };
  }
  if (!isObject(schema)) return { value: schema };
  const out: Record<string, unknown> = {};
  const define = (key: string, value: unknown) =>
    Object.defineProperty(out, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  for (const [key, member] of Object.entries(schema)) {
    if (REFERENCES.includes(key)) {
      if (typeof member !== "string" || !member.startsWith("#"))
        return {
          rule: `its input schema has a ${key} that does not begin with "#": nothing is fetched to read a schema`,
        };
      define(key, member);
    } else if (key === "title" || key === "description") {
      if (typeof member !== "string") {
        define(key, member);
        continue;
      }
      const text =
        key === "title"
          ? sanitizeLine(member, MAX_SUMMARY_LENGTH)
          : sanitizeText(member, MAX_DESCRIPTION_LENGTH);
      if (text !== undefined) define(key, text);
    } else if (DATA_KEYWORDS.has(key)) {
      define(key, member);
    } else if (SCHEMA_MAPS.has(key) && isObject(member)) {
      const map: Record<string, unknown> = {};
      for (const [name, sub] of Object.entries(member)) {
        const cleaned = cleanSchema(sub, depth + 2);
        if ("rule" in cleaned) return cleaned;
        Object.defineProperty(map, name, {
          value: cleaned.value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      define(key, map);
    } else {
      const cleaned = cleanSchema(member, depth + 1);
      if ("rule" in cleaned) return cleaned;
      define(key, cleaned.value);
    }
  }
  return { value: out };
}

// The validator arguments are checked with (src/executor/arguments.ts),
// with the same settings. It is given no way to load a schema, so a
// reference it cannot resolve in the schema itself fails the compilation.
let compiler: Ajv2020 | undefined;

function compiles(schema: unknown): boolean {
  compiler ??= new Ajv2020({
    strict: false,
    allErrors: true,
    validateFormats: false,
    addUsedSchema: false,
    logger: false,
  });
  try {
    compiler.compile(schema as object);
    return true;
  } catch {
    return false;
  } finally {
    // Nothing of one definition is kept for the next.
    compiler.removeSchema();
  }
}

/**
 * The schema as the validator is given it: without `$schema`. Servers
 * commonly name an older draft there, which the validator would look for
 * and not find. Every schema is read as JSON Schema 2020-12.
 */
export function withoutDialect(schema: unknown): unknown {
  if (!isObject(schema) || !Object.hasOwn(schema, "$schema")) return schema;
  return Object.fromEntries(
    Object.entries(schema).filter(([key]) => key !== "$schema"),
  );
}

/** The input schema as a client is given it, or the rule it breaks. */
function inputSchemaOf(
  definition: UpstreamToolDefinition,
): { readonly value: McpInputSchema } | { readonly rule: string } {
  const schema = definition.inputSchema;
  if (!isObject(schema) || schema["type"] !== "object")
    return { rule: "its input schema is not an object schema" };
  let size: number;
  try {
    size = Buffer.byteLength(canonicalJson(schema), "utf8");
  } catch {
    return {
      rule: `its input schema is nested more than ${MAX_INPUT_SCHEMA_DEPTH} levels deep`,
    };
  }
  if (size > MAX_INPUT_SCHEMA_BYTES)
    return {
      rule: `its input schema is ${size} bytes; the limit is ${MAX_INPUT_SCHEMA_BYTES}`,
    };
  const cleaned = cleanSchema(schema, 0);
  if ("rule" in cleaned) return cleaned;
  if (!compiles(withoutDialect(cleaned.value)))
    return { rule: "its input schema is not valid JSON Schema 2020-12" };
  return { value: cleaned.value as McpInputSchema };
}

/**
 * The operation of one definition, for the entry that lists it (or none),
 * or the rule that keeps it from being listed.
 *
 * Whether it is a write is the operator's to say: only `access: read` in
 * its entry makes it a read. What the definition says of itself
 * (`readOnlyHint`) is a hint and decides nothing.
 */
export function operationOf(
  definition: UpstreamToolDefinition,
  entry: Pick<OperationPolicy, "access"> | undefined,
): { readonly operation: McpOperation } | { readonly rule: string } {
  const { name } = definition;
  if (name === "") return { rule: "its name is empty" };
  if (Array.from(name).length > MAX_TOOL_NAME_LENGTH)
    return {
      rule: `its name is longer than ${MAX_TOOL_NAME_LENGTH} characters`,
    };
  if (hasUnsafeNameChars(name))
    return {
      rule: "its name contains a control, bidi, zero-width or tag character",
    };
  const execution = definition.execution;
  if (isObject(execution) && execution["taskSupport"] === "required")
    return { rule: "it can only be run as a task, and tasks are not proxied" };
  const schema = inputSchemaOf(definition);
  if ("rule" in schema) return schema;
  const annotations = isObject(definition.annotations)
    ? definition.annotations
    : {};
  const title =
    typeof definition.title === "string"
      ? definition.title
      : typeof annotations["title"] === "string"
        ? annotations["title"]
        : undefined;
  return {
    operation: {
      kind: "mcp",
      operationId: name,
      ...(title !== undefined && { title }),
      ...(typeof definition.description === "string" && {
        description: definition.description,
      }),
      inputSchema: schema.value,
      // Read by `validate` only, to check response paths. Never given to a
      // client.
      ...(isObject(definition.outputSchema) && {
        outputSchema: definition.outputSchema,
      }),
      isWrite: entry?.access !== "read",
      ...(annotations["destructiveHint"] === false && { destructive: false }),
      ...(annotations["idempotentHint"] === true && { idempotent: true }),
      // Of the definition as it is in the snapshot, before any cleaning: a
      // call compares it with what the upstream lists then.
      pinned: {
        fingerprint: definitionFingerprint(definition),
        fields: Object.fromEntries(
          DEFINITION_FIELDS.map((field) => [
            field,
            fieldFingerprint(definition, field),
          ]),
        ),
      },
    },
  };
}

/** True when the definition itself says the tool only reads. A hint. */
export function saysReadOnly(definition: UpstreamToolDefinition): boolean {
  const annotations = definition.annotations;
  return isObject(annotations) && annotations["readOnlyHint"] === true;
}

/** True when the definition itself says the tool may destroy something. A hint. */
export function saysDestructive(definition: UpstreamToolDefinition): boolean {
  const annotations = definition.annotations;
  return isObject(annotations) && annotations["destructiveHint"] === true;
}

/** Every definition of a snapshot as an operation, or as a tool that cannot be one. */
export function snapshotOperations(
  snapshot: Pick<Snapshot, "tools">,
  entries: ReadonlyMap<string, Pick<OperationPolicy, "access">> = new Map(),
): SnapshotOperations {
  const operations: McpOperation[] = [];
  const unusable: UnusableTool[] = [];
  for (const definition of snapshot.tools) {
    const made = operationOf(definition, entries.get(definition.name));
    if ("rule" in made)
      unusable.push({ name: definition.name, rule: made.rule });
    else operations.push(made.operation);
  }
  operations.sort((a, b) =>
    a.operationId < b.operationId ? -1 : a.operationId > b.operationId ? 1 : 0,
  );
  return { operations, unusable };
}

/** The description format of a snapshot, as shown to an operator. */
export const MCP_DESCRIPTION_FORMAT = "MCP tool list";

/**
 * The description a snapshot gives for a configuration's entries. A listed
 * tool that cannot be an operation is a `CatalogError` that names the tool
 * and the rule; one that is not listed is a warning.
 */
export function describeSnapshot(
  snapshot: Snapshot,
  entries: ReadonlyMap<string, Pick<OperationPolicy, "access">>,
): ApiDescription<McpOperation> {
  const { operations, unusable } = snapshotOperations(snapshot, entries);
  const listed = unusable.filter((tool) => entries.has(tool.name));
  if (listed.length > 0)
    throw new CatalogError(
      listed.map(
        (tool) => `the tool ${quote(tool.name)} cannot be listed: ${tool.rule}`,
      ),
    );
  const warnings: LoadWarning[] = unusable.map((tool) => ({
    code: "unusable-tool",
    message: `the tool ${quote(tool.name)} cannot be listed: ${tool.rule}`,
  }));
  for (const definition of snapshot.tools) {
    if (
      entries.get(definition.name)?.access === "read" &&
      saysDestructive(definition)
    )
      warnings.push({
        code: "read-marked-destructive",
        message: `the tool ${quote(definition.name)} has access: read, and its own definition says destructiveHint: true; check that it only reads`,
      });
  }
  return {
    format: MCP_DESCRIPTION_FORMAT,
    title:
      sanitizeLine(snapshot.server.name, MAX_SUMMARY_LENGTH) ?? "MCP server",
    version: sanitizeLine(snapshot.server.version, 64) ?? "",
    operations,
    warnings,
  };
}

/** True when two addresses are the same once written the same way. */
export function sameUrl(a: string, b: string): boolean {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
}

export interface McpSnapshotSourceOptions {
  /** `api.mcp.url`. A snapshot taken from another address is refused. */
  readonly url: string;
  /** The pin, `api.mcp.sha256`: the hash the file must have. */
  readonly expectedSha256: string;
  /** The allowlist: whether a tool is a read is read from its entry. */
  readonly operations: ReadonlyMap<string, Pick<OperationPolicy, "access">>;
  /** Reject a snapshot larger than this. Defaults to 5 MiB. */
  readonly maxBytes?: number;
}

/** Read and check the bytes of a snapshot file against its pin. */
export async function readPinnedSnapshot(
  path: string,
  options: Pick<
    McpSnapshotSourceOptions,
    "url" | "expectedSha256" | "maxBytes"
  >,
): Promise<Snapshot> {
  let bytes: Uint8Array;
  try {
    bytes = await readBoundedBytes(
      path,
      options.maxBytes ?? DEFAULT_MAX_DOCUMENT_BYTES,
    );
  } catch (error) {
    if (!(error instanceof OpenApiLoadError)) throw error;
    // The reader's messages name the file it usually reads.
    throw new OpenApiLoadError(
      error.code,
      error.message.replace(
        "OpenAPI document",
        "snapshot of the MCP server's tools",
      ),
    );
  }
  const expected = options.expectedSha256.toLowerCase();
  const actual = sha256Hex(bytes);
  if (actual !== expected)
    throw new OpenApiLoadError(
      "hash-mismatch",
      `${path} does not match api.mcp.sha256: expected ${expected}, actual ${actual}. ` +
        "The file changed since it was pinned. Run 'instant-mcp refresh' to see what the MCP server lists now, and 'instant-mcp refresh --write' to pin it.",
    );
  const snapshot = parseSnapshot(bytes);
  // A pin says what one server listed. It says nothing of another.
  if (!sameUrl(snapshot.url, options.url))
    throw new OpenApiLoadError(
      "invalid-document",
      `${path} was written for another address than api.mcp.url. Run 'instant-mcp refresh --write' to pin what this MCP server lists.`,
    );
  return snapshot;
}

/**
 * Gives the operations of an MCP upstream from its snapshot on disk. No
 * request is made: `validate`, and the start of `serve`, stay offline.
 */
export class McpSnapshotSource implements ApiDescriptionSource {
  constructor(
    private readonly path: string,
    private readonly options: McpSnapshotSourceOptions,
  ) {}

  async load(): Promise<ApiDescription<McpOperation>> {
    const snapshot = await readPinnedSnapshot(this.path, this.options);
    return describeSnapshot(snapshot, this.options.operations);
  }
}
