import { CatalogError, type ToolCatalog } from "../catalog/index.js";
import {
  TOOL_MODES,
  type ToolMode,
  type ToolSettings,
} from "../config/index.js";
import {
  isGraphqlOperation,
  isHttpOperation,
  isSoapOperation,
  operationKind,
  type ApiDescription,
  type Operation,
} from "../openapi/index.js";
import {
  CALL_TOOL,
  DESCRIBE_TOOL,
  DIRECT_TOOLS,
  exposeTools,
  SEARCH_TOOL,
  type ToolExposure,
} from "../search/index.js";
import { toolListSize, type ToolListSize } from "../transport/index.js";

/** What the tool list costs in one mode, for the same allowlist. */
export interface ModeCost {
  readonly mode: ToolMode;
  /** The mode the configuration selects. */
  readonly inUse: boolean;
  /** Absent when the mode cannot be used with this allowlist. */
  readonly size?: {
    readonly tools: number;
    readonly bytes: number;
    readonly approxTokens: number;
  };
}

/**
 * The size of the tool list in each mode. `exposure` is the one in use; the
 * other mode is worked out from the same catalog and the same `tools.direct`.
 */
export function modeCosts(
  catalog: ToolCatalog<Operation>,
  exposure: ToolExposure,
  settings: ToolSettings = DIRECT_TOOLS,
): ModeCost[] {
  return TOOL_MODES.map((mode) => {
    const inUse = mode === exposure.mode;
    let listed;
    try {
      listed = (inUse ? exposure : exposeTools(catalog, { ...settings, mode }))
        .listed;
    } catch (error) {
      // An operation has the name of a search tool: search mode cannot be used.
      if (error instanceof CatalogError) return { mode, inUse };
      throw error;
    }
    const size = toolListSize(listed);
    return {
      mode,
      inUse,
      size: {
        tools: listed.length,
        bytes: size.bytes,
        approxTokens: size.approxTokens,
      },
    };
  });
}

export interface SummaryInput {
  /** Absolute path of the configuration file. */
  readonly source: string;
  readonly description: ApiDescription<Operation>;
  readonly baseUrl: string;
  readonly catalog: ToolCatalog<Operation>;
  /** Size of the listed tools, in their order. */
  readonly size: ToolListSize;
  /** How the catalog is presented. Default: one tool per catalog tool. */
  readonly exposure?: ToolExposure;
  /** When given, the summary ends with the cost of the tool list in each mode. */
  readonly modes?: readonly ModeCost[];
}

// What the summary says in the place of a method and path.
const SEARCH_TOOL_ROLES: Readonly<Record<string, string>> = {
  [SEARCH_TOOL]: "searches the operations reached through call_operation",
  [DESCRIBE_TOOL]: "describes one of them",
  [CALL_TOOL]: "calls one of them",
};

/**
 * The method and path of an API operation, as the summary prints them. An
 * operation of the `mcp` kind has neither, and nothing stands in for them.
 * A GraphQL operation has its type and the root fields it selects, so that
 * the operator sees what one allowlist entry allows. A SOAP operation has the
 * version it is called with.
 */
const where = (operation: Operation): string =>
  isHttpOperation(operation)
    ? `${operation.method} ${operation.pathTemplate}`
    : isGraphqlOperation(operation)
      ? `${operation.operationType} ${operation.rootFields.join(", ")}`
      : isSoapOperation(operation)
        ? `SOAP ${operation.soapVersion}`
        : "";

/** The same for `--json`: `kind` is written for every kind but `http`. */
const whereJson = (operation: Operation): Record<string, unknown> =>
  isHttpOperation(operation)
    ? { method: operation.method, path: operation.pathTemplate }
    : isGraphqlOperation(operation)
      ? {
          kind: "graphql",
          operationType: operation.operationType,
          rootFields: operation.rootFields,
        }
      : isSoapOperation(operation)
        ? {
            kind: "soap",
            soapVersion: operation.soapVersion,
            action: operation.action,
          }
        : { kind: operationKind(operation) ?? "unknown" };

const TOKENS_HEADING = "approx. tokens";
const BYTES_HEADING = "bytes";

/** What `validate` prints for a configuration that loads; `init` prints the same. */
export function summaryLines(input: SummaryInput): string[] {
  const { description, catalog, size } = input;
  const exposure = input.exposure ?? exposeTools(catalog);
  const listed = exposure.listed;
  const lines = [
    `Configuration: ${input.source}`,
    `API: ${description.title} ${description.version}`.trimEnd(),
    `Description format: ${description.format}`,
    `Upstream: ${input.baseUrl}`,
    "",
  ];
  const heading = `Tools (${listed.length}):`;
  const width = Math.max(0, ...listed.map((t) => t.name.length));
  const rows = listed.map((listedTool) => {
    const tool = exposure.direct.get(listedTool.name);
    if (tool === undefined)
      return `  ${listedTool.name.padEnd(width)}  read   ${SEARCH_TOOL_ROLES[listedTool.name] ?? ""}`;
    const access = tool.operation.isWrite ? "write" : "read ";
    return `  ${tool.name.padEnd(width)}  ${access}  ${where(tool.operation)}`.trimEnd();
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
  if (exposure.mode === "search") {
    const searchable = exposure.searchable;
    lines.push("", `Reached through ${CALL_TOOL} (${searchable.length}):`);
    const idWidth = Math.max(0, ...searchable.map((t) => t.name.length));
    for (const tool of searchable)
      lines.push(
        `  ${tool.name.padEnd(idWidth)}  ${where(tool.operation)}`.trimEnd(),
      );
  }
  const excluded = catalog.excluded;
  if (excluded.length > 0) {
    lines.push("", `Not exposed (${excluded.length}):`);
    // Only the operator can say that a SOAP operation is a read.
    const write = description.operations.some(isSoapOperation)
      ? "a write unless its entry says otherwise; add access: read if it only reads, or allowWrite: true to expose a write"
      : "write operation; set allowWrite: true to expose it";
    for (const e of excluded) {
      lines.push(
        e.reason === "write-not-allowed"
          ? `  ${e.operationId}: ${write}`
          : `  ${e.operationId}: ${e.reason}`,
      );
    }
  }
  const modes = input.modes;
  if (modes !== undefined) {
    lines.push("", "Tool list by mode (tools.mode):");
    // Each figure is right-aligned under the one above it.
    const width = (pick: (size: NonNullable<ModeCost["size"]>) => number) =>
      Math.max(
        0,
        ...modes.map((m) =>
          m.size === undefined ? 0 : String(pick(m.size)).length,
        ),
      );
    const tools = width((s) => s.tools);
    const bytes = width((s) => s.bytes);
    const tokens = width((s) => s.approxTokens);
    for (const m of modes) {
      const figures =
        m.size === undefined
          ? "cannot be used: an operation has the name of one of its tools"
          : `${String(m.size.tools).padStart(tools)} tool(s)  ` +
            `${String(m.size.bytes).padStart(bytes)} bytes  ` +
            `approx. ${String(m.size.approxTokens).padStart(tokens)} tokens`;
      lines.push(
        `  ${m.mode.padEnd(6)}  ${figures}${m.inUse ? "  (in use)" : ""}`,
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
  const exposure = input.exposure ?? exposeTools(catalog);
  return {
    configuration: input.source,
    api: {
      title: description.title,
      version: description.version,
      format: description.format,
    },
    upstream: input.baseUrl,
    tools: exposure.listed.map((listedTool, index) => {
      const tool = exposure.direct.get(listedTool.name);
      return {
        name: listedTool.name,
        // A search tool stands for no single operation.
        ...(tool === undefined
          ? { access: "read" }
          : {
              operationId: tool.operation.operationId,
              access: tool.operation.isWrite ? "write" : "read",
              ...whereJson(tool.operation),
            }),
        bytes: size.tools[index]?.bytes ?? 0,
        approxTokens: size.tools[index]?.approxTokens ?? 0,
      };
    }),
    toolMode: exposure.mode,
    // The operations reached through call_operation. Empty in direct mode.
    searchable: exposure.searchable.map((tool) => ({
      id: tool.name,
      operationId: tool.operation.operationId,
      ...whereJson(tool.operation),
    })),
    ...(input.modes !== undefined && {
      modes: input.modes.map((m) => ({
        mode: m.mode,
        inUse: m.inUse,
        available: m.size !== undefined,
        ...m.size,
      })),
    }),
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
