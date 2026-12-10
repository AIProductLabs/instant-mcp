// The MCP client of an upstream MCP server (specs/177-mcp-upstream-client).
// It is here, under src/transport, because it speaks the agent protocol with
// the SDK; the runtime sees it as `UpstreamClient` from src/mcp-upstream.
export { McpUpstreamClient, type McpUpstreamClientOptions } from "./client.js";
export { PostTransport, withPostContext } from "./post-transport.js";
