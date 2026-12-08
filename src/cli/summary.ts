import type { ToolCatalog } from "../catalog/index.js";
import type { ApiDescription } from "../openapi/index.js";
import type { ToolListSize } from "../transport/index.js";

export interface SummaryInput {
  /** Absolute path of the configuration file. */
  readonly source: string;
  readonly description: ApiDescription;
  readonly baseUrl: string;
  readonly catalog: ToolCatalog;
  /** Size of the catalog's tools, in the catalog's order. */
  readonly size: ToolListSize;
}

const TOKENS_HEADING = "approx. tokens";
const BYTES_HEADING = "bytes";

/** What `validate` prints for a configuration that loads; `init` prints the same. */
export function summaryLines(input: SummaryInput): string[] {
  const { description, catalog, size } = input;
  const lines = [
    `Configuration: ${input.source}`,
    `API: ${description.title} ${description.version}`,
    `Description format: ${description.format}`,
    `Upstream: ${input.baseUrl}`,
    "",
  ];
  const heading = `Tools (${catalog.tools.length}):`;
  const width = Math.max(0, ...catalog.tools.map((t) => t.name.length));
  const rows = catalog.tools.map((tool) => {
    const { method, pathTemplate, isWrite } = tool.operation;
    return `  ${tool.name.padEnd(width)}  ${isWrite ? "write" : "read "}  ${method} ${pathTemplate}`;
  });
  if (rows.length === 0) {
    lines.push(heading);
  } else {
    // The size columns are right-aligned after the longest row.
    const left = Math.max(heading.length, ...rows.map((row) => row.length));
    const bytesWidth = Math.max(
      BYTES_HEADING.length,
      String(size.bytes).length,
    );
    const sized = (text: string, bytes: string, tokens: string) =>
      `${text}  ${bytes.padStart(bytesWidth)}  ${tokens.padStart(TOKENS_HEADING.length)}`;
    lines.push(sized(heading.padEnd(left), BYTES_HEADING, TOKENS_HEADING));
    rows.forEach((row, index) => {
      const tool = size.tools[index];
      lines.push(
        sized(
          row.padEnd(left),
          String(tool?.bytes ?? ""),
          String(tool?.approxTokens ?? ""),
        ),
      );
    });
    lines.push(
      sized(
        "total".padStart(left),
        String(size.bytes),
        String(size.approxTokens),
      ),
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

/** What `validate --json` prints: the summary's content, as one object. */
export function summaryJson(
  input: SummaryInput,
  maxToolTokens: number,
): Record<string, unknown> {
  const { description, catalog, size } = input;
  return {
    configuration: input.source,
    api: {
      title: description.title,
      version: description.version,
      format: description.format,
    },
    upstream: input.baseUrl,
    tools: catalog.tools.map((tool, index) => ({
      name: tool.name,
      operationId: tool.operation.operationId,
      access: tool.operation.isWrite ? "write" : "read",
      method: tool.operation.method,
      path: tool.operation.pathTemplate,
      bytes: size.tools[index]?.bytes ?? 0,
      approxTokens: size.tools[index]?.approxTokens ?? 0,
    })),
    toolList: {
      bytes: size.bytes,
      approxTokens: size.approxTokens,
      maxToolTokens,
      overLimit: size.approxTokens > maxToolTokens,
    },
    notExposed: catalog.excluded.map((e) => ({
      operationId: e.operationId,
      reason: e.reason,
    })),
  };
}
