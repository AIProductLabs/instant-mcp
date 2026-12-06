// Transport boundary (see docs/architecture.md, "Provider boundaries" ->
// "MCP transport"). The server is built from the runtime once; adapters
// connect it to clients.
export { createMcpServer, toMcpTool, type McpServerOptions } from "./server.js";
export { StdioTransportAdapter, type TransportAdapter } from "./stdio.js";
