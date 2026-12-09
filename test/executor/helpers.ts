import http from "node:http";
import type { AddressInfo } from "node:net";
import type { HttpSettings } from "../../src/config/index.js";
import type { OperationResult } from "../../src/executor/index.js";
import type {
  NormalizedOperation,
  NormalizedParameter,
} from "../../src/openapi/index.js";
import { toMcpToolResult } from "../../src/transport/server.js";

export interface Recorded {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

export interface TestServer {
  readonly origin: string;
  readonly requests: Recorded[];
  close(): Promise<void>;
}

export async function startServer(
  handler: (
    req: Recorded,
    res: http.ServerResponse,
    raw: http.IncomingMessage,
  ) => void,
): Promise<TestServer> {
  const requests: Recorded[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const recorded: Recorded = {
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      requests.push(recorded);
      handler(recorded, res, req);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export const httpSettings = (
  more: Partial<HttpSettings> = {},
): HttpSettings => ({
  timeoutMs: 2_000,
  maxResponseBytes: 1_024,
  allowPrivateNetwork: true,
  ...more,
});

export function param(
  name: string,
  location: NormalizedParameter["in"],
  more: Partial<NormalizedParameter> = {},
): NormalizedParameter {
  const style = location === "query" ? "form" : "simple";
  return {
    name,
    in: location,
    required: location === "path",
    style,
    explode: style === "form",
    schema: { type: "string" },
    ...more,
  };
}

export function operation(
  more: Partial<NormalizedOperation> = {},
): NormalizedOperation {
  const method = more.method ?? "GET";
  return {
    operationId: "testOp",
    method,
    pathTemplate: "/items",
    parameters: [],
    isWrite: !["GET", "HEAD", "OPTIONS"].includes(method),
    ...more,
  };
}

/**
 * The text an MCP client is given: of a neutral result, what the transport
 * makes of it; of an MCP tool result, its first content item.
 */
export function textOf(
  result: OperationResult | { content: unknown[] },
): string {
  const mcp = "content" in result ? result : toMcpToolResult(result);
  const first = mcp.content[0] as { type: string; text?: string };
  return first.text ?? "";
}
