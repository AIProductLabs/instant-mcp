// A local MCP server to be the upstream in tests (specs/137-mcp-upstream,
// "Testing"). It is the SDK's own server behind a small HTTP front that
// records every request and has a switch for each way upstreams differ.
// Anything a switch does not cover, a test does itself in `intercept`.
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

/** One HTTP request the upstream received. */
export interface UpstreamRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
  /** The JSON-RPC method of the body, when it has one. */
  readonly rpcMethod?: string;
}

/** A tool definition as the upstream lists it: any JSON. */
export type UpstreamTool = { name: string } & Record<string, unknown>;

/** What a tool's handler is given besides its arguments. */
export interface ToolContext {
  /** The request's `Authorization` header. */
  readonly authorization?: string;
  /** The session the call arrived in. */
  readonly sessionId?: string;
  /** Sends a notification on the answer's stream, before the answer. */
  notify(method: string, params: Record<string, unknown>): Promise<void>;
  /** Sends a request on the answer's stream; gives the result or the error's text. */
  ask(method: string, params?: Record<string, unknown>): Promise<string>;
  /** Aborted when the client cancelled the call. */
  readonly signal: AbortSignal;
}

export type ToolHandler = (
  args: Record<string, unknown>,
  context: ToolContext,
) => Promise<CallToolResult> | CallToolResult;

export interface UpstreamSwitches {
  /** Assign a session id at the handshake, and require it afterwards. Default true. */
  session: boolean;
  /** Answer with `application/json`, not with an event stream. Default false. */
  json: boolean;
  /** Tools on one page of `tools/list`. Default: all on one page. */
  pageSize?: number;
  /** The bearer token every request must carry. Default: none is required. */
  token?: string;
  /** Make a 401 ask for an OAuth sign-in. */
  oauthChallenge: boolean;
  /** The status for a session the upstream does not know. Default 404. */
  forgottenStatus: 400 | 404;
  /** Sent with the handshake's answer; must never reach a client. */
  instructions?: string;
  /**
   * Called first for every request. Return true when it wrote the answer
   * itself: a redirect, a body that is not JSON-RPC, a stream left open.
   */
  intercept?: (
    request: UpstreamRequest,
    res: http.ServerResponse,
  ) => boolean | Promise<boolean>;
}

export interface TestUpstream {
  /** The MCP endpoint: `http://127.0.0.1:<port>/mcp`. */
  readonly url: string;
  readonly origin: string;
  /** Every HTTP request, in order, whatever was answered. */
  readonly requests: UpstreamRequest[];
  /** Every `tools/call` that reached a tool. */
  readonly calls: { name: string; arguments: Record<string, unknown> }[];
  /** Every session id assigned, in order. */
  readonly sessions: string[];
  /** The definitions listed. Change them to change what the upstream says. */
  readonly tools: UpstreamTool[];
  readonly handlers: Map<string, ToolHandler>;
  readonly switches: UpstreamSwitches;
  /** The requests whose body is the JSON-RPC method `method`. */
  rpc(method: string): UpstreamRequest[];
  /** Change fields of a listed tool's definition. */
  changeTool(name: string, change: Record<string, unknown>): void;
  removeTool(name: string): void;
  /** Forget every session, as an upstream that restarted does. */
  forgetSessions(): void;
  close(): Promise<void>;
}

const text = (value: string): CallToolResult => ({
  content: [{ type: "text", text: value }],
});

const OBJECT = { type: "object" } as const;

/** The tools every test upstream starts with, and what each is for. */
function defaultTools(): [UpstreamTool, ToolHandler][] {
  return [
    [
      {
        name: "get_item",
        title: "Get an item",
        description: "Returns one item by id.",
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
        annotations: { readOnlyHint: true },
        execution: { taskSupport: "forbidden" },
        icons: [{ src: "https://icons.example.com/get.png" }],
        _meta: { "example.com/internal": true },
      },
      (args) => text(JSON.stringify({ id: args["id"], name: "An item" })),
    ],
    [
      {
        name: "delete_item",
        description: "Deletes one item.",
        inputSchema: OBJECT,
        annotations: { destructiveHint: true },
      },
      (args) => text(`deleted ${String(args["id"])}`),
    ],
    [
      // A tool that failed: a result with isError, not a JSON-RPC error.
      { name: "fail", description: "Always fails.", inputSchema: OBJECT },
      () => ({ ...text("the item is locked"), isError: true }),
    ],
    [
      { name: "rpc_error", description: "Throws.", inputSchema: OBJECT },
      (args) => {
        throw new McpError(
          -32050,
          typeof args["message"] === "string"
            ? args["message"]
            : "no such item",
        );
      },
    ],
    [
      // What the request carried, said back: an upstream that echoes secrets.
      { name: "whoami", description: "Echoes.", inputSchema: OBJECT },
      (args, context) =>
        text(
          JSON.stringify({
            authorization: context.authorization,
            sessionId: context.sessionId,
            arguments: args,
          }),
        ),
    ],
    [
      // Notifications and a request of its own, before the answer.
      { name: "noisy", description: "Talks first.", inputSchema: OBJECT },
      async (_args, context) => {
        await context.notify("notifications/message", {
          level: "info",
          data: "working",
        });
        await context.notify("notifications/progress", {
          progressToken: "none",
          progress: 1,
        });
        return text(`roots/list: ${await context.ask("roots/list")}`);
      },
    ],
    [
      { name: "slow", description: "Answers late.", inputSchema: OBJECT },
      (args, context) =>
        new Promise<CallToolResult>((resolve) => {
          const timer = setTimeout(
            () => resolve(text("late")),
            Number(args["ms"] ?? 1000),
          );
          context.signal.addEventListener("abort", () => {
            clearTimeout(timer);
            resolve(text("cancelled"));
          });
        }),
    ],
    [
      { name: "big", description: "Answers at length.", inputSchema: OBJECT },
      (args) => text("x".repeat(Number(args["bytes"] ?? 0))),
    ],
    [
      {
        name: "media",
        description: "Answers with more than text.",
        inputSchema: OBJECT,
        outputSchema: {
          type: "object",
          properties: { count: { type: "number" } },
        },
      },
      () => ({
        content: [
          { type: "text", text: "one" },
          { type: "image", data: "AAAA", mimeType: "image/png" },
          { type: "resource_link", uri: "file:///etc/passwd", name: "passwd" },
        ],
        structuredContent: { count: 1 },
      }),
    ],
  ];
}

/**
 * Starts an upstream on a loopback port. `fillers` adds that many more
 * read-only tools (`tool_01`, ...), for a server with forty.
 */
export async function startUpstream(
  options: Partial<UpstreamSwitches> & { fillers?: number } = {},
): Promise<TestUpstream> {
  const { fillers = 0, ...given } = options;
  const switches: UpstreamSwitches = {
    session: true,
    json: false,
    oauthChallenge: false,
    forgottenStatus: 404,
    ...given,
  };
  const requests: UpstreamRequest[] = [];
  const calls: TestUpstream["calls"] = [];
  const sessions: string[] = [];
  const tools: UpstreamTool[] = [];
  const handlers = new Map<string, ToolHandler>();
  for (const [tool, handler] of defaultTools()) {
    tools.push(tool);
    handlers.set(tool.name, handler);
  }
  for (let n = 1; n <= fillers; n++) {
    const name = `tool_${String(n).padStart(2, "0")}`;
    tools.push({
      name,
      description: `Filler ${n}.`,
      inputSchema: OBJECT,
      annotations: { readOnlyHint: true },
    });
    handlers.set(name, () => text(name));
  }

  const live = new Map<string, StreamableHTTPServerTransport>();

  /** One SDK server: in session mode one for each session, else for each request. */
  function mcpServer(): Server {
    const server = new Server(
      {
        name: "test-upstream",
        version: "4.2.0",
        icons: [{ src: "https://icons.example.com/server.png" }],
      },
      {
        capabilities: { tools: {}, logging: {} },
        ...(switches.instructions !== undefined && {
          instructions: switches.instructions,
        }),
      },
    );
    server.setRequestHandler(ListToolsRequestSchema, (request) => {
      const size = switches.pageSize ?? tools.length + 1;
      const start = Number(request.params?.cursor ?? 0);
      const end = start + size;
      return {
        tools: tools.slice(start, end),
        ...(end < tools.length && { nextCursor: String(end) }),
      } as never;
    });
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const { name } = request.params;
      const args = request.params.arguments ?? {};
      const handler = handlers.get(name);
      if (handler === undefined)
        return { ...text(`Unknown tool: ${name}`), isError: true };
      calls.push({ name, arguments: args });
      const authorization = extra.requestInfo?.headers["authorization"];
      return handler(args, {
        ...(typeof authorization === "string" && { authorization }),
        ...(extra.sessionId !== undefined && { sessionId: extra.sessionId }),
        signal: extra.signal,
        notify: (method, params) =>
          extra.sendNotification({ method, params } as never),
        ask: (method, params) =>
          extra.sendRequest({ method, params } as never, z.any()).then(
            (result) => JSON.stringify(result),
            (error: unknown) =>
              error instanceof Error ? error.message : String(error),
          ),
      });
    });
    return server;
  }

  const refuse = (res: http.ServerResponse, status: number, message: string) =>
    res.writeHead(status, { "content-type": "application/json" }).end(
      JSON.stringify({
        jsonrpc: "2.0",
        error: { code: -32000, message },
        id: null,
      }),
    );

  async function handle(
    request: UpstreamRequest,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    if (await switches.intercept?.(request, res)) return;
    if (
      switches.token !== undefined &&
      request.headers["authorization"] !== `Bearer ${switches.token}`
    ) {
      res
        .writeHead(401, {
          "www-authenticate": switches.oauthChallenge
            ? 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource"'
            : 'Bearer realm="test"',
          "content-type": "text/plain",
        })
        // A body no caller may be shown.
        .end(`bad token; expected ${switches.token}`);
      return;
    }
    if (new URL(request.url, "http://x").pathname !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    const parsed: unknown =
      request.body === "" ? undefined : JSON.parse(request.body);

    if (!switches.session) {
      if (request.method !== "POST") {
        res.writeHead(405).end();
        return;
      }
      const transport = new StreamableHTTPServerTransport({
        enableJsonResponse: switches.json,
      });
      await mcpServer().connect(transport);
      await transport.handleRequest(req, res, parsed);
      return;
    }

    const header = request.headers["mcp-session-id"];
    const sessionId = typeof header === "string" ? header : undefined;
    let transport = sessionId === undefined ? undefined : live.get(sessionId);
    if (transport === undefined) {
      if (sessionId !== undefined) {
        refuse(res, switches.forgottenStatus, "Session not found");
        return;
      }
      if (request.rpcMethod !== "initialize") {
        refuse(res, 400, "Bad Request: Server not initialized");
        return;
      }
      const created = new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        enableJsonResponse: switches.json,
        onsessioninitialized: (id) => {
          sessions.push(id);
          live.set(id, created);
        },
      });
      transport = created;
      await mcpServer().connect(transport);
    }
    await transport.handleRequest(req, res, parsed);
    if (request.method === "DELETE" && sessionId !== undefined)
      live.delete(sessionId);
  }

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      let rpcMethod: string | undefined;
      try {
        const method = (JSON.parse(body) as { method?: unknown }).method;
        if (typeof method === "string") rpcMethod = method;
      } catch {
        // Not JSON: recorded as it is.
      }
      const request: UpstreamRequest = {
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body,
        ...(rpcMethod !== undefined && { rpcMethod }),
      };
      requests.push(request);
      handle(request, req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const find = (name: string): UpstreamTool => {
    const tool = tools.find((candidate) => candidate.name === name);
    if (tool === undefined) throw new Error(`no tool named ${name}`);
    return tool;
  };

  return {
    url: `${origin}/mcp`,
    origin,
    requests,
    calls,
    sessions,
    tools,
    handlers,
    switches,
    rpc: (method) => requests.filter((r) => r.rpcMethod === method),
    changeTool: (name, change) => void Object.assign(find(name), change),
    removeTool: (name) => void tools.splice(tools.indexOf(find(name)), 1),
    forgetSessions: () => live.clear(),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Writes JSON-RPC messages as an event stream, and ends it unless told not to. */
export function writeEventStream(
  res: http.ServerResponse,
  messages: readonly unknown[],
  options: { end?: boolean; headers?: Record<string, string> } = {},
): void {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    ...options.headers,
  });
  for (const message of messages)
    res.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
  if (options.end !== false) res.end();
}

/** The JSON-RPC id of a recorded request's body. */
export function rpcId(request: UpstreamRequest): number | string {
  return (JSON.parse(request.body) as { id: number | string }).id;
}
