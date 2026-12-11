// The snapshot of an MCP server's tool definitions (specs/137-mcp-upstream,
// "Pinning", and specs/178-mcp-snapshot-config). It is to an MCP upstream
// what the OpenAPI document is to an API: a local file, pinned by its
// SHA-256, from which the catalog is built without a request.
import { createHash } from "node:crypto";
import { OpenApiLoadError } from "../openapi/types.js";
import { quote } from "../openapi/sanitize.js";
import {
  DEFINITION_FIELDS,
  MAX_LIST_TOOLS,
  type UpstreamToolDefinition,
  type UpstreamToolList,
} from "./types.js";

/** The `format` member of a snapshot file. */
export const SNAPSHOT_FORMAT = "instant-mcp/mcp-tools/1";

/** How deep a snapshot's JSON may nest. Deeper is refused, not followed. */
export const MAX_SNAPSHOT_DEPTH = 96;

/** A snapshot, as it is in the file. Every text in it is untrusted. */
export interface Snapshot {
  readonly format: typeof SNAPSHOT_FORMAT;
  /** The address the definitions were fetched from. */
  readonly url: string;
  readonly protocolVersion: string;
  readonly server: { readonly name: string; readonly version: string };
  /** Sorted by name; each name once. */
  readonly tools: readonly UpstreamToolDefinition[];
}

/** One of the seven fields of a definition. */
export type DefinitionField = (typeof DEFINITION_FIELDS)[number];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** By code unit, so that the order does not depend on a locale. */
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * A JSON value with the members of every object in the order of their
 * names. Two values that differ only in the order of members give the same
 * result. Deeper than `maxDepth` it throws a `RangeError`.
 */
function sorted(value: unknown, depth: number): unknown {
  if (depth > MAX_SNAPSHOT_DEPTH)
    throw new RangeError("the value is nested too deeply");
  if (Array.isArray(value)) return value.map((item) => sorted(item, depth + 1));
  if (!isObject(value)) return value;
  // A null prototype: a member named "__proto__" is a member like any other.
  const out = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(value).sort(byText)) {
    const member = value[key];
    // What JSON does not write is not there.
    if (member !== undefined) out[key] = sorted(member, depth + 1);
  }
  return out;
}

/**
 * The canonical JSON of a value: members sorted by name at every level, no
 * white space. The same value always gives the same text.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sorted(value, 0));
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** The seven fields of a definition, and nothing else it may carry. */
export function definitionFields(
  definition: UpstreamToolDefinition,
): UpstreamToolDefinition {
  const out: Record<string, unknown> = {};
  for (const field of DEFINITION_FIELDS) {
    const value = (definition as unknown as Record<string, unknown>)[field];
    if (value !== undefined) out[field] = value;
  }
  return out as unknown as UpstreamToolDefinition;
}

/**
 * The fingerprint of a definition: the SHA-256 of the canonical JSON of its
 * seven fields, as they were received. The annotations are among them: the
 * upstream cannot change what it says of a tool without changing this.
 */
export function definitionFingerprint(
  definition: UpstreamToolDefinition,
): string {
  return sha256(canonicalJson(definitionFields(definition)));
}

/** The fingerprint of one field of a definition; an absent field has one too. */
export function fieldFingerprint(
  definition: UpstreamToolDefinition,
  field: DefinitionField,
): string {
  const value = (definition as unknown as Record<string, unknown>)[field];
  return sha256(value === undefined ? "" : `=${canonicalJson(value)}`);
}

/**
 * The snapshot of a tool list, for one address: the seven fields of each
 * definition, sorted by name. Throws a `RangeError` for a definition that is
 * nested too deeply to write.
 */
export function snapshotOf(url: string, list: UpstreamToolList): Snapshot {
  return {
    format: SNAPSHOT_FORMAT,
    url,
    protocolVersion: list.protocolVersion,
    server: { name: list.server.name, version: list.server.version },
    tools: list.tools
      .map(definitionFields)
      .sort((a, b) => byText(a.name, b.name)),
  };
}

/**
 * The bytes of a snapshot file: JSON with sorted members, indented, ending
 * with a line feed. The same list always gives the same bytes, and so the
 * same pin.
 */
export function renderSnapshot(snapshot: Snapshot): Uint8Array {
  // The top level is written in its own order, for a person who opens it.
  const document = {
    format: snapshot.format,
    url: snapshot.url,
    protocolVersion: snapshot.protocolVersion,
    server: sorted(snapshot.server, 0),
    tools: snapshot.tools.map((tool) => sorted(tool, 1)),
  };
  return new TextEncoder().encode(`${JSON.stringify(document, null, 2)}\n`);
}

const invalid = (message: string) =>
  new OpenApiLoadError("invalid-document", message);

/**
 * Read the bytes of a snapshot file. The file is untrusted every time it is
 * read: this checks its shape and nothing more. What a definition says is
 * checked where it becomes an operation. Throws `OpenApiLoadError`.
 */
export function parseSnapshot(bytes: Uint8Array): Snapshot {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new OpenApiLoadError("parse-error", "the snapshot is not UTF-8 text");
  }
  let document: unknown;
  try {
    document = JSON.parse(text) as unknown;
  } catch {
    throw new OpenApiLoadError("parse-error", "the snapshot is not valid JSON");
  }
  if (!isObject(document)) throw invalid("the snapshot is not a JSON object");
  const format = document["format"];
  if (format !== SNAPSHOT_FORMAT)
    throw new OpenApiLoadError(
      "unsupported-version",
      `the snapshot's format is ${quote(format)}; this version reads ${quote(SNAPSHOT_FORMAT)}`,
    );
  const known = ["format", "url", "protocolVersion", "server", "tools"];
  const extra = Object.keys(document).find((key) => !known.includes(key));
  if (extra !== undefined)
    throw invalid(`the snapshot has an unknown member ${quote(extra)}`);
  const { url, protocolVersion, server, tools } = document;
  if (typeof url !== "string")
    throw invalid("the snapshot's url is not a string");
  if (typeof protocolVersion !== "string")
    throw invalid("the snapshot's protocolVersion is not a string");
  if (
    !isObject(server) ||
    typeof server["name"] !== "string" ||
    typeof server["version"] !== "string"
  )
    throw invalid("the snapshot's server is not a name and a version");
  if (!Array.isArray(tools))
    throw invalid("the snapshot's tools is not a list");
  if (tools.length > MAX_LIST_TOOLS)
    throw new OpenApiLoadError(
      "limit-exceeded",
      `the snapshot has ${tools.length} tools; the limit is ${MAX_LIST_TOOLS}`,
    );
  const names = new Set<string>();
  const definitions = tools.map((tool: unknown, index) => {
    if (!isObject(tool) || typeof tool["name"] !== "string")
      throw invalid(`tool ${index} of the snapshot has no name`);
    const name = tool["name"];
    if (names.has(name))
      throw invalid(`the snapshot has the tool ${quote(name)} twice`);
    names.add(name);
    const other = Object.keys(tool).find(
      (key) => !(DEFINITION_FIELDS as readonly string[]).includes(key),
    );
    if (other !== undefined)
      throw invalid(
        `the tool ${quote(name)} of the snapshot has an unknown member ${quote(other)}`,
      );
    return tool as unknown as UpstreamToolDefinition;
  });
  try {
    sorted(definitions, 0);
  } catch {
    throw new OpenApiLoadError(
      "limit-exceeded",
      "the snapshot is nested too deeply",
    );
  }
  return {
    format: SNAPSHOT_FORMAT,
    url,
    protocolVersion,
    server: { name: server["name"], version: server["version"] },
    tools: definitions,
  };
}
