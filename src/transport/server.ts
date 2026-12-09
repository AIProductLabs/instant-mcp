import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import type { ListedTool } from "../catalog/index.js";
import { encodedForms, redact } from "../executor/index.js";
import { UnknownToolError, type Runtime } from "../runtime/index.js";
import { CALL_TOOL, DESCRIBE_TOOL } from "../search/index.js";
import { currentSubject } from "./request-context.js";

/** The official SDK's server class, for code outside this directory. */
export type { Server };

export interface McpServerOptions {
  readonly name?: string;
  readonly version: string;
  /**
   * Strings replaced in every tool result and error message: the tokens
   * that authenticate callers of the HTTP transport. Their percent-encoded
   * and JSON-escaped forms are replaced too, and a tool name is redacted
   * before it is looked up, so it reaches neither the log nor an error. The
   * upstream credential is redacted by the executor.
   */
  readonly redact?: readonly string[];
}

/**
 * In search mode `describe_operation` and `call_operation` name an operation
 * in their `operation` argument, and an unknown one is logged and reported
 * like an unknown tool name, so it is redacted for the same reason the tool
 * name is. Only those two tools' own argument is touched: the arguments of
 * an operation (a direct tool's, or the ones nested under `call_operation`'s
 * `arguments`) are values for the upstream API and are passed on as sent.
 */
function searchArguments(
  runtime: Runtime,
  name: string,
  args: Record<string, unknown> | undefined,
  secrets: readonly string[],
): Record<string, unknown> | undefined {
  if (
    secrets.length === 0 ||
    args === undefined ||
    runtime.exposure.mode !== "search" ||
    (name !== DESCRIBE_TOOL && name !== CALL_TOOL)
  )
    return args;
  const operation = Object.hasOwn(args, "operation")
    ? args["operation"]
    : undefined;
  if (typeof operation !== "string") return args;
  const redacted = redact(operation, secrets);
  return redacted === operation ? args : { ...args, operation: redacted };
}

/** The MCP `tools/list` entry for a tool. */
export function toMcpTool(tool: ListedTool): Tool {
  return {
    name: tool.name,
    ...(tool.title !== undefined && { title: tool.title }),
    description: tool.description,
    inputSchema: tool.inputSchema as unknown as Tool["inputSchema"],
    annotations: { ...tool.annotations },
  };
}

/**
 * One `tools/call` against a runtime: the name is redacted, the call runs,
 * and the result is redacted. `secrets` are the encoded forms of the tokens
 * to replace (see {@link encodedForms}). An unknown tool is an
 * `InvalidParams` protocol error.
 */
export async function callRuntimeTool(
  runtime: Runtime,
  params: {
    readonly name: string;
    readonly arguments?: Record<string, unknown> | undefined;
  },
  signal: AbortSignal,
  secrets: readonly string[],
): Promise<CallToolResult> {
  const { name, arguments: args } = params;
  try {
    // The SDK aborts this signal when the client cancels the call or the
    // connection closes, which stops the upstream request.
    // Redacted before the lookup, which is before the name is quoted,
    // cut to length, or logged. A name that held a token then contains
    // "[" and "]", which no tool name does, so it is reported as unknown.
    const toolName = redact(name, secrets);
    const subject = currentSubject();
    const result = await runtime.callTool(
      toolName,
      searchArguments(runtime, toolName, args, secrets),
      // The caller's identity goes to the upstream credential provider
      // only. The token that proved it is never passed on.
      { signal, ...(subject !== undefined && { subject }) },
    );
    if (secrets.length === 0) return result;
    return {
      ...result,
      content: result.content.map((item) =>
        item.type === "text"
          ? { ...item, text: redact(item.text, secrets) }
          : item,
      ),
    };
  } catch (error) {
    if (error instanceof UnknownToolError)
      throw new McpError(
        ErrorCode.InvalidParams,
        redact(error.message, secrets),
      );
    throw error;
  }
}

/**
 * An MCP server exposing the runtime's tools. It is transport-agnostic:
 * connect it with a {@link TransportAdapter}.
 */
export function createMcpServer(
  runtime: Runtime,
  options: McpServerOptions,
): Server {
  const server = new Server(
    { name: options.name ?? "instant-mcp", version: options.version },
    { capabilities: { tools: {} } },
  );
  const tools = runtime.tools.map(toMcpTool);
  const secrets = encodedForms(options.redact ?? []);

  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));

  server.setRequestHandler(CallToolRequestSchema, (request, extra) =>
    callRuntimeTool(runtime, request.params, extra.signal, secrets),
  );

  return server;
}
