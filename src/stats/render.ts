import {
  listed,
  type NameCount,
  type OperationUsage,
  type UsageReport,
} from "./report.js";

/**
 * `toolErrors`: the log has a tool of an MCP server that reported a failure.
 * The column is left out of a report that has none, which is every report
 * on an API.
 */
function columns(toolErrors: boolean): string[] {
  return [
    "Operation",
    "Calls",
    "OK",
    "HTTP error",
    ...(toolErrors ? ["Tool error"] : []),
    "Invalid arguments",
    "Timeout",
    "Other error",
    "Median ms",
    "Median bytes",
  ];
}

function row(op: OperationUsage, toolErrors: boolean): string[] {
  return [
    op.operationId,
    `${op.calls}`,
    `${op.ok}`,
    `${op.errors.httpError}`,
    ...(toolErrors ? [`${op.errors.toolError}`] : []),
    `${op.errors.invalidArguments}`,
    `${op.errors.timeout}`,
    `${op.errors.other}`,
    op.medianDurationMs === undefined ? "-" : `${op.medianDurationMs}`,
    op.medianResponseBytes === undefined ? "-" : `${op.medianResponseBytes}`,
  ];
}

/** The name column to the left, the numbers to the right. */
function table(operations: readonly OperationUsage[]): string[] {
  const toolErrors = operations.some((op) => op.errors.toolError > 0);
  const head = columns(toolErrors);
  const rows = [head, ...operations.map((op) => row(op, toolErrors))];
  const widths = head.map((_, column) =>
    Math.max(...rows.map((cells) => (cells[column] ?? "").length)),
  );
  return rows.map((cells) =>
    cells
      .map((cell, column) =>
        column === 0
          ? cell.padEnd(widths[column] ?? 0)
          : cell.padStart(widths[column] ?? 0),
      )
      .join("  ")
      .trimEnd(),
  );
}

function counts(items: readonly NameCount[]): string {
  return listed(items.map((item) => `${item.name} (${item.calls})`));
}

function more(overflow: number): string {
  return overflow > 0 ? `, and ${overflow} call(s) to other names` : "";
}

/** The report as text. `config` and `logs` are the paths that were read. */
export function reportLines(
  report: UsageReport,
  config: string,
  logs: readonly string[],
): string[] {
  const allowlisted = report.operations.length + report.unused.length;
  const lines = [
    `Configuration: ${config} (${allowlisted} allowlisted operation(s))`,
    `Log: ${logs.join(", ")} (${report.log.lines} line(s), ${report.log.toolCalls} tool call(s))`,
    "",
  ];
  if (report.operations.length > 0) lines.push(...table(report.operations), "");
  else lines.push("No allowlisted operation was called.", "");

  // Only what an operator can act on: the codes behind "Other error".
  for (const op of [...report.operations, ...report.notInConfiguration]) {
    if (op.errors.other === 0) continue;
    const codes = Object.entries(op.errorCodes)
      .filter(([code]) => code !== "invalid-arguments" && code !== "timeout")
      .map(([code, calls]) => `${code} (${calls})`);
    if (codes.length > 0)
      lines.push(`Other errors of ${op.operationId}: ${codes.join(", ")}`);
  }
  if (lines.at(-1) !== "") lines.push("");

  lines.push(
    report.unused.length === 0
      ? "Unused: none. Every allowlisted operation was called."
      : `Unused (${report.unused.length}, no call in this log): ${listed(report.unused)}`,
  );
  if (report.notExposed.length > 0 || report.notExposedOverflow > 0)
    lines.push(
      `Asked for and not exposed (calls): ${counts(report.notExposed)}${more(report.notExposedOverflow)}`,
    );
  if (
    report.notInConfiguration.length > 0 ||
    report.notInConfigurationOverflow > 0
  )
    lines.push(
      `In the log and not in this configuration (calls): ${counts(
        report.notInConfiguration.map((op) => ({
          name: op.operationId,
          calls: op.calls,
        })),
      )}${more(report.notInConfigurationOverflow)}`,
    );
  if (report.searchTools.length > 0)
    lines.push(
      `Search mode (calls): ${report.searchTools
        .map(
          (tool) =>
            `${tool.tool} (${tool.calls}${
              tool.invalidArguments > 0
                ? `, ${tool.invalidArguments} with invalid arguments`
                : ""
            })`,
        )
        .join(", ")}`,
    );

  if (report.suggestions.length > 0) {
    lines.push("", "Suggestions (nothing was changed):");
    for (const suggestion of report.suggestions)
      lines.push(`  - ${suggestion}`);
  }
  return lines;
}

/** The report as a JSON value, for `--json`. */
export function reportJson(
  report: UsageReport,
  config: string,
  logs: readonly string[],
): unknown {
  return {
    config,
    log: { files: logs, ...report.log },
    operations: report.operations,
    unused: report.unused,
    notExposed: report.notExposed,
    notExposedOverflow: report.notExposedOverflow,
    notInConfiguration: report.notInConfiguration,
    notInConfigurationOverflow: report.notInConfigurationOverflow,
    searchTools: report.searchTools,
    suggestions: report.suggestions,
  };
}
