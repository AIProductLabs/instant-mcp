import { createHash } from "node:crypto";
import {
  normalizeOpenApiDocument,
  type NormalizeOptions,
} from "./normalize.js";
import {
  decodeDocument,
  DEFAULT_MAX_DOCUMENT_BYTES,
  formatForPath,
  parseDocumentText,
  readBoundedBytes,
  type DocumentFormat,
} from "./parse.js";
import {
  OpenApiLoadError,
  type ApiDescription,
  type ApiDescriptionSource,
} from "./types.js";

export interface OpenApiFileSourceOptions extends NormalizeOptions {
  /** Reject documents larger than this. Defaults to 5 MiB. */
  readonly maxBytes?: number;
  /**
   * Lower-case hex SHA-256 the file must have (`api.source.sha256`). The hash
   * is taken over the same bytes that are then parsed.
   */
  readonly expectedSha256?: string;
}

/** Lower-case hex SHA-256 of a document's bytes, as pinned in `api.source.sha256`. */
export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Decode, parse, and normalize a document held in memory. */
export function loadOpenApiBytes(
  bytes: Uint8Array,
  format: DocumentFormat,
  options: NormalizeOptions = {},
): ApiDescription {
  const document = parseDocumentText(decodeDocument(bytes), format);
  return normalizeOpenApiDocument(document, options);
}

/** Loads an OpenAPI 3.0, 3.1 or 3.2 or Swagger 2.0 document (JSON or YAML) from a local file. */
export class OpenApiFileSource implements ApiDescriptionSource {
  constructor(
    private readonly path: string,
    private readonly options: OpenApiFileSourceOptions = {},
  ) {}

  async load(): Promise<ApiDescription> {
    const bytes = await readBoundedBytes(
      this.path,
      this.options.maxBytes ?? DEFAULT_MAX_DOCUMENT_BYTES,
    );
    const expected = this.options.expectedSha256;
    if (expected !== undefined) {
      const actual = sha256Hex(bytes);
      if (actual !== expected.toLowerCase()) {
        throw new OpenApiLoadError(
          "hash-mismatch",
          `${this.path} does not match api.source.sha256: expected ${expected.toLowerCase()}, actual ${actual}. ` +
            "The file changed since it was pinned. Review it and update api.source.sha256, or run 'instant-mcp refresh'.",
        );
      }
    }
    return loadOpenApiBytes(bytes, formatForPath(this.path), this.options);
  }
}
