import { isScalar, parseDocument } from "yaml";

/**
 * Return the text of a configuration file with `api.source.sha256` set to
 * `sha256`. YAML comments and key order are kept; JSON is re-serialized with
 * two-space indentation. Throws a plain Error when the text cannot be edited.
 */
export function setSourceSha256(
  text: string,
  format: "json" | "yaml",
  sha256: string,
): string {
  if (format === "json") {
    const doc = JSON.parse(text) as unknown;
    const api = isObject(doc) ? doc["api"] : undefined;
    const source = isObject(api) ? api["source"] : undefined;
    if (!isObject(source)) throw new Error("api.source is not a mapping");
    source["sha256"] = sha256;
    return `${JSON.stringify(doc, null, 2)}\n`;
  }
  const doc = parseDocument(text, { prettyErrors: false });
  if (doc.errors.length > 0) throw new Error("the file is not valid YAML");
  if (!doc.hasIn(["api", "source", "url"]))
    throw new Error("api.source is not a mapping");
  doc.setIn(["api", "source", "sha256"], sha256);
  // lineWidth 0: never re-fold the operator's long lines.
  return doc.toString({ lineWidth: 0 });
}

/**
 * The same for `api.mcp.sha256`, the pin of the snapshot of an MCP server's
 * tool definitions.
 */
export function setMcpSha256(
  text: string,
  format: "json" | "yaml",
  sha256: string,
): string {
  return setUpstreamSha256(text, format, sha256, "mcp", "url");
}

/** The same for `api.graphql.sha256`, the pin of a GraphQL schema snapshot. */
export function setGraphqlSha256(
  text: string,
  format: "json" | "yaml",
  sha256: string,
): string {
  return setUpstreamSha256(text, format, sha256, "graphql", "url");
}

/** The same for `api.soap.sha256`, the pin of the snapshot of a WSDL. */
export function setSoapSha256(
  text: string,
  format: "json" | "yaml",
  sha256: string,
): string {
  return setUpstreamSha256(text, format, sha256, "soap", "url");
}

function setUpstreamSha256(
  text: string,
  format: "json" | "yaml",
  sha256: string,
  section: "mcp" | "graphql" | "soap",
  required: string,
): string {
  if (format === "json") {
    const doc = JSON.parse(text) as unknown;
    const api = isObject(doc) ? doc["api"] : undefined;
    const upstream = isObject(api) ? api[section] : undefined;
    if (!isObject(upstream)) throw new Error(`api.${section} is not a mapping`);
    upstream["sha256"] = sha256;
    return `${JSON.stringify(doc, null, 2)}\n`;
  }
  const doc = parseDocument(text, { prettyErrors: false });
  if (doc.errors.length > 0) throw new Error("the file is not valid YAML");
  if (!doc.hasIn(["api", section, required]))
    throw new Error(`api.${section} is not a mapping`);
  // The hash that is there is replaced where it stands, so that not one
  // other character of the file changes: every entry init wrote as a
  // comment stays as it was.
  const node = doc.getIn(["api", section, "sha256"], true);
  if (isScalar(node) && node.range != null) {
    const [start, end] = node.range;
    // A hash with no letter but "e" would read as a number.
    const written = /[a-df]/.test(sha256) ? sha256 : JSON.stringify(sha256);
    return text.slice(0, start) + written + text.slice(end);
  }
  doc.setIn(["api", section, "sha256"], sha256);
  return doc.toString({ lineWidth: 0 });
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
