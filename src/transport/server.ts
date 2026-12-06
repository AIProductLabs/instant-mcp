import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import type { CatalogTool } from "../catalog/index.js";
import { UnknownToolError, type Runtime } from "../runtime/index.js";

export interface McpServerOptions {
  readonly name?: string;
  readonly version: string;
}

/** The MCP `tools/list` entry for a catalog tool. */
export function toMcpTool(tool: CatalogTool): Tool {
  return {
    name: tool.name,
    ...(tool.title !== undefined && { title: tool.title }),
    description: tool.description,
    inputSchema: tool.inputSchema as unknown as Tool["inputSchema"],
    annotations: { ...tool.annotations },
  };
}

/**
 * An MCP server exposing the runtime's catalog. It is transport-agnostic:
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

  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args } = request.params;
    try {
      // The SDK aborts this signal when the client cancels the call or the
      // connection closes, which stops the upstream request.
      return await runtime.callTool(name, args, { signal: extra.signal });
    } catch (error) {
      if (error instanceof UnknownToolError)
        throw new McpError(ErrorCode.InvalidParams, error.message);
      throw error;
    }
  });

  return server;
}
