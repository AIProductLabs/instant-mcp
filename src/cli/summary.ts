import type { ToolCatalog } from "../catalog/index.js";
import type { ApiDescription } from "../openapi/index.js";

export interface SummaryInput {
  /** Absolute path of the configuration file. */
  readonly source: string;
  readonly description: ApiDescription;
  readonly baseUrl: string;
  readonly catalog: ToolCatalog;
}

/** What `validate` prints for a configuration that loads; `init` prints the same. */
export function summaryLines(input: SummaryInput): string[] {
  const { description, catalog } = input;
  const lines = [
    `Configuration: ${input.source}`,
    `API: ${description.title} ${description.version}`,
    `Upstream: ${input.baseUrl}`,
    "",
    `Tools (${catalog.tools.length}):`,
  ];
  const width = Math.max(0, ...catalog.tools.map((t) => t.name.length));
  for (const tool of catalog.tools) {
    const { method, pathTemplate, isWrite } = tool.operation;
    lines.push(
      `  ${tool.name.padEnd(width)}  ${isWrite ? "write" : "read "}  ${method} ${pathTemplate}`,
    );
  }
  const excluded = catalog.excluded;
  if (excluded.length > 0) {
    lines.push("", `Not exposed (${excluded.length}):`);
    for (const e of excluded) {
      lines.push(
        e.reason === "write-not-allowed"
          ? `  ${e.operationId}: write operation; set allowWrite: true to expose it`
          : `  ${e.operationId}: ${e.reason}`,
      );
    }
  }
  return lines;
}
