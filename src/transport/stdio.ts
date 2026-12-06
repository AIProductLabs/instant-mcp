import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

/**
 * Connects an MCP server to a client. stdio is the local transport, one
 * client per process. Streamable HTTP serves many clients and builds a server
 * per request, so it has its own adapter: see `HttpTransportAdapter`.
 */
export interface TransportAdapter {
  /** Serve until the client disconnects or {@link TransportAdapter.close} is called. */
  serve(server: Server): Promise<void>;
  close(): Promise<void>;
}

/**
 * Serves over the process's stdin/stdout. stdout carries only protocol
 * messages, so nothing else may write to it while serving.
 */
export class StdioTransportAdapter implements TransportAdapter {
  #server: Server | undefined;

  constructor(
    private readonly stdin: NodeJS.ReadableStream = process.stdin,
    private readonly stdout: NodeJS.WritableStream = process.stdout,
  ) {}

  async serve(server: Server): Promise<void> {
    if (this.#server !== undefined) throw new Error("already serving");
    this.#server = server;
    const transport = new StdioServerTransport(
      this.stdin as NodeJS.ReadStream & NodeJS.ReadableStream,
      this.stdout as NodeJS.WriteStream & NodeJS.WritableStream,
    );
    const closed = new Promise<void>((resolve) => {
      server.onclose = () => resolve();
    });
    // The SDK transport does not watch for end of input; a client that
    // closes our stdin has disconnected.
    const onEnd = () => void this.close();
    this.stdin.once("end", onEnd);
    this.stdin.once("close", onEnd);
    try {
      await server.connect(transport);
      await closed;
    } finally {
      this.stdin.off("end", onEnd);
      this.stdin.off("close", onEnd);
    }
  }

  async close(): Promise<void> {
    await this.#server?.close();
  }
}
