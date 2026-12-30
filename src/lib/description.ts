// Library entry: API descriptions (see docs/library.md). One function reads
// an OpenAPI 3.0, 3.1 or 3.2 or Swagger 2.0 document from a file, a URL or a string,
// under the limits and network rules the CLI applies.
import { resolve } from "node:path";
import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  DEFAULT_TIMEOUT_MS,
  MAX_DOCUMENT_BYTES_LIMIT,
  WSS_USERNAME_CREDENTIALS,
} from "../config/index.js";
import type { RuntimeConfig } from "../config/index.js";
import { savedDescriptionBytes } from "../discovery/index.js";
import { downloadDescription } from "../fetch/index.js";
import {
  formatForPath,
  loadOpenApiBytes,
  OpenApiLoadError,
  readBoundedBytes,
  sha256Hex,
  type ApiDescription,
  type DocumentFormat,
  type GraphqlOperation,
  type McpOperation,
  type Operation,
  type SoapOperation,
} from "../openapi/index.js";

/** Tells a URL from a local path, as the CLI does. */
const URL_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

/** The text of a description that is neither a file nor at a URL. */
export interface DescriptionText {
  readonly text: string;
  /** Default: `json` when the text starts with `{`, otherwise `yaml`. */
  readonly format?: "json" | "yaml";
}

/**
 * Where a description is read from: the path of a local file, an `https:`
 * URL (as a string or a `URL`), or the document's text.
 */
export type DescriptionSource = string | URL | DescriptionText;

export interface LoadApiDescriptionOptions {
  /**
   * The largest document accepted, in bytes. Default 5 MiB, at most 64 MiB.
   * A download stops once it is longer.
   */
  readonly maxDocumentBytes?: number;
  /**
   * For a URL: allow plain `http:` and a private, loopback, link-local or
   * reserved address. Default false. Redirects are checked the same way.
   */
  readonly allowPrivateNetwork?: boolean;
  /** For a URL: the time for the whole download, redirects included. Default 30 seconds. */
  readonly timeoutMs?: number;
  /**
   * The lower-case hex SHA-256 the document's bytes must have, as
   * `api.source.sha256` pins it. Default: not checked.
   */
  readonly sha256?: string;
  /** A relative file path is resolved from here. Default: the working directory. */
  readonly cwd?: string;
}

// The descriptions this module returned. What the catalog is built from is
// untrusted input that must have been validated (constitution, principle
// II), so the functions that take a description accept these only.
const loaded = new WeakSet<ApiDescription<Operation>>();

/**
 * Throws unless `description` came from {@link loadApiDescription},
 * {@link loadToolSnapshot}, {@link loadGraphqlOperations},
 * {@link loadSoapOperations} or
 * {@link loadDescribedOperations}.
 */
export function assertLoaded(description: ApiDescription<Operation>): void {
  if (!loaded.has(description))
    throw new TypeError(
      "the description must be the object loadApiDescription, loadToolSnapshot, loadGraphqlOperations, loadSoapOperations or loadDescribedOperations returned: " +
        "a description is validated when it is loaded, and a copy or a hand-made one was not",
    );
}

/** Mark a description this package loaded and validated itself. */
export function markLoaded<D extends ApiDescription<Operation>>(
  description: D,
): D {
  loaded.add(description);
  return description;
}

/**
 * For a configuration with `api.mcp`: read the snapshot of the MCP server's
 * tool definitions and return its tools as operations, with the warnings
 * about what cannot be listed. Nothing is requested: the snapshot is the
 * local file `api.mcp.tools` names, and it must have the hash
 * `api.mcp.sha256` pins. It is untrusted every time it is read, and every
 * definition in it is checked.
 *
 * Whether a tool is a read comes from the configuration: only an entry with
 * `access: read` makes one.
 *
 * Rejects with `OpenApiLoadError` when the file cannot be read, has another
 * hash or is not a snapshot; with `CatalogError` when the configuration
 * lists a tool that cannot be one; and with a `TypeError` for a
 * configuration without `api.mcp`.
 */
export async function loadToolSnapshot(
  config: RuntimeConfig,
): Promise<ApiDescription<McpOperation>> {
  const { api } = config;
  if (api.mcp === undefined)
    throw new TypeError(
      "the configuration has no api.mcp: its description is an OpenAPI document, which loadApiDescription reads",
    );
  // Loaded here, so that a program that never names an MCP server does not
  // load the code for one.
  const { McpSnapshotSource } = await import("../mcp-upstream/source.js");
  const description = await new McpSnapshotSource(api.mcp.tools, {
    url: api.mcp.url,
    expectedSha256: api.mcp.sha256,
    operations: config.operations,
    ...(api.maxDocumentBytes !== undefined && {
      maxBytes: api.maxDocumentBytes,
    }),
  }).load();
  return markLoaded(description);
}

/**
 * For a configuration with `api.graphql`: read the schema snapshot and the
 * document of operations, validate each operation against the snapshot, and
 * return them as operations, with the warnings about those that cannot be
 * listed. Nothing is requested: both are the local files the configuration
 * names, and the snapshot must have the hash `api.graphql.sha256` pins.
 *
 * A mutation is a write, and a query is one when its entry says
 * `access: write`.
 *
 * Rejects with `OpenApiLoadError` when a file cannot be read, the snapshot
 * has another hash or is not a schema, or the document cannot be used; with
 * `CatalogError` when the configuration lists an operation that cannot be
 * one, or a mutation with `access: read`; and with a `TypeError` for a
 * configuration without `api.graphql`.
 */
export async function loadGraphqlOperations(
  config: RuntimeConfig,
): Promise<ApiDescription<GraphqlOperation>> {
  const { api } = config;
  if (api.graphql === undefined)
    throw new TypeError(
      "the configuration has no api.graphql: loadApiDescription or loadToolSnapshot reads its description",
    );
  // Loaded here, so that a program that never names a GraphQL endpoint
  // does not load the GraphQL library.
  const { GraphqlSource } = await import("../graphql/source.js");
  const description = await new GraphqlSource(api.graphql, {
    operations: config.operations,
    ...(api.maxDocumentBytes !== undefined && {
      maxBytes: api.maxDocumentBytes,
    }),
  }).load();
  return markLoaded(description);
}

/**
 * For a configuration with `api.soap`: read the snapshot of the service's
 * WSDL and return the operations of its port, with the warnings about what
 * is left out and what cannot be listed. Nothing is requested: the snapshot
 * is a local file, and it must have the hash `api.soap.sha256` pins.
 *
 * An operation is a write unless its entry says `access: read`.
 *
 * Rejects with `OpenApiLoadError` when the file cannot be read, has another
 * hash or is not a WSDL that can be used; with `CatalogError` when the
 * configuration lists an operation that cannot be used; and with a
 * `TypeError` for a configuration without `api.soap`.
 */
export async function loadSoapOperations(
  config: RuntimeConfig,
): Promise<ApiDescription<SoapOperation>> {
  const { api } = config;
  if (api.soap === undefined)
    throw new TypeError(
      "the configuration has no api.soap: another function reads its description",
    );
  // Loaded here, so that a program that never names a SOAP service does not
  // load the XML parser.
  const { SoapSource } = await import("../soap/source.js");
  const description = await new SoapSource(api.soap, {
    operations: config.operations,
    usernameToken: config.credentials?.type === WSS_USERNAME_CREDENTIALS,
    ...(api.maxDocumentBytes !== undefined && {
      maxBytes: api.maxDocumentBytes,
    }),
  }).load();
  return markLoaded(description);
}

/**
 * For a configuration whose operations each have a `request`: return those
 * calls as operations. No file is read and nothing is requested: the calls
 * are in the configuration.
 *
 * Rejects with `CatalogError` when a call cannot be one, which `loadConfig`
 * and `validateConfig` have already checked, and with a `TypeError` for any
 * other configuration.
 */
export async function loadDescribedOperations(
  config: RuntimeConfig,
): Promise<ApiDescription> {
  const { api } = config;
  if (
    api.mcp !== undefined ||
    api.graphql !== undefined ||
    api.soap !== undefined ||
    api.openapi !== undefined
  )
    throw new TypeError(
      "the operations of the configuration have no request: loadApiDescription, loadToolSnapshot, loadGraphqlOperations or loadSoapOperations reads its description",
    );
  const { DescribedSource } = await import("../described/source.js");
  return markLoaded(await new DescribedSource({ ...config, api }).load());
}

function sniff(bytes: Uint8Array): DocumentFormat {
  // YAML is a superset of JSON, so this only picks the parser whose
  // messages fit the document.
  for (const byte of bytes) {
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d)
      continue;
    return byte === 0x7b ? "json" : "yaml";
  }
  return "yaml";
}

/**
 * Load an OpenAPI 3.0, 3.1 or 3.2 or Swagger 2.0 document and return its operations
 * and the warnings about what was left out. The document is untrusted: it is
 * read up to a size limit, parsed under the loader's limits, and every text
 * taken from it is cleaned. A URL is downloaded without credentials, and a
 * private address is refused unless `allowPrivateNetwork` is set.
 *
 * Rejects with `OpenApiLoadError` when the document cannot be read or is not
 * a description, and with `DescriptionFetchError` when a download fails.
 * Both carry a `code`.
 */
export async function loadApiDescription(
  source: DescriptionSource,
  options: LoadApiDescriptionOptions = {},
): Promise<ApiDescription> {
  const maxBytes = options.maxDocumentBytes ?? DEFAULT_MAX_DOCUMENT_BYTES;
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > MAX_DOCUMENT_BYTES_LIMIT
  )
    throw new RangeError(
      `maxDocumentBytes must be an integer from 1 to ${MAX_DOCUMENT_BYTES_LIMIT}`,
    );

  let bytes: Uint8Array;
  let format: DocumentFormat;
  let what: string;
  if (
    source instanceof URL ||
    (typeof source === "string" && URL_SCHEME.test(source))
  ) {
    const { bytes: body, finalUrl } = await downloadDescription(
      String(source),
      {
        maxBytes,
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        allowPrivateNetwork: options.allowPrivateNetwork ?? false,
      },
    );
    // A Discovery document in canonical form, as `fetch` saves it, so that
    // a pin taken from `fetch` holds here too.
    bytes = savedDescriptionBytes(body);
    format = sniff(bytes);
    // Without the query string, which may carry a token.
    what = `${finalUrl.origin}${finalUrl.pathname}`;
  } else if (typeof source === "string") {
    const path = resolve(options.cwd ?? process.cwd(), source);
    bytes = await readBoundedBytes(path, maxBytes);
    format = formatForPath(path);
    what = path;
  } else if (
    typeof source === "object" &&
    source !== null &&
    typeof source.text === "string"
  ) {
    bytes = new TextEncoder().encode(source.text);
    if (bytes.byteLength > maxBytes)
      throw new OpenApiLoadError(
        "too-large",
        `OpenAPI document is ${bytes.byteLength} bytes; the limit is ${maxBytes}`,
      );
    format = source.format ?? sniff(bytes);
    what = "the document";
  } else {
    throw new TypeError(
      "the source must be a file path, a URL, or an object with the document's text",
    );
  }

  const expected = options.sha256?.toLowerCase();
  if (expected !== undefined) {
    const actual = sha256Hex(bytes);
    if (actual !== expected)
      throw new OpenApiLoadError(
        "hash-mismatch",
        `${what} does not match the expected SHA-256: expected ${expected}, actual ${actual}`,
      );
  }
  return markLoaded(loadOpenApiBytes(bytes, format));
}
