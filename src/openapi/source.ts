import {
  normalizeOpenApiDocument,
  type NormalizeOptions,
} from "./normalize.js";
import {
  DEFAULT_MAX_DOCUMENT_BYTES,
  formatForPath,
  parseDocumentText,
  readBoundedFile,
} from "./parse.js";
import type { ApiDescription, ApiDescriptionSource } from "./types.js";

export interface OpenApiFileSourceOptions extends NormalizeOptions {
  /** Reject documents larger than this. Defaults to 5 MiB. */
  readonly maxBytes?: number;
}

/** Loads an OpenAPI 3.0/3.1 document (JSON or YAML) from a local file. */
export class OpenApiFileSource implements ApiDescriptionSource {
  constructor(
    private readonly path: string,
    private readonly options: OpenApiFileSourceOptions = {},
  ) {}

  async load(): Promise<ApiDescription> {
    const text = await readBoundedFile(
      this.path,
      this.options.maxBytes ?? DEFAULT_MAX_DOCUMENT_BYTES,
    );
    const document = parseDocumentText(text, formatForPath(this.path));
    return normalizeOpenApiDocument(document, this.options);
  }
}
