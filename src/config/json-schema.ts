// The JSON Schema for a version 1 configuration file, generated from the Zod
// definitions the loader validates with (schema.ts). The copy committed in
// schema/ is this module's output; test/config-json-schema.test.ts fails when
// the two differ, and `npm run schema` writes it again.
import { z } from "zod";
import { CONFIG_VERSION, configDocumentSchema } from "./schema.js";

/** File name of the schema, under `schema/` in the repository and the package. */
export const CONFIG_SCHEMA_FILE = `instant-mcp.v${CONFIG_VERSION}.schema.json`;

const RAW_ROOT = "https://raw.githubusercontent.com/AIProductLabs/instant-mcp";

/** Where the schema is served for a git ref: a release tag (`v1.2.3`) or `main`. */
export function configSchemaUrl(ref: string): string {
  return `${RAW_ROOT}/${ref}/schema/${CONFIG_SCHEMA_FILE}`;
}

/** The comment line that points an editor's YAML language server at the schema. */
export function yamlSchemaComment(url: string): string {
  return `# yaml-language-server: $schema=${url}`;
}

/**
 * The schema of the document as it is written (before defaults and
 * normalization). Draft-07 is the draft editors and the JSON Schema Store
 * support most widely.
 */
export function configJsonSchema(): Record<string, unknown> {
  const { $schema, ...rest } = z.toJSONSchema(configDocumentSchema, {
    io: "input",
    target: "draft-7",
    // A rule with no JSON Schema form must stop the generation, not be
    // dropped without notice.
    unrepresentable: "throw",
  });
  return {
    $schema,
    $id: configSchemaUrl("main"),
    title: `Instant MCP configuration (version ${CONFIG_VERSION})`,
    description:
      "Configuration file for instant-mcp (instant-mcp.yaml). The schema covers field names, types, and the rules JSON Schema can state. 'instant-mcp validate' is the full check: it also parses URLs and compares the allowlist with the OpenAPI document.",
    ...rest,
  };
}

/** The schema as the text of the committed file. */
export function renderConfigJsonSchema(): string {
  return `${JSON.stringify(configJsonSchema(), null, 2)}\n`;
}
